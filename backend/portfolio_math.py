from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from typing import Any

TICKER_PATTERN = re.compile(r"^[A-Z0-9.-]{1,10}$")

ACCOUNT_TYPE_LABELS: dict[str, str] = {
    "taxable": "Taxable Brokerage",
    "roth_ira": "Roth IRA",
    "traditional_ira": "Traditional IRA",
    "401k": "401(k)",
    "hsa": "HSA",
    "other": "Other Account",
}

CALCULATION_ASSUMPTIONS: list[str] = [
    "Reporting currency is USD across all accounts and valuations.",
    "Lot cost basis equals (quantity * purchase price) + recorded purchase fees.",
    "Combined position average cost is total lot cost basis divided by total shares across accounts.",
    "Unrealized gain/loss reflects price return only; dividends, taxes, and realized sales are excluded.",
    "Concentration flags trigger at 25% (elevated) and 40% (high) of priced portfolio market value.",
    "Lots with unavailable market quotes are excluded from market-value totals and flagged explicitly.",
]


def _round2(value: float) -> float:
    return math.floor(value * 100.0 + 0.5 + 1e-12) / 100.0 if value >= 0 else -(_round2(-value))


def _round4(value: float) -> float:
    return round(value, 4)


def normalize_ticker(raw: str) -> str:
    return raw.strip().upper()


def is_valid_ticker_symbol(raw: str) -> bool:
    return bool(TICKER_PATTERN.match(normalize_ticker(raw)))


def make_deterministic_id(prefix: str, raw_key: str) -> str:
    cleaned = re.sub(r"[^a-z0-9_-]", "-", raw_key.lower())
    cleaned = re.sub(r"-+", "-", cleaned).strip("-")[:80]
    return f"{prefix}-{cleaned or 'item'}"[:128]


def current_month_key(now: datetime | None = None) -> str:
    dt = now or datetime.now(timezone.utc)
    return dt.strftime("%Y-%m")


