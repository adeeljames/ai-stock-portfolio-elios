import { normalizeTicker, isValidTickerSymbol } from '../lib/portfolioMath.ts';
import type { MarketQuote, PriceHistoryPoint } from '../types/portfolio.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface FinnhubMeta {
  companyName: string;
  currency: string;
  exchange: string;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
}

const QUOTE_TTL_MS = 5 * 60 * 1000;
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000;
const HISTORY_TTL_MS = 15 * 60 * 1000;
const STALE_THRESHOLD_MINUTES = 20;

const FINNHUB_BASE_URL = 'https://finnhub.io/api/v1';

const quoteCache = new Map<string, CacheEntry<MarketQuote>>();
const metaCache = new Map<string, CacheEntry<FinnhubMeta>>();
const historyCache = new Map<string, CacheEntry<{ points: PriceHistoryPoint[]; source: string }>>();

const COMMON_ETF_NAMES: Record<string, string> = {
  VOO: 'Vanguard S&P 500 ETF',
  VTI: 'Vanguard Total Stock Market ETF',
  SPY: 'SPDR S&P 500 ETF Trust',
  QQQ: 'Invesco QQQ Trust',
  IVV: 'iShares Core S&P 500 ETF',
  SCHD: 'Schwab U.S. Dividend Equity ETF',
};

export const PROVIDER_LIMITS_NOTE =
  'Live quotes use Finnhub (when FINNHUB_API_KEY is configured), cached 5 minutes server-side to stay within the 60 requests/minute free tier. Company profiles and 52-week ranges are cached 24 hours. Quotes older than 20 minutes or outside regular hours are flagged stale rather than replaced with fabricated prices. Yahoo Finance is used only as a fallback if Finnhub is unavailable or when Finnhub free tier restricts historical candles.';

const USER_AGENT =
  'Mozilla/5.0 (compatible; MeridianPortfolioLedger/1.0; +https://github.com)';

function getFinnhubKey(): string {
  return (process.env.FINNHUB_API_KEY || '').trim();
}

