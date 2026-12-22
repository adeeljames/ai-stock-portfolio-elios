import type {
  FavoriteTicker,
  HoldingLot,
  PortfolioAccount,
  PortfolioAnalysis,
} from '../types/portfolio.ts';

export const SAMPLE_ACCOUNTS: PortfolioAccount[] = [
  {
    id: 'acc-taxable-brokerage',
    ownerId: 'sample-viewer',
    name: 'Individual Brokerage',
    type: 'taxable',
    institution: 'Fidelity',
    currency: 'USD',
    notes: 'Long-term taxable equities held for compounding.',
    createdAt: '2024-02-10T14:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  },
  {
    id: 'acc-roth-ira',
    ownerId: 'sample-viewer',
    name: 'Roth IRA',
    type: 'roth_ira',
    institution: 'Vanguard',
    currency: 'USD',
    notes: 'Tax-advantaged retirement account focused on core growth.',
    createdAt: '2023-04-15T14:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  },
  {
    id: 'acc-401k-plan',
    ownerId: 'sample-viewer',
    name: 'Employer 401(k)',
    type: '401k',
    institution: 'Charles Schwab',
    currency: 'USD',
    notes: 'Self-directed brokerage window inside workplace plan.',
    createdAt: '2022-09-01T14:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  },
];

export const SAMPLE_HOLDINGS: HoldingLot[] = [
  {
    id: 'lot-googl-taxable-1',
    ownerId: 'sample-viewer',
    accountId: 'acc-taxable-brokerage',
    ticker: 'GOOGL',
    companyName: 'Alphabet Inc.',
    quantity: 45,
    purchasePrice: 138.5,
    purchaseDate: '2024-03-14',
    fees: 4.95,
    notes: 'Initial taxable Alphabet position.',
    idempotencyKey: 'sample-lot-googl-taxable-1',
  },
  {
    id: 'lot-googl-roth-1',
    ownerId: 'sample-viewer',
    accountId: 'acc-roth-ira',
    ticker: 'GOOGL',
    companyName: 'Alphabet Inc.',
    quantity: 30,
    purchasePrice: 164.2,
    purchaseDate: '2025-01-22',
    fees: 0,
    notes: 'Added in Roth IRA after pullback.',
    idempotencyKey: 'sample-lot-googl-roth-1',
  },
  {
    id: 'lot-aapl-taxable-1',
    ownerId: 'sample-viewer',
    accountId: 'acc-taxable-brokerage',
    ticker: 'AAPL',
    companyName: 'Apple Inc.',
    quantity: 38,
    purchasePrice: 179.4,
    purchaseDate: '2024-05-08',
    fees: 4.95,
    notes: 'Core Apple lot purchased post-earnings.',
    idempotencyKey: 'sample-lot-aapl-taxable-1',
  },
  {
    id: 'lot-aapl-401k-1',
    ownerId: 'sample-viewer',
    accountId: 'acc-401k-plan',
    ticker: 'AAPL',
    companyName: 'Apple Inc.',
    quantity: 22,
    purchasePrice: 208.15,
    purchaseDate: '2025-07-11',
    fees: 0,
    notes: 'Additional Apple shares in workplace retirement account.',
    idempotencyKey: 'sample-lot-aapl-401k-1',
  },
  {
    id: 'lot-voo-roth-1',
    ownerId: 'sample-viewer',
    accountId: 'acc-roth-ira',
    ticker: 'VOO',
    companyName: 'Vanguard S&P 500 ETF',
    quantity: 12,
    purchasePrice: 468.0,
    purchaseDate: '2024-11-04',
    fees: 0,
    notes: 'Broad market anchor to balance single-stock holdings.',
    idempotencyKey: 'sample-lot-voo-roth-1',
  },
];

export const SAMPLE_FAVORITES: FavoriteTicker[] = [
  {
    ticker: 'GOOGL',
    ownerId: 'sample-viewer',
    companyName: 'Alphabet Inc.',
    sector: 'Communication Services',
    notes: 'Watch cloud margin expansion and search advertising resilience.',
  },
  {
    ticker: 'AAPL',
    ownerId: 'sample-viewer',
    companyName: 'Apple Inc.',
    sector: 'Information Technology',
    notes: 'Track services revenue share and gross margin trends.',
  },
  {
    ticker: 'MSFT',
    ownerId: 'sample-viewer',
    companyName: 'Microsoft Corporation',
    sector: 'Information Technology',
    notes: 'Candidate for diversifying mega-cap software exposure.',
  },
  {
    ticker: 'VOO',
    ownerId: 'sample-viewer',
    companyName: 'Vanguard S&P 500 ETF',
    sector: 'Broad Market Index',
    notes: 'Benchmark ETF used for core diversification.',
  },
];

export const SAMPLE_ANALYSIS: PortfolioAnalysis = {
  id: 'sample-analysis-2026-12',
  ownerId: 'sample-viewer',
  periodKey: '2026-12',
  triggerType: 'monthly',
  model: 'gemini-helium',
  promptVersion: 'v1.2',
  idempotencyKey: 'sample-analysis-2026-12',
  summary:
    'This fictional sample portfolio holds 5 purchase lots across 3 accounts (Individual Brokerage, Roth IRA, and Employer 401(k)), combining positions in Alphabet (GOOGL), Apple (AAPL), and the Vanguard S&P 500 ETF (VOO). Live market prices are fetched from Yahoo Finance when you view the dashboard; run the live agent after signing in with Google to generate a fresh grounded monthly review on your exact balances.',
  performanceNotes:
    'Alphabet and Apple lots were acquired across separate dates and tax wrappers, producing distinct per-lot cost bases while sharing one combined ticker exposure. Review the Combined Positions table to compare weighted average entry cost against live quotes.',
  concentrationNotes:
    'Two individual technology-oriented issuers (GOOGL and AAPL) drive the majority of equity exposure. Because S&P 500 index funds like VOO also hold Alphabet and Apple as top components, effective look-through concentration is higher than the direct share weights alone.',
  dataQualityNotes:
    'Sample mode displays fictional account and lot records paired with live market quotes when reachable. Sign in with Google to save your own holdings, persist price history snapshots, and run the Gemini analysis agent on demand.',
  recommendations: [
    {
      title: 'Monitor combined issuer weight across tax wrappers',
      priority: 'high',
      action:
        'Review total GOOGL and AAPL allocation across Taxable, Roth IRA, and 401(k) accounts before adding new shares.',
      rationale:
        'Holding the same ticker in multiple accounts can obscure total single-issuer risk when reviewing accounts individually.',
      basis: 'Combined ticker weights computed deterministically in the portfolio engine.',
      limitations: 'Does not account for look-through overlap inside VOO or tax-loss harvesting impacts.',
    },
    {
      title: 'Broaden diversification with new contributions',
      priority: 'medium',
      action:
        'Direct upcoming retirement contributions toward broad-market index exposure rather than increasing top single-stock positions.',
      rationale:
        'Adding to diversified holdings reduces dependence on two issuers without triggering taxable capital gains on existing lots.',
      basis: 'Account mix shows Taxable Brokerage holds the oldest low-basis lots.',
      limitations: 'Excludes outside cash reserves, bonds, real estate, and personal risk tolerance.',
    },
    {
      title: 'Verify quote freshness before rebalancing decisions',
      priority: 'low',
      action:
        'Refresh market quotes during regular exchange hours before making external brokerage decisions.',
      rationale:
        'After-hours, weekend, or cached prices may differ from live execution quotes.',
      basis: 'Market data refresh metadata attached to every quote timestamp.',
      limitations: 'Trade execution is intentionally outside the scope of this application.',
    },
  ],
  basisAndLimitations:
    'Recommendations are educational and informational only. Calculations are performed deterministically in USD using lot-level cost basis plus recorded fees, excluding dividends, taxes, and realized gains. This application does not provide licensed financial advice and cannot execute trades.',
  metricsSnapshot: {
    totalMarketValue: 0,
    totalCostBasis: 28180.9,
    totalUnrealizedGainLoss: 0,
    totalUnrealizedGainLossPct: 0,
    positionCount: 3,
    lotCount: 5,
    hasMissingQuotes: false,
    hasStaleQuotes: false,
  },
  toolsUsed: [
    'get_verified_portfolio_metrics',
    'get_concentration_analysis',
    'get_data_freshness_report',
  ],
  createdAt: '2026-12-01T09:00:00.000Z',
};
