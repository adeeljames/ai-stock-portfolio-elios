from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from typing import Any

import httpx

from backend.portfolio_math import (
    compute_portfolio_metrics,
    current_month_key,
    extract_json_object,
    make_deterministic_id,
)

GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"
AGENT_MODEL = os.environ.get("GROQ_MODEL", "openai/gpt-oss-20b")
AGENT_PROMPT_VERSION = "v2.0"

AGENT_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "get_verified_portfolio_metrics",
            "description": "Returns the deterministic USD portfolio totals, account breakdown, and combined ticker positions computed server-side.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_concentration_analysis",
            "description": "Returns single-ticker portfolio weights and flags positions above 25% (elevated) and 40% (high).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_data_freshness_report",
            "description": "Reports which tickers have fresh, stale, or unavailable market quotes and their exact timestamps.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
]

SYSTEM_INSTRUCTION = """You are a careful portfolio analysis assistant inside Meridian Portfolio Ledger.
Follow these strict rules:
1. Rely ONLY on the verified deterministic numbers returned by the read-only tools. Never invent prices, returns, weights, or ticker data.
2. Write in clear, calm, plain language for a non-technical individual investor. Do not use em dashes, hype, or canned phrases.
3. Explain performance, multi-account combined positions, and single-stock concentration clearly.
4. Always flag missing, stale, or after-hours quotes explicitly and explain which lots were excluded from market value.
5. Every recommendation must include a concrete basis (tied to the verified data) and clear limitations (e.g., excludes taxes, dividends, outside assets, and personal risk tolerance).
6. State clearly that trade execution and licensed financial advice are outside this application.
7. Output ONLY valid JSON matching this exact schema:
{
  "summary": "string",
  "performanceNotes": "string",
  "concentrationNotes": "string",
  "dataQualityNotes": "string",
  "recommendations": [
    {
      "title": "string",
      "priority": "high | medium | low",
      "action": "string",
      "rationale": "string",
      "basis": "string",
      "limitations": "string"
    }
  ],
  "basisAndLimitations": "string"
}"""


def _extract_groq_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        err = data.get("error")
        if isinstance(err, dict) and err.get("message"):
            return str(err["message"])
    except Exception:
        pass
    return resp.text[:300]


async def _call_groq(api_key: str, payload: dict[str, Any]) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=25.0) as client:
        resp = await client.post(
            GROQ_API_URL,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
        )
        # Retry once without reasoning_effort if a custom GROQ_MODEL does not support it
        if resp.status_code == 400 and "reasoning_effort" in payload:
            err_msg = _extract_groq_error(resp)
            if "reasoning_effort" in err_msg.lower():
                fallback_payload = {k: v for k, v in payload.items() if k != "reasoning_effort"}
                resp = await client.post(
                    GROQ_API_URL,
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=fallback_payload,
                )
    if resp.status_code >= 400:
        raise RuntimeError(f"Groq API error ({resp.status_code}): {_extract_groq_error(resp)}")
    return resp.json()


def _sanitize_assistant_message(assistant_msg: dict[str, Any]) -> dict[str, Any]:
    """Strip provider-specific extra fields (like `reasoning`) before re-sending to Groq."""
    sanitized_calls: list[dict[str, Any]] = []
    for call in assistant_msg.get("tool_calls") or []:
        fn = call.get("function") or {}
        sanitized_calls.append(
            {
                "id": str(call.get("id") or fn.get("name") or "tool_call"),
                "type": "function",
                "function": {
                    "name": str(fn.get("name") or ""),
                    "arguments": str(fn.get("arguments") or "{}"),
                },
            }
        )
    cleaned: dict[str, Any] = {
        "role": "assistant",
        "content": assistant_msg.get("content") or "",
    }
    if sanitized_calls:
        cleaned["tool_calls"] = sanitized_calls
    return cleaned


async def _synthesize_from_verified_payloads(
    api_key: str,
    model: str,
    period_key: str,
    trigger_type: str,
    tool_payloads: dict[str, Any],
) -> dict[str, Any]:
    """Guaranteed grounded synthesis using all 3 verified server-side tool outputs."""
    direct_prompt = (
        f"Analyze this user's portfolio for period {period_key} (trigger: {trigger_type}). "
        "Below are the exact verified outputs from the three read-only server tools. "
        "Use only these verified figures and return ONLY valid JSON matching the required schema.\n\n"
        f"get_verified_portfolio_metrics:\n{json.dumps(tool_payloads['get_verified_portfolio_metrics'])}\n\n"
        f"get_concentration_analysis:\n{json.dumps(tool_payloads['get_concentration_analysis'])}\n\n"
        f"get_data_freshness_report:\n{json.dumps(tool_payloads['get_data_freshness_report'])}"
    )
    payload: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": SYSTEM_INSTRUCTION},
            {"role": "user", "content": direct_prompt},
        ],
        "temperature": 0.2,
        "max_completion_tokens": 2048,
        "response_format": {"type": "json_object"},
    }
    if "gpt-oss" in model.lower():
        payload["reasoning_effort"] = "low"
    resp = await _call_groq(api_key, payload)
    raw = str((((resp.get("choices") or [{}])[0].get("message") or {}).get("content")) or "")
    return extract_json_object(raw)


