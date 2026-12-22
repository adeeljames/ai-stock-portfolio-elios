from __future__ import annotations

import asyncio
import os
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx

from backend.portfolio_math import is_valid_ticker_symbol, normalize_ticker

QUOTE_TTL_SECONDS = 300
PROFILE_TTL_SECONDS = 86400
HISTORY_TTL_SECONDS = 900
STALE_THRESHOLD_MINUTES = 20

FINNHUB_BASE_URL = "https://finnhub.io/api/v1"
USER_AGENT = "Mozilla/5.0 (compatible; MeridianPortfolioLedger/1.0; +https://github.com)"

PROVIDER_LIMITS_NOTE = (
    "Live quotes use Finnhub (when FINNHUB_API_KEY is configured), cached 5 minutes server-side "
    "to stay within the 60 requests/minute free tier. Company profiles and 52-week ranges are cached "
    "24 hours. Quotes older than 20 minutes or outside regular hours are flagged stale rather than "
    "replaced with fabricated prices. Yahoo Finance is used only as a fallback if Finnhub is unavailable "
    "or when Finnhub free tier restricts historical candles."
)

_quote_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_meta_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_history_cache: dict[str, tuple[float, list[dict[str, Any]], str]] = {}
_VALID_RANGES = {"1mo": 30, "3mo": 90, "6mo": 180, "1y": 365, "2y": 730}

_COMMON_ETF_NAMES = {
    "VOO": "Vanguard S&P 500 ETF",
    "VTI": "Vanguard Total Stock Market ETF",
    "SPY": "SPDR S&P 500 ETF Trust",
    "QQQ": "Invesco QQQ Trust",
    "IVV": "iShares Core S&P 500 ETF",
    "SCHD": "Schwab U.S. Dividend Equity ETF",
}


def get_finnhub_key() -> str:
    return os.environ.get("FINNHUB_API_KEY", "").strip()


def _round2(value: Any) -> float | None:
    try:
        if value is None:
            return None
        num = float(value)
        if num != num:
            return None
        return round(num, 2)
    except (TypeError, ValueError):
        return None


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


async def _fetch_finnhub_meta(client: httpx.AsyncClient, ticker: str, api_key: str) -> dict[str, Any]:
    now = time.time()
    cached = _meta_cache.get(ticker)
    if cached and cached[0] > now:
        return cached[1]

    meta: dict[str, Any] = {
        "companyName": _COMMON_ETF_NAMES.get(ticker, ticker),
        "currency": "USD",
        "exchange": "",
        "fiftyTwoWeekHigh": None,
        "fiftyTwoWeekLow": None,
    }

    profile_task = client.get(
        f"{FINNHUB_BASE_URL}/stock/profile2",
        params={"symbol": ticker, "token": api_key},
    )
    metric_task = client.get(
        f"{FINNHUB_BASE_URL}/stock/metric",
        params={"symbol": ticker, "metric": "all", "token": api_key},
    )
    results = await asyncio.gather(profile_task, metric_task, return_exceptions=True)

    profile_resp = results[0]
    if isinstance(profile_resp, httpx.Response) and profile_resp.status_code == 200:
        prof = profile_resp.json()
        if isinstance(prof, dict) and prof.get("name"):
            meta["companyName"] = str(prof["name"])
            meta["currency"] = str(prof.get("currency") or "USD")
            meta["exchange"] = str(prof.get("exchange") or "")

    metric_resp = results[1]
    if isinstance(metric_resp, httpx.Response) and metric_resp.status_code == 200:
        metric_obj = metric_resp.json().get("metric") or {}
        if isinstance(metric_obj, dict):
            meta["fiftyTwoWeekHigh"] = _round2(metric_obj.get("52WeekHigh"))
            meta["fiftyTwoWeekLow"] = _round2(metric_obj.get("52WeekLow"))

    _meta_cache[ticker] = (now + PROFILE_TTL_SECONDS, meta)
    return meta


