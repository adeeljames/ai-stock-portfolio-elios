// server.ts
import "dotenv/config";
import express from "express";
import path2 from "path";
import fs2 from "fs";
import { z as z2 } from "zod";
import { createServer as createViteServer } from "vite";

// src/server/auth.ts
import { createRemoteJWKSet, jwtVerify } from "jose";
import fs from "fs";
import path from "path";
function loadFirebaseProjectId() {
  try {
    const raw = fs.readFileSync(
      path.resolve(process.cwd(), "firebase-applet-config.json"),
      "utf-8"
    );
    const parsed = JSON.parse(raw);
    return parsed.projectId || "";
  } catch {
    return process.env.FIREBASE_PROJECT_ID || "";
  }
}
var FIREBASE_PROJECT_ID = loadFirebaseProjectId();
function loadFirestoreDatabaseId() {
  try {
    const raw = fs.readFileSync(
      path.resolve(process.cwd(), "firebase-applet-config.json"),
      "utf-8"
    );
    const parsed = JSON.parse(raw);
    return parsed.firestoreDatabaseId || "(default)";
  } catch {
    return process.env.FIRESTORE_DATABASE_ID || "(default)";
  }
}
var FIRESTORE_DATABASE_ID = loadFirestoreDatabaseId();
var FIREBASE_JWKS = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
  )
);
async function verifyFirebaseIdToken(token) {
  if (!FIREBASE_PROJECT_ID) {
    throw new Error("Firebase project ID is not configured on the server.");
  }
  const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
    issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
    audience: FIREBASE_PROJECT_ID
  });
  const uid = typeof payload.sub === "string" ? payload.sub : "";
  const email = typeof payload.email === "string" ? payload.email : "";
  const emailVerified = payload.email_verified === true;
  const name = typeof payload.name === "string" ? payload.name : void 0;
  if (!uid) {
    throw new Error("Token is missing a valid user subject (sub).");
  }
  if (!emailVerified) {
    throw new Error("A verified email address is required to access portfolio data.");
  }
  return { uid, email, emailVerified, name, idToken: token };
}
function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") return null;
  const [scheme, value] = header.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer" || !value) return null;
  return value.trim();
}
async function requireFirebaseAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      error: "Authentication required. Sign in with Google to receive a bearer token."
    });
    return;
  }
  try {
    req.user = await verifyFirebaseIdToken(token);
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid or expired authentication token.";
    res.status(401).json({ error: message });
  }
}

// src/types/portfolio.ts
var ACCOUNT_TYPE_LABELS = {
  taxable: "Taxable Brokerage",
  roth_ira: "Roth IRA",
  traditional_ira: "Traditional IRA",
  "401k": "401(k)",
  hsa: "HSA",
  other: "Other Account"
};
var CALCULATION_ASSUMPTIONS = [
  "Reporting currency is USD across all accounts and valuations.",
  "Lot cost basis equals (quantity \xD7 purchase price) + recorded purchase fees.",
  "Combined position average cost is total lot cost basis divided by total shares across accounts.",
  "Unrealized gain/loss reflects price return only; dividends, taxes, and realized sales are excluded.",
  "Concentration flags trigger at 25% (elevated) and 40% (high) of priced portfolio market value.",
  "Lots with unavailable market quotes are excluded from market-value totals and flagged explicitly."
];

