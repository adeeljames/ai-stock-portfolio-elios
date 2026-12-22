import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { Menu, RefreshCw, Plus, ArrowLeft } from 'lucide-react';
import {
  auth,
  googleProvider,
  testFirestoreConnection,
} from './lib/firebase.ts';
import {
  createOrUpdateAccount,
  ensureUserProfile,
  loadUserWorkspace,
  removeAccount,
  removeFavoriteTicker,
  removeHoldingLot,
  saveAnalysisRecord,
  savePriceSnapshots,
  seedSamplePortfolioForUser,
  upsertFavoriteTicker,
  upsertHoldingLot,
} from './lib/firestoreStore.ts';
import {
  computePortfolioMetrics,
  currentMonthKey,
  makeDeterministicId,
  normalizeTicker,
} from './lib/portfolioMath.ts';
import {
  SAMPLE_ACCOUNTS,
  SAMPLE_ANALYSIS,
  SAMPLE_FAVORITES,
  SAMPLE_HOLDINGS,
} from './lib/sampleData.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { LandingView } from './components/LandingView.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { HoldingsView } from './components/HoldingsView.tsx';
import { ResearchView } from './components/ResearchView.tsx';
import { AgentView } from './components/AgentView.tsx';
import { McpView } from './components/McpView.tsx';
import { DocsView } from './components/DocsView.tsx';
import type {
  AccountType,
  ActiveTab,
  FavoriteTicker,
  HoldingLot,
  MarketQuote,
  PortfolioAccount,
  PortfolioAnalysis,
} from './types/portfolio.ts';

const TAB_TITLES: Record<ActiveTab, string> = {
  overview: 'Overview',
  holdings: 'Holdings',
  research: 'Research',
  agent: 'Agent Analysis',
  mcp: 'MCP Integration',
  docs: 'Documentation',
};

function PortfolioApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [sampleMode, setSampleMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showAddHoldingModal, setShowAddHoldingModal] = useState(false);
  const [selectedResearchTicker, setSelectedResearchTicker] = useState('GOOGL');

  const [accounts, setAccounts] = useState<PortfolioAccount[]>([]);
  const [holdings, setHoldings] = useState<HoldingLot[]>([]);
  const [favorites, setFavorites] = useState<FavoriteTicker[]>([]);
  const [analyses, setAnalyses] = useState<PortfolioAnalysis[]>([]);
  const [sampleSeeded, setSampleSeeded] = useState(false);
  const [dataLoading, setDataLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [quotes, setQuotes] = useState<Record<string, MarketQuote>>({});
  const [quotesLoading, setQuotesLoading] = useState(false);
  const [lastQuoteFetch, setLastQuoteFetch] = useState<string | null>(null);

  const [agentRunning, setAgentRunning] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  const fetchMarketQuotes = useCallback(
    async (tickers: string[], forceRefresh = false, persistForUid?: string) => {
      const unique = Array.from(
        new Set(tickers.map((t) => normalizeTicker(t)).filter(Boolean))
      );
      if (unique.length === 0) return {};

      setQuotesLoading(true);
      try {
        const resp = await fetch(
          `/api/market/quotes?tickers=${encodeURIComponent(unique.join(','))}${
            forceRefresh ? '&refresh=1' : ''
          }`
        );
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || 'Could not fetch live market quotes.');
        }
        const incoming = (data.quotes || {}) as Record<string, MarketQuote>;
        setQuotes((prev) => ({ ...prev, ...incoming }));
        setLastQuoteFetch(String(data.fetchedAt || new Date().toISOString()));

        if (persistForUid && forceRefresh) {
          savePriceSnapshots(persistForUid, Object.values(incoming)).catch((err) => {
            console.error('Snapshot save skipped:', err);
          });
        }
        return incoming;
      } catch (err) {
        console.error('Quote fetch error:', err);
        return {};
      } finally {
        setQuotesLoading(false);
      }
    },
    []
  );

  const refreshSignedInWorkspace = useCallback(
    async (currentUser: User) => {
      setDataLoading(true);
      setWorkspaceError(null);
      try {
        const profile = await ensureUserProfile({
          uid: currentUser.uid,
          email: currentUser.email,
          displayName: currentUser.displayName,
        });
        setSampleSeeded(profile.sampleSeeded);
        const ws = await loadUserWorkspace(currentUser.uid);
        setAccounts(ws.accounts);
        setHoldings(ws.holdings);
        setFavorites(ws.favorites);
        setAnalyses(ws.analyses);

        const allTickers = [
          ...ws.holdings.map((h) => h.ticker),
          ...ws.favorites.map((f) => f.ticker),
        ];
        if (allTickers.length > 0) {
          await fetchMarketQuotes(allTickers, false);
        }
      } catch (err) {
        setWorkspaceError(
          err instanceof Error ? err.message : 'Could not load portfolio data.'
        );
      } finally {
        setDataLoading(false);
      }
    },
    [fetchMarketQuotes]
  );

  useEffect(() => {
    testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setUser(fbUser);
      setAuthReady(true);
      if (fbUser) {
        setSampleMode(false);
        await refreshSignedInWorkspace(fbUser);
      }
    });
    return unsub;
  }, [refreshSignedInWorkspace]);

  // Load sample workspace when sampleMode is enabled
  useEffect(() => {
    if (!user && sampleMode) {
      setAccounts(SAMPLE_ACCOUNTS);
      setHoldings(SAMPLE_HOLDINGS);
      setFavorites(SAMPLE_FAVORITES);
      setAnalyses([SAMPLE_ANALYSIS]);
      const tickers = [
        ...SAMPLE_HOLDINGS.map((h) => h.ticker),
        ...SAMPLE_FAVORITES.map((f) => f.ticker),
      ];
      fetchMarketQuotes(tickers, false);
    }
  }, [user, sampleMode, fetchMarketQuotes]);

  const metrics = useMemo(
    () => computePortfolioMetrics(accounts, holdings, quotes),
    [accounts, holdings, quotes]
  );

  const handleSignIn = async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Google sign-in failed. Please retry.';
      setAuthError(msg);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setAccounts([]);
    setHoldings([]);
    setFavorites([]);
    setAnalyses([]);
    setSampleMode(false);
    setActiveTab('overview');
  };

  const handleExitSample = () => {
    setSampleMode(false);
    setAccounts([]);
    setHoldings([]);
    setFavorites([]);
    setAnalyses([]);
    setActiveTab('overview');
    if (typeof window !== 'undefined' && window.location.search.includes('autostart')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('autostart');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
  };

  const handleRefreshQuotes = () => {
    const tickers = [
      ...holdings.map((h) => h.ticker),
      ...favorites.map((f) => f.ticker),
    ];
    if (tickers.length > 0) {
      fetchMarketQuotes(tickers, true, user?.uid);
    }
  };

  const handleEnsureQuote = async (ticker: string) => {
    const t = normalizeTicker(ticker);
    if (quotes[t]) return quotes[t];
    const fetched = await fetchMarketQuotes([t], false);
    return fetched[t];
  };

  const handleSaveAccount = async (input: {
    id?: string;
    name: string;
    type: AccountType;
    institution: string;
    notes: string;
  }) => {
    if (!user) {
      const newAcc: PortfolioAccount = {
        id: input.id || makeDeterministicId('acc', `${input.name}-${Date.now()}`),
        ownerId: 'sample-viewer',
        name: input.name,
        type: input.type,
        institution: input.institution,
        currency: 'USD',
        notes: input.notes,
      };
      setAccounts((prev) => [...prev.filter((a) => a.id !== newAcc.id), newAcc]);
      return;
    }
    const saved = await createOrUpdateAccount(user.uid, input);
    setAccounts((prev) => [...prev.filter((a) => a.id !== saved.id), saved]);
  };

  const handleDeleteAccount = async (accountId: string) => {
    if (!user) {
      setAccounts((prev) => prev.filter((a) => a.id !== accountId));
      return;
    }
    await removeAccount(user.uid, accountId);
    setAccounts((prev) => prev.filter((a) => a.id !== accountId));
  };

  const handleSaveHolding = async (input: {
    id?: string;
    accountId: string;
    ticker: string;
    companyName: string;
    quantity: number;
    purchasePrice: number;
    purchaseDate: string;
    fees: number;
    notes: string;
  }) => {
    const ticker = normalizeTicker(input.ticker);
    if (!user) {
      const idKey = `${input.accountId}-${ticker}-${input.purchaseDate}-${input.quantity}-${input.purchasePrice}`;
      const newLot: HoldingLot = {
        id: input.id || makeDeterministicId('lot', idKey),
        ownerId: 'sample-viewer',
        accountId: input.accountId,
        ticker,
        companyName: input.companyName || ticker,
        quantity: input.quantity,
        purchasePrice: input.purchasePrice,
        purchaseDate: input.purchaseDate,
        fees: input.fees,
        notes: input.notes,
        idempotencyKey: idKey,
      };
      setHoldings((prev) => [...prev.filter((h) => h.id !== newLot.id), newLot]);
      await fetchMarketQuotes([ticker], false);
      return;
    }
    const saved = await upsertHoldingLot(user.uid, input);
    setHoldings((prev) => [...prev.filter((h) => h.id !== saved.id), saved]);
    await fetchMarketQuotes([ticker], false);
  };

  const handleDeleteHolding = async (holdingId: string) => {
    if (!user) {
      setHoldings((prev) => prev.filter((h) => h.id !== holdingId));
      return;
    }
    await removeHoldingLot(user.uid, holdingId);
    setHoldings((prev) => prev.filter((h) => h.id !== holdingId));
  };

  const handleAddFavorite = async (fav: {
    ticker: string;
    companyName: string;
    sector: string;
    notes: string;
  }) => {
    const ticker = normalizeTicker(fav.ticker);
    if (!user) {
      setFavorites((prev) => [
        ...prev.filter((f) => f.ticker !== ticker),
        { ...fav, ticker, ownerId: 'sample-viewer' },
      ]);
      await fetchMarketQuotes([ticker], false);
      return;
    }
    const saved = await upsertFavoriteTicker(user.uid, fav);
    setFavorites((prev) => [...prev.filter((f) => f.ticker !== saved.ticker), saved]);
    await fetchMarketQuotes([ticker], false);
  };

  const handleRemoveFavorite = async (ticker: string) => {
    const t = normalizeTicker(ticker);
    if (!user) {
      setFavorites((prev) => prev.filter((f) => f.ticker !== t));
      return;
    }
    await removeFavoriteTicker(user.uid, t);
    setFavorites((prev) => prev.filter((f) => f.ticker !== t));
  };

  const handleSeedSample = async () => {
    if (!user) return;
    setSeeding(true);
    try {
      await seedSamplePortfolioForUser(user.uid);
      await refreshSignedInWorkspace(user);
    } catch (err) {
      setWorkspaceError(
        err instanceof Error ? err.message : 'Unable to seed sample portfolio.'
      );
    } finally {
      setSeeding(false);
    }
  };

  const handleRunAgent = async (triggerType: 'monthly' | 'on_demand') => {
    if (!user) return;
    setAgentError(null);
    setAgentRunning(true);
    try {
      const token = await user.getIdToken();
      const monthKey = currentMonthKey();
      const minuteBucket = new Date().toISOString().slice(0, 16).replace(/[^0-9]/g, '');
      const idempotencyKey =
        triggerType === 'monthly'
          ? `monthly-${monthKey}`
          : `ondemand-${monthKey}-${minuteBucket}`;

      const resp = await fetch('/api/agent/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          accounts: accounts.map((a) => ({
            id: String(a.id || ''),
            ownerId: String(a.ownerId || user.uid),
            name: String(a.name || 'Account'),
            type: a.type || 'other',
            institution: String(a.institution || ''),
            currency: 'USD',
            notes: String(a.notes || ''),
          })),
          holdings: holdings.map((h) => ({
            id: String(h.id || ''),
            ownerId: String(h.ownerId || user.uid),
            accountId: String(h.accountId || ''),
            ticker: normalizeTicker(String(h.ticker || '')),
            companyName: String(h.companyName || ''),
            quantity: Number(h.quantity),
            purchasePrice: Number(h.purchasePrice),
            purchaseDate: String(h.purchaseDate || ''),
            fees: Number(h.fees || 0),
            notes: String(h.notes || ''),
            idempotencyKey: String(h.idempotencyKey || h.id || ''),
          })),
          triggerType,
          idempotencyKey,
        }),
      });
      const rawText = await resp.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      if (!resp.ok) {
        let serverMsg = '';
        if (typeof data?.error === 'string') {
          serverMsg = data.error;
        } else if (typeof data?.detail === 'string') {
          serverMsg = data.detail;
        } else if (Array.isArray(data?.detail)) {
          serverMsg = data.detail
            .map((d: any) => d?.msg || JSON.stringify(d))
            .join('; ');
        } else if (rawText) {
          serverMsg = rawText.slice(0, 220);
        }
        throw new Error(
          serverMsg || `Agent analysis failed (HTTP ${resp.status}).`
        );
      }
      if (!data?.analysis) {
        throw new Error('Server returned an empty analysis payload. Please retry.');
      }
      const analysis = data.analysis as PortfolioAnalysis;
      setAnalyses((prev) => [
        analysis,
        ...prev.filter((a) => a.id !== analysis.id),
      ]);
      try {
        await saveAnalysisRecord(user.uid, analysis);
      } catch (saveErr) {
        console.error('Could not persist analysis to Firestore:', saveErr);
        let saveMsg = 'Could not save report to history.';
        if (saveErr instanceof Error) {
          try {
            const parsed = JSON.parse(saveErr.message);
            if (parsed?.error) saveMsg = String(parsed.error);
          } catch {
            saveMsg = saveErr.message;
          }
        }
        setAgentError(
          `Analysis completed, but saving it to history failed (${saveMsg}). Please check your connection and try saving again.`
        );
      }
    } catch (err) {
      setAgentError(
        err instanceof Error ? err.message : 'Unable to run portfolio analysis.'
      );
    } finally {
      setAgentRunning(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="text-sm text-[#64748B] font-mono">
          Initializing Meridian Portfolio Ledger...
        </div>
      </div>
    );
  }

  if (!user && !sampleMode) {
    return (
      <LandingView
        onSignIn={handleSignIn}
        onEnterSample={() => setSampleMode(true)}
        authLoading={authLoading}
        authError={authError}
      />
    );
  }

  const isSampleMode = !user && sampleMode;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        userDisplayName={
          user?.displayName || (isSampleMode ? 'Sample Investor' : 'Investor')
        }
        userEmail={user?.email || ''}
        isSampleMode={isSampleMode}
        onSignOut={handleSignOut}
        onSignIn={handleSignIn}
        onExitSample={handleExitSample}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-[#E2E8F0] px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-[#475569] hover:text-[#0F172A] rounded"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-[#64748B] hidden sm:inline">Portfolio</span>
              <span className="text-[#CBD5E1] hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-[#0F172A] truncate">
                {TAB_TITLES[activeTab]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {isSampleMode && (
              <button
                type="button"
                onClick={handleExitSample}
                aria-label="Back to home"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] transition-colors whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Home</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRefreshQuotes}
              disabled={quotesLoading}
              aria-label="Refresh live market quotes"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${quotesLoading ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">
                {quotesLoading ? 'Syncing' : 'Refresh'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('holdings');
                setShowAddHoldingModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add lot</span>
            </button>
          </div>
        </header>

        {isSampleMode && (
          <div className="bg-[#ECFDF5] border-b border-[#A7F3D0] px-4 sm:px-8 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#065F46]">
            <span>
              Viewing fictional sample portfolio with live Finnhub market quotes.
              Sign in with Google to save your holdings, run the Groq agent, or connect MCP.
            </span>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={handleExitSample}
                className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-[#065F46] bg-white border border-[#6EE7B7] rounded hover:bg-[#D1FAE5] transition-colors whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to home</span>
              </button>
              <button
                type="button"
                onClick={handleSignIn}
                className="font-semibold underline whitespace-nowrap"
              >
                Sign in with Google
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 px-4 sm:px-8 py-6 max-w-7xl w-full mx-auto">
          {workspaceError && (
            <div
              role="alert"
              className="mb-6 p-4 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-sm text-[#991B1B]"
            >
              {workspaceError}
            </div>
          )}

          {dataLoading ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="h-28 bg-white border border-[#E2E8F0] rounded-lg animate-pulse"
                  />
                ))}
              </div>
              <div className="h-64 bg-white border border-[#E2E8F0] rounded-lg animate-pulse" />
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <OverviewView
                  metrics={metrics}
                  quotes={quotes}
                  quotesLoading={quotesLoading}
                  lastQuoteFetch={lastQuoteFetch}
                  onRefreshQuotes={handleRefreshQuotes}
                  onNavigate={setActiveTab}
                  onOpenAddHolding={() => {
                    setActiveTab('holdings');
                    setShowAddHoldingModal(true);
                  }}
                  onInspectTicker={(ticker) => {
                    setSelectedResearchTicker(ticker);
                    setActiveTab('research');
                  }}
                  canSeedSample={Boolean(user) && !sampleSeeded}
                  onSeedSample={handleSeedSample}
                  seeding={seeding}
                />
              )}

              {activeTab === 'holdings' && (
                <HoldingsView
                  accounts={accounts}
                  metrics={metrics}
                  isSampleMode={isSampleMode}
                  onSaveAccount={handleSaveAccount}
                  onDeleteAccount={handleDeleteAccount}
                  onSaveHolding={handleSaveHolding}
                  onDeleteHolding={handleDeleteHolding}
                  showAddHoldingModal={showAddHoldingModal}
                  setShowAddHoldingModal={setShowAddHoldingModal}
                />
              )}

              {activeTab === 'research' && (
                <ResearchView
                  favorites={favorites}
                  quotes={quotes}
                  metrics={metrics}
                  selectedTicker={selectedResearchTicker}
                  onSelectTicker={setSelectedResearchTicker}
                  onAddFavorite={handleAddFavorite}
                  onRemoveFavorite={handleRemoveFavorite}
                  onEnsureQuote={handleEnsureQuote}
                />
              )}

              {activeTab === 'agent' && (
                <AgentView
                  analyses={
                    isSampleMode
                      ? [
                          {
                            ...SAMPLE_ANALYSIS,
                            metricsSnapshot: {
                              totalMarketValue: metrics.totalMarketValue,
                              totalCostBasis: metrics.totalCostBasis,
                              totalUnrealizedGainLoss: metrics.totalUnrealizedGainLoss,
                              totalUnrealizedGainLossPct:
                                metrics.totalUnrealizedGainLossPct,
                              positionCount: metrics.positionCount,
                              lotCount: metrics.lotCount,
                              hasMissingQuotes: metrics.hasMissingQuotes,
                              hasStaleQuotes: metrics.hasStaleQuotes,
                            },
                          },
                        ]
                      : analyses
                  }
                  isSampleMode={isSampleMode}
                  running={agentRunning}
                  error={agentError}
                  onRunAnalysis={handleRunAgent}
                  onSignIn={handleSignIn}
                />
              )}

              {activeTab === 'mcp' && (
                <McpView
                  isSampleMode={isSampleMode}
                  onSignIn={handleSignIn}
                  onPortfolioChanged={async () => {
                    if (user) await refreshSignedInWorkspace(user);
                  }}
                />
              )}

              {activeTab === 'docs' && <DocsView />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <PortfolioApp />
    </ErrorBoundary>
  );
}