async def _fetch_finnhub_quote(ticker: str, api_key: str, fetched_at: str) -> dict[str, Any]:
    now = time.time()
    async with httpx.AsyncClient(timeout=8.0) as client:
        quote_resp = await client.get(
            f"{FINNHUB_BASE_URL}/quote",
            params={"symbol": ticker, "token": api_key},
        )
        if quote_resp.status_code == 429:
            raise RuntimeError("Finnhub rate limit reached (HTTP 429)")
        if quote_resp.status_code >= 400:
            raise RuntimeError(f"Finnhub returned HTTP {quote_resp.status_code}")

        q = quote_resp.json()
        price = _round2(q.get("c"))
        if price is None or price <= 0:
            raise RuntimeError(f"Finnhub returned no active price for {ticker}")

        meta = await _fetch_finnhub_meta(client, ticker, api_key)

    previous_close = _round2(q.get("pc"))
    change = _round2(q.get("d")) if q.get("d") is not None else (
        _round2(price - previous_close) if previous_close is not None else None
    )
    change_pct = _round2(q.get("dp")) if q.get("dp") is not None else (
        _round2((change / previous_close) * 100.0)
        if previous_close is not None and previous_close > 0 and change is not None
        else None
    )
    ts = q.get("t")
    market_ts = float(ts) if isinstance(ts, (int, float)) and ts > 0 else now
    age_minutes = max(0, round((now - market_ts) / 60.0))
    status = "stale" if age_minutes > STALE_THRESHOLD_MINUTES else "fresh"
    as_of = datetime.fromtimestamp(market_ts, tz=timezone.utc).isoformat().replace("+00:00", "Z")

    return {
        "ticker": ticker,
        "companyName": meta["companyName"],
        "price": price,
        "previousClose": previous_close,
        "change": change,
        "changePercent": change_pct,
        "currency": meta["currency"],
        "exchange": meta["exchange"] or "US Market",
        "marketState": "REGULAR" if status == "fresh" else "CLOSED",
        "fiftyTwoWeekHigh": meta["fiftyTwoWeekHigh"],
        "fiftyTwoWeekLow": meta["fiftyTwoWeekLow"],
        "dayHigh": _round2(q.get("h")),
        "dayLow": _round2(q.get("l")),
        "volume": None,
        "source": "Finnhub",
        "status": status,
        "asOf": as_of,
        "fetchedAt": fetched_at,
        "ageMinutes": age_minutes,
    }


