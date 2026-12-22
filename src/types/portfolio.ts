export type AccountType =
  | 'taxable'
  | 'roth_ira'
  | 'traditional_ira'
  | '401k'
  | 'hsa'
  | 'other';

export interface PortfolioAccount {
  id: string;
  ownerId: string;
  name: string;
  type: AccountType;
  institution: string;
  currency: 'USD';
  notes: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface HoldingLot {
  id: string;
  ownerId: string;
  accountId: string;
  ticker: string;
  companyName: string;
  quantity: number;
  purchasePrice: number;
  purchaseDate: string; // YYYY-MM-DD
  fees: number;
  notes: string;
  idempotencyKey: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface FavoriteTicker {
  ticker: string;
  ownerId: string;
  companyName: string;
  sector: string;
  notes: string;
  addedAt?: string;
}

export type QuoteStatus = 'fresh' | 'stale' | 'unavailable';

export interface MarketQuote {
  ticker: string;
  companyName: string;
  price: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  currency: string;
  exchange: string;
  marketState: string;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  volume: number | null;
  source: string;
  status: QuoteStatus;
  asOf: string;
  fetchedAt: string;
  ageMinutes: number | null;
  errorMessage?: string;
}

export interface PriceHistoryPoint {
  date: string;
  close: number;
  high?: number;
  low?: number;
  volume?: number;
}

export interface PriceSnapshot {
  id: string;
  ownerId: string;
  ticker: string;
  price: number;
  previousClose: number;
  changePercent: number;
  currency: string;
  source: string;
  status: QuoteStatus;
  asOf: string;
  recordedAt?: string;
}

export interface LotMetric {
  holding: HoldingLot;
  accountName: string;
  accountType: AccountType;
  currentPrice: number | null;
  quoteStatus: QuoteStatus;
  quoteAsOf: string | null;
  costBasis: number; // quantity * purchasePrice + fees
  marketValue: number | null;
  unrealizedGainLoss: number | null;
  unrealizedGainLossPct: number | null;
  portfolioWeightPct: number | null;
  dayChange: number | null;
}

export interface CombinedPosition {
  ticker: string;
  companyName: string;
  lotCount: number;
  accountIds: string[];
  accountNames: string[];
  totalQuantity: number;
  totalFees: number;
  totalCostBasis: number;
  weightedAvgCost: number;
  currentPrice: number | null;
  quoteStatus: QuoteStatus;
  quoteAsOf: string | null;
  marketValue: number | null;
  unrealizedGainLoss: number | null;
  unrealizedGainLossPct: number | null;
  portfolioWeightPct: number | null;
  dayChange: number | null;
  concentrationFlag: 'high' | 'elevated' | 'normal' | 'unknown';
}

export interface AccountSummary {
  account: PortfolioAccount;
  lotCount: number;
  totalCostBasis: number;
  marketValue: number;
  unrealizedGainLoss: number;
  unrealizedGainLossPct: number;
  portfolioWeightPct: number;
  hasMissingQuotes: boolean;
}

export interface PortfolioMetrics {
  currency: 'USD';
  computedAt: string;
  lotCount: number;
  accountCount: number;
  positionCount: number;
  totalCostBasis: number;
  pricedCostBasis: number;
  totalMarketValue: number;
  totalUnrealizedGainLoss: number;
  totalUnrealizedGainLossPct: number;
  totalDayChange: number;
  hasMissingQuotes: boolean;
  hasStaleQuotes: boolean;
  missingTickers: string[];
  staleTickers: string[];
  concentrationAlerts: Array<{
    ticker: string;
    weightPct: number;
    level: 'high' | 'elevated';
    message: string;
  }>;
  lots: LotMetric[];
  combinedPositions: CombinedPosition[];
  accountSummaries: AccountSummary[];
  assumptions: string[];
}

export interface AgentRecommendation {
  title: string;
  priority: 'high' | 'medium' | 'low';
  action: string;
  rationale: string;
  basis: string;
  limitations: string;
}

export interface PortfolioAnalysis {
  id: string;
  ownerId: string;
  periodKey: string;
  triggerType: 'monthly' | 'on_demand';
  model: string;
  promptVersion: string;
  idempotencyKey: string;
  summary: string;
  performanceNotes: string;
  concentrationNotes: string;
  dataQualityNotes: string;
  recommendations: AgentRecommendation[];
  basisAndLimitations: string;
  metricsSnapshot: {
    totalMarketValue: number;
    totalCostBasis: number;
    totalUnrealizedGainLoss: number;
    totalUnrealizedGainLossPct: number;
    positionCount: number;
    lotCount: number;
    hasMissingQuotes: boolean;
    hasStaleQuotes: boolean;
  };
  toolsUsed: string[];
  createdAt?: string;
}

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  taxable: 'Taxable Brokerage',
  roth_ira: 'Roth IRA',
  traditional_ira: 'Traditional IRA',
  '401k': '401(k)',
  hsa: 'HSA',
  other: 'Other Account',
};

export const CALCULATION_ASSUMPTIONS: string[] = [
  'Reporting currency is USD across all accounts and valuations.',
  'Lot cost basis equals (quantity × purchase price) + recorded purchase fees.',
  'Combined position average cost is total lot cost basis divided by total shares across accounts.',
  'Unrealized gain/loss reflects price return only; dividends, taxes, and realized sales are excluded.',
  'Concentration flags trigger at 25% (elevated) and 40% (high) of priced portfolio market value.',
  'Lots with unavailable market quotes are excluded from market-value totals and flagged explicitly.',
];

export type ActiveTab =
  | 'overview'
  | 'holdings'
  | 'research'
  | 'agent'
  | 'mcp'
  | 'docs';