// src/lib/portfolioMath.ts
function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function round4(n) {
  return Math.round((n + Number.EPSILON) * 1e4) / 1e4;
}
function normalizeTicker(raw) {
  return raw.trim().toUpperCase();
}
function isValidTickerSymbol(ticker) {
  return /^[A-Z0-9.-]{1,10}$/.test(normalizeTicker(ticker));
}
function makeDeterministicId(prefix, rawKey) {
  const cleaned = rawKey.toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  return `${prefix}-${cleaned || "item"}`.slice(0, 128);
}
function computePortfolioMetrics(accounts, holdings, quotes, computedAt = (/* @__PURE__ */ new Date()).toISOString()) {
  const accountMap = /* @__PURE__ */ new Map();
  for (const acc of accounts) {
    accountMap.set(acc.id, acc);
  }
  let totalCostBasis = 0;
  let pricedCostBasis = 0;
  let totalMarketValue = 0;
  let totalDayChange = 0;
  const missingSet = /* @__PURE__ */ new Set();
  const staleSet = /* @__PURE__ */ new Set();
  const preliminaryLots = holdings.map((holding) => {
    const ticker = normalizeTicker(holding.ticker);
    const quote = quotes[ticker];
    const account = accountMap.get(holding.accountId);
    const costBasis = round2(holding.quantity * holding.purchasePrice + (holding.fees || 0));
    totalCostBasis += costBasis;
    const hasPrice = Boolean(quote && quote.price !== null && quote.status !== "unavailable");
    const currentPrice = hasPrice && quote ? quote.price : null;
    const quoteStatus = quote ? quote.status : "unavailable";
    const quoteAsOf = quote ? quote.asOf : null;
    if (!hasPrice) {
      missingSet.add(ticker);
    } else if (quoteStatus === "stale") {
      staleSet.add(ticker);
    }
    const marketValue = currentPrice !== null ? round2(holding.quantity * currentPrice) : null;
    const unrealizedGainLoss = marketValue !== null ? round2(marketValue - costBasis) : null;
    const unrealizedGainLossPct = unrealizedGainLoss !== null && costBasis > 0 ? round2(unrealizedGainLoss / costBasis * 100) : null;
    const dayChange = quote && quote.change !== null && hasPrice ? round2(holding.quantity * quote.change) : null;
    if (marketValue !== null) {
      pricedCostBasis += costBasis;
      totalMarketValue += marketValue;
    }
    if (dayChange !== null) {
      totalDayChange += dayChange;
    }
    return {
      holding: { ...holding, ticker },
      accountName: account ? account.name : ACCOUNT_TYPE_LABELS.other,
      accountType: account ? account.type : "other",
      currentPrice,
      quoteStatus,
      quoteAsOf,
      costBasis,
      marketValue,
      unrealizedGainLoss,
      unrealizedGainLossPct,
      portfolioWeightPct: null,
      dayChange
    };
  });
  totalCostBasis = round2(totalCostBasis);
  pricedCostBasis = round2(pricedCostBasis);
  totalMarketValue = round2(totalMarketValue);
  totalDayChange = round2(totalDayChange);
  const lots = preliminaryLots.map((lot) => ({
    ...lot,
    portfolioWeightPct: lot.marketValue !== null && totalMarketValue > 0 ? round2(lot.marketValue / totalMarketValue * 100) : null
  }));
  const byTicker = /* @__PURE__ */ new Map();
  for (const lot of lots) {
    const t = lot.holding.ticker;
    const existing = byTicker.get(t);
    if (existing) {
      existing.push(lot);
    } else {
      byTicker.set(t, [lot]);
    }
  }
  const combinedPositions = [];
  for (const [ticker, group] of byTicker.entries()) {
    const quote = quotes[ticker];
    const totalQuantity = round4(
      group.reduce((sum, item) => sum + item.holding.quantity, 0)
    );
    const totalFees = round2(
      group.reduce((sum, item) => sum + (item.holding.fees || 0), 0)
    );
    const groupCostBasis = round2(group.reduce((sum, item) => sum + item.costBasis, 0));
    const weightedAvgCost = totalQuantity > 0 ? round2(groupCostBasis / totalQuantity) : 0;
    const accountIds = Array.from(new Set(group.map((g) => g.holding.accountId)));
    const accountNames = Array.from(new Set(group.map((g) => g.accountName)));
    const hasPrice = Boolean(quote && quote.price !== null && quote.status !== "unavailable");
    const currentPrice = hasPrice && quote ? quote.price : null;
    const marketValue = currentPrice !== null ? round2(totalQuantity * currentPrice) : null;
    const unrealizedGainLoss = marketValue !== null ? round2(marketValue - groupCostBasis) : null;
    const unrealizedGainLossPct = unrealizedGainLoss !== null && groupCostBasis > 0 ? round2(unrealizedGainLoss / groupCostBasis * 100) : null;
    const portfolioWeightPct = marketValue !== null && totalMarketValue > 0 ? round2(marketValue / totalMarketValue * 100) : null;
    const dayChange = quote && quote.change !== null && hasPrice ? round2(totalQuantity * quote.change) : null;
    let concentrationFlag = "unknown";
    if (portfolioWeightPct !== null) {
      if (portfolioWeightPct >= 40) concentrationFlag = "high";
      else if (portfolioWeightPct >= 25) concentrationFlag = "elevated";
      else concentrationFlag = "normal";
    }
    combinedPositions.push({
      ticker,
      companyName: quote?.companyName || group[0]?.holding.companyName || ticker,
      lotCount: group.length,
      accountIds,
      accountNames,
      totalQuantity,
      totalFees,
      totalCostBasis: groupCostBasis,
      weightedAvgCost,
      currentPrice,
      quoteStatus: quote ? quote.status : "unavailable",
      quoteAsOf: quote ? quote.asOf : null,
      marketValue,
      unrealizedGainLoss,
      unrealizedGainLossPct,
      portfolioWeightPct,
      dayChange,
      concentrationFlag
    });
  }
  combinedPositions.sort((a, b) => {
    const valA = a.marketValue ?? -1;
    const valB = b.marketValue ?? -1;
    return valB - valA;
  });
  const accountSummaries = accounts.map((account) => {
    const accountLots = lots.filter((l) => l.holding.accountId === account.id);
    const accCostBasis = round2(accountLots.reduce((s, l) => s + l.costBasis, 0));
    const accPricedCost = round2(
      accountLots.filter((l) => l.marketValue !== null).reduce((s, l) => s + l.costBasis, 0)
    );
    const accMarketValue = round2(
      accountLots.reduce((s, l) => s + (l.marketValue ?? 0), 0)
    );
    const accGainLoss = round2(accMarketValue - accPricedCost);
    const accGainLossPct = accPricedCost > 0 ? round2(accGainLoss / accPricedCost * 100) : 0;
    const accWeight = totalMarketValue > 0 ? round2(accMarketValue / totalMarketValue * 100) : 0;
    return {
      account,
      lotCount: accountLots.length,
      totalCostBasis: accCostBasis,
      marketValue: accMarketValue,
      unrealizedGainLoss: accGainLoss,
      unrealizedGainLossPct: accGainLossPct,
      portfolioWeightPct: accWeight,
      hasMissingQuotes: accountLots.some((l) => l.marketValue === null)
    };
  });
  const totalUnrealizedGainLoss = round2(totalMarketValue - pricedCostBasis);
  const totalUnrealizedGainLossPct = pricedCostBasis > 0 ? round2(totalUnrealizedGainLoss / pricedCostBasis * 100) : 0;
  const concentrationAlerts = combinedPositions.filter((pos) => pos.concentrationFlag === "high" || pos.concentrationFlag === "elevated").map((pos) => ({
    ticker: pos.ticker,
    weightPct: pos.portfolioWeightPct ?? 0,
    level: pos.concentrationFlag === "high" ? "high" : "elevated",
    message: pos.concentrationFlag === "high" ? `${pos.ticker} represents ${pos.portfolioWeightPct?.toFixed(1)}% of priced portfolio value (above the 40% high-concentration threshold).` : `${pos.ticker} represents ${pos.portfolioWeightPct?.toFixed(1)}% of priced portfolio value (above the 25% elevated-concentration threshold).`
  }));
  return {
    currency: "USD",
    computedAt,
    lotCount: holdings.length,
    accountCount: accounts.length,
    positionCount: combinedPositions.length,
    totalCostBasis,
    pricedCostBasis,
    totalMarketValue,
    totalUnrealizedGainLoss,
    totalUnrealizedGainLossPct,
    totalDayChange,
    hasMissingQuotes: missingSet.size > 0,
    hasStaleQuotes: staleSet.size > 0,
    missingTickers: Array.from(missingSet).sort(),
    staleTickers: Array.from(staleSet).sort(),
    concentrationAlerts,
    lots,
    combinedPositions,
    accountSummaries,
    assumptions: CALCULATION_ASSUMPTIONS
  };
}
function currentMonthKey(date = /* @__PURE__ */ new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

// src/server/marketData.ts
var QUOTE_TTL_MS = 5 * 60 * 1e3;
var PROFILE_TTL_MS = 24 * 60 * 60 * 1e3;
var HISTORY_TTL_MS = 15 * 60 * 1e3;
var STALE_THRESHOLD_MINUTES = 20;
var FINNHUB_BASE_URL = "https://finnhub.io/api/v1";
var quoteCache = /* @__PURE__ */ new Map();
var metaCache = /* @__PURE__ */ new Map();
var historyCache = /* @__PURE__ */ new Map();
var COMMON_ETF_NAMES = {
  VOO: "Vanguard S&P 500 ETF",
  VTI: "Vanguard Total Stock Market ETF",
  SPY: "SPDR S&P 500 ETF Trust",
  QQQ: "Invesco QQQ Trust",
  IVV: "iShares Core S&P 500 ETF",
  SCHD: "Schwab U.S. Dividend Equity ETF"
};
var PROVIDER_LIMITS_NOTE = "Live quotes use Finnhub (when FINNHUB_API_KEY is configured), cached 5 minutes server-side to stay within the 60 requests/minute free tier. Company profiles and 52-week ranges are cached 24 hours. Quotes older than 20 minutes or outside regular hours are flagged stale rather than replaced with fabricated prices. Yahoo Finance is used only as a fallback if Finnhub is unavailable or when Finnhub free tier restricts historical candles.";
var USER_AGENT = "Mozilla/5.0 (compatible; MeridianPortfolioLedger/1.0; +https://github.com)";
function getFinnhubKey() {
  return (process.env.FINNHUB_API_KEY || "").trim();
}
function round22(n) {
  if (n === null || n === void 0 || !Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}
async function fetchJsonWithTimeout(url, headers = {}, timeoutMs = 8e3) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
async function fetchFinnhubMeta(ticker, apiKey) {
  const now = Date.now();
  const cached = metaCache.get(ticker);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const meta = {
    companyName: COMMON_ETF_NAMES[ticker] || ticker,
    currency: "USD",
    exchange: "",
    fiftyTwoWeekHigh: null,
    fiftyTwoWeekLow: null
  };
  const [profResult, metricResult] = await Promise.allSettled([
    fetchJsonWithTimeout(
      `${FINNHUB_BASE_URL}/stock/profile2?symbol=${encodeURIComponent(ticker)}&token=${encodeURIComponent(apiKey)}`,
      { Accept: "application/json" }
    ),
    fetchJsonWithTimeout(
      `${FINNHUB_BASE_URL}/stock/metric?symbol=${encodeURIComponent(ticker)}&metric=all&token=${encodeURIComponent(apiKey)}`,
      { Accept: "application/json" }
    )
  ]);
  if (profResult.status === "fulfilled" && profResult.value.ok) {
    const prof = await profResult.value.json();
    if (prof && typeof prof.name === "string" && prof.name.trim()) {
      meta.companyName = prof.name.trim();
      meta.currency = String(prof.currency || "USD");
      meta.exchange = String(prof.exchange || "");
    }
  }
  if (metricResult.status === "fulfilled" && metricResult.value.ok) {
    const json = await metricResult.value.json();
    const m = json?.metric;
    if (m && typeof m === "object") {
      meta.fiftyTwoWeekHigh = round22(Number(m["52WeekHigh"]));
      meta.fiftyTwoWeekLow = round22(Number(m["52WeekLow"]));
    }
  }
  metaCache.set(ticker, { value: meta, expiresAt: now + PROFILE_TTL_MS });
  return meta;
}
async function fetchFinnhubQuote(ticker, apiKey, fetchedAt) {
  const now = Date.now();
  const resp = await fetchJsonWithTimeout(
    `${FINNHUB_BASE_URL}/quote?symbol=${encodeURIComponent(ticker)}&token=${encodeURIComponent(apiKey)}`,
    { Accept: "application/json" }
  );
  if (resp.status === 429) {
    throw new Error("Finnhub rate limit reached (HTTP 429)");
  }
  if (!resp.ok) {
    throw new Error(`Finnhub returned HTTP ${resp.status}`);
  }
  const q = await resp.json();
  const price = round22(typeof q?.c === "number" ? q.c : null);
  if (price === null || price <= 0) {
    throw new Error(`Finnhub returned no active price for ${ticker}`);
  }
  const meta = await fetchFinnhubMeta(ticker, apiKey);
  const previousClose = round22(typeof q?.pc === "number" ? q.pc : null);
  const change = typeof q?.d === "number" ? round22(q.d) : previousClose !== null ? round22(price - previousClose) : null;
  const changePercent = typeof q?.dp === "number" ? round22(q.dp) : previousClose !== null && previousClose > 0 && change !== null ? round22(change / previousClose * 100) : null;
  const marketTimeMs = typeof q?.t === "number" && q.t > 0 ? q.t * 1e3 : now;
  const ageMinutes = Math.max(0, Math.round((now - marketTimeMs) / 6e4));
  const status = ageMinutes > STALE_THRESHOLD_MINUTES ? "stale" : "fresh";
  return {
    ticker,
    companyName: meta.companyName,
    price,
    previousClose,
    change,
    changePercent,
    currency: meta.currency,
    exchange: meta.exchange || "US Market",
    marketState: status === "fresh" ? "REGULAR" : "CLOSED",
    fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: meta.fiftyTwoWeekLow,
    dayHigh: round22(typeof q?.h === "number" ? q.h : null),
    dayLow: round22(typeof q?.l === "number" ? q.l : null),
    volume: null,
    source: "Finnhub",
    status,
    asOf: new Date(marketTimeMs).toISOString(),
    fetchedAt,
    ageMinutes
  };
}
async function fetchYahooChart(symbol, range = "5d", interval = "1d") {
  const safeSymbol = encodeURIComponent(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${safeSymbol}?range=${encodeURIComponent(
    range
  )}&interval=${encodeURIComponent(interval)}`;
  const resp = await fetchJsonWithTimeout(url, {
    "User-Agent": USER_AGENT,
    Accept: "application/json"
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
async function fetchYahooQuote(ticker, fetchedAt) {
  const now = Date.now();
  const result = await fetchYahooChart(ticker, "5d", "1d");
  const meta = result.meta;
  const price = round22(meta.regularMarketPrice);
  const previousClose = round22(meta.chartPreviousClose ?? meta.previousClose);
  if (price === null) {
    throw new Error(`Quote price missing for ${ticker}`);
  }
  const change = previousClose !== null ? round22(price - previousClose) : null;
  const changePercent = previousClose !== null && previousClose > 0 && change !== null ? round22(change / previousClose * 100) : null;
  const marketTimeMs = meta.regularMarketTime ? Number(meta.regularMarketTime) * 1e3 : now;
  const ageMinutes = Math.max(0, Math.round((now - marketTimeMs) / 6e4));
  const marketState = String(meta.marketState || "REGULAR").toUpperCase();
  const status = ageMinutes > STALE_THRESHOLD_MINUTES || marketState !== "REGULAR" ? "stale" : "fresh";
  return {
    ticker,
    companyName: String(meta.longName || meta.shortName || ticker),
    price,
    previousClose,
    change,
    changePercent,
    currency: String(meta.currency || "USD"),
    exchange: String(meta.fullExchangeName || meta.exchangeName || ""),
    marketState,
    fiftyTwoWeekHigh: round22(meta.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: round22(meta.fiftyTwoWeekLow),
    dayHigh: round22(meta.regularMarketDayHigh),
    dayLow: round22(meta.regularMarketDayLow),
    volume: typeof meta.regularMarketVolume === "number" ? meta.regularMarketVolume : null,
    source: "Yahoo Finance",
    status,
    asOf: new Date(marketTimeMs).toISOString(),
    fetchedAt,
    ageMinutes
  };
}
async function fetchQuote(rawTicker, forceRefresh = false) {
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
      currency: "USD",
      exchange: "",
      marketState: "UNKNOWN",
      fiftyTwoWeekHigh: null,
      fiftyTwoWeekLow: null,
      dayHigh: null,
      dayLow: null,
      volume: null,
      source: "Validation",
      status: "unavailable",
      asOf: fetchedAt,
      fetchedAt,
      ageMinutes: null,
      errorMessage: "Invalid ticker symbol format."
    };
  }
  const cached = quoteCache.get(ticker);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.value;
  }
  const apiKey = getFinnhubKey();
  const errors = [];
  if (apiKey) {
    try {
      const quote = await fetchFinnhubQuote(ticker, apiKey, fetchedAt);
      quoteCache.set(ticker, { value: quote, expiresAt: now + QUOTE_TTL_MS });
      return quote;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "Finnhub error");
    }
  } else {
    errors.push("FINNHUB_API_KEY not set");
  }
  try {
    const quote = await fetchYahooQuote(ticker, fetchedAt);
    quoteCache.set(ticker, { value: quote, expiresAt: now + QUOTE_TTL_MS });
    return quote;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "Yahoo Finance error");
  }
  if (cached && cached.value.price !== null) {
    return {
      ...cached.value,
      status: "stale",
      fetchedAt,
      errorMessage: "Live refresh failed; displaying last cached quote. Check provider limits."
    };
  }
  return {
    ticker,
    companyName: ticker,
    price: null,
    previousClose: null,
    change: null,
    changePercent: null,
    currency: "USD",
    exchange: "",
    marketState: "UNAVAILABLE",
    fiftyTwoWeekHigh: null,
    fiftyTwoWeekLow: null,
    dayHigh: null,
    dayLow: null,
    volume: null,
    source: apiKey ? "Finnhub" : "Yahoo Finance",
    status: "unavailable",
    asOf: fetchedAt,
    fetchedAt,
    ageMinutes: null,
    errorMessage: `Quote unavailable (${errors.join("; ")}).`
  };
}
async function fetchQuotesBatch(tickers, forceRefresh = false) {
  const unique = Array.from(
    new Set(tickers.map((t) => normalizeTicker(t)).filter(Boolean))
  ).slice(0, 25);
  const results = await Promise.all(
    unique.map((ticker) => fetchQuote(ticker, forceRefresh))
  );
  const map = {};
  for (const quote of results) {
    map[quote.ticker] = quote;
  }
  return map;
}
var VALID_RANGES = {
  "1mo": 30,
  "3mo": 90,
  "6mo": 180,
  "1y": 365,
  "2y": 730
};
async function fetchFinnhubHistory(ticker, days, apiKey) {
  const toTs = Math.floor(Date.now() / 1e3);
  const fromTs = toTs - days * 86400;
  const resolution = days > 365 ? "W" : "D";
  const resp = await fetchJsonWithTimeout(
    `${FINNHUB_BASE_URL}/stock/candle?symbol=${encodeURIComponent(
      ticker
    )}&resolution=${resolution}&from=${fromTs}&to=${toTs}&token=${encodeURIComponent(apiKey)}`,
    { Accept: "application/json" }
  );
  if (!resp.ok) {
    throw new Error(`Finnhub candles returned HTTP ${resp.status}`);
  }
  const data = await resp.json();
  if (data?.s !== "ok") {
    throw new Error("Finnhub candles unavailable on current plan");
  }
  const timestamps = Array.isArray(data.t) ? data.t : [];
  const closes = Array.isArray(data.c) ? data.c : [];
  const highs = Array.isArray(data.h) ? data.h : [];
  const lows = Array.isArray(data.l) ? data.l : [];
  const volumes = Array.isArray(data.v) ? data.v : [];
  const points = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = round22(closes[i]);
    if (close === null) continue;
    points.push({
      date: new Date(timestamps[i] * 1e3).toISOString().slice(0, 10),
      close,
      high: round22(highs[i]) ?? void 0,
      low: round22(lows[i]) ?? void 0,
      volume: typeof volumes[i] === "number" ? volumes[i] : void 0
    });
  }
  return points;
}
async function fetchHistory(rawTicker, rawRange = "6mo") {
  const ticker = normalizeTicker(rawTicker);
  const range = VALID_RANGES[rawRange] ? rawRange : "6mo";
  const days = VALID_RANGES[range];
  const cacheKey = `${ticker}:${range}`;
  const now = Date.now();
  if (!isValidTickerSymbol(ticker)) {
    return {
      ticker,
      range,
      source: "Finnhub",
      points: [],
      error: "Invalid ticker symbol."
    };
  }
  const cached = historyCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return {
      ticker,
      range,
      source: `${cached.value.source} (cached)`,
      points: cached.value.points
    };
  }
  const apiKey = getFinnhubKey();
  if (apiKey) {
    try {
      const points = await fetchFinnhubHistory(ticker, days, apiKey);
      if (points.length > 0) {
        historyCache.set(cacheKey, {
          value: { points, source: "Finnhub" },
          expiresAt: now + HISTORY_TTL_MS
        });
        return { ticker, range, source: "Finnhub", points };
      }
    } catch {
    }
  }
  try {
    const interval = range === "2y" ? "1wk" : "1d";
    const result = await fetchYahooChart(ticker, range, interval);
    const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
    const quoteSeries = result.indicators?.quote?.[0] || {};
    const closes = Array.isArray(quoteSeries.close) ? quoteSeries.close : [];
    const highs = Array.isArray(quoteSeries.high) ? quoteSeries.high : [];
    const lows = Array.isArray(quoteSeries.low) ? quoteSeries.low : [];
    const volumes = Array.isArray(quoteSeries.volume) ? quoteSeries.volume : [];
    const points = [];
    for (let i = 0; i < timestamps.length; i++) {
      const close = round22(closes[i]);
      if (close === null) continue;
      const dateStr = new Date(timestamps[i] * 1e3).toISOString().slice(0, 10);
      points.push({
        date: dateStr,
        close,
        high: round22(highs[i]) ?? void 0,
        low: round22(lows[i]) ?? void 0,
        volume: typeof volumes[i] === "number" ? volumes[i] ?? void 0 : void 0
      });
    }
    historyCache.set(cacheKey, {
      value: { points, source: "Yahoo Finance" },
      expiresAt: now + HISTORY_TTL_MS
    });
    return { ticker, range, source: "Yahoo Finance", points };
  } catch (err) {
    return {
      ticker,
      range,
      source: apiKey ? "Finnhub" : "Yahoo Finance",
      points: [],
      error: err instanceof Error ? `Price history unavailable (${err.message}). Finnhub free tier restricts historical candles.` : "Price history unavailable."
    };
  }
}
async function searchTickers(query) {
  const cleaned = query.trim();
  if (cleaned.length < 1 || cleaned.length > 30) return [];
  const apiKey = getFinnhubKey();
  if (apiKey) {
    try {
      const resp = await fetchJsonWithTimeout(
        `${FINNHUB_BASE_URL}/search?q=${encodeURIComponent(cleaned)}&token=${encodeURIComponent(apiKey)}`,
        { Accept: "application/json" },
        6e3
      );
      if (resp.ok) {
        const data = await resp.json();
        const items = Array.isArray(data?.result) ? data.result : [];
        const sorted = [...items].sort((a, b) => {
          const ad = String(a?.symbol || "").includes(".") ? 1 : 0;
          const bd = String(b?.symbol || "").includes(".") ? 1 : 0;
          return ad - bd;
        });
        const mapped = sorted.filter((item) => item?.symbol && isValidTickerSymbol(String(item.symbol))).slice(0, 6).map((item) => {
          const sym = String(item.symbol);
          return {
            ticker: normalizeTicker(sym),
            companyName: String(item.description || sym),
            exchange: sym.includes(".") ? "International" : "US Market",
            sector: String(item.type || "Equity")
          };
        });
        if (mapped.length > 0) return mapped;
      }
    } catch {
    }
  }
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
    cleaned
  )}&quotesCount=6&newsCount=0`;
  try {
    const resp = await fetchJsonWithTimeout(
      url,
      { "User-Agent": USER_AGENT, Accept: "application/json" },
      6e3
    );
    if (!resp.ok) return [];
    const data = await resp.json();
    const quotes = Array.isArray(data?.quotes) ? data.quotes : [];
    return quotes.filter((q) => q.symbol && isValidTickerSymbol(String(q.symbol))).slice(0, 6).map((q) => ({
      ticker: normalizeTicker(String(q.symbol)),
      companyName: String(q.longname || q.shortname || q.symbol),
      exchange: String(q.exchDisp || q.exchange || ""),
      sector: String(q.sector || q.quoteType || "Equity")
    }));
  } catch {
    return [];
  }
}

// src/server/agent.ts
var GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
var AGENT_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
var AGENT_PROMPT_VERSION = "v2.0";
var AGENT_TOOLS = [
  {
    type: "function",
    function: {
      name: "get_verified_portfolio_metrics",
      description: "Returns the deterministic USD portfolio totals, account breakdown, and combined ticker positions computed server-side.",
      parameters: { type: "object", properties: {} }
    }
  },
  {
    type: "function",
    function: {
      name: "get_concentration_analysis",
      description: "Returns single-ticker portfolio weights and flags positions above 25% (elevated) and 40% (high).",
      parameters: { type: "object", properties: {} }
    }
  },
  {
    type: "function",
    function: {
      name: "get_data_freshness_report",
      description: "Reports which tickers have fresh, stale, or unavailable market quotes and their exact timestamps.",
      parameters: { type: "object", properties: {} }
    }
  }
];
var SYSTEM_INSTRUCTION = `You are a careful portfolio analysis assistant inside Meridian Portfolio Ledger.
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
}`;
function extractJsonObject(raw) {
  let text = raw.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    return JSON.parse(text.slice(start, end + 1));
  }
  throw new Error("No valid JSON object found in model output.");
}
async function extractGroqError(resp) {
  const text = await resp.text();
  try {
    const data = JSON.parse(text);
    if (data?.error?.message) return String(data.error.message);
  } catch {
  }
  return text.slice(0, 300);
}
async function callGroq(apiKey, payload) {
  let resp = await fetch(GROQ_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  if (resp.status === 400 && "reasoning_effort" in payload) {
    const msg = await extractGroqError(resp);
    if (msg.toLowerCase().includes("reasoning_effort")) {
      const rest = { ...payload };
      delete rest.reasoning_effort;
      resp = await fetch(GROQ_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(rest)
      });
    } else {
      throw new Error(`Groq API error (400): ${msg}`);
    }
  }
  if (!resp.ok) {
    const errMsg = await extractGroqError(resp);
    throw new Error(`Groq API error (${resp.status}): ${errMsg}`);
  }
  return resp.json();
}
function sanitizeAssistantMessage(assistantMsg) {
  const toolCalls = Array.isArray(assistantMsg?.tool_calls) ? assistantMsg.tool_calls : [];
  const cleaned = {
    role: "assistant",
    content: typeof assistantMsg?.content === "string" ? assistantMsg.content : ""
  };
  if (toolCalls.length > 0) {
    cleaned.tool_calls = toolCalls.map((call) => ({
      id: String(call?.id || call?.function?.name || "tool_call"),
      type: "function",
      function: {
        name: String(call?.function?.name || ""),
        arguments: String(call?.function?.arguments || "{}")
      }
    }));
  }
  return cleaned;
}
async function synthesizeFromVerifiedPayloads(params) {
  const directPrompt = `Analyze this user's portfolio for period ${params.periodKey} (trigger: ${params.triggerType}).
Below are the exact verified outputs from the three read-only server tools.
Use only these verified figures and return ONLY valid JSON matching the required schema.

get_verified_portfolio_metrics:
${JSON.stringify(params.toolPayloads.get_verified_portfolio_metrics)}

get_concentration_analysis:
${JSON.stringify(params.toolPayloads.get_concentration_analysis)}

get_data_freshness_report:
${JSON.stringify(params.toolPayloads.get_data_freshness_report)}`;
  const payload = {
    model: params.model,
    messages: [
      { role: "system", content: SYSTEM_INSTRUCTION },
      { role: "user", content: directPrompt }
    ],
    temperature: 0.2,
    max_completion_tokens: 2048,
    response_format: { type: "json_object" }
  };
  if (params.model.toLowerCase().includes("gpt-oss")) {
    payload.reasoning_effort = "low";
  }
  const resp = await callGroq(params.apiKey, payload);
  const raw = String(resp?.choices?.[0]?.message?.content || "");
  return extractJsonObject(raw);
}
async function runPortfolioAgentAnalysis(params) {
  const apiKey = (process.env.GROQ_API_KEY || "").trim();
  const model = (process.env.GROQ_MODEL || AGENT_MODEL).trim() || "openai/gpt-oss-20b";
  if (!apiKey) {
    throw new Error(
      "GROQ_API_KEY is not configured on the server. Add it in Vercel Environment Variables (or Settings > Secrets) and redeploy."
    );
  }
  const metrics = computePortfolioMetrics(
    params.accounts,
    params.holdings,
    params.quotes
  );
  const periodKey = currentMonthKey();
  const idempotencyKey = (params.idempotencyKey || (params.triggerType === "monthly" ? `monthly-${periodKey}` : `ondemand-${periodKey}-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 16).replace(/[^0-9]/g, "")}`)).slice(0, 128);
  let toolsUsed = [];
  const toolPayloads = {
    get_verified_portfolio_metrics: {
      currency: metrics.currency,
      lotCount: metrics.lotCount,
      accountCount: metrics.accountCount,
      positionCount: metrics.positionCount,
      totalCostBasis: metrics.totalCostBasis,
      pricedCostBasis: metrics.pricedCostBasis,
      totalMarketValue: metrics.totalMarketValue,
      totalUnrealizedGainLoss: metrics.totalUnrealizedGainLoss,
      totalUnrealizedGainLossPct: metrics.totalUnrealizedGainLossPct,
      accountSummaries: metrics.accountSummaries.map((a) => ({
        accountName: a.account.name,
        accountType: a.account.type,
        lotCount: a.lotCount,
        totalCostBasis: a.totalCostBasis,
        marketValue: a.marketValue,
        unrealizedGainLoss: a.unrealizedGainLoss,
        portfolioWeightPct: a.portfolioWeightPct,
        hasMissingQuotes: a.hasMissingQuotes
      })),
      combinedPositions: metrics.combinedPositions.map((p) => ({
        ticker: p.ticker,
        companyName: p.companyName,
        totalQuantity: p.totalQuantity,
        accounts: p.accountNames,
        weightedAvgCost: p.weightedAvgCost,
        currentPrice: p.currentPrice,
        marketValue: p.marketValue,
        unrealizedGainLoss: p.unrealizedGainLoss,
        unrealizedGainLossPct: p.unrealizedGainLossPct,
        portfolioWeightPct: p.portfolioWeightPct,
        quoteStatus: p.quoteStatus
      })),
      assumptions: metrics.assumptions
    },
    get_concentration_analysis: {
      alerts: metrics.concentrationAlerts,
      weights: metrics.combinedPositions.map((p) => ({
        ticker: p.ticker,
        weightPct: p.portfolioWeightPct,
        flag: p.concentrationFlag,
        accountCount: p.accountIds.length
      }))
    },
    get_data_freshness_report: {
      computedAt: metrics.computedAt,
      hasMissingQuotes: metrics.hasMissingQuotes,
      missingTickers: metrics.missingTickers,
      hasStaleQuotes: metrics.hasStaleQuotes,
      staleTickers: metrics.staleTickers,
      quoteDetails: Object.values(params.quotes).map((q) => ({
        ticker: q.ticker,
        status: q.status,
        asOf: q.asOf,
        ageMinutes: q.ageMinutes,
        marketState: q.marketState,
        source: q.source,
        errorMessage: q.errorMessage
      }))
    }
  };
  const userPrompt = `Analyze this user's portfolio for period ${periodKey} (trigger: ${params.triggerType}).
Use get_verified_portfolio_metrics, get_concentration_analysis, and get_data_freshness_report before writing your final structured JSON analysis.
If the portfolio has zero holdings, explain clearly that no recommendations can be made yet and guide the user to add accounts and holdings first.`;
  const messages = [
    { role: "system", content: SYSTEM_INSTRUCTION },
    { role: "user", content: userPrompt }
  ];
  let parsed = null;
  try {
    const turn1Payload = {
      model,
      messages,
      tools: AGENT_TOOLS,
      tool_choice: "auto",
      temperature: 0.2,
      max_completion_tokens: 1024
    };
    if (model.toLowerCase().includes("gpt-oss")) {
      turn1Payload.reasoning_effort = "low";
    }
    const turn1 = await callGroq(apiKey, turn1Payload);
    const assistantMsg = turn1?.choices?.[0]?.message || {};
    const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];
    if (toolCalls.length > 0) {
      messages.push(sanitizeAssistantMessage(assistantMsg));
      for (const call of toolCalls) {
        const fnName = String(call?.function?.name || "");
        if (fnName && !toolsUsed.includes(fnName)) toolsUsed.push(fnName);
        const output = toolPayloads[fnName] ?? { error: `Unknown tool: ${fnName}` };
        messages.push({
          role: "tool",
          tool_call_id: String(call?.id || fnName),
          content: JSON.stringify(output)
        });
      }
      const turn2Payload = {
        model,
        messages,
        temperature: 0.2,
        max_completion_tokens: 2048,
        response_format: { type: "json_object" }
      };
      if (model.toLowerCase().includes("gpt-oss")) {
        turn2Payload.reasoning_effort = "low";
      }
      const turn2 = await callGroq(apiKey, turn2Payload);
      const rawOutput = String(turn2?.choices?.[0]?.message?.content || "");
      parsed = extractJsonObject(rawOutput);
    } else if (typeof assistantMsg.content === "string" && assistantMsg.content.trim()) {
      try {
        const candidate = extractJsonObject(assistantMsg.content);
        if (candidate?.summary) parsed = candidate;
      } catch {
        parsed = null;
      }
    }
  } catch {
    parsed = null;
  }
  if (!parsed) {
    parsed = await synthesizeFromVerifiedPayloads({
      apiKey,
      model,
      periodKey,
      triggerType: params.triggerType,
      toolPayloads
    });
    toolsUsed = Object.keys(toolPayloads);
  }
  const recommendations = Array.isArray(parsed.recommendations) ? parsed.recommendations.slice(0, 6).map((r) => ({
    title: String(r?.title || "Portfolio review note").slice(0, 140),
    priority: r?.priority === "high" || r?.priority === "medium" || r?.priority === "low" ? r.priority : "medium",
    action: String(r?.action || "").slice(0, 400),
    rationale: String(r?.rationale || "").slice(0, 500),
    basis: String(r?.basis || "").slice(0, 400),
    limitations: String(r?.limitations || "").slice(0, 400)
  })) : [];
  return {
    id: makeDeterministicId("an", idempotencyKey),
    ownerId: params.ownerId,
    periodKey,
    triggerType: params.triggerType,
    model,
    promptVersion: AGENT_PROMPT_VERSION,
    idempotencyKey,
    summary: String(
      parsed.summary || "Portfolio analysis completed using verified holdings and market quotes."
    ).slice(0, 4e3),
    performanceNotes: String(parsed.performanceNotes || "").slice(0, 3e3),
    concentrationNotes: String(parsed.concentrationNotes || "").slice(0, 3e3),
    dataQualityNotes: String(parsed.dataQualityNotes || "").slice(0, 2e3),
    recommendations,
    basisAndLimitations: String(
      parsed.basisAndLimitations || "Analysis uses deterministic server-side metrics and excludes taxes, dividends, outside assets, and trade execution."
    ).slice(0, 2500),
    metricsSnapshot: {
      totalMarketValue: metrics.totalMarketValue,
      totalCostBasis: metrics.totalCostBasis,
      totalUnrealizedGainLoss: metrics.totalUnrealizedGainLoss,
      totalUnrealizedGainLossPct: metrics.totalUnrealizedGainLossPct,
      positionCount: metrics.positionCount,
      lotCount: metrics.lotCount,
      hasMissingQuotes: metrics.hasMissingQuotes,
      hasStaleQuotes: metrics.hasStaleQuotes
    },
    toolsUsed,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/server/mcp.ts
import { z } from "zod";

// src/server/firestoreRest.ts
var BASE_DOC_ROOT = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
var BASE_URL = `https://firestore.googleapis.com/v1/${BASE_DOC_ROOT}`;
function decodeValue(val) {
  if (!val) return void 0;
  if ("stringValue" in val) return val.stringValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("booleanValue" in val) return val.booleanValue;
  if ("timestampValue" in val) return val.timestampValue;
  if ("nullValue" in val) return null;
  if ("arrayValue" in val) {
    return (val.arrayValue.values || []).map((item) => decodeValue(item));
  }
  if ("mapValue" in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = decodeValue(v);
    }
    return out;
  }
  return void 0;
}
function decodeDoc(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = decodeValue(v);
  }
  if (!out.id && doc.name) {
    const parts = doc.name.split("/");
    out.id = parts[parts.length - 1];
  }
  return out;
}
function encodeValue(val) {
  if (val === null || val === void 0) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeValue(item)) } };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      fields[k] = encodeValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}