async def run_portfolio_agent_analysis(
    owner_id: str,
    accounts: list[dict[str, Any]],
    holdings: list[dict[str, Any]],
    quotes: dict[str, dict[str, Any]],
    trigger_type: str = "on_demand",
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    api_key = os.environ.get("GROQ_API_KEY", "").strip()
    model = os.environ.get("GROQ_MODEL", AGENT_MODEL).strip() or "openai/gpt-oss-20b"
    if not api_key:
        raise RuntimeError(
            "GROQ_API_KEY is not configured on the server. Add it to Vercel Environment Variables (or Settings > Secrets) and redeploy."
        )

    metrics = compute_portfolio_metrics(accounts, holdings, quotes)
    period_key = current_month_key()
    minute_bucket = datetime.now(timezone.utc).strftime("%Y%m%d%H%M")
    idem_key = (
        idempotency_key
        or (f"monthly-{period_key}" if trigger_type == "monthly" else f"ondemand-{period_key}-{minute_bucket}")
    )[:128]

    tool_payloads: dict[str, Any] = {
        "get_verified_portfolio_metrics": {
            "currency": metrics["currency"],
            "lotCount": metrics["lotCount"],
            "accountCount": metrics["accountCount"],
            "positionCount": metrics["positionCount"],
            "totalCostBasis": metrics["totalCostBasis"],
            "pricedCostBasis": metrics["pricedCostBasis"],
            "totalMarketValue": metrics["totalMarketValue"],
            "totalUnrealizedGainLoss": metrics["totalUnrealizedGainLoss"],
            "totalUnrealizedGainLossPct": metrics["totalUnrealizedGainLossPct"],
            "accountSummaries": [
                {
                    "accountName": a["account"]["name"],
                    "accountType": a["account"]["type"],
                    "lotCount": a["lotCount"],
                    "totalCostBasis": a["totalCostBasis"],
                    "marketValue": a["marketValue"],
                    "unrealizedGainLoss": a["unrealizedGainLoss"],
                    "portfolioWeightPct": a["portfolioWeightPct"],
                    "hasMissingQuotes": a["hasMissingQuotes"],
                }
                for a in metrics["accountSummaries"]
            ],
            "combinedPositions": [
                {
                    "ticker": p["ticker"],
                    "companyName": p["companyName"],
                    "totalQuantity": p["totalQuantity"],
                    "accounts": p["accountNames"],
                    "weightedAvgCost": p["weightedAvgCost"],
                    "currentPrice": p["currentPrice"],
                    "marketValue": p["marketValue"],
                    "unrealizedGainLoss": p["unrealizedGainLoss"],
                    "unrealizedGainLossPct": p["unrealizedGainLossPct"],
                    "portfolioWeightPct": p["portfolioWeightPct"],
                    "quoteStatus": p["quoteStatus"],
                }
                for p in metrics["combinedPositions"]
            ],
            "assumptions": metrics["assumptions"],
        },
        "get_concentration_analysis": {
            "alerts": metrics["concentrationAlerts"],
            "weights": [
                {
                    "ticker": p["ticker"],
                    "weightPct": p["portfolioWeightPct"],
                    "flag": p["concentrationFlag"],
                    "accountCount": len(p["accountIds"]),
                }
                for p in metrics["combinedPositions"]
            ],
        },
        "get_data_freshness_report": {
            "computedAt": metrics["computedAt"],
            "hasMissingQuotes": metrics["hasMissingQuotes"],
            "missingTickers": metrics["missingTickers"],
            "hasStaleQuotes": metrics["hasStaleQuotes"],
            "staleTickers": metrics["staleTickers"],
            "quoteDetails": [
                {
                    "ticker": q.get("ticker"),
                    "status": q.get("status"),
                    "asOf": q.get("asOf"),
                    "ageMinutes": q.get("ageMinutes"),
                    "marketState": q.get("marketState"),
                    "source": q.get("source"),
                    "errorMessage": q.get("errorMessage"),
                }
                for q in quotes.values()
            ],
        },
    }

    user_prompt = (
        f"Analyze this user's portfolio for period {period_key} (trigger: {trigger_type}). "
        "Call get_verified_portfolio_metrics, get_concentration_analysis, and get_data_freshness_report "
        "before writing your final structured JSON analysis. "
        "If the portfolio has zero holdings, state clearly that no recommendations can be made yet."
    )

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": SYSTEM_INSTRUCTION},
        {"role": "user", "content": user_prompt},
    ]
    tools_used: list[str] = []
    parsed: dict[str, Any] | None = None

    try:
        turn1_payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "tools": AGENT_TOOLS,
            "tool_choice": "auto",
            "temperature": 0.2,
            "max_completion_tokens": 1024,
        }
        if "gpt-oss" in model.lower():
            turn1_payload["reasoning_effort"] = "low"

        turn1 = await _call_groq(api_key, turn1_payload)
        assistant_msg = (turn1.get("choices") or [{}])[0].get("message") or {}
        tool_calls = assistant_msg.get("tool_calls") or []

        if tool_calls:
            messages.append(_sanitize_assistant_message(assistant_msg))
            for call in tool_calls:
                fn_name = str((call.get("function") or {}).get("name") or "")
                if fn_name and fn_name not in tools_used:
                    tools_used.append(fn_name)
                output_obj = tool_payloads.get(fn_name, {"error": f"Unknown tool: {fn_name}"})
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": str(call.get("id") or fn_name),
                        "content": json.dumps(output_obj),
                    }
                )

            turn2_payload: dict[str, Any] = {
                "model": model,
                "messages": messages,
                "temperature": 0.2,
                "max_completion_tokens": 2048,
                "response_format": {"type": "json_object"},
            }
            if "gpt-oss" in model.lower():
                turn2_payload["reasoning_effort"] = "low"

            turn2 = await _call_groq(api_key, turn2_payload)
            raw_output = str((((turn2.get("choices") or [{}])[0].get("message") or {}).get("content")) or "")
            parsed = extract_json_object(raw_output)
        else:
            raw_output = str(assistant_msg.get("content") or "")
            if raw_output.strip():
                try:
                    candidate = extract_json_object(raw_output)
                    if candidate.get("summary"):
                        parsed = candidate
                except Exception:
                    parsed = None
    except Exception:
        # Fall back cleanly to direct grounded synthesis below if tool-call formatting fails
        parsed = None

    if parsed is None:
        parsed = await _synthesize_from_verified_payloads(
            api_key=api_key,
            model=model,
            period_key=period_key,
            trigger_type=trigger_type,
            tool_payloads=tool_payloads,
        )
        tools_used = list(tool_payloads.keys())

    recs: list[dict[str, str]] = []
    for r in (parsed.get("recommendations") or [])[:6]:
        if not isinstance(r, dict):
            continue
        priority = str(r.get("priority", "medium")).lower()
        if priority not in ("high", "medium", "low"):
            priority = "medium"
        recs.append(
            {
                "title": str(r.get("title") or "Portfolio review note")[:140],
                "priority": priority,
                "action": str(r.get("action") or "")[:400],
                "rationale": str(r.get("rationale") or "")[:500],
                "basis": str(r.get("basis") or "")[:400],
                "limitations": str(r.get("limitations") or "")[:400],
            }
        )

    return {
        "id": make_deterministic_id("an", idem_key),
        "ownerId": owner_id,
        "periodKey": period_key,
        "triggerType": trigger_type,
        "model": model,
        "promptVersion": AGENT_PROMPT_VERSION,
        "idempotencyKey": idem_key,
        "summary": str(parsed.get("summary") or "Portfolio analysis completed using verified holdings and market quotes.")[:4000],
        "performanceNotes": str(parsed.get("performanceNotes") or "")[:3000],
        "concentrationNotes": str(parsed.get("concentrationNotes") or "")[:3000],
        "dataQualityNotes": str(parsed.get("dataQualityNotes") or "")[:2000],
        "recommendations": recs,
        "basisAndLimitations": str(parsed.get("basisAndLimitations") or "Analysis uses deterministic server-side metrics and excludes taxes, dividends, outside assets, and trade execution.")[:2500],
        "metricsSnapshot": {
            "totalMarketValue": metrics["totalMarketValue"],
            "totalCostBasis": metrics["totalCostBasis"],
            "totalUnrealizedGainLoss": metrics["totalUnrealizedGainLoss"],
            "totalUnrealizedGainLossPct": metrics["totalUnrealizedGainLossPct"],
            "positionCount": metrics["positionCount"],
            "lotCount": metrics["lotCount"],
            "hasMissingQuotes": metrics["hasMissingQuotes"],
            "hasStaleQuotes": metrics["hasStaleQuotes"],
        },
        "toolsUsed": tools_used,
        "createdAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
