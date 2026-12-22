import {
  ACCOUNT_TYPE_LABELS,
  CALCULATION_ASSUMPTIONS,
  type AccountSummary,
  type CombinedPosition,
  type HoldingLot,
  type LotMetric,
  type MarketQuote,
  type PortfolioAccount,
  type PortfolioMetrics,
} from '../types/portfolio.ts';

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

export function normalizeTicker(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidTickerSymbol(ticker: string): boolean {
  return /^[A-Z0-9.-]{1,10}$/.test(normalizeTicker(ticker));
}

export function makeDeterministicId(prefix: string, rawKey: string): string {
  const cleaned = rawKey
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return `${prefix}-${cleaned || 'item'}`.slice(0, 128);
}

/**
 * Computes all holding, combined-position, account, and portfolio metrics
 * deterministically from stored accounts, holding lots, and fetched market quotes.
 * No estimates or invented fallback prices are ever substituted when quotes are missing.
 */
export function computePortfolioMetrics(
  accounts: PortfolioAccount[],
  holdings: HoldingLot[],
  quotes: Record<string, MarketQuote>,
  computedAt: string = new Date().toISOString()
): PortfolioMetrics {
  const accountMap = new Map<string, PortfolioAccount>();
  for (const acc of accounts) {
    accountMap.set(acc.id, acc);
  }

  let totalCostBasis = 0;
  let pricedCostBasis = 0;
  let totalMarketValue = 0;
  let totalDayChange = 0;

  const missingSet = new Set<string>();
  const staleSet = new Set<string>();

  const preliminaryLots: LotMetric[] = holdings.map((holding) => {
    const ticker = normalizeTicker(holding.ticker);
    const quote = quotes[ticker];
    const account = accountMap.get(holding.accountId);
    const costBasis = round2(holding.quantity * holding.purchasePrice + (holding.fees || 0));
    totalCostBasis += costBasis;

    const hasPrice = Boolean(quote && quote.price !== null && quote.status !== 'unavailable');
    const currentPrice = hasPrice && quote ? quote.price : null;
    const quoteStatus = quote ? quote.status : 'unavailable';
    const quoteAsOf = quote ? quote.asOf : null;

    if (!hasPrice) {
      missingSet.add(ticker);
    } else if (quoteStatus === 'stale') {
      staleSet.add(ticker);
    }

    const marketValue =
      currentPrice !== null ? round2(holding.quantity * currentPrice) : null;
    const unrealizedGainLoss =
      marketValue !== null ? round2(marketValue - costBasis) : null;
    const unrealizedGainLossPct =
      unrealizedGainLoss !== null && costBasis > 0
        ? round2((unrealizedGainLoss / costBasis) * 100)
        : null;
    const dayChange =
      quote && quote.change !== null && hasPrice
        ? round2(holding.quantity * quote.change)
        : null;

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
      accountType: account ? account.type : 'other',
      currentPrice,
      quoteStatus,
      quoteAsOf,
      costBasis,
      marketValue,
      unrealizedGainLoss,
      unrealizedGainLossPct,
      portfolioWeightPct: null,
      dayChange,
    };
  });

  totalCostBasis = round2(totalCostBasis);
  pricedCostBasis = round2(pricedCostBasis);
  totalMarketValue = round2(totalMarketValue);
  totalDayChange = round2(totalDayChange);

  // Assign portfolio weight to each lot
  const lots: LotMetric[] = preliminaryLots.map((lot) => ({
    ...lot,
    portfolioWeightPct:
      lot.marketValue !== null && totalMarketValue > 0
        ? round2((lot.marketValue / totalMarketValue) * 100)
        : null,
  }));

  // Combine positions across accounts
  const byTicker = new Map<string, LotMetric[]>();
  for (const lot of lots) {
    const t = lot.holding.ticker;
    const existing = byTicker.get(t);
    if (existing) {
      existing.push(lot);
    } else {
      byTicker.set(t, [lot]);
    }
  }

  const combinedPositions: CombinedPosition[] = [];
  for (const [ticker, group] of byTicker.entries()) {
    const quote = quotes[ticker];
    const totalQuantity = round4(
      group.reduce((sum, item) => sum + item.holding.quantity, 0)
    );
    const totalFees = round2(
      group.reduce((sum, item) => sum + (item.holding.fees || 0), 0)
    );
    const groupCostBasis = round2(group.reduce((sum, item) => sum + item.costBasis, 0));
    const weightedAvgCost =
      totalQuantity > 0 ? round2(groupCostBasis / totalQuantity) : 0;

    const accountIds = Array.from(new Set(group.map((g) => g.holding.accountId)));
    const accountNames = Array.from(new Set(group.map((g) => g.accountName)));
    const hasPrice = Boolean(quote && quote.price !== null && quote.status !== 'unavailable');
    const currentPrice = hasPrice && quote ? quote.price : null;
    const marketValue =
      currentPrice !== null ? round2(totalQuantity * currentPrice) : null;
    const unrealizedGainLoss =
      marketValue !== null ? round2(marketValue - groupCostBasis) : null;
    const unrealizedGainLossPct =
      unrealizedGainLoss !== null && groupCostBasis > 0
        ? round2((unrealizedGainLoss / groupCostBasis) * 100)
        : null;
    const portfolioWeightPct =
      marketValue !== null && totalMarketValue > 0
        ? round2((marketValue / totalMarketValue) * 100)
        : null;
    const dayChange =
      quote && quote.change !== null && hasPrice
        ? round2(totalQuantity * quote.change)
        : null;

    let concentrationFlag: CombinedPosition['concentrationFlag'] = 'unknown';
    if (portfolioWeightPct !== null) {
      if (portfolioWeightPct >= 40) concentrationFlag = 'high';
      else if (portfolioWeightPct >= 25) concentrationFlag = 'elevated';
      else concentrationFlag = 'normal';
    }

    combinedPositions.push({
      ticker,
      companyName:
        quote?.companyName || group[0]?.holding.companyName || ticker,
      lotCount: group.length,
      accountIds,
      accountNames,
      totalQuantity,
      totalFees,
      totalCostBasis: groupCostBasis,
      weightedAvgCost,
      currentPrice,
      quoteStatus: quote ? quote.status : 'unavailable',
      quoteAsOf: quote ? quote.asOf : null,
      marketValue,
      unrealizedGainLoss,
      unrealizedGainLossPct,
      portfolioWeightPct,
      dayChange,
      concentrationFlag,
    });
  }

  combinedPositions.sort((a, b) => {
    const valA = a.marketValue ?? -1;
    const valB = b.marketValue ?? -1;
    return valB - valA;
  });

  // Summarize by account
  const accountSummaries: AccountSummary[] = accounts.map((account) => {
    const accountLots = lots.filter((l) => l.holding.accountId === account.id);
    const accCostBasis = round2(accountLots.reduce((s, l) => s + l.costBasis, 0));
    const accPricedCost = round2(
      accountLots
        .filter((l) => l.marketValue !== null)
        .reduce((s, l) => s + l.costBasis, 0)
    );
    const accMarketValue = round2(
      accountLots.reduce((s, l) => s + (l.marketValue ?? 0), 0)
    );
    const accGainLoss = round2(accMarketValue - accPricedCost);
    const accGainLossPct =
      accPricedCost > 0 ? round2((accGainLoss / accPricedCost) * 100) : 0;
    const accWeight =
      totalMarketValue > 0 ? round2((accMarketValue / totalMarketValue) * 100) : 0;

    return {
      account,
      lotCount: accountLots.length,
      totalCostBasis: accCostBasis,
      marketValue: accMarketValue,
      unrealizedGainLoss: accGainLoss,
      unrealizedGainLossPct: accGainLossPct,
      portfolioWeightPct: accWeight,
      hasMissingQuotes: accountLots.some((l) => l.marketValue === null),
    };
  });

  const totalUnrealizedGainLoss = round2(totalMarketValue - pricedCostBasis);
  const totalUnrealizedGainLossPct =
    pricedCostBasis > 0
      ? round2((totalUnrealizedGainLoss / pricedCostBasis) * 100)
      : 0;

  const concentrationAlerts = combinedPositions
    .filter((pos) => pos.concentrationFlag === 'high' || pos.concentrationFlag === 'elevated')
    .map((pos) => ({
      ticker: pos.ticker,
      weightPct: pos.portfolioWeightPct ?? 0,
      level: pos.concentrationFlag === 'high' ? ('high' as const) : ('elevated' as const),
      message:
        pos.concentrationFlag === 'high'
          ? `${pos.ticker} represents ${pos.portfolioWeightPct?.toFixed(1)}% of priced portfolio value (above the 40% high-concentration threshold).`
          : `${pos.ticker} represents ${pos.portfolioWeightPct?.toFixed(1)}% of priced portfolio value (above the 25% elevated-concentration threshold).`,
    }));

  return {
    currency: 'USD',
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
    assumptions: CALCULATION_ASSUMPTIONS,
  };
}

export function formatCurrency(value: number | null | undefined, showSign = false): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return 'N/A';
  }
  const abs = Math.abs(value);
  const formatted = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(abs);
  if (value < 0) return `-${formatted}`;
  if (showSign && value > 0) return `+${formatted}`;
  return formatted;
}

export function formatPercent(value: number | null | undefined, showSign = true): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return 'N/A';
  }
  const sign = showSign && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function formatShares(value: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  }).format(value);
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Unavailable';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function currentMonthKey(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}