async function runOwnerQuery(user, collectionId, limitCount) {
  const url = `${BASE_URL}/users/${encodeURIComponent(user.uid)}:runQuery`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${user.idToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: "ownerId" },
            op: "EQUAL",
            value: { stringValue: user.uid }
          }
        },
        limit: limitCount
      }
    })
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Firestore read failed (${resp.status}) for ${collectionId}: ${text.slice(0, 200)}`);
  }
  const rows = await resp.json();
  return rows.filter((r) => Boolean(r.document)).map((r) => decodeDoc(r.document));
}
async function restListAccounts(user) {
  const docs = await runOwnerQuery(user, "accounts", 50);
  return docs.map((d) => ({
    id: String(d.id ?? ""),
    ownerId: String(d.ownerId ?? user.uid),
    name: String(d.name ?? ""),
    type: d.type || "other",
    institution: String(d.institution ?? ""),
    currency: "USD",
    notes: String(d.notes ?? ""),
    createdAt: typeof d.createdAt === "string" ? d.createdAt : void 0,
    updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : void 0
  }));
}
async function restListHoldings(user) {
  const docs = await runOwnerQuery(user, "holdings", 200);
  return docs.map((d) => ({
    id: String(d.id ?? ""),
    ownerId: String(d.ownerId ?? user.uid),
    accountId: String(d.accountId ?? ""),
    ticker: String(d.ticker ?? ""),
    companyName: String(d.companyName ?? d.ticker ?? ""),
    quantity: Number(d.quantity ?? 0),
    purchasePrice: Number(d.purchasePrice ?? 0),
    purchaseDate: String(d.purchaseDate ?? ""),
    fees: Number(d.fees ?? 0),
    notes: String(d.notes ?? ""),
    idempotencyKey: String(d.idempotencyKey ?? d.id ?? ""),
    createdAt: typeof d.createdAt === "string" ? d.createdAt : void 0,
    updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : void 0
  }));
}
async function restGetLatestAnalysis(user) {
  const docs = await runOwnerQuery(user, "analyses", 20);
  if (docs.length === 0) return null;
  const parsed = docs.map((d) => ({
    id: String(d.id ?? ""),
    ownerId: String(d.ownerId ?? user.uid),
    periodKey: String(d.periodKey ?? ""),
    triggerType: d.triggerType || "on_demand",
    model: String(d.model ?? ""),
    promptVersion: String(d.promptVersion ?? ""),
    idempotencyKey: String(d.idempotencyKey ?? ""),
    summary: String(d.summary ?? ""),
    performanceNotes: String(d.performanceNotes ?? ""),
    concentrationNotes: String(d.concentrationNotes ?? ""),
    dataQualityNotes: String(d.dataQualityNotes ?? ""),
    recommendations: Array.isArray(d.recommendations) ? d.recommendations : [],
    basisAndLimitations: String(d.basisAndLimitations ?? ""),
    metricsSnapshot: d.metricsSnapshot ?? {
      totalMarketValue: 0,
      totalCostBasis: 0,
      totalUnrealizedGainLoss: 0,
      totalUnrealizedGainLossPct: 0,
      positionCount: 0,
      lotCount: 0,
      hasMissingQuotes: false,
      hasStaleQuotes: false
    },
    toolsUsed: Array.isArray(d.toolsUsed) ? d.toolsUsed : [],
    createdAt: typeof d.createdAt === "string" ? d.createdAt : void 0
  })).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return parsed[0] || null;
}
async function restUpsertHolding(user, holding) {
  const docName = `${BASE_DOC_ROOT}/users/${user.uid}/holdings/${holding.id}`;
  const getResp = await fetch(`https://firestore.googleapis.com/v1/${docName}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${user.idToken}` }
  });
  const exists = getResp.ok;
  const fields = {
    accountId: encodeValue(holding.accountId),
    ticker: encodeValue(holding.ticker),
    companyName: encodeValue(holding.companyName),
    quantity: encodeValue(holding.quantity),
    purchasePrice: encodeValue(holding.purchasePrice),
    purchaseDate: encodeValue(holding.purchaseDate),
    fees: encodeValue(holding.fees),
    notes: encodeValue(holding.notes),
    idempotencyKey: encodeValue(holding.idempotencyKey)
  };
  if (!exists) {
    fields.id = encodeValue(holding.id);
    fields.ownerId = encodeValue(user.uid);
  }
  const fieldTransforms = exists ? [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }] : [
    { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
    { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
  ];
  const updateMaskPaths = exists ? [
    "accountId",
    "ticker",
    "companyName",
    "quantity",
    "purchasePrice",
    "purchaseDate",
    "fees",
    "notes",
    "idempotencyKey"
  ] : void 0;
  const commitResp = await fetch(`${BASE_URL}:commit`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${user.idToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      writes: [
        {
          update: { name: docName, fields },
          ...updateMaskPaths ? { updateMask: { fieldPaths: updateMaskPaths } } : {},
          updateTransforms: fieldTransforms
        }
      ]
    })
  });
  if (!commitResp.ok) {
    const errText = await commitResp.text();
    throw new Error(
      `Holding write rejected by security rules or validation (${commitResp.status}): ${errText.slice(0, 240)}`
    );
  }
  return { action: exists ? "updated" : "created", holdingId: holding.id };
}

