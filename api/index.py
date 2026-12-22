from __future__ import annotations

import os
from pathlib import Path
from typing import Literal, Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

load_dotenv()

from backend.agent import AGENT_MODEL, run_portfolio_agent_analysis
from backend.auth import VerifiedAuthUser, require_firebase_auth
from backend.market_data import (
    PROVIDER_LIMITS_NOTE,
    fetch_history,
    fetch_quotes_batch,
    search_tickers,
)
from backend.mcp_server import handle_mcp_request
from backend.portfolio_math import is_valid_ticker_symbol, normalize_ticker

app = FastAPI(
    title="Meridian Portfolio Ledger API",
    version="2.0.0",
    description="FastAPI backend for live Finnhub market data, Groq portfolio analysis agent, and MCP JSON-RPC 2.0 server.",
)


class AccountPayload(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    ownerId: str = Field(..., min_length=1, max_length=128)
    name: str = Field(..., min_length=1, max_length=80)
    type: Literal["taxable", "roth_ira", "traditional_ira", "401k", "hsa", "other"]
    institution: str = Field(default="", max_length=80)
    currency: Literal["USD"] = "USD"
    notes: str = Field(default="", max_length=300)


class HoldingPayload(BaseModel):
    id: str = Field(..., min_length=1, max_length=128)
    ownerId: str = Field(..., min_length=1, max_length=128)
    accountId: str = Field(..., min_length=1, max_length=64)
    ticker: str = Field(..., min_length=1, max_length=10)
    companyName: str = Field(default="", max_length=120)
    quantity: float = Field(..., gt=0, le=10_000_000)
    purchasePrice: float = Field(..., gt=0, le=10_000_000)
    purchaseDate: str = Field(..., pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    fees: float = Field(default=0.0, ge=0, le=1_000_000)
    notes: str = Field(default="", max_length=400)
    idempotencyKey: str = Field(default="", max_length=128)


class AnalyzeRequest(BaseModel):
    accounts: list[AccountPayload] = Field(default_factory=list, max_length=50)
    holdings: list[HoldingPayload] = Field(default_factory=list, max_length=200)
    triggerType: Literal["monthly", "on_demand"] = "on_demand"
    idempotencyKey: Optional[str] = Field(default=None, min_length=1, max_length=128)


@app.get("/api/health")
async def health() -> dict[str, str]:
    finnhub_ready = bool(os.environ.get("FINNHUB_API_KEY", "").strip())
    groq_ready = bool(os.environ.get("GROQ_API_KEY", "").strip())
    return {
        "status": "ok",
        "backend": "python-fastapi",
        "provider": "Finnhub" if finnhub_ready else "Finnhub (fallback: Yahoo Finance)",
        "finnhubConfigured": "true" if finnhub_ready else "false",
        "groqConfigured": "true" if groq_ready else "false",
        "aiProvider": "Groq",
        "aiModel": os.environ.get("GROQ_MODEL", AGENT_MODEL),
        "limits": PROVIDER_LIMITS_NOTE,
    }


@app.get("/api/market/quotes")
async def market_quotes(
    tickers: str = Query(default=""),
    refresh: Optional[str] = Query(default=None),
):
    force = refresh in ("1", "true", "yes")
    symbols = [
        normalize_ticker(t)
        for t in tickers.split(",")
        if t.strip() and is_valid_ticker_symbol(t)
    ][:25]
    if not symbols:
        raise HTTPException(status_code=400, detail="Provide at least one valid ticker symbol.")
    quotes = await fetch_quotes_batch(symbols, force)
    return {
        "quotes": quotes,
        "fetchedAt": next(iter(quotes.values()), {}).get("fetchedAt"),
        "limits": PROVIDER_LIMITS_NOTE,
    }


@app.get("/api/market/history/{ticker}")
async def market_history(ticker: str, range: str = Query(default="6mo")):
    norm = normalize_ticker(ticker)
    if not is_valid_ticker_symbol(norm):
        raise HTTPException(status_code=400, detail="Invalid ticker symbol.")
    result = await fetch_history(norm, range)
    if result.get("error") and not result.get("points"):
        raise HTTPException(status_code=502, detail=result["error"])
    return result


@app.get("/api/market/search")
async def market_search(q: str = Query(default="")):
    if not q.strip():
        return {"results": []}
    results = await search_tickers(q)
    return {"results": results}


@app.post("/api/agent/analyze")
async def agent_analyze(
    payload: AnalyzeRequest,
    user: VerifiedAuthUser = Depends(require_firebase_auth),
):
    accounts = [a.model_dump() for a in payload.accounts if a.ownerId == user.uid]
    holdings = [h.model_dump() for h in payload.holdings if h.ownerId == user.uid]

    if len(holdings) != len(payload.holdings):
        raise HTTPException(
            status_code=403,
            detail="Ownership mismatch detected. You may only analyze your own portfolio.",
        )

    tickers = [normalize_ticker(h["ticker"]) for h in holdings]
    quotes = await fetch_quotes_batch(tickers, False) if tickers else {}

    try:
        analysis = await run_portfolio_agent_analysis(
            owner_id=user.uid,
            accounts=accounts,
            holdings=holdings,
            quotes=quotes,
            trigger_type=payload.triggerType,
            idempotency_key=payload.idempotencyKey,
        )
        return {"analysis": analysis}
    except RuntimeError as exc:
        msg = str(exc)
        status = 503 if "GROQ_API_KEY" in msg else 500
        raise HTTPException(status_code=status, detail=msg)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Agent analysis failed: {exc}")


@app.get("/api/docs/readme", response_class=PlainTextResponse)
async def docs_readme() -> str:
    readme_path = Path(__file__).resolve().parent.parent / "README.md"
    if not readme_path.exists():
        raise HTTPException(status_code=404, detail="README.md not found.")
    return readme_path.read_text(encoding="utf-8")


@app.get("/mcp")
async def mcp_info():
    return {
        "name": "meridian-portfolio-mcp-fastapi",
        "version": "2.0.0",
        "protocolVersion": "2025-03-26",
        "transport": "streamable-http",
        "auth": "Authorization: Bearer <Firebase ID Token>",
        "endpoint": "/mcp",
    }


@app.post("/mcp")
async def mcp_endpoint(request: Request):
    return await handle_mcp_request(request)
