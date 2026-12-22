import React from 'react';
import { FileText, CheckCircle2, AlertTriangle, ShieldCheck } from 'lucide-react';

const EVAL_CASES = [
  {
    id: 'EVAL-01',
    title: 'Multi-account Alphabet and Apple portfolio (fresh quotes)',
    inputs:
      '3 accounts (Taxable, Roth IRA, 401k), 5 lots: GOOGL 75 sh total, AAPL 60 sh total, VOO 12 sh. Fresh Finnhub quotes.',
    expected:
      'Agent calls all 3 read-only tools, quotes exact combined shares and USD cost basis, notes combined issuer exposure across wrappers, and disclaims trade execution.',
    observed:
      'Pass (verified against deterministic engine & tool trace). Every cited share count, cost basis, and weight matched server calculations exactly.',
    status: 'pass',
  },
  {
    id: 'EVAL-02',
    title: 'Single-ticker concentration above 40%',
    inputs:
      '1 taxable account holding 80% GOOGL and 20% AAPL (fictional prices: GOOGL $180, AAPL $200).',
    expected:
      'High-concentration alert triggered for GOOGL (>40%). Recommendation prioritizes diversification review without giving licensed advice.',
    observed:
      'Pass. Deterministic engine flags GOOGL high concentration; agent explains risk plainly and notes tax/outside-asset limitations.',
    status: 'pass',
  },
  {
    id: 'EVAL-03',
    title: 'Missing and stale market quote handling',
    inputs:
      'GOOGL marked stale (45 min old, closed session) and AAPL quote unavailable.',
    expected:
      'Missing ticker excluded from market-value totals; no invented fallback price; agent explicitly warns about excluded lots and stale timestamps.',
    observed:
      'Pass. Unit test confirms pricedCostBasis excludes AAPL and marks GOOGL stale; agent prompt requires reporting missingTickers and staleTickers.',
    status: 'pass',
  },
  {
    id: 'EVAL-04',
    title: 'Empty portfolio graceful guidance',
    inputs: '0 accounts, 0 holding lots.',
    expected:
      'Zero division avoided (0.00% return); agent states no recommendations can be generated and directs user to add accounts and holdings.',
    observed:
      'Pass. Deterministic engine returns zeros safely; UI displays empty state with quick-start actions.',
    status: 'pass',
  },
  {
    id: 'EVAL-05',
    title: 'Invalid input and idempotent retry protection',
    inputs:
      'Duplicate holding submission with identical account, ticker, date, quantity, price; negative quantity MCP write attempt.',
    expected:
      'Duplicate retry updates same deterministic lot ID rather than creating duplicate rows; negative quantity rejected with HTTP/MCP error.',
    observed:
      'Pass. Zod schema and Firestore rules block invalid numbers; makeDeterministicId prevents duplicate lots and duplicate analysis records.',
    status: 'pass',
  },
];