// src/server/mcp.ts
var AddOrUpdateHoldingSchema = z.object({
  accountId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  ticker: z.string().min(1).max(10).transform((v) => normalizeTicker(v)).refine((v) => /^[A-Z0-9.-]{1,10}$/.test(v), "Invalid ticker symbol format"),
  companyName: z.string().max(120).optional(),
  quantity: z.number().finite().positive().max(1e7),
  purchasePrice: z.number().finite().positive().max(1e7),
  purchaseDate: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
  fees: z.number().finite().min(0).max(1e6).default(0),
  notes: z.string().max(400).default(""),
  idempotencyKey: z.string().min(1).max(128).optional()
});
var MCP_TOOLS = [
  {
    name: "get_holdings",
    description: "Retrieve the authenticated user accounts and individual stock purchase lots.",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "get_portfolio_metrics",
    description: "Compute deterministic USD holding, combined-position, account, and portfolio metrics using live market quotes.",
    inputSchema: {
      type: "object",
      properties: {
        refreshQuotes: {
          type: "boolean",
          description: "If true, bypass the 5-minute quote cache."
        }
      }
    }
  },
  {
    name: "get_latest_analysis",
    description: "Retrieve the latest saved monthly or on-demand analysis produced by the portfolio agent.",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "add_or_update_holding",
    description: "Add a new stock lot or idempotently update an existing lot inside one of the authenticated user accounts.",
    inputSchema: {
      type: "object",
      required: ["accountId", "ticker", "quantity", "purchasePrice", "purchaseDate"],
      properties: {
        accountId: { type: "string", description: "Existing account ID owned by the user." },
        ticker: { type: "string", description: "Stock ticker symbol, e.g. GOOGL or AAPL." },
        companyName: { type: "string", description: "Optional company name." },
        quantity: { type: "number", description: "Positive share quantity." },
        purchasePrice: { type: "number", description: "Positive price per share in USD." },
        purchaseDate: { type: "string", description: "YYYY-MM-DD purchase date." },
        fees: { type: "number", description: "Optional non-negative fees in USD." },
        notes: { type: "string", description: "Optional lot notes." },
        idempotencyKey: {
          type: "string",
          description: "Optional key so retries update the same record instead of duplicating."
        }
      }
    }
  }
];
function jsonRpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}
function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}
async function executeMcpTool(user, toolName, rawArgs) {
  try {
    if (toolName === "get_holdings") {
      const [accounts, holdings] = await Promise.all([
        restListAccounts(user),
        restListHoldings(user)
      ]);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { ownerUid: user.uid, accounts, holdings },
              null,
              2
            )
          }
        ]
      };
    }
    if (toolName === "get_portfolio_metrics") {
      const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
      const [accounts, holdings] = await Promise.all([
        restListAccounts(user),
        restListHoldings(user)
      ]);
      const tickers = holdings.map((h) => h.ticker);
      const quotes = await fetchQuotesBatch(tickers, Boolean(args.refreshQuotes));
      const metrics = computePortfolioMetrics(accounts, holdings, quotes);
      return {
        content: [{ type: "text", text: JSON.stringify(metrics, null, 2) }]
      };
    }
    if (toolName === "get_latest_analysis") {
      const latest = await restGetLatestAnalysis(user);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              latest ?? { message: "No saved portfolio analysis found yet." },
              null,
              2
            )
          }
        ]
      };
    }
    if (toolName === "add_or_update_holding") {
      const parsed = AddOrUpdateHoldingSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
            }
          ]
        };
      }
      const data = parsed.data;
      const accounts = await restListAccounts(user);
      const ownsAccount = accounts.some((a) => a.id === data.accountId);
      if (!ownsAccount) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Account "${data.accountId}" was not found in your portfolio. Call get_holdings first to see your valid account IDs.`
            }
          ]
        };
      }
      const idempotencyKey = data.idempotencyKey || `${data.accountId}-${data.ticker}-${data.purchaseDate}-${data.quantity}-${data.purchasePrice}`;
      const holdingId = makeDeterministicId("lot", idempotencyKey);
      const result = await restUpsertHolding(user, {
        id: holdingId,
        accountId: data.accountId,
        ticker: data.ticker,
        companyName: data.companyName || data.ticker,
        quantity: data.quantity,
        purchasePrice: data.purchasePrice,
        purchaseDate: data.purchaseDate,
        fees: data.fees,
        notes: data.notes,
        idempotencyKey
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: result.action,
                holdingId: result.holdingId,
                ticker: data.ticker,
                accountId: data.accountId,
                quantity: data.quantity,
                purchasePrice: data.purchasePrice,
                idempotencyKey
              },
              null,
              2
            )
          }
        ]
      };
    }
    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${toolName}` }]
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: err instanceof Error ? err.message : "Tool execution failed."
        }
      ]
    };
  }
}
async function handleMcpRequest(req, res) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json(
      jsonRpcError(
        req.body?.id ?? null,
        -32001,
        "Missing Authorization: Bearer <Firebase ID Token> header."
      )
    );
    return;
  }
  let user;
  try {
    user = await verifyFirebaseIdToken(token);
  } catch (err) {
    res.status(401).json(
      jsonRpcError(
        req.body?.id ?? null,
        -32001,
        err instanceof Error ? err.message : "Invalid authentication token."
      )
    );
    return;
  }
  const body = req.body;
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    res.status(400).json(jsonRpcError(body?.id ?? null, -32600, "Invalid JSON-RPC 2.0 request."));
    return;
  }
  const { id, method, params } = body;
  if (method === "initialize") {
    res.json(
      jsonRpcResult(id, {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: {
          name: "meridian-portfolio-mcp",
          version: "1.0.0"
        }
      })
    );
    return;
  }
  if (method === "notifications/initialized") {
    res.status(204).end();
    return;
  }
  if (method === "ping") {
    res.json(jsonRpcResult(id, {}));
    return;
  }
  if (method === "tools/list") {
    res.json(jsonRpcResult(id, { tools: MCP_TOOLS }));
    return;
  }
  if (method === "tools/call") {
    const toolName = typeof params?.name === "string" ? params.name : "";
    const args = params?.arguments ?? {};
    const result = await executeMcpTool(user, toolName, args);
    res.json(jsonRpcResult(id, result));
    return;
  }
  res.status(404).json(jsonRpcError(id, -32601, `Method not found: ${method}`));
}

