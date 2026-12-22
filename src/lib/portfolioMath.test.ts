import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePortfolioMetrics,
  isValidTickerSymbol,
  makeDeterministicId,
  normalizeTicker,
} from './portfolioMath.ts';
import type { HoldingLot, MarketQuote, PortfolioAccount } from '../types/portfolio.ts';

const accounts: PortfolioAccount[] = [
  {
    id: 'acc-1',
    ownerId: 'u1',
    name: 'Individual Brokerage',
    type: 'taxable',
    institution: 'Fidelity',
    currency: 'USD',
    notes: '',
  },
  {
    id: 'acc-2',
    ownerId: 'u1',
    name: 'Roth IRA',
    type: 'roth_ira',
    institution: 'Vanguard',
    currency: 'USD',
    notes: '',
  },
];

const sampleLots: HoldingLot[] = [
  {
    id: 'lot-1',
    ownerId: 'u1',
    accountId: 'acc-1',
    ticker: 'GOOGL',
    companyName: 'Alphabet Inc.',
    quantity: 10,
    purchasePrice: 100,
    purchaseDate: '2024-01-10',
    fees: 5,
    notes: '',
    idempotencyKey: 'k1',
  },
  {
    id: 'lot-2',
    ownerId: 'u1',
    accountId: 'acc-2',
    ticker: 'googl',
    companyName: 'Alphabet Inc.',
    quantity: 10,
    purchasePrice: 150,
    purchaseDate: '2024-06-10',
    fees: 0,
    notes: '',
    idempotencyKey: 'k2',
  },
  {
    id: 'lot-3',
    ownerId: 'u1',
    accountId: 'acc-1',
    ticker: 'AAPL',
    companyName: 'Apple Inc.',
    quantity: 5,
    purchasePrice: 200,
    purchaseDate: '2024-07-01',
    fees: 0,
    notes: '',
    idempotencyKey: 'k3',
  },
];

const makeQuote = (
  ticker: string,
  price: number | null,
  status: MarketQuote['status'] = 'fresh',
  change: number | null = 1.5
): MarketQuote => ({
  ticker,
  companyName: ticker === 'GOOGL' ? 'Alphabet Inc.' : 'Apple Inc.',
  price,
  previousClose: price !== null && change !== null ? price - change : null,
  change,
  changePercent: price && change ? Number(((change / (price - change)) * 100).toFixed(2)) : null,
  currency: 'USD',
  exchange: 'NASDAQ',
  marketState: 'REGULAR',
  fiftyTwoWeekHigh: price ? price * 1.2 : null,
  fiftyTwoWeekLow: price ? price * 0.8 : null,
  dayHigh: price,
  dayLow: price,
  volume: 1000000,
  source: 'Yahoo Finance',
  status,
  asOf: '2026-12-21T20:00:00.000Z',
  fetchedAt: '2026-12-21T20:00:00.000Z',
  ageMinutes: status === 'stale' ? 45 : 1,
});

test('computes lot cost basis including fees and combined positions across accounts', () => {
  const metrics = computePortfolioMetrics(accounts, sampleLots, {
    GOOGL: makeQuote('GOOGL', 180, 'fresh', 2),
    AAPL: makeQuote('AAPL', 220, 'fresh', -1),
  });

  // Lot 1 cost: 10*100+5=1005, Lot 2 cost: 10*150=1500, Lot 3 cost: 5*200=1000
  assert.equal(metrics.totalCostBasis, 3505);
  // GOOGL value: 20*180=3600, AAPL value: 5*220=1100 => 4700
  assert.equal(metrics.totalMarketValue, 4700);
  assert.equal(metrics.totalUnrealizedGainLoss, 1195);
  assert.equal(metrics.totalUnrealizedGainLossPct, 34.09);
  assert.equal(metrics.positionCount, 2);
  assert.equal(metrics.lotCount, 3);

  const googl = metrics.combinedPositions.find((p) => p.ticker === 'GOOGL');
  assert.ok(googl);
  assert.equal(googl.totalQuantity, 20);
  assert.equal(googl.totalCostBasis, 2505);
  assert.equal(googl.weightedAvgCost, 125.25);
  assert.equal(googl.accountNames.length, 2);
  assert.equal(googl.concentrationFlag, 'high');
  assert.equal(metrics.concentrationAlerts.length, 1);
  assert.equal(metrics.concentrationAlerts[0].ticker, 'GOOGL');
});

test('handles missing and stale quotes honestly without fabricating prices', () => {
  const metrics = computePortfolioMetrics(accounts, sampleLots, {
    GOOGL: makeQuote('GOOGL', 180, 'stale', 0),
    // AAPL intentionally omitted
  });

  assert.equal(metrics.hasStaleQuotes, true);
  assert.deepEqual(metrics.staleTickers, ['GOOGL']);
  assert.equal(metrics.hasMissingQuotes, true);
  assert.deepEqual(metrics.missingTickers, ['AAPL']);

  // Only GOOGL is included in pricedCostBasis and totalMarketValue
  assert.equal(metrics.totalCostBasis, 3505);
  assert.equal(metrics.pricedCostBasis, 2505);
  assert.equal(metrics.totalMarketValue, 3600);
  assert.equal(metrics.totalUnrealizedGainLoss, 1095);

  const aapl = metrics.combinedPositions.find((p) => p.ticker === 'AAPL');
  assert.ok(aapl);
  assert.equal(aapl.marketValue, null);
  assert.equal(aapl.unrealizedGainLoss, null);
  assert.equal(aapl.concentrationFlag, 'unknown');
});

test('handles empty portfolio cleanly with zero division protection', () => {
  const metrics = computePortfolioMetrics([], [], {});
  assert.equal(metrics.totalCostBasis, 0);
  assert.equal(metrics.totalMarketValue, 0);
  assert.equal(metrics.totalUnrealizedGainLossPct, 0);
  assert.equal(metrics.hasMissingQuotes, false);
  assert.equal(metrics.concentrationAlerts.length, 0);
});

test('normalizes tickers, validates symbols, and creates deterministic idempotent IDs', () => {
  assert.equal(normalizeTicker('  brk.b '), 'BRK.B');
  assert.equal(isValidTickerSymbol('GOOGL'), true);
  assert.equal(isValidTickerSymbol('BRK.B'), true);
  assert.equal(isValidTickerSymbol('AAPL; DROP'), false);
  assert.equal(isValidTickerSymbol(''), false);

  const id1 = makeDeterministicId('lot', 'acc-1-GOOGL-2024-03-14');
  const id2 = makeDeterministicId('lot', 'acc-1-GOOGL-2024-03-14');
  assert.equal(id1, id2);
  assert.match(id1, /^[a-z0-9_-]+$/);
});