function round2(n: number | null | undefined): number | null {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string> = {}, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFinnhubMeta(ticker: string, apiKey: string): Promise<FinnhubMeta> {
  const now = Date.now();
  const cached = metaCache.get(ticker);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const meta: FinnhubMeta = {
    companyName: COMMON_ETF_NAMES[ticker] || ticker,
    currency: 'USD',
    exchange: '',
    fiftyTwoWeekHigh: null,
    fiftyTwoWeekLow: null,
  };

  const [profResult, metricResult] = await Promise.allSettled([
    fetchJsonWithTimeout(
      `${FINNHUB_BASE_URL}/stock/profile2?symbol=${encodeURIComponent(ticker)}&token=${encodeURIComponent(apiKey)}`,
      { Accept: 'application/json' }
    ),
    fetchJsonWithTimeout(
      `${FINNHUB_BASE_URL}/stock/metric?symbol=${encodeURIComponent(ticker)}&metric=all&token=${encodeURIComponent(apiKey)}`,
      { Accept: 'application/json' }
    ),
  ]);

  if (profResult.status === 'fulfilled' && profResult.value.ok) {
    const prof = await profResult.value.json();
    if (prof && typeof prof.name === 'string' && prof.name.trim()) {
      meta.companyName = prof.name.trim();
      meta.currency = String(prof.currency || 'USD');
      meta.exchange = String(prof.exchange || '');
    }
  }

  if (metricResult.status === 'fulfilled' && metricResult.value.ok) {
    const json = await metricResult.value.json();
    const m = json?.metric;
    if (m && typeof m === 'object') {
      meta.fiftyTwoWeekHigh = round2(Number(m['52WeekHigh']));
      meta.fiftyTwoWeekLow = round2(Number(m['52WeekLow']));
    }
  }

  metaCache.set(ticker, { value: meta, expiresAt: now + PROFILE_TTL_MS });
  return meta;
}

async function fetchFinnhubQuote(ticker: string, apiKey: string, fetchedAt: string): Promise<MarketQuote> {
  const now = Date.now();
  const resp = await fetchJsonWithTimeout(
    `${FINNHUB_BASE_URL}/quote?symbol=${encodeURIComponent(ticker)}&token=${encodeURIComponent(apiKey)}`,
    { Accept: 'application/json' }
  );
  if (resp.status === 429) {
    throw new Error('Finnhub rate limit reached (HTTP 429)');
  }
  if (!resp.ok) {
    throw new Error(`Finnhub returned HTTP ${resp.status}`);
  }
  const q = await resp.json();
  const price = round2(typeof q?.c === 'number' ? q.c : null);
  if (price === null || price <= 0) {
    throw new Error(`Finnhub returned no active price for ${ticker}`);
  }

  const meta = await fetchFinnhubMeta(ticker, apiKey);
  const previousClose = round2(typeof q?.pc === 'number' ? q.pc : null);
  const change =
    typeof q?.d === 'number'
      ? round2(q.d)
      : previousClose !== null
      ? round2(price - previousClose)
      : null;
  const changePercent =
    typeof q?.dp === 'number'
      ? round2(q.dp)
      : previousClose !== null && previousClose > 0 && change !== null
      ? round2((change / previousClose) * 100)
      : null;

  const marketTimeMs = typeof q?.t === 'number' && q.t > 0 ? q.t * 1000 : now;
  const ageMinutes = Math.max(0, Math.round((now - marketTimeMs) / 60000));
  const status: MarketQuote['status'] =
    ageMinutes > STALE_THRESHOLD_MINUTES ? 'stale' : 'fresh';

  return {
    ticker,
    companyName: meta.companyName,
    price,
    previousClose,
    change,
    changePercent,
    currency: meta.currency,
    exchange: meta.exchange || 'US Market',
    marketState: status === 'fresh' ? 'REGULAR' : 'CLOSED',
    fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: meta.fiftyTwoWeekLow,
    dayHigh: round2(typeof q?.h === 'number' ? q.h : null),
    dayLow: round2(typeof q?.l === 'number' ? q.l : null),
    volume: null,
    source: 'Finnhub',
    status,
    asOf: new Date(marketTimeMs).toISOString(),
    fetchedAt,
    ageMinutes,
  };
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

  const resp = await fetchJsonWithTimeout(url, {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
  });
  if (!resp.ok) {
    throw new Error(`Yahoo Finance returned HTTP ${resp.status}`);
  }
  const json = await resp.json();
  const result = json?.chart?.result?.[0];
  if (!result || !result.meta) {
    throw new Error(`No market data returned for ${symbol}`);
  }
  return result;
}

async function fetchYahooQuote(ticker: string, fetchedAt: string): Promise<MarketQuote> {
  const now = Date.now();
  const result = await fetchYahooChart(ticker, '5d', '1d');
  const meta = result.meta;
  const price = round2(meta.regularMarketPrice);
  const previousClose = round2(meta.chartPreviousClose ?? meta.previousClose);

  if (price === null) {
    throw new Error(`Quote price missing for ${ticker}`);
  }

  const change = previousClose !== null ? round2(price - previousClose) : null;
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

  return {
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

  const apiKey = getFinnhubKey();
  const errors: string[] = [];

  if (apiKey) {
    try {
      const quote = await fetchFinnhubQuote(ticker, apiKey, fetchedAt);
      quoteCache.set(ticker, { value: quote, expiresAt: now + QUOTE_TTL_MS });
      return quote;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Finnhub error');
    }
  } else {
    errors.push('FINNHUB_API_KEY not set');
  }

  try {
    const quote = await fetchYahooQuote(ticker, fetchedAt);
    quoteCache.set(ticker, { value: quote, expiresAt: now + QUOTE_TTL_MS });
    return quote;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Yahoo Finance error');
  }

  if (cached && cached.value.price !== null) {
    return {
      ...cached.value,
      status: 'stale',
      fetchedAt,
      errorMessage:
        'Live refresh failed; displaying last cached quote. Check provider limits.',
    };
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
    source: apiKey ? 'Finnhub' : 'Yahoo Finance',
    status: 'unavailable',
    asOf: fetchedAt,
    fetchedAt,
    ageMinutes: null,
    errorMessage: `Quote unavailable (${errors.join('; ')}).`,
  };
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

const VALID_RANGES: Record<string, number> = {
  '1mo': 30,
  '3mo': 90,
  '6mo': 180,
  '1y': 365,
  '2y': 730,
};

async function fetchFinnhubHistory(
  ticker: string,
  days: number,
  apiKey: string
): Promise<PriceHistoryPoint[]> {
  const toTs = Math.floor(Date.now() / 1000);
  const fromTs = toTs - days * 86400;
  const resolution = days > 365 ? 'W' : 'D';
  const resp = await fetchJsonWithTimeout(
    `${FINNHUB_BASE_URL}/stock/candle?symbol=${encodeURIComponent(
      ticker
    )}&resolution=${resolution}&from=${fromTs}&to=${toTs}&token=${encodeURIComponent(apiKey)}`,
    { Accept: 'application/json' }
  );
  if (!resp.ok) {
    throw new Error(`Finnhub candles returned HTTP ${resp.status}`);
  }
  const data = await resp.json();
  if (data?.s !== 'ok') {
    throw new Error('Finnhub candles unavailable on current plan');
  }
  const timestamps: number[] = Array.isArray(data.t) ? data.t : [];
  const closes: number[] = Array.isArray(data.c) ? data.c : [];
  const highs: number[] = Array.isArray(data.h) ? data.h : [];
  const lows: number[] = Array.isArray(data.l) ? data.l : [];
  const volumes: number[] = Array.isArray(data.v) ? data.v : [];

  const points: PriceHistoryPoint[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = round2(closes[i]);
    if (close === null) continue;
    points.push({
      date: new Date(timestamps[i] * 1000).toISOString().slice(0, 10),
      close,
      high: round2(highs[i]) ?? undefined,
      low: round2(lows[i]) ?? undefined,
      volume: typeof volumes[i] === 'number' ? volumes[i] : undefined,
    });
  }
  return points;
}

export async function fetchHistory(
  rawTicker: string,
  rawRange: string = '6mo'
): Promise<{ ticker: string; range: string; source: string; points: PriceHistoryPoint[]; error?: string }> {
  const ticker = normalizeTicker(rawTicker);
  const range = VALID_RANGES[rawRange] ? rawRange : '6mo';
  const days = VALID_RANGES[range];
  const cacheKey = `${ticker}:${range}`;
  const now = Date.now();

  if (!isValidTickerSymbol(ticker)) {
    return {
      ticker,
      range,
      source: 'Finnhub',
      points: [],
      error: 'Invalid ticker symbol.',
    };
  }

  const cached = historyCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return {
      ticker,
      range,
      source: `${cached.value.source} (cached)`,
      points: cached.value.points,
    };
  }

  const apiKey = getFinnhubKey();
  if (apiKey) {
    try {
      const points = await fetchFinnhubHistory(ticker, days, apiKey);
      if (points.length > 0) {
        historyCache.set(cacheKey, {
          value: { points, source: 'Finnhub' },
          expiresAt: now + HISTORY_TTL_MS,
        });
        return { ticker, range, source: 'Finnhub', points };
      }
    } catch {
      // Finnhub free tier restricts /stock/candle; fall back to Yahoo Finance
    }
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
      value: { points, source: 'Yahoo Finance' },
      expiresAt: now + HISTORY_TTL_MS,
    });
    return { ticker, range, source: 'Yahoo Finance', points };
  } catch (err) {
    return {
      ticker,
      range,
      source: apiKey ? 'Finnhub' : 'Yahoo Finance',
      points: [],
      error:
        err instanceof Error
          ? `Price history unavailable (${err.message}). Finnhub free tier restricts historical candles.`
          : 'Price history unavailable.',
    };
  }
}

