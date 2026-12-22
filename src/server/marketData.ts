import { normalizeTicker, isValidTickerSymbol } from '../lib/portfolioMath.ts';
import type { MarketQuote, PriceHistoryPoint } from '../types/portfolio.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const QUOTE_TTL_MS = 5 * 60 * 1000; // 5 minutes cache to respect provider rate limits
const HISTORY_TTL_MS = 15 * 60 * 1000; // 15 minutes cache for OHLC history
const STALE_THRESHOLD_MINUTES = 20;

const quoteCache = new Map<string, CacheEntry<MarketQuote>>();
const historyCache = new Map<string, CacheEntry<PriceHistoryPoint[]>>();

export const PROVIDER_LIMITS_NOTE =
  'Live quotes come from Yahoo Finance public chart API, cached for 5 minutes server-side (15 minutes for history). No API key is needed, but rapid burst requests may be rate-limited (HTTP 429). Quotes older than 20 minutes or fetched outside regular exchange hours are flagged as stale rather than replaced with fabricated numbers.';

const USER_AGENT =
  'Mozilla/5.0 (compatible; MeridianPortfolioLedger/1.0; +https://github.com)';

function round2(n: number | null | undefined): number | null {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

async function fetchYahooChart(
  symbol: string,
  range: string = '5d',
  interval: string = '1d'
): Promise<any> {
  const safeSymbol = encodeURIComponent(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${safeSymbol}?range=${encodeURIComponent(
    range
  )}&interval=${encodeURIComponent(interval)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Market provider returned HTTP ${resp.status}`);
    }
    const json = await resp.json();
    const result = json?.chart?.result?.[0];
    if (!result || !result.meta) {
      throw new Error(`No market data returned for ${symbol}`);
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchQuote(rawTicker: string, forceRefresh = false): Promise<MarketQuote> {
  const ticker = normalizeTicker(rawTicker);
  const now = Date.now();
  const fetchedAt = new Date(now).toISOString();

  if (!isValidTickerSymbol(ticker)) {
    return {
      ticker,
      companyName: ticker,
      price: null,
      previousClose: null,
      change: null,
      changePercent: null,
      currency: 'USD',
      exchange: '',
      marketState: 'UNKNOWN',
      fiftyTwoWeekHigh: null,
      fiftyTwoWeekLow: null,
      dayHigh: null,
      dayLow: null,
      volume: null,
      source: 'Validation',
      status: 'unavailable',
      asOf: fetchedAt,
      fetchedAt,
      ageMinutes: null,
      errorMessage: 'Invalid ticker symbol format.',
    };
  }

  const cached = quoteCache.get(ticker);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.value;
  }

  try {
    const result = await fetchYahooChart(ticker, '5d', '1d');
    const meta = result.meta;
    const price = round2(meta.regularMarketPrice);
    const previousClose = round2(meta.chartPreviousClose ?? meta.previousClose);

    if (price === null) {
      throw new Error(`Quote price missing for ${ticker}`);
    }

    const change =
      previousClose !== null ? round2(price - previousClose) : null;
    const changePercent =
      previousClose !== null && previousClose > 0 && change !== null
        ? round2((change / previousClose) * 100)
        : null;

    const marketTimeMs = meta.regularMarketTime
      ? Number(meta.regularMarketTime) * 1000
      : now;
    const ageMinutes = Math.max(0, Math.round((now - marketTimeMs) / 60000));
    const marketState = String(meta.marketState || 'REGULAR').toUpperCase();
    const status: MarketQuote['status'] =
      ageMinutes > STALE_THRESHOLD_MINUTES || marketState !== 'REGULAR'
        ? 'stale'
        : 'fresh';

    const quote: MarketQuote = {
      ticker,
      companyName: String(meta.longName || meta.shortName || ticker),
      price,
      previousClose,
      change,
      changePercent,
      currency: String(meta.currency || 'USD'),
      exchange: String(meta.fullExchangeName || meta.exchangeName || ''),
      marketState,
      fiftyTwoWeekHigh: round2(meta.fiftyTwoWeekHigh),
      fiftyTwoWeekLow: round2(meta.fiftyTwoWeekLow),
      dayHigh: round2(meta.regularMarketDayHigh),
      dayLow: round2(meta.regularMarketDayLow),
      volume:
        typeof meta.regularMarketVolume === 'number'
          ? meta.regularMarketVolume
          : null,
      source: 'Yahoo Finance',
      status,
      asOf: new Date(marketTimeMs).toISOString(),
      fetchedAt,
      ageMinutes,
    };

    quoteCache.set(ticker, { value: quote, expiresAt: now + QUOTE_TTL_MS });
    return quote;
  } catch (err) {
    // If we have an expired cached quote, return it explicitly marked stale rather than disappearing
    if (cached && cached.value.price !== null) {
      const staleQuote: MarketQuote = {
        ...cached.value,
        status: 'stale',
        fetchedAt,
        errorMessage:
          'Live refresh failed; displaying last cached quote. Check provider limits.',
      };
      return staleQuote;
    }

    return {
      ticker,
      companyName: ticker,
      price: null,
      previousClose: null,
      change: null,
      changePercent: null,
      currency: 'USD',
      exchange: '',
      marketState: 'UNAVAILABLE',
      fiftyTwoWeekHigh: null,
      fiftyTwoWeekLow: null,
      dayHigh: null,
      dayLow: null,
      volume: null,
      source: 'Yahoo Finance',
      status: 'unavailable',
      asOf: fetchedAt,
      fetchedAt,
      ageMinutes: null,
      errorMessage:
        err instanceof Error
          ? `Quote unavailable (${err.message}).`
          : 'Quote provider temporarily unavailable.',
    };
  }
}

export async function fetchQuotesBatch(
  tickers: string[],
  forceRefresh = false
): Promise<Record<string, MarketQuote>> {
  const unique = Array.from(
    new Set(tickers.map((t) => normalizeTicker(t)).filter(Boolean))
  ).slice(0, 25);

  const results = await Promise.all(
    unique.map((ticker) => fetchQuote(ticker, forceRefresh))
  );
  const map: Record<string, MarketQuote> = {};
  for (const quote of results) {
    map[quote.ticker] = quote;
  }
  return map;
}

const VALID_RANGES = new Set(['1mo', '3mo', '6mo', '1y', '2y']);

export async function fetchHistory(
  rawTicker: string,
  rawRange: string = '6mo'
): Promise<{ ticker: string; range: string; source: string; points: PriceHistoryPoint[]; error?: string }> {
  const ticker = normalizeTicker(rawTicker);
  const range = VALID_RANGES.has(rawRange) ? rawRange : '6mo';
  const cacheKey = `${ticker}:${range}`;
  const now = Date.now();

  if (!isValidTickerSymbol(ticker)) {
    return {
      ticker,
      range,
      source: 'Yahoo Finance',
      points: [],
      error: 'Invalid ticker symbol.',
    };
  }

  const cached = historyCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { ticker, range, source: 'Yahoo Finance (cached)', points: cached.value };
  }

  try {
    const interval = range === '2y' ? '1wk' : '1d';
    const result = await fetchYahooChart(ticker, range, interval);
    const timestamps: number[] = Array.isArray(result.timestamp)
      ? result.timestamp
      : [];
    const quoteSeries = result.indicators?.quote?.[0] || {};
    const closes: Array<number | null> = Array.isArray(quoteSeries.close)
      ? quoteSeries.close
      : [];
    const highs: Array<number | null> = Array.isArray(quoteSeries.high)
      ? quoteSeries.high
      : [];
    const lows: Array<number | null> = Array.isArray(quoteSeries.low)
      ? quoteSeries.low
      : [];
    const volumes: Array<number | null> = Array.isArray(quoteSeries.volume)
      ? quoteSeries.volume
      : [];

    const points: PriceHistoryPoint[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const close = round2(closes[i]);
      if (close === null) continue;
      const dateStr = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
      points.push({
        date: dateStr,
        close,
        high: round2(highs[i]) ?? undefined,
        low: round2(lows[i]) ?? undefined,
        volume: typeof volumes[i] === 'number' ? volumes[i] ?? undefined : undefined,
      });
    }

    historyCache.set(cacheKey, {
      value: points,
      expiresAt: now + HISTORY_TTL_MS,
    });
    return { ticker, range, source: 'Yahoo Finance', points };
  } catch (err) {
    return {
      ticker,
      range,
      source: 'Yahoo Finance',
      points: [],
      error:
        err instanceof Error
          ? `Price history unavailable (${err.message}).`
          : 'Price history unavailable.',
    };
  }
}

export async function searchTickers(query: string): Promise<
  Array<{ ticker: string; companyName: string; exchange: string; sector: string }>
> {
  const cleaned = query.trim();
  if (cleaned.length < 1 || cleaned.length > 30) return [];
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
    cleaned
  )}&quotesCount=6&newsCount=0`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    const quotes: any[] = Array.isArray(data?.quotes) ? data.quotes : [];
    return quotes
      .filter((q) => q.symbol && isValidTickerSymbol(String(q.symbol)))
      .slice(0, 6)
      .map((q) => ({
        ticker: normalizeTicker(String(q.symbol)),
        companyName: String(q.longname || q.shortname || q.symbol),
        exchange: String(q.exchDisp || q.exchange || ''),
        sector: String(q.sector || q.quoteType || 'Equity'),
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
