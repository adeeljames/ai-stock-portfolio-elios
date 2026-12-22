import React, { useEffect, useState } from 'react';
import {
  Search,
  Star,
  Clock,
  AlertCircle,
  ArrowUpRight,
  ArrowDownRight,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  formatCurrency,
  formatPercent,
  formatTimestamp,
  normalizeTicker,
} from '../lib/portfolioMath.ts';
import type {
  FavoriteTicker,
  MarketQuote,
  PortfolioMetrics,
  PriceHistoryPoint,
} from '../types/portfolio.ts';

interface ResearchViewProps {
  favorites: FavoriteTicker[];
  quotes: Record<string, MarketQuote>;
  metrics: PortfolioMetrics;
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  onAddFavorite: (fav: {
    ticker: string;
    companyName: string;
    sector: string;
    notes: string;
  }) => Promise<void>;
  onRemoveFavorite: (ticker: string) => Promise<void>;
  onEnsureQuote: (ticker: string) => Promise<MarketQuote | undefined>;
}

const RANGES = [
  { id: '1mo', label: '1M' },
  { id: '3mo', label: '3M' },
  { id: '6mo', label: '6M' },
  { id: '1y', label: '1Y' },
];

export const ResearchView: React.FC<ResearchViewProps> = ({
  favorites,
  quotes,
  metrics,
  selectedTicker,
  onSelectTicker,
  onAddFavorite,
  onRemoveFavorite,
  onEnsureQuote,
}) => {
  const [range, setRange] = useState('6mo');
  const [history, setHistory] = useState<PriceHistoryPoint[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historySource, setHistorySource] = useState('Finnhub');

  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{ ticker: string; companyName: string; exchange: string; sector: string }>
  >([]);
  const [searching, setSearching] = useState(false);
  const [favNote, setFavNote] = useState('');
  const [savingFav, setSavingFav] = useState(false);

  const activeTicker = normalizeTicker(
    selectedTicker || favorites[0]?.ticker || 'GOOGL'
  );
  const quote = quotes[activeTicker];
  const isFavorite = favorites.some((f) => f.ticker === activeTicker);
  const position = metrics.combinedPositions.find(
    (p) => p.ticker === activeTicker
  );

  useEffect(() => {
    let cancelled = false;
    setHistoryLoading(true);
    setHistoryError(null);

    onEnsureQuote(activeTicker);

    fetch(
      `/api/market/history/${encodeURIComponent(activeTicker)}?range=${encodeURIComponent(range)}`
    )
      .then(async (resp) => {
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || 'Could not load price history.');
        }
        if (!cancelled) {
          setHistory(Array.isArray(data.points) ? data.points : []);
          setHistorySource(String(data.source || 'Finnhub'));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setHistory([]);
          setHistoryError(
            err instanceof Error ? err.message : 'Unable to fetch price history.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTicker, range]);

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchInput.trim();
    if (!q) return;
    setSearching(true);
    try {
      const resp = await fetch(`/api/market/search?q=${encodeURIComponent(q)}`);
      const data = await resp.json();
      setSearchResults(Array.isArray(data.results) ? data.results : []);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handleToggleFavorite = async () => {
    setSavingFav(true);
    try {
      if (isFavorite) {
        await onRemoveFavorite(activeTicker);
      } else {
        await onAddFavorite({
          ticker: activeTicker,
          companyName: quote?.companyName || activeTicker,
          sector: 'Equity',
          notes: favNote.trim(),
        });
        setFavNote('');
      }
    } finally {
      setSavingFav(false);
    }
  };

  const rangePosition = (() => {
    if (
      !quote ||
      quote.price === null ||
      quote.fiftyTwoWeekLow === null ||
      quote.fiftyTwoWeekHigh === null ||
      quote.fiftyTwoWeekHigh <= quote.fiftyTwoWeekLow
    ) {
      return null;
    }
    const pct =
      ((quote.price - quote.fiftyTwoWeekLow) /
        (quote.fiftyTwoWeekHigh - quote.fiftyTwoWeekLow)) *
      100;
    return Math.max(0, Math.min(100, pct));
  })();

  const isUp = (quote?.change ?? 0) >= 0;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left column: Search + Favorites */}
      <div className="lg:col-span-4 space-y-6">
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-[#0F172A] mb-3">
            Find a ticker
          </h2>
          <form onSubmit={handleSearchSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <label htmlFor="research-search" className="sr-only">
                Search stock ticker
              </label>
              <input
                id="research-search"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Ticker or company (MSFT)"
                className="w-full pl-8 pr-3 py-2 text-xs border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="px-3 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] whitespace-nowrap disabled:opacity-60"
            >
              {searching ? 'Searching' : 'Search'}
            </button>
          </form>

          {searchResults.length > 0 && (
            <ul className="mt-3 divide-y divide-[#E2E8F0] border-t border-[#E2E8F0]">
              {searchResults.map((res) => (
                <li key={res.ticker}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectTicker(res.ticker);
                      setSearchResults([]);
                      setSearchInput('');
                    }}
                    className="w-full py-2.5 text-left hover:bg-[#F8FAFC] px-1 flex items-center justify-between gap-2 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-xs font-semibold text-[#0F172A]">
                        {res.ticker}
                      </p>
                      <p className="text-xs text-[#64748B] truncate">
                        {res.companyName}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono text-[#64748B] shrink-0">
                      {res.exchange}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#0F172A]">
              Favorite tickers
            </h2>
            <span className="font-mono text-xs text-[#64748B]">
              {favorites.length} saved
            </span>
          </div>

          {favorites.length === 0 ? (
            <div className="p-6 text-xs text-[#64748B] text-center">
              No favorites saved yet. Search a ticker and star it to track it here.
            </div>
          ) : (
            <ul className="divide-y divide-[#E2E8F0]">
              {favorites.map((fav) => {
                const fq = quotes[fav.ticker];
                const active = fav.ticker === activeTicker;
                const up = (fq?.change ?? 0) >= 0;
                return (
                  <li key={fav.ticker}>
                    <button
                      type="button"
                      onClick={() => onSelectTicker(fav.ticker)}
                      className={`w-full px-5 py-3.5 text-left flex items-center justify-between gap-3 transition-colors ${
                        active ? 'bg-[#0B4F3B]/6' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p
                          className={`font-mono text-sm font-semibold ${
                            active ? 'text-[#0B4F3B]' : 'text-[#0F172A]'
                          }`}
                        >
                          {fav.ticker}
                        </p>
                        <p className="text-xs text-[#64748B] truncate">
                          {fav.companyName}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono text-sm font-medium text-[#0F172A] tabular-nums">
                          {formatCurrency(fq?.price)}
                        </p>
                        <p
                          className={`font-mono text-[11px] tabular-nums ${
                            fq?.changePercent === null || fq?.changePercent === undefined
                              ? 'text-[#64748B]'
                              : up
                              ? 'text-[#0F766E]'
                              : 'text-[#B91C1C]'
                          }`}
                        >
                          {formatPercent(fq?.changePercent)}
                        </p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Right column: Selected Ticker Research Detail */}
      <div className="lg:col-span-8 space-y-6">
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
            <div>
              <div className="flex items-baseline gap-3">
                <h2 className="font-display text-2xl font-bold text-[#0F172A]">
                  {activeTicker}
                </h2>
                <span className="text-sm text-[#64748B]">
                  {quote?.companyName || activeTicker}
                </span>
              </div>
              <p className="mt-1 text-xs text-[#64748B] font-mono">
                {quote?.exchange || 'Equity'} · Source: {quote?.source || 'Finnhub'} ·{' '}
                {quote?.status === 'fresh'
                  ? 'Fresh'
                  : quote?.status === 'stale'
                  ? 'Stale / closed session'
                  : 'Unavailable'}
              </p>
            </div>

            <button
              type="button"
              onClick={handleToggleFavorite}
              disabled={savingFav}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                isFavorite
                  ? 'bg-[#0B4F3B]/8 border-[#0B4F3B]/30 text-[#0B4F3B]'
                  : 'bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]'
              }`}
            >
              <Star
                className={`w-3.5 h-3.5 ${isFavorite ? 'fill-[#0B4F3B]' : ''}`}
              />
              {isFavorite ? 'In favorites' : 'Add to favorites'}
            </button>
          </div>

          <div className="py-5 flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="font-mono text-3xl font-semibold text-[#0F172A] tabular-nums tracking-tight">
                {formatCurrency(quote?.price)}
              </p>
              <p
                className={`mt-1 inline-flex items-center gap-1 font-mono text-sm font-medium tabular-nums ${
                  quote?.change === null || quote?.change === undefined
                    ? 'text-[#64748B]'
                    : isUp
                    ? 'text-[#0F766E]'
                    : 'text-[#B91C1C]'
                }`}
              >
                {quote?.change !== null && quote?.change !== undefined && (
                  isUp ? (
                    <ArrowUpRight className="w-4 h-4" />
                  ) : (
                    <ArrowDownRight className="w-4 h-4" />
                  )
                )}
                {formatCurrency(quote?.change, true)} ({formatPercent(quote?.changePercent)})
              </p>
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-md">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setRange(r.id)}
                  className={`px-3 py-1 text-xs font-mono font-medium rounded transition-colors ${
                    range === r.id
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          {/* Chart */}
          <div className="h-64 w-full">
            {historyLoading ? (
              <div className="h-full bg-[#F8FAFC] border border-[#E2E8F0] rounded animate-pulse flex items-center justify-center text-xs text-[#64748B]">
                Loading historical prices for {activeTicker}...
              </div>
            ) : historyError || history.length === 0 ? (
              <div className="h-full bg-[#FEF2F2]/60 border border-[#FECACA] rounded flex flex-col items-center justify-center p-6 text-center">
                <AlertCircle className="w-5 h-5 text-[#B91C1C] mb-2" />
                <p className="text-sm font-medium text-[#991B1B]">
                  Historical chart unavailable
                </p>
                <p className="text-xs text-[#7F1D1D] mt-1">
                  {historyError || 'No price history was returned for this symbol.'}
                </p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={history}
                  margin={{ top: 10, right: 12, left: 0, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0B4F3B" stopOpacity={0.14} />
                      <stop offset="95%" stopColor="#0B4F3B" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'IBM Plex Mono' }}
                    tickLine={false}
                    axisLine={{ stroke: '#E2E8F0' }}
                    minTickGap={32}
                  />
                  <YAxis
                    domain={['auto', 'auto']}
                    tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'IBM Plex Mono' }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => `$${Number(v).toFixed(0)}`}
                  />
                  <Tooltip
                    formatter={(v: unknown) => formatCurrency(Number(v))}
                    contentStyle={{
                      borderRadius: '6px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono, monospace',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="close"
                    name="Close"
                    stroke="#0B4F3B"
                    strokeWidth={2}
                    fill="url(#priceFill)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          <p className="mt-3 text-[11px] text-[#64748B] flex items-center gap-1.5 font-mono">
            <Clock className="w-3 h-3 shrink-0" />
            Quote timestamp: {formatTimestamp(quote?.asOf)} · History source: {historySource}
          </p>

          {/* Key Market Stats */}
          <div className="mt-6 pt-5 border-t border-[#E2E8F0] grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div>
              <p className="text-xs text-[#64748B] mb-1">Previous close</p>
              <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {formatCurrency(quote?.previousClose)}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#64748B] mb-1">Day range</p>
              <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {quote?.dayLow !== null && quote?.dayHigh !== null && quote
                  ? `${formatCurrency(quote.dayLow)} - ${formatCurrency(quote.dayHigh)}`
                  : 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#64748B] mb-1">52-week range</p>
              <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {quote?.fiftyTwoWeekLow !== null && quote?.fiftyTwoWeekHigh !== null && quote
                  ? `${formatCurrency(quote.fiftyTwoWeekLow)} - ${formatCurrency(quote.fiftyTwoWeekHigh)}`
                  : 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#64748B] mb-1">Volume</p>
              <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {quote?.volume ? quote.volume.toLocaleString('en-US') : 'N/A'}
              </p>
            </div>
          </div>

          {rangePosition !== null && (
            <div className="mt-4">
              <div className="flex justify-between text-[11px] font-mono text-[#64748B] mb-1">
                <span>52W low {formatCurrency(quote?.fiftyTwoWeekLow)}</span>
                <span>52W high {formatCurrency(quote?.fiftyTwoWeekHigh)}</span>
              </div>
              <div className="h-1.5 w-full bg-[#E2E8F0] rounded-full relative">
                <div
                  className="w-2.5 h-2.5 bg-[#0B4F3B] rounded-full absolute top-1/2 -translate-y-1/2 -translate-x-1/2"
                  style={{ left: `${rangePosition}%` }}
                />
              </div>
            </div>
          )}
        </section>

        {/* Portfolio exposure context */}
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6">
          <h3 className="text-sm font-semibold text-[#0F172A] mb-2">
            Your exposure to {activeTicker}
          </h3>
          {position ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
              <div>
                <p className="text-xs text-[#64748B]">Shares held</p>
                <p className="font-mono font-semibold text-[#0F172A] tabular-nums">
                  {position.totalQuantity}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#64748B]">Weighted avg cost</p>
                <p className="font-mono font-semibold text-[#0F172A] tabular-nums">
                  {formatCurrency(position.weightedAvgCost)}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#64748B]">Market value</p>
                <p className="font-mono font-semibold text-[#0F172A] tabular-nums">
                  {formatCurrency(position.marketValue)}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#64748B]">Portfolio weight</p>
                <p className="font-mono font-semibold text-[#0F172A] tabular-nums">
                  {position.portfolioWeightPct !== null
                    ? `${position.portfolioWeightPct.toFixed(1)}%`
                    : 'N/A'}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-[#64748B]">
              You do not currently hold {activeTicker} in any tracked account.
            </p>
          )}
          <div className="mt-4 pt-4 border-t border-[#E2E8F0] text-xs text-[#64748B]">
            Market data provider limits: Finnhub quotes are cached 5 minutes server-side (60 requests/minute free tier) with 24-hour profile and 52-week metric caching. Historical charts fall back to Yahoo Finance when Finnhub free tier restricts candles. Stale or unavailable quotes are flagged transparently without fabricating prices.
          </div>
        </section>
      </div>
    </div>
  );
};
