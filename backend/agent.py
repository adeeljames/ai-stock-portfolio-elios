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
1. Call the provided read-only tools first to retrieve verified deterministic numbers. Never invent prices, returns, weights, or ticker data.
2. Write in clear, calm, plain language for a non-technical individual investor. Do not use em dashes, hype, or canned phrases.
3. Explain performance, multi-account combined positions, and single-stock concentration clearly.
4. Always flag missing, stale, or after-hours quotes explicitly and explain which lots were excluded from market value.
5. Every recommendation must include a concrete basis (tied to the verified data) and clear limitations (e.g., excludes taxes, dividends, outside assets, and personal risk tolerance).
6. State clearly that trade execution and licensed financial advice are outside this application.
7. When returning the final answer, output ONLY valid JSON matching this exact schema:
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


async def _call_groq(api_key: str, payload: dict[str, Any]) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=28.0) as client:
        resp = await client.post(
            GROQ_API_URL,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
        )
    if resp.status_code >= 400:
        raise RuntimeError(f"Groq API error ({resp.status_code}): {resp.text[:300]}")
    return resp.json()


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
            "GROQ_API_KEY is not configured on the server. Add it to Vercel Environment Variables (or Settings > Secrets) to run the analysis agent."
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

    turn1 = await _call_groq(
        api_key,
        {
            "model": model,
            "messages": messages,
            "tools": AGENT_TOOLS,
            "tool_choice": "auto",
            "temperature": 0.2,
        },
    )

    assistant_msg = (turn1.get("choices") or [{}])[0].get("message") or {}
    tool_calls = assistant_msg.get("tool_calls") or []
    raw_output = str(assistant_msg.get("content") or "")

    if tool_calls:
        messages.append(assistant_msg)
        for call in tool_calls:
            fn_name = str((call.get("function") or {}).get("name") or "")
            if fn_name and fn_name not in tools_used:
                tools_used.append(fn_name)
            output_obj = tool_payloads.get(fn_name, {"error": f"Unknown tool: {fn_name}"})
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": call.get("id", fn_name),
                    "content": json.dumps(output_obj),
                }
            )

        turn2 = await _call_groq(
            api_key,
            {
                "model": model,
                "messages": messages,
                "temperature": 0.2,
                "response_format": {"type": "json_object"},
            },
        )
        raw_output = str((((turn2.get("choices") or [{}])[0].get("message") or {}).get("content")) or "")

    try:
        parsed = extract_json_object(raw_output)
    except Exception as exc:
        raise RuntimeError(f"Groq model returned non-JSON output. Please retry ({exc}).")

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
        "summary": str(parsed.get("summary") or "")[:4000],
        "performanceNotes": str(parsed.get("performanceNotes") or "")[:3000],
        "concentrationNotes": str(parsed.get("concentrationNotes") or "")[:3000],
        "dataQualityNotes": str(parsed.get("dataQualityNotes") or "")[:2000],
        "recommendations": recs,
        "basisAndLimitations": str(parsed.get("basisAndLimitations") or "")[:2500],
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
