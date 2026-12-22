import React from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  RefreshCw,
  Plus,
  Database,
} from 'lucide-react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts';
import {
  formatCurrency,
  formatPercent,
  formatShares,
  formatTimestamp,
} from '../lib/portfolioMath.ts';
import {
  ACCOUNT_TYPE_LABELS,
  type ActiveTab,
  type MarketQuote,
  type PortfolioMetrics,
} from '../types/portfolio.ts';

interface OverviewViewProps {
  metrics: PortfolioMetrics;
  quotes: Record<string, MarketQuote>;
  quotesLoading: boolean;
  lastQuoteFetch: string | null;
  onRefreshQuotes: () => void;
  onNavigate: (tab: ActiveTab) => void;
  onOpenAddHolding: () => void;
  onInspectTicker: (ticker: string) => void;
  canSeedSample: boolean;
  onSeedSample: () => void;
  seeding: boolean;
}

const CHART_COLORS = [
  '#0B4F3B',
  '#1E5F74',
  '#334155',
  '#0F766E',
  '#64748B',
  '#94A3B8',
];

export const OverviewView: React.FC<OverviewViewProps> = ({
  metrics,
  quotes,
  quotesLoading,
  lastQuoteFetch,
  onRefreshQuotes,
  onNavigate,
  onOpenAddHolding,
  onInspectTicker,
  canSeedSample,
  onSeedSample,
  seeding,
}) => {
  if (metrics.lotCount === 0) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg p-10 text-center max-w-2xl mx-auto mt-8">
        <Database className="w-8 h-8 text-[#0B4F3B] mx-auto mb-4" />
        <h2 className="font-display text-xl font-bold text-[#0F172A] mb-2">
          Your portfolio ledger is empty
        </h2>
        <p className="text-sm text-[#475569] leading-relaxed mb-6">
          Start by adding your investment or retirement accounts and recording your
          first stock purchase lot, or load the sanitized Alphabet and Apple sample
          portfolio to explore every feature right away.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onOpenAddHolding}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] transition-colors"
          >
            <Plus className="w-4 h-4" />
            Add first account or holding
          </button>
          {canSeedSample && (
            <button
              type="button"
              onClick={onSeedSample}
              disabled={seeding}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors disabled:opacity-60"
            >
              {seeding ? 'Loading sample...' : 'Load sample portfolio (GOOGL & AAPL)'}
            </button>
          )}
        </div>
      </div>
    );
  }

  const gainPositive = metrics.totalUnrealizedGainLoss >= 0;
  const dayPositive = metrics.totalDayChange >= 0;

  const allocationData = metrics.combinedPositions
    .filter((p) => (p.marketValue ?? 0) > 0)
    .map((p) => ({
      name: p.ticker,
      value: p.marketValue ?? 0,
      weight: p.portfolioWeightPct ?? 0,
    }));

  const accountChartData = metrics.accountSummaries.map((a) => ({
    name: a.account.name,
    costBasis: a.totalCostBasis,
    marketValue: a.marketValue,
  }));

  return (
    <div className="space-y-6">
      {(metrics.hasMissingQuotes || metrics.hasStaleQuotes) && (
        <div
          role="status"
          className="bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-5 py-3.5 flex flex-wrap items-start justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
            <div className="text-sm text-[#78350F] space-y-1">
              {metrics.hasMissingQuotes && (
                <p>
                  Unavailable quotes for{' '}
                  <span className="font-mono font-semibold">
                    {metrics.missingTickers.join(', ')}
                  </span>
                  . Affected lots are excluded from market value and unrealized return totals.
                </p>
              )}
              {metrics.hasStaleQuotes && (
                <p>
                  Stale or after-hours quotes detected for{' '}
                  <span className="font-mono font-semibold">
                    {metrics.staleTickers.join(', ')}
                  </span>
                  . Values reflect the latest exchange timestamp shown in the ledger.
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onRefreshQuotes}
            disabled={quotesLoading}
            className="text-xs font-semibold text-[#92400E] hover:underline whitespace-nowrap shrink-0"
          >
            {quotesLoading ? 'Refreshing...' : 'Retry quote fetch'}
          </button>
        </div>
      )}

      {/* Primary KPI Strip */}
      <section
        aria-label="Portfolio summary metrics"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-5">
          <p className="text-xs font-medium text-[#64748B] mb-2">
            Total market value
          </p>
          <p className="font-mono text-2xl font-semibold text-[#0F172A] tabular-nums tracking-tight">
            {formatCurrency(metrics.totalMarketValue)}
          </p>
          <p className="mt-2 text-xs text-[#64748B] font-mono tabular-nums">
            {metrics.positionCount} tickers · {metrics.lotCount} lots ·{' '}
            {metrics.accountCount} accounts
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-5">
          <p className="text-xs font-medium text-[#64748B] mb-2">
            Unrealized gain / loss
          </p>
          <div className="flex items-baseline gap-2">
            <p
              className={`font-mono text-2xl font-semibold tabular-nums tracking-tight ${
                gainPositive ? 'text-[#0F766E]' : 'text-[#B91C1C]'
              }`}
            >
              {formatCurrency(metrics.totalUnrealizedGainLoss, true)}
            </p>
          </div>
          <p
            className={`mt-2 inline-flex items-center gap-1 text-xs font-mono font-medium tabular-nums ${
              gainPositive ? 'text-[#0F766E]' : 'text-[#B91C1C]'
            }`}
          >
            {gainPositive ? (
              <ArrowUpRight className="w-3.5 h-3.5" />
            ) : (
              <ArrowDownRight className="w-3.5 h-3.5" />
            )}
            {formatPercent(metrics.totalUnrealizedGainLossPct)} vs priced cost basis
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-5">
          <p className="text-xs font-medium text-[#64748B] mb-2">
            Total cost basis (incl. fees)
          </p>
          <p className="font-mono text-2xl font-semibold text-[#0F172A] tabular-nums tracking-tight">
            {formatCurrency(metrics.totalCostBasis)}
          </p>
          <p className="mt-2 text-xs text-[#64748B] font-mono tabular-nums">
            Priced basis: {formatCurrency(metrics.pricedCostBasis)}
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-5">
          <p className="text-xs font-medium text-[#64748B] mb-2">
            Day change (latest session)
          </p>
          <p
            className={`font-mono text-2xl font-semibold tabular-nums tracking-tight ${
              dayPositive ? 'text-[#0F766E]' : 'text-[#B91C1C]'
            }`}
          >
            {formatCurrency(metrics.totalDayChange, true)}
          </p>
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-[#64748B]">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {lastQuoteFetch ? `Fetched ${formatTimestamp(lastQuoteFetch)}` : 'Pending quote sync'}
            </span>
          </p>
        </div>
      </section>

      {/* Charts Row */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                Ticker allocation
              </h2>
              <p className="text-xs text-[#64748B]">
                Share of priced market value across all accounts
              </p>
            </div>
          </div>

          {allocationData.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-sm text-[#64748B]">
              No priced positions available yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
              <div className="h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={allocationData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={80}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {allocationData.map((entry, idx) => (
                        <Cell
                          key={entry.name}
                          fill={CHART_COLORS[idx % CHART_COLORS.length]}
                        />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(val: unknown) => formatCurrency(Number(val))}
                      contentStyle={{
                        borderRadius: '6px',
                        border: '1px solid #E2E8F0',
                        fontSize: '12px',
                        fontFamily: 'IBM Plex Mono, monospace',
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="space-y-3">
                {allocationData.map((entry, idx) => (
                  <li
                    key={entry.name}
                    className="flex items-center justify-between text-sm"
                  >
                    <span className="flex items-center gap-2 font-mono font-semibold text-[#0F172A]">
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{
                          backgroundColor: CHART_COLORS[idx % CHART_COLORS.length],
                        }}
                      />
                      {entry.name}
                    </span>
                    <span className="font-mono text-xs text-[#475569] tabular-nums">
                      {entry.weight.toFixed(1)}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {metrics.concentrationAlerts.length > 0 && (
            <div className="mt-5 pt-4 border-t border-[#E2E8F0] space-y-1.5">
              {metrics.concentrationAlerts.map((alert) => (
                <p
                  key={alert.ticker}
                  className="text-xs text-[#92400E] flex items-start gap-2"
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{alert.message}</span>
                </p>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                Value vs. cost basis by account
              </h2>
              <p className="text-xs text-[#64748B]">
                Compares total invested capital against current market valuation (USD)
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('holdings')}
              className="text-xs font-semibold text-[#0B4F3B] hover:underline whitespace-nowrap shrink-0"
            >
              Manage accounts
            </button>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={accountChartData}
                margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 12, fill: '#475569' }}
                  axisLine={{ stroke: '#E2E8F0' }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'IBM Plex Mono' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `$${Math.round(Number(v) / 1000)}k`}
                />
                <Tooltip
                  formatter={(val: unknown) => formatCurrency(Number(val))}
                  contentStyle={{
                    borderRadius: '6px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                    fontFamily: 'IBM Plex Mono, monospace',
                  }}
                />
                <Bar dataKey="costBasis" name="Cost basis" fill="#94A3B8" radius={[3, 3, 0, 0]} />
                <Bar dataKey="marketValue" name="Market value" fill="#0B4F3B" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Combined Positions Table */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Combined positions across accounts
            </h2>
            <p className="text-xs text-[#64748B]">
              Aggregated shares, weighted average cost basis, and quote freshness per ticker
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onRefreshQuotes}
              disabled={quotesLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${quotesLoading ? 'animate-spin' : ''}`}
              />
              {quotesLoading ? 'Refreshing...' : 'Refresh quotes'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('agent')}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] transition-colors whitespace-nowrap"
            >
              Open agent analysis
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-left text-xs font-medium text-[#64748B]">
                <th className="py-3 px-6">Ticker & company</th>
                <th className="py-3 px-4">Accounts</th>
                <th className="py-3 px-4 text-right">Shares</th>
                <th className="py-3 px-4 text-right">Avg cost</th>
                <th className="py-3 px-4 text-right">Live price</th>
                <th className="py-3 px-4 text-right">Market value</th>
                <th className="py-3 px-4 text-right">Unrealized G/L</th>
                <th className="py-3 px-6 text-right">Weight</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {metrics.combinedPositions.map((pos) => {
                const quote = quotes[pos.ticker];
                const isGain = (pos.unrealizedGainLoss ?? 0) >= 0;
                return (
                  <tr
                    key={pos.ticker}
                    className="hover:bg-[#F8FAFC] transition-colors"
                  >
                    <td className="py-3.5 px-6">
                      <button
                        type="button"
                        onClick={() => onInspectTicker(pos.ticker)}
                        className="text-left group focus:outline-none"
                      >
                        <div className="font-mono font-semibold text-[#0F172A] group-hover:text-[#0B4F3B]">
                          {pos.ticker}
                        </div>
                        <div className="text-xs text-[#64748B] truncate max-w-[180px]">
                          {pos.companyName}
                        </div>
                      </button>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#475569]">
                      <div>{pos.accountNames.join(' · ')}</div>
                      <div className="text-[#64748B] mt-0.5">
                        {pos.lotCount} {pos.lotCount === 1 ? 'lot' : 'lots'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#0F172A]">
                      {formatShares(pos.totalQuantity)}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#475569]">
                      {formatCurrency(pos.weightedAvgCost)}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="font-mono tabular-nums text-[#0F172A]">
                        {formatCurrency(pos.currentPrice)}
                      </div>
                      <div
                        className={`text-[11px] font-mono ${
                          pos.quoteStatus === 'fresh'
                            ? 'text-[#0F766E]'
                            : pos.quoteStatus === 'stale'
                            ? 'text-[#B45309]'
                            : 'text-[#B91C1C]'
                        }`}
                      >
                        {pos.quoteStatus === 'fresh'
                          ? 'Fresh'
                          : pos.quoteStatus === 'stale'
                          ? quote?.ageMinutes !== null && quote?.ageMinutes !== undefined
                            ? quote.ageMinutes >= 60
                              ? `Stale (${Math.round(quote.ageMinutes / 60)}h ago)`
                              : `Stale (${quote.ageMinutes}m ago)`
                            : 'Stale'
                          : 'Unavailable'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-medium tabular-nums text-[#0F172A]">
                      {formatCurrency(pos.marketValue)}
                    </td>
                    <td
                      className={`py-3.5 px-4 text-right font-mono tabular-nums ${
                        pos.unrealizedGainLoss === null
                          ? 'text-[#64748B]'
                          : isGain
                          ? 'text-[#0F766E]'
                          : 'text-[#B91C1C]'
                      }`}
                    >
                      <div>{formatCurrency(pos.unrealizedGainLoss, true)}</div>
                      <div className="text-[11px]">
                        {formatPercent(pos.unrealizedGainLossPct)}
                      </div>
                    </td>
                    <td className="py-3.5 px-6 text-right font-mono tabular-nums text-[#0F172A]">
                      <div>
                        {pos.portfolioWeightPct !== null
                          ? `${pos.portfolioWeightPct.toFixed(1)}%`
                          : 'N/A'}
                      </div>
                      {pos.concentrationFlag === 'high' && (
                        <div className="text-[11px] text-[#B45309]">High</div>
                      )}
                      {pos.concentrationFlag === 'elevated' && (
                        <div className="text-[11px] text-[#B45309]">Elevated</div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Account Breakdown Table */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0]">
          <h2 className="text-base font-semibold text-[#0F172A]">
            Accounts summary
          </h2>
          <p className="text-xs text-[#64748B]">
            Tax-advantaged and taxable account totals computed from underlying lots
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-left text-xs font-medium text-[#64748B]">
                <th className="py-3 px-6">Account</th>
                <th className="py-3 px-4">Type</th>
                <th className="py-3 px-4 text-right">Lots</th>
                <th className="py-3 px-4 text-right">Cost basis</th>
                <th className="py-3 px-4 text-right">Market value</th>
                <th className="py-3 px-4 text-right">Unrealized G/L</th>
                <th className="py-3 px-6 text-right">Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {metrics.accountSummaries.map((sum) => {
                const isGain = sum.unrealizedGainLoss >= 0;
                return (
                  <tr key={sum.account.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3 px-6">
                      <div className="font-medium text-[#0F172A]">
                        {sum.account.name}
                      </div>
                      <div className="text-xs text-[#64748B]">
                        {sum.account.institution || 'Unspecified institution'}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-[#475569]">
                      {ACCOUNT_TYPE_LABELS[sum.account.type]}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#475569]">
                      {sum.lotCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#475569]">
                      {formatCurrency(sum.totalCostBasis)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-medium tabular-nums text-[#0F172A]">
                      {formatCurrency(sum.marketValue)}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono tabular-nums ${
                        isGain ? 'text-[#0F766E]' : 'text-[#B91C1C]'
                      }`}
                    >
                      {formatCurrency(sum.unrealizedGainLoss, true)}{' '}
                      <span className="text-[11px]">
                        ({formatPercent(sum.unrealizedGainLossPct)})
                      </span>
                    </td>
                    <td className="py-3 px-6 text-right font-mono tabular-nums text-[#475569]">
                      {sum.portfolioWeightPct.toFixed(1)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
