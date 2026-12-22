import React from 'react';
import { ArrowRight, Lock, LineChart, FileCheck2, Plug } from 'lucide-react';

interface LandingViewProps {
  onSignIn: () => void;
  onEnterSample: () => void;
  authLoading: boolean;
  authError: string | null;
}

export const LandingView: React.FC<LandingViewProps> = ({
  onSignIn,
  onEnterSample,
  authLoading,
  authError,
}) => {
  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      <header className="h-16 border-b border-[#E2E8F0] bg-white">
        <div className="max-w-6xl mx-auto h-full px-6 flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
            Meridian Ledger
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#475569]">
            <button
              type="button"
              onClick={onEnterSample}
              className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
            >
              Sample Portfolio
            </button>
          </nav>
          <button
            type="button"
            onClick={onSignIn}
            disabled={authLoading}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {authLoading ? 'Signing in...' : 'Sign in with Google'}
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-16 lg:py-24">
        <div className="grid lg:grid-cols-12 gap-12 lg:gap-16 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-center">
            <p className="text-xs font-mono font-medium text-[#0B4F3B] tracking-wide mb-4">
              Investment and retirement portfolio tracker
            </p>
            <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-[#0F172A] leading-[1.12] mb-6">
              See every lot across accounts with clear, verifiable math.
            </h1>
            <p className="text-base text-[#475569] leading-relaxed max-w-xl mb-8">
              Track shares held across taxable brokerages, Roth IRAs, and 401(k)
              plans in one ledger. Every total is computed deterministically from
              your recorded cost basis and live Yahoo Finance quotes, paired with
              a monthly review agent and an authenticated MCP server.
            </p>

            {authError && (
              <div
                role="alert"
                className="mb-6 p-4 bg-[#FEF2F2] border border-[#FECACA] rounded-md text-sm text-[#991B1B]"
              >
                {authError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={onSignIn}
                disabled={authLoading}
                className="inline-flex items-center gap-2.5 px-6 py-3 text-sm font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] transition-colors whitespace-nowrap disabled:opacity-60"
              >
                {authLoading ? 'Connecting to Google...' : 'Sign in with Google'}
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onEnterSample}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] transition-colors whitespace-nowrap"
              >
                Open sample portfolio
              </button>
            </div>

            <p className="mt-5 text-xs text-[#64748B]">
              Google OAuth only. No local passwords stored. Each user accesses only
              their own records across the app, agent, and MCP endpoint.
            </p>
          </div>

          <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg p-7 flex flex-col justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A] mb-1">
                Illustrative combined position ledger
              </h2>
              <p className="text-xs text-[#64748B] mb-6">
                Fictional sample figures showing how multi-account lots roll up
              </p>

              <div className="space-y-4">
                <div className="pb-4 border-b border-[#E2E8F0]">
                  <div className="flex items-baseline justify-between mb-1">
                    <span className="font-mono text-sm font-semibold text-[#0F172A]">
                      GOOGL
                    </span>
                    <span className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                      75 shares
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-[#64748B]">
                    <span>Individual Brokerage · Roth IRA</span>
                    <span className="font-mono tabular-nums">Avg cost $148.85</span>
                  </div>
                </div>

                <div className="pb-4 border-b border-[#E2E8F0]">
                  <div className="flex items-baseline justify-between mb-1">
                    <span className="font-mono text-sm font-semibold text-[#0F172A]">
                      AAPL
                    </span>
                    <span className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                      60 shares
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-[#64748B]">
                    <span>Individual Brokerage · Employer 401(k)</span>
                    <span className="font-mono tabular-nums">Avg cost $190.02</span>
                  </div>
                </div>

                <div>
                  <div className="flex items-baseline justify-between mb-1">
                    <span className="font-mono text-sm font-semibold text-[#0F172A]">
                      VOO
                    </span>
                    <span className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                      12 shares
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-[#64748B]">
                    <span>Roth IRA</span>
                    <span className="font-mono tabular-nums">Avg cost $468.00</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-8 pt-5 border-t border-[#E2E8F0] grid grid-cols-2 gap-4 text-xs text-[#475569]">
              <div className="flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-[#0B4F3B] shrink-0" />
                <span>Per-user Firestore rules</span>
              </div>
              <div className="flex items-center gap-2">
                <LineChart className="w-3.5 h-3.5 text-[#0B4F3B] shrink-0" />
                <span>Live Yahoo Finance data</span>
              </div>
              <div className="flex items-center gap-2">
                <FileCheck2 className="w-3.5 h-3.5 text-[#0B4F3B] shrink-0" />
                <span>Tool-grounded agent</span>
              </div>
              <div className="flex items-center gap-2">
                <Plug className="w-3.5 h-3.5 text-[#0B4F3B] shrink-0" />
                <span>HTTP JSON-RPC MCP</span>
              </div>
            </div>
          </div>
        </div>
      </main>

      <footer className="border-t border-[#E2E8F0] bg-white py-5">
        <div className="max-w-6xl mx-auto px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#64748B]">
          <span>Meridian Portfolio Ledger · Elios Academy FDE Capstone</span>
          <span>Educational tracking only. Trade execution is outside scope.</span>
        </div>
      </footer>
    </div>
  );
};