// server.ts
var PORT = Number(process.env.PORT || 3e3);
var AnalyzeBodySchema = z2.object({
  accounts: z2.array(
    z2.object({
      id: z2.string().min(1).max(64),
      ownerId: z2.string().min(1).max(128),
      name: z2.string().min(1).max(80),
      type: z2.enum(["taxable", "roth_ira", "traditional_ira", "401k", "hsa", "other"]),
      institution: z2.string().max(80),
      currency: z2.literal("USD"),
      notes: z2.string().max(300)
    })
  ).max(50),
  holdings: z2.array(
    z2.object({
      id: z2.string().min(1).max(128),
      ownerId: z2.string().min(1).max(128),
      accountId: z2.string().min(1).max(64),
      ticker: z2.string().min(1).max(10),
      companyName: z2.string().max(120),
      quantity: z2.number().finite().positive().max(1e7),
      purchasePrice: z2.number().finite().positive().max(1e7),
      purchaseDate: z2.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
      fees: z2.number().finite().min(0).max(1e6),
      notes: z2.string().max(400),
      idempotencyKey: z2.string().max(128)
    })
  ).max(200),
  triggerType: z2.enum(["monthly", "on_demand"]).default("on_demand"),
  idempotencyKey: z2.string().min(1).max(128).optional()
});
async function startServer() {
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "1mb" }));
  app.get("/api/health", (_req, res) => {
    const finnhubReady = Boolean((process.env.FINNHUB_API_KEY || "").trim());
    const groqReady = Boolean((process.env.GROQ_API_KEY || "").trim());
    res.json({
      status: "ok",
      provider: finnhubReady ? "Finnhub" : "Finnhub (fallback: Yahoo Finance)",
      finnhubConfigured: finnhubReady,
      groqConfigured: groqReady,
      aiProvider: "Groq",
      aiModel: process.env.GROQ_MODEL || "openai/gpt-oss-20b",
      limits: PROVIDER_LIMITS_NOTE
    });
  });
  app.get("/api/market/quotes", async (req, res) => {
    const raw = typeof req.query.tickers === "string" ? req.query.tickers : "";
    const force = req.query.refresh === "1" || req.query.refresh === "true";
    const tickers = raw.split(",").map((t) => normalizeTicker(t)).filter((t) => t.length > 0 && isValidTickerSymbol(t)).slice(0, 25);
    if (tickers.length === 0) {
      res.status(400).json({ error: "Provide at least one valid ticker symbol." });
      return;
    }
    try {
      const quotes = await fetchQuotesBatch(tickers, force);
      res.json({
        quotes,
        fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
        limits: PROVIDER_LIMITS_NOTE
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : "Market data request failed."
      });
    }
  });
  app.get("/api/market/history/:ticker", async (req, res) => {
    const ticker = normalizeTicker(req.params.ticker || "");
    const range = typeof req.query.range === "string" ? req.query.range : "6mo";
    if (!isValidTickerSymbol(ticker)) {
      res.status(400).json({ error: "Invalid ticker symbol." });
      return;
    }
    const result = await fetchHistory(ticker, range);
    if (result.error && result.points.length === 0) {
      res.status(502).json(result);
      return;
    }
    res.json(result);
  });
  app.get("/api/market/search", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    if (!q.trim()) {
      res.json({ results: [] });
      return;
    }
    const results = await searchTickers(q);
    res.json({ results });
  });
  app.post(
    "/api/agent/analyze",
    requireFirebaseAuth,
    async (req, res) => {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: "Authentication required." });
        return;
      }
      const parsed = AnalyzeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid portfolio payload.",
          details: parsed.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message
          }))
        });
        return;
      }
      const accounts = parsed.data.accounts.filter(
        (a) => a.ownerId === user.uid
      );
      const holdings = parsed.data.holdings.filter(
        (h) => h.ownerId === user.uid
      );
      if (holdings.length !== parsed.data.holdings.length) {
        res.status(403).json({
          error: "Ownership mismatch detected. You may only analyze your own portfolio."
        });
        return;
      }
      try {
        const tickers = holdings.map((h) => normalizeTicker(h.ticker));
        const quotes = tickers.length > 0 ? await fetchQuotesBatch(tickers, false) : {};
        const analysis = await runPortfolioAgentAnalysis({
          ownerId: user.uid,
          accounts,
          holdings,
          quotes,
          triggerType: parsed.data.triggerType,
          idempotencyKey: parsed.data.idempotencyKey
        });
        res.json({ analysis });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Agent analysis failed.";
        const status = message.includes("GROQ_API_KEY") ? 503 : 500;
        res.status(status).json({ error: message });
      }
    }
  );
  app.get("/api/docs/readme", (_req, res) => {
    try {
      const readmePath = path2.resolve(process.cwd(), "README.md");
      const content = fs2.readFileSync(readmePath, "utf-8");
      res.type("text/plain").send(content);
    } catch {
      res.status(404).json({ error: "README.md not found." });
    }
  });
  app.post("/mcp", handleMcpRequest);
  app.get("/mcp", (_req, res) => {
    res.json({
      name: "meridian-portfolio-mcp",
      version: "1.0.0",
      protocolVersion: "2025-03-26",
      transport: "streamable-http",
      auth: "Authorization: Bearer <Firebase ID Token>",
      endpoint: "/mcp"
    });
  });
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path2.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path2.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Meridian Portfolio Ledger listening on http://localhost:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
