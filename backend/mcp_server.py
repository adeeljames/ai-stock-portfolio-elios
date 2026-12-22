from __future__ import annotations

import json
import re
from typing import Any, Optional

from fastapi import Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, ValidationError, field_validator

from backend.auth import VerifiedAuthUser, extract_bearer_token, verify_firebase_id_token
from backend.firestore_rest import (
    rest_get_latest_analysis,
    rest_list_accounts,
    rest_list_holdings,
    rest_upsert_holding,
)
from backend.market_data import fetch_quotes_batch
from backend.portfolio_math import (
    compute_portfolio_metrics,
    is_valid_ticker_symbol,
    make_deterministic_id,
    normalize_ticker,
)


class McpHoldingInput(BaseModel):
    accountId: str = Field(..., min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    ticker: str = Field(..., min_length=1, max_length=10)
    companyName: Optional[str] = Field(default=None, max_length=120)
    quantity: float = Field(..., gt=0, le=10_000_000)
    purchasePrice: float = Field(..., gt=0, le=10_000_000)
    purchaseDate: str = Field(..., pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    fees: float = Field(default=0.0, ge=0, le=1_000_000)
    notes: str = Field(default="", max_length=400)
    idempotencyKey: Optional[str] = Field(default=None, min_length=1, max_length=128)

    @field_validator("ticker")
    @classmethod
    def check_ticker(cls, v: str) -> str:
        norm = normalize_ticker(v)
        if not is_valid_ticker_symbol(norm):
            raise ValueError("Invalid ticker symbol format.")
        return norm


MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "get_holdings",
        "description": "Retrieve the authenticated user accounts and individual stock purchase lots.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_portfolio_metrics",
        "description": "Compute deterministic USD holding, combined-position, account, and portfolio metrics using live market quotes.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "refreshQuotes": {
                    "type": "boolean",
                    "description": "If true, bypass the 5-minute quote cache.",
                }
            },
        },
    },
    {
        "name": "get_latest_analysis",
        "description": "Retrieve the latest saved monthly or on-demand analysis produced by the portfolio agent.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "add_or_update_holding",
        "description": "Add a new stock lot or idempotently update an existing lot inside one of the authenticated user accounts.",
        "inputSchema": {
            "type": "object",
            "required": ["accountId", "ticker", "quantity", "purchasePrice", "purchaseDate"],
            "properties": {
                "accountId": {"type": "string", "description": "Existing account ID owned by the user."},
                "ticker": {"type": "string", "description": "Stock ticker symbol, e.g. GOOGL or AAPL."},
                "companyName": {"type": "string", "description": "Optional company name."},
                "quantity": {"type": "number", "description": "Positive share quantity."},
                "purchasePrice": {"type": "number", "description": "Positive price per share in USD."},
                "purchaseDate": {"type": "string", "description": "YYYY-MM-DD purchase date."},
                "fees": {"type": "number", "description": "Optional non-negative fees in USD."},
                "notes": {"type": "string", "description": "Optional lot notes."},
                "idempotencyKey": {
                    "type": "string",
                    "description": "Optional key so retries update the same record instead of duplicating.",
                },
            },
        },
    },
]