def compute_portfolio_metrics(
    accounts: list[dict[str, Any]],
    holdings: list[dict[str, Any]],
    quotes: dict[str, dict[str, Any]],
    computed_at: str | None = None,
) -> dict[str, Any]:
    ts = computed_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    account_map = {str(a.get("id", "")): a for a in accounts}

    total_cost_basis = 0.0
    priced_cost_basis = 0.0
    total_market_value = 0.0
    total_day_change = 0.0

    missing_tickers: set[str] = set()
    stale_tickers: set[str] = set()
    preliminary_lots: list[dict[str, Any]] = []

    for h in holdings:
        ticker = normalize_ticker(str(h.get("ticker", "")))
        quote = quotes.get(ticker)
        account = account_map.get(str(h.get("accountId", "")))
        qty = float(h.get("quantity", 0))
        purchase_price = float(h.get("purchasePrice", 0))
        fees = float(h.get("fees", 0) or 0)
        cost_basis = _round2(qty * purchase_price + fees)
        total_cost_basis += cost_basis

        quote_status = str(quote.get("status", "unavailable")) if quote else "unavailable"
        raw_price = quote.get("price") if quote else None
        has_price = raw_price is not None and quote_status != "unavailable"
        current_price = float(raw_price) if has_price else None
        quote_as_of = str(quote.get("asOf")) if quote and quote.get("asOf") else None

        if not has_price:
            missing_tickers.add(ticker)
        elif quote_status == "stale":
            stale_tickers.add(ticker)

        market_value = _round2(qty * current_price) if current_price is not None else None
        gain_loss = _round2(market_value - cost_basis) if market_value is not None else None
        gain_loss_pct = (
            _round2((gain_loss / cost_basis) * 100.0)
            if gain_loss is not None and cost_basis > 0
            else None
        )
        raw_change = quote.get("change") if quote else None
        day_change = _round2(qty * float(raw_change)) if has_price and raw_change is not None else None

        if market_value is not None:
            priced_cost_basis += cost_basis
            total_market_value += market_value
        if day_change is not None:
            total_day_change += day_change

        preliminary_lots.append(
            {
                "holding": {**h, "ticker": ticker},
                "accountName": str(account.get("name")) if account else ACCOUNT_TYPE_LABELS["other"],
                "accountType": str(account.get("type", "other")) if account else "other",
                "currentPrice": current_price,
                "quoteStatus": quote_status,
                "quoteAsOf": quote_as_of,
                "costBasis": cost_basis,
                "marketValue": market_value,
                "unrealizedGainLoss": gain_loss,
                "unrealizedGainLossPct": gain_loss_pct,
                "portfolioWeightPct": None,
                "dayChange": day_change,
            }
        )

    total_cost_basis = _round2(total_cost_basis)
    priced_cost_basis = _round2(priced_cost_basis)
    total_market_value = _round2(total_market_value)
    total_day_change = _round2(total_day_change)

    lots: list[dict[str, Any]] = []
    for lot in preliminary_lots:
        mv = lot["marketValue"]
        weight = _round2((mv / total_market_value) * 100.0) if mv is not None and total_market_value > 0 else None
        lots.append({**lot, "portfolioWeightPct": weight})

    by_ticker: dict[str, list[dict[str, Any]]] = {}
    for lot in lots:
        t = lot["holding"]["ticker"]
        by_ticker.setdefault(t, []).append(lot)

    combined_positions: list[dict[str, Any]] = []
    for ticker, group in by_ticker.items():
        quote = quotes.get(ticker)
        total_qty = _round4(sum(float(g["holding"]["quantity"]) for g in group))
        total_fees = _round2(sum(float(g["holding"].get("fees", 0) or 0) for g in group))
        group_cost = _round2(sum(float(g["costBasis"]) for g in group))
        avg_cost = _round2(group_cost / total_qty) if total_qty > 0 else 0.0

        account_ids = list(dict.fromkeys(str(g["holding"]["accountId"]) for g in group))
        account_names = list(dict.fromkeys(str(g["accountName"]) for g in group))

        quote_status = str(quote.get("status", "unavailable")) if quote else "unavailable"
        raw_price = quote.get("price") if quote else None
        has_price = raw_price is not None and quote_status != "unavailable"
        current_price = float(raw_price) if has_price else None

        market_value = _round2(total_qty * current_price) if current_price is not None else None
        gain_loss = _round2(market_value - group_cost) if market_value is not None else None
        gain_loss_pct = (
            _round2((gain_loss / group_cost) * 100.0)
            if gain_loss is not None and group_cost > 0
            else None
        )
        weight_pct = (
            _round2((market_value / total_market_value) * 100.0)
            if market_value is not None and total_market_value > 0
            else None
        )
        raw_change = quote.get("change") if quote else None
        day_change = _round2(total_qty * float(raw_change)) if has_price and raw_change is not None else None

        concentration_flag = "unknown"
        if weight_pct is not None:
            if weight_pct >= 40.0:
                concentration_flag = "high"
            elif weight_pct >= 25.0:
                concentration_flag = "elevated"
            else:
                concentration_flag = "normal"

        company_name = (
            str(quote.get("companyName"))
            if quote and quote.get("companyName")
            else str(group[0]["holding"].get("companyName") or ticker)
        )

        combined_positions.append(
            {
                "ticker": ticker,
                "companyName": company_name,
                "lotCount": len(group),
                "accountIds": account_ids,
                "accountNames": account_names,
                "totalQuantity": total_qty,
                "totalFees": total_fees,
                "totalCostBasis": group_cost,
                "weightedAvgCost": avg_cost,
                "currentPrice": current_price,
                "quoteStatus": quote_status,
                "quoteAsOf": str(quote.get("asOf")) if quote and quote.get("asOf") else None,
                "marketValue": market_value,
                "unrealizedGainLoss": gain_loss,
                "unrealizedGainLossPct": gain_loss_pct,
                "portfolioWeightPct": weight_pct,
                "dayChange": day_change,
                "concentrationFlag": concentration_flag,
            }
        )

    combined_positions.sort(key=lambda p: p["marketValue"] if p["marketValue"] is not None else -1.0, reverse=True)

    account_summaries: list[dict[str, Any]] = []
    for account in accounts:
        acc_id = str(account.get("id", ""))
        acc_lots = [l for l in lots if str(l["holding"]["accountId"]) == acc_id]
        acc_cost = _round2(sum(float(l["costBasis"]) for l in acc_lots))
        acc_priced_cost = _round2(sum(float(l["costBasis"]) for l in acc_lots if l["marketValue"] is not None))
        acc_mv = _round2(sum(float(l["marketValue"] or 0.0) for l in acc_lots))
        acc_gl = _round2(acc_mv - acc_priced_cost)
        acc_gl_pct = _round2((acc_gl / acc_priced_cost) * 100.0) if acc_priced_cost > 0 else 0.0
        acc_weight = _round2((acc_mv / total_market_value) * 100.0) if total_market_value > 0 else 0.0
        account_summaries.append(
            {
                "account": account,
                "lotCount": len(acc_lots),
                "totalCostBasis": acc_cost,
                "marketValue": acc_mv,
                "unrealizedGainLoss": acc_gl,
                "unrealizedGainLossPct": acc_gl_pct,
                "portfolioWeightPct": acc_weight,
                "hasMissingQuotes": any(l["marketValue"] is None for l in acc_lots),
            }
        )

    total_gain_loss = _round2(total_market_value - priced_cost_basis)
    total_gain_loss_pct = _round2((total_gain_loss / priced_cost_basis) * 100.0) if priced_cost_basis > 0 else 0.0

    concentration_alerts = [
        {
            "ticker": pos["ticker"],
            "weightPct": pos["portfolioWeightPct"] or 0.0,
            "level": "high" if pos["concentrationFlag"] == "high" else "elevated",
            "message": (
                f"{pos['ticker']} represents {pos['portfolioWeightPct']:.1f}% of priced portfolio value (above the 40% high-concentration threshold)."
                if pos["concentrationFlag"] == "high"
                else f"{pos['ticker']} represents {pos['portfolioWeightPct']:.1f}% of priced portfolio value (above the 25% elevated-concentration threshold)."
            ),
        }
        for pos in combined_positions
        if pos["concentrationFlag"] in ("high", "elevated")
    ]

    return {
        "currency": "USD",
        "computedAt": ts,
        "lotCount": len(holdings),
        "accountCount": len(accounts),
        "positionCount": len(combined_positions),
        "totalCostBasis": total_cost_basis,
        "pricedCostBasis": priced_cost_basis,
        "totalMarketValue": total_market_value,
        "totalUnrealizedGainLoss": total_gain_loss,
        "totalUnrealizedGainLossPct": total_gain_loss_pct,
        "totalDayChange": total_day_change,
        "hasMissingQuotes": len(missing_tickers) > 0,
        "hasStaleQuotes": len(stale_tickers) > 0,
        "missingTickers": sorted(missing_tickers),
        "staleTickers": sorted(stale_tickers),
        "concentrationAlerts": concentration_alerts,
        "lots": lots,
        "combinedPositions": combined_positions,
        "accountSummaries": account_summaries,
        "assumptions": CALCULATION_ASSUMPTIONS,
    }


def extract_json_object(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text).strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        parsed = json.loads(text[start : end + 1])
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("No valid JSON object found in model output.")