async def _fetch_yahoo_chart(symbol: str, range_key: str = "5d", interval: str = "1d") -> dict[str, Any]:
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(symbol, safe='')}"
        f"?range={quote(range_key)}&interval={quote(interval)}"
    )
    async with httpx.AsyncClient(timeout=8.0) as client:
        resp = await client.get(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    if resp.status_code >= 400:
        raise RuntimeError(f"Yahoo Finance returned HTTP {resp.status_code}")
    data = resp.json()
    results = (data.get("chart") or {}).get("result") or []
    if not results or not results[0].get("meta"):
        raise RuntimeError(f"No market data returned for {symbol}")
    return results[0]


async def _fetch_yahoo_quote(ticker: str, fetched_at: str) -> dict[str, Any]:
    now = time.time()
    result = await _fetch_yahoo_chart(ticker, "5d", "1d")
    meta = result["meta"]
    price = _round2(meta.get("regularMarketPrice"))
    previous_close = _round2(meta.get("chartPreviousClose") or meta.get("previousClose"))
    if price is None:
        raise RuntimeError(f"Quote price missing for {ticker}")

    change = _round2(price - previous_close) if previous_close is not None else None
    change_pct = (
        _round2((change / previous_close) * 100.0)
        if previous_close is not None and previous_close > 0 and change is not None
        else None
    )
    market_time = meta.get("regularMarketTime")
    market_ms = float(market_time) if market_time else now
    age_minutes = max(0, round((now - market_ms) / 60.0))
    market_state = str(meta.get("marketState") or "REGULAR").upper()
    status = "stale" if (age_minutes > STALE_THRESHOLD_MINUTES or market_state != "REGULAR") else "fresh"

    as_of = datetime.fromtimestamp(market_ms, tz=timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "ticker": ticker,
        "companyName": str(meta.get("longName") or meta.get("shortName") or ticker),
        "price": price,
        "previousClose": previous_close,
        "change": change,
        "changePercent": change_pct,
        "currency": str(meta.get("currency") or "USD"),
        "exchange": str(meta.get("fullExchangeName") or meta.get("exchangeName") or ""),
        "marketState": market_state,
        "fiftyTwoWeekHigh": _round2(meta.get("fiftyTwoWeekHigh")),
        "fiftyTwoWeekLow": _round2(meta.get("fiftyTwoWeekLow")),
        "dayHigh": _round2(meta.get("regularMarketDayHigh")),
        "dayLow": _round2(meta.get("regularMarketDayLow")),
        "volume": int(meta["regularMarketVolume"]) if isinstance(meta.get("regularMarketVolume"), (int, float)) else None,
        "source": "Yahoo Finance",
        "status": status,
        "asOf": as_of,
        "fetchedAt": fetched_at,
        "ageMinutes": age_minutes,
    }


async def fetch_quote(raw_ticker: str, force_refresh: bool = False) -> dict[str, Any]:
    ticker = normalize_ticker(raw_ticker)
    now = time.time()
    fetched_at = _iso_now()

    if not is_valid_ticker_symbol(ticker):
        return {
            "ticker": ticker,
            "companyName": ticker,
            "price": None,
            "previousClose": None,
            "change": None,
            "changePercent": None,
            "currency": "USD",
            "exchange": "",
            "marketState": "UNKNOWN",
            "fiftyTwoWeekHigh": None,
            "fiftyTwoWeekLow": None,
            "dayHigh": None,
            "dayLow": None,
            "volume": None,
            "source": "Validation",
            "status": "unavailable",
            "asOf": fetched_at,
            "fetchedAt": fetched_at,
            "ageMinutes": None,
            "errorMessage": "Invalid ticker symbol format.",
        }

    cached = _quote_cache.get(ticker)
    if not force_refresh and cached and cached[0] > now:
        return cached[1]

    api_key = get_finnhub_key()
    errors: list[str] = []

    if api_key:
        try:
            quote_obj = await _fetch_finnhub_quote(ticker, api_key, fetched_at)
            _quote_cache[ticker] = (now + QUOTE_TTL_SECONDS, quote_obj)
            return quote_obj
        except Exception as exc:
            errors.append(str(exc))
    else:
        errors.append("FINNHUB_API_KEY not set")

    try:
        quote_obj = await _fetch_yahoo_quote(ticker, fetched_at)
        _quote_cache[ticker] = (now + QUOTE_TTL_SECONDS, quote_obj)
        return quote_obj
    except Exception as exc:
        errors.append(str(exc))

    if cached and cached[1].get("price") is not None:
        return {
            **cached[1],
            "status": "stale",
            "fetchedAt": fetched_at,
            "errorMessage": "Live refresh failed; displaying last cached quote. Check provider limits.",
        }

    return {
        "ticker": ticker,
        "companyName": ticker,
        "price": None,
        "previousClose": None,
        "change": None,
        "changePercent": None,
        "currency": "USD",
        "exchange": "",
        "marketState": "UNAVAILABLE",
        "fiftyTwoWeekHigh": None,
        "fiftyTwoWeekLow": None,
        "dayHigh": None,
        "dayLow": None,
        "volume": None,
        "source": "Finnhub" if api_key else "Yahoo Finance",
        "status": "unavailable",
        "asOf": fetched_at,
        "fetchedAt": fetched_at,
        "ageMinutes": None,
        "errorMessage": f"Quote unavailable ({'; '.join(errors)}).",
    }


async def fetch_quotes_batch(tickers: list[str], force_refresh: bool = False) -> dict[str, dict[str, Any]]:
    unique = list(dict.fromkeys(normalize_ticker(t) for t in tickers if t.strip()))[:25]
    if not unique:
        return {}
    results = await asyncio.gather(*(fetch_quote(t, force_refresh) for t in unique))
    return {q["ticker"]: q for q in results}


async def _fetch_finnhub_history(ticker: str, days: int, api_key: str) -> list[dict[str, Any]]:
    to_ts = int(time.time())
    from_ts = to_ts - (days * 86400)
    resolution = "W" if days > 365 else "D"
    async with httpx.AsyncClient(timeout=8.0) as client:
        resp = await client.get(
            f"{FINNHUB_BASE_URL}/stock/candle",
            params={
                "symbol": ticker,
                "resolution": resolution,
                "from": from_ts,
                "to": to_ts,
                "token": api_key,
            },
        )
    if resp.status_code >= 400:
        raise RuntimeError(f"Finnhub candles returned HTTP {resp.status_code}")
    data = resp.json()
    if data.get("s") != "ok":
        raise RuntimeError("Finnhub candles unavailable on current plan")
    timestamps = data.get("t") or []
    closes = data.get("c") or []
    highs = data.get("h") or []
    lows = data.get("l") or []
    volumes = data.get("v") or []
    points: list[dict[str, Any]] = []
    for idx, ts in enumerate(timestamps):
        close_val = _round2(closes[idx] if idx < len(closes) else None)
        if close_val is None:
            continue
        date_str = datetime.fromtimestamp(float(ts), tz=timezone.utc).strftime("%Y-%m-%d")
        pt: dict[str, Any] = {"date": date_str, "close": close_val}
        high_val = _round2(highs[idx] if idx < len(highs) else None)
        low_val = _round2(lows[idx] if idx < len(lows) else None)
        vol_val = volumes[idx] if idx < len(volumes) else None
        if high_val is not None:
            pt["high"] = high_val
        if low_val is not None:
            pt["low"] = low_val
        if isinstance(vol_val, (int, float)):
            pt["volume"] = int(vol_val)
        points.append(pt)
    return points


async def fetch_history(raw_ticker: str, raw_range: str = "6mo") -> dict[str, Any]:
    ticker = normalize_ticker(raw_ticker)
    range_key = raw_range if raw_range in _VALID_RANGES else "6mo"
    days = _VALID_RANGES[range_key]
    cache_key = f"{ticker}:{range_key}"
    now = time.time()

    if not is_valid_ticker_symbol(ticker):
        return {
            "ticker": ticker,
            "range": range_key,
            "source": "Finnhub",
            "points": [],
            "error": "Invalid ticker symbol.",
        }

    cached = _history_cache.get(cache_key)
    if cached and cached[0] > now:
        return {"ticker": ticker, "range": range_key, "source": f"{cached[2]} (cached)", "points": cached[1]}

    api_key = get_finnhub_key()
    if api_key:
        try:
            points = await _fetch_finnhub_history(ticker, days, api_key)
            if points:
                _history_cache[cache_key] = (now + HISTORY_TTL_SECONDS, points, "Finnhub")
                return {"ticker": ticker, "range": range_key, "source": "Finnhub", "points": points}
        except Exception:
            pass

    try:
        interval = "1wk" if range_key == "2y" else "1d"
        result = await _fetch_yahoo_chart(ticker, range_key, interval)
        timestamps = result.get("timestamp") or []
        quote_series = ((result.get("indicators") or {}).get("quote") or [{}])[0]
        closes = quote_series.get("close") or []
        highs = quote_series.get("high") or []
        lows = quote_series.get("low") or []
        volumes = quote_series.get("volume") or []

        points: list[dict[str, Any]] = []
        for idx, ts in enumerate(timestamps):
            close_val = _round2(closes[idx] if idx < len(closes) else None)
            if close_val is None:
                continue
            date_str = datetime.fromtimestamp(float(ts), tz=timezone.utc).strftime("%Y-%m-%d")
            pt: dict[str, Any] = {"date": date_str, "close": close_val}
            high_val = _round2(highs[idx] if idx < len(highs) else None)
            low_val = _round2(lows[idx] if idx < len(lows) else None)
            vol_val = volumes[idx] if idx < len(volumes) else None
            if high_val is not None:
                pt["high"] = high_val
            if low_val is not None:
                pt["low"] = low_val
            if isinstance(vol_val, (int, float)):
                pt["volume"] = int(vol_val)
            points.append(pt)

        _history_cache[cache_key] = (now + HISTORY_TTL_SECONDS, points, "Yahoo Finance")
        return {"ticker": ticker, "range": range_key, "source": "Yahoo Finance", "points": points}
    except Exception as exc:
        return {
            "ticker": ticker,
            "range": range_key,
            "source": "Finnhub" if api_key else "Yahoo Finance",
            "points": [],
            "error": f"Price history unavailable ({exc}). Finnhub free tier restricts historical candles.",
        }


async def search_tickers(raw_query: str) -> list[dict[str, str]]:
    cleaned = raw_query.strip()
    if len(cleaned) < 1 or len(cleaned) > 30:
        return []

    api_key = get_finnhub_key()
    if api_key:
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                resp = await client.get(
                    f"{FINNHUB_BASE_URL}/search",
                    params={"q": cleaned, "token": api_key},
                )
            if resp.status_code == 200:
                items = resp.json().get("result") or []
                out: list[dict[str, str]] = []
                # Prefer primary US symbols without dots first
                sorted_items = sorted(
                    items,
                    key=lambda x: (1 if "." in str(x.get("symbol") or "") else 0),
                )
                for item in sorted_items:
                    symbol = str(item.get("symbol") or "")
                    if symbol and is_valid_ticker_symbol(symbol):
                        out.append(
                            {
                                "ticker": normalize_ticker(symbol),
                                "companyName": str(item.get("description") or symbol),
                                "exchange": "US Market" if "." not in symbol else "International",
                                "sector": str(item.get("type") or "Equity"),
                            }
                        )
                    if len(out) >= 6:
                        break
                if out:
                    return out
        except Exception:
            pass

    url = f"https://query1.finance.yahoo.com/v1/finance/search?q={quote(cleaned)}&quotesCount=6&newsCount=0"
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            resp = await client.get(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        if resp.status_code >= 400:
            return []
        quotes = resp.json().get("quotes") or []
        out = []
        for q in quotes:
            symbol = str(q.get("symbol") or "")
            if symbol and is_valid_ticker_symbol(symbol):
                out.append(
                    {
                        "ticker": normalize_ticker(symbol),
                        "companyName": str(q.get("longname") or q.get("shortname") or symbol),
                        "exchange": str(q.get("exchDisp") or q.get("exchange") or ""),
                        "sector": str(q.get("sector") or q.get("quoteType") or "Equity"),
                    }
                )
            if len(out) >= 6:
                break
        return out
    except Exception:
        return []