def _rpc_error(rpc_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": code, "message": message}}


def _rpc_result(rpc_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id, "result": result}


async def _execute_tool(user: VerifiedAuthUser, tool_name: str, raw_args: Any) -> dict[str, Any]:
    try:
        if tool_name == "get_holdings":
            accounts = await rest_list_accounts(user)
            holdings = await rest_list_holdings(user)
            return {
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps(
                            {"ownerUid": user.uid, "accounts": accounts, "holdings": holdings},
                            indent=2,
                        ),
                    }
                ]
            }

        if tool_name == "get_portfolio_metrics":
            args = raw_args if isinstance(raw_args, dict) else {}
            accounts = await rest_list_accounts(user)
            holdings = await rest_list_holdings(user)
            tickers = [h["ticker"] for h in holdings]
            quotes = await fetch_quotes_batch(tickers, bool(args.get("refreshQuotes")))
            metrics = compute_portfolio_metrics(accounts, holdings, quotes)
            return {"content": [{"type": "text", "text": json.dumps(metrics, indent=2)}]}

        if tool_name == "get_latest_analysis":
            latest = await rest_get_latest_analysis(user)
            payload = latest if latest is not None else {"message": "No saved portfolio analysis found yet."}
            return {"content": [{"type": "text", "text": json.dumps(payload, indent=2)}]}

        if tool_name == "add_or_update_holding":
            try:
                data = McpHoldingInput.model_validate(raw_args)
            except ValidationError as exc:
                return {
                    "isError": True,
                    "content": [{"type": "text", "text": f"Invalid input: {exc}"}],
                }

            accounts = await rest_list_accounts(user)
            if not any(a["id"] == data.accountId for a in accounts):
                return {
                    "isError": True,
                    "content": [
                        {
                            "type": "text",
                            "text": f"Account '{data.accountId}' was not found in your portfolio. Call get_holdings first.",
                        }
                    ],
                }

            idem_key = (
                data.idempotencyKey
                or f"{data.accountId}-{data.ticker}-{data.purchaseDate}-{data.quantity}-{data.purchasePrice}"
            )
            holding_id = make_deterministic_id("lot", idem_key)

            result = await rest_upsert_holding(
                user,
                {
                    "id": holding_id,
                    "accountId": data.accountId,
                    "ticker": data.ticker,
                    "companyName": data.companyName or data.ticker,
                    "quantity": data.quantity,
                    "purchasePrice": data.purchasePrice,
                    "purchaseDate": data.purchaseDate,
                    "fees": data.fees,
                    "notes": data.notes,
                    "idempotencyKey": idem_key,
                },
            )
            return {
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps(
                            {
                                "status": result["action"],
                                "holdingId": result["holdingId"],
                                "ticker": data.ticker,
                                "accountId": data.accountId,
                                "quantity": data.quantity,
                                "purchasePrice": data.purchasePrice,
                                "idempotencyKey": idem_key,
                            },
                            indent=2,
                        ),
                    }
                ]
            }

        return {
            "isError": True,
            "content": [{"type": "text", "text": f"Unknown tool: {tool_name}"}],
        }
    except Exception as exc:
        return {
            "isError": True,
            "content": [{"type": "text", "text": str(exc) or "Tool execution failed."}],
        }


async def handle_mcp_request(request: Request) -> Response:
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(_rpc_error(None, -32700, "Parse error: invalid JSON."), status_code=400)

    rpc_id = body.get("id") if isinstance(body, dict) else None
    token = extract_bearer_token(request.headers.get("authorization"))
    if not token:
        return JSONResponse(
            _rpc_error(rpc_id, -32001, "Missing Authorization: Bearer <Firebase ID Token> header."),
            status_code=401,
        )

    try:
        user = verify_firebase_id_token(token)
    except Exception as exc:
        return JSONResponse(
            _rpc_error(rpc_id, -32001, str(exc) or "Invalid authentication token."),
            status_code=401,
        )

    if not isinstance(body, dict) or body.get("jsonrpc") != "2.0" or not isinstance(body.get("method"), str):
        return JSONResponse(_rpc_error(rpc_id, -32600, "Invalid JSON-RPC 2.0 request."), status_code=400)

    method = body["method"]
    params = body.get("params") or {}

    if method == "initialize":
        return JSONResponse(
            _rpc_result(
                rpc_id,
                {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "meridian-portfolio-mcp-fastapi", "version": "2.0.0"},
                },
            )
        )

    if method == "notifications/initialized":
        return Response(status_code=204)

    if method == "ping":
        return JSONResponse(_rpc_result(rpc_id, {}))

    if method == "tools/list":
        return JSONResponse(_rpc_result(rpc_id, {"tools": MCP_TOOLS}))

    if method == "tools/call":
        tool_name = str(params.get("name") or "") if isinstance(params, dict) else ""
        args = params.get("arguments") if isinstance(params, dict) else {}
        result = await _execute_tool(user, tool_name, args or {})
        return JSONResponse(_rpc_result(rpc_id, result))

    return JSONResponse(_rpc_error(rpc_id, -32601, f"Method not found: {method}"), status_code=404)
