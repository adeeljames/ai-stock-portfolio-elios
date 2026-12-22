import React, { useEffect, useState } from 'react';
import {
  Play,
  AlertTriangle,
  History,
  CheckCircle2,
  ShieldAlert,
  Loader2,
} from 'lucide-react';
import {
  formatCurrency,
  formatPercent,
  formatTimestamp,
} from '../lib/portfolioMath.ts';
import type { PortfolioAnalysis } from '../types/portfolio.ts';

interface AgentViewProps {
  analyses: PortfolioAnalysis[];
  isSampleMode: boolean;
  running: boolean;
  error: string | null;
  onRunAnalysis: (triggerType: 'monthly' | 'on_demand') => Promise<void>;
  onSignIn: () => void;
}

export const AgentView: React.FC<AgentViewProps> = ({
  analyses,
  isSampleMode,
  running,
  error,
  onRunAnalysis,
  onSignIn,
}) => {
  const [selectedId, setSelectedId] = useState<string>(analyses[0]?.id || '');

  useEffect(() => {
    if (analyses[0]?.id) {
      setSelectedId(analyses[0].id);
    }
  }, [analyses[0]?.id]);

  const active =
    analyses.find((a) => a.id === selectedId) || analyses[0] || null;

  return (
    <div className="space-y-6">
      {/* Header Control Bar */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="font-display text-lg font-bold text-[#0F172A]">
            Managed portfolio analysis agent
          </h2>
          <p className="text-sm text-[#475569] mt-1 leading-relaxed">
            Runs on a monthly cadence with an on-demand review trigger. Powered by{' '}
            <span className="font-mono text-xs text-[#0F172A]">openai/gpt-oss-20b</span>{' '}
            via Groq calling verified server-side tools so every figure matches your deterministic ledger.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {isSampleMode ? (
            <button
              type="button"
              onClick={onSignIn}
              className="px-4 py-2.5 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] whitespace-nowrap"
            >
              Sign in to run live agent
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onRunAnalysis('on_demand')}
              disabled={running}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] disabled:opacity-60 whitespace-nowrap"
            >
              {running ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Running analysis...
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  Run analysis now
                </>
              )}
            </button>
          )}
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="p-4 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-sm text-[#991B1B] flex items-start gap-2.5"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Saved history list */}
        <aside className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-lg overflow-hidden h-fit">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center gap-2">
            <History className="w-4 h-4 text-[#64748B]" />
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Saved analysis history
            </h3>
          </div>
          {analyses.length === 0 ? (
            <div className="p-6 text-xs text-[#64748B]">
              No saved runs yet. Click &ldquo;Run analysis now&rdquo; to generate your first grounded report.
            </div>
          ) : (
            <ul className="divide-y divide-[#E2E8F0]">
              {analyses.map((run) => {
                const isSelected = active?.id === run.id;
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(run.id)}
                      className={`w-full px-5 py-3.5 text-left transition-colors ${
                        isSelected ? 'bg-[#0B4F3B]/6' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span
                          className={`font-mono text-xs font-semibold ${
                            isSelected ? 'text-[#0B4F3B]' : 'text-[#0F172A]'
                          }`}
                        >
                          {run.periodKey} · {run.triggerType === 'monthly' ? 'Monthly' : 'On-demand'}
                        </span>
                        <span className="font-mono text-[11px] text-[#64748B]">
                          {run.promptVersion}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#64748B] font-mono">
                        {formatTimestamp(run.createdAt)} · {run.model}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Active report */}
        <div className="lg:col-span-8 space-y-6">
          {!active ? (
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-10 text-center">
              <p className="text-sm text-[#475569]">
                Trigger an analysis run to see structured portfolio commentary,
                concentration risks, data freshness checks, and reasoned recommendations.
              </p>
            </div>
          ) : (
            <article className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-6">
              <header className="pb-5 border-b border-[#E2E8F0] flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-mono text-[#0B4F3B] mb-1">
                    Period {active.periodKey} · {active.triggerType === 'monthly' ? 'Monthly review' : 'On-demand review'} · {active.model}
                  </p>
                  <h3 className="font-display text-xl font-bold text-[#0F172A]">
                    Portfolio analysis summary
                  </h3>
                </div>
                <p className="text-xs font-mono text-[#64748B]">
                  {formatTimestamp(active.createdAt)}
                </p>
              </header>

              {/* Verified metrics snapshot */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-5 border-b border-[#E2E8F0]">
                <div>
                  <p className="text-[11px] text-[#64748B]">Market value</p>
                  <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                    {formatCurrency(active.metricsSnapshot.totalMarketValue)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#64748B]">Cost basis</p>
                  <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                    {formatCurrency(active.metricsSnapshot.totalCostBasis)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#64748B]">Unrealized G/L</p>
                  <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                    {formatCurrency(active.metricsSnapshot.totalUnrealizedGainLoss, true)}{' '}
                    ({formatPercent(active.metricsSnapshot.totalUnrealizedGainLossPct)})
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#64748B]">Coverage</p>
                  <p className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                    {active.metricsSnapshot.positionCount} tickers / {active.metricsSnapshot.lotCount} lots
                  </p>
                </div>
              </div>

              <div className="space-y-4 text-sm text-[#334155] leading-relaxed">
                <p>{active.summary}</p>
                <div>
                  <h4 className="text-xs font-semibold text-[#0F172A] mb-1">
                    Performance across accounts
                  </h4>
                  <p>{active.performanceNotes}</p>
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-[#0F172A] mb-1">
                    Concentration assessment
                  </h4>
                  <p>{active.concentrationNotes}</p>
                </div>
                <div className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md">
                  <h4 className="text-xs font-semibold text-[#0F172A] mb-1">
                    Data freshness and exclusions
                  </h4>
                  <p className="text-xs text-[#475569] leading-relaxed">
                    {active.dataQualityNotes}
                  </p>
                </div>
              </div>

              {/* Recommendations */}
              <div className="pt-4 border-t border-[#E2E8F0]">
                <h4 className="text-sm font-semibold text-[#0F172A] mb-4">
                  Reasoned recommendations
                </h4>
                <div className="space-y-4">
                  {active.recommendations.map((rec, idx) => (
                    <div
                      key={`${rec.title}-${idx}`}
                      className="pb-4 border-b border-[#E2E8F0] last:border-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
                        <h5 className="text-sm font-semibold text-[#0F172A]">
                          {idx + 1}. {rec.title}
                        </h5>
                        <span
                          className={`font-mono text-[11px] font-medium ${
                            rec.priority === 'high'
                              ? 'text-[#B91C1C]'
                              : rec.priority === 'medium'
                              ? 'text-[#B45309]'
                              : 'text-[#475569]'
                          }`}
                        >
                          Priority: {rec.priority}
                        </span>
                      </div>
                      <p className="text-sm text-[#334155] mb-2">{rec.action}</p>
                      <p className="text-xs text-[#475569] mb-1">
                        <span className="font-semibold text-[#0F172A]">Rationale:</span>{' '}
                        {rec.rationale}
                      </p>
                      <p className="text-xs text-[#475569] mb-1">
                        <span className="font-semibold text-[#0F172A]">Basis:</span>{' '}
                        {rec.basis}
                      </p>
                      <p className="text-xs text-[#64748B]">
                        <span className="font-semibold text-[#334155]">Limitations:</span>{' '}
                        {rec.limitations}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Verified Tool Trace & Disclaimer */}
              <div className="pt-4 border-t border-[#E2E8F0] space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#475569]">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
                  <span className="font-medium text-[#0F172A]">Authorized tools called:</span>
                  <span className="font-mono text-[11px]">
                    {active.toolsUsed.length > 0
                      ? active.toolsUsed.join(' · ')
                      : 'None recorded'}
                  </span>
                </div>
                <div className="flex items-start gap-2 text-xs text-[#64748B]">
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#475569]" />
                  <p>{active.basisAndLimitations}</p>
                </div>
              </div>
            </article>
          )}
        </div>
      </div>
    </div>
  );
};