export async function searchTickers(query: string): Promise<
  Array<{ ticker: string; companyName: string; exchange: string; sector: string }>
> {
  const cleaned = query.trim();
  if (cleaned.length < 1 || cleaned.length > 30) return [];

  const apiKey = getFinnhubKey();
  if (apiKey) {
    try {
      const resp = await fetchJsonWithTimeout(
        `${FINNHUB_BASE_URL}/search?q=${encodeURIComponent(cleaned)}&token=${encodeURIComponent(apiKey)}`,
        { Accept: 'application/json' },
        6000
      );
      if (resp.ok) {
        const data = await resp.json();
        const items: any[] = Array.isArray(data?.result) ? data.result : [];
        const sorted = [...items].sort((a, b) => {
          const ad = String(a?.symbol || '').includes('.') ? 1 : 0;
          const bd = String(b?.symbol || '').includes('.') ? 1 : 0;
          return ad - bd;
        });
        const mapped = sorted
          .filter((item) => item?.symbol && isValidTickerSymbol(String(item.symbol)))
          .slice(0, 6)
          .map((item) => {
            const sym = String(item.symbol);
            return {
              ticker: normalizeTicker(sym),
              companyName: String(item.description || sym),
              exchange: sym.includes('.') ? 'International' : 'US Market',
              sector: String(item.type || 'Equity'),
            };
          });
        if (mapped.length > 0) return mapped;
      }
    } catch {
      // Fallback below
    }
  }

  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
    cleaned
  )}&quotesCount=6&newsCount=0`;

  try {
    const resp = await fetchJsonWithTimeout(
      url,
      { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      6000
    );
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
  }
}