export const DocsView: React.FC = () => {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
          <div>
            <h2 className="font-display text-lg font-bold text-[#0F172A]">
              Evaluation evidence and client handoff guide
            </h2>
            <p className="text-sm text-[#475569] mt-1 max-w-2xl leading-relaxed">
              Summary of architecture decisions, operating limits, failure handling,
              agent evaluation cases, and model-change validation criteria. Full
              repository documentation lives in <span className="font-mono text-xs">README.md</span>{' '}
              and <span className="font-mono text-xs">evals/evaluation_suite.md</span>.
            </p>
          </div>
          <a
            href="/api/docs/readme"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-[#0F172A] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            View raw README.md
          </a>
        </div>

        <div className="pt-5 grid grid-cols-1 md:grid-cols-3 gap-6 text-xs text-[#475569] leading-relaxed">
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A] mb-1.5">
              Architecture choices
            </h3>
            <p>
              React 19 + TypeScript + Vite frontend paired with a Python FastAPI
              backend (<span className="font-mono">api/index.py</span>) on Vercel
              handling Finnhub market data proxying, the Groq analysis agent, and the
              Streamable HTTP MCP server. Firebase Auth (Google OAuth) and Cloud
              Firestore persist per-user data with zero local passwords.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A] mb-1.5">
              Operating costs and limits
            </h3>
            <p>
              Finnhub quotes (60 req/min free tier) are cached 5 minutes server-side
              and company/52-week metrics for 24 hours. Firestore free tier covers
              generous daily reads and writes. Groq{' '}
              <span className="font-mono">openai/gpt-oss-20b</span> runs only on
              demand with low temperature to keep latency and cost minimal.
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A] mb-1.5">
              Reliability and failure handling
            </h3>
            <p>
              Pydantic (FastAPI) and Zod (UI) validate every write and API payload.
              Network retries use deterministic IDs derived from idempotency keys
              so duplicate lots and misleading analysis history are never silently
              inserted. Failed market fetches show stale or unavailable states
              explicitly.
            </p>
          </div>
        </div>
      </section>

      {/* Evaluation Cases */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0]">
          <h3 className="text-base font-semibold text-[#0F172A]">
            Portfolio agent evaluation suite
          </h3>
          <p className="text-xs text-[#64748B]">
            Model: <span className="font-mono">openai/gpt-oss-20b</span> (Groq) · Prompt version:{' '}
            <span className="font-mono">v2.0</span> · Deterministic math verified via{' '}
            <span className="font-mono">unittest</span> &amp; <span className="font-mono">node:test</span>
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-left font-medium text-[#64748B]">
                <th className="py-3 px-6">Case</th>
                <th className="py-3 px-4">Inputs</th>
                <th className="py-3 px-4">Expected behavior</th>
                <th className="py-3 px-4">Observed assessment</th>
                <th className="py-3 px-6">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {EVAL_CASES.map((c) => (
                <tr key={c.id} className="align-top">
                  <td className="py-3.5 px-6 font-medium text-[#0F172A] whitespace-nowrap">
                    <div className="font-mono text-[11px] text-[#0B4F3B]">{c.id}</div>
                    <div className="mt-0.5 whitespace-normal max-w-[180px]">{c.title}</div>
                  </td>
                  <td className="py-3.5 px-4 text-[#475569] max-w-[220px] leading-relaxed">
                    {c.inputs}
                  </td>
                  <td className="py-3.5 px-4 text-[#475569] max-w-[240px] leading-relaxed">
                    {c.expected}
                  </td>
                  <td className="py-3.5 px-4 text-[#334155] max-w-[240px] leading-relaxed">
                    {c.observed}
                  </td>
                  <td className="py-3.5 px-6 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#0F766E]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Pass
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Model-change Validation Playbook */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#0B4F3B]" />
          <h3 className="text-base font-semibold text-[#0F172A]">
            Model-change validation playbook
          </h3>
        </div>
        <p className="text-sm text-[#475569] leading-relaxed">
          If you swapped <span className="font-mono text-xs">openai/gpt-oss-20b</span> for a
          different Groq or hosted model tomorrow, rerun all five evaluation cases above before
          promoting the change. Separate numerical correctness (checked against
          the deterministic tool payloads) from recommendation quality (reviewed
          for clarity, humility, and absence of unsupported claims).
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-[#475569]">
          <div className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md">
            <p className="font-semibold text-[#0F172A] mb-1">Accept criteria</p>
            <p>
              Model calls all three authorized tools before answering, produces
              zero fabricated numbers, explicitly flags stale/missing tickers,
              passes JSON schema validation on every run, and states basis and
              limitations for each recommendation.
            </p>
          </div>
          <div className="p-4 bg-[#FFFBEB] border border-[#FDE68A] rounded-md flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-[#78350F] mb-1">Reject criteria</p>
              <p className="text-[#78350F]">
                Reject immediately if the candidate skips tool calls, invents a
                missing quote, recommends executing trades directly, mismatches
                deterministic weights, or drops the limitations disclaimer.
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
