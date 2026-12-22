import React, { useState } from 'react';
import { Copy, Check, Play, Lock, Terminal } from 'lucide-react';
import { auth } from '../lib/firebase.ts';

interface McpViewProps {
  isSampleMode: boolean;
  onSignIn: () => void;
  onPortfolioChanged: () => Promise<void>;
}

const MCP_TOOLS_DOC = [
  {
    name: 'get_holdings',
    mode: 'Read',
    description:
      'Returns the authenticated user accounts and individual stock purchase lots.',
  },
  {
    name: 'get_portfolio_metrics',
    mode: 'Read',
    description:
      'Computes deterministic USD holding, combined-position, account, and portfolio metrics.',
  },
  {
    name: 'get_latest_analysis',
    mode: 'Read',
    description:
      'Returns the latest saved monthly or on-demand portfolio agent analysis.',
  },
  {
    name: 'add_or_update_holding',
    mode: 'Write',
    description:
      'Validates inputs and idempotently adds or updates a lot in an account owned by the caller.',
  },
];

export const McpView: React.FC<McpViewProps> = ({
  isSampleMode,
  onSignIn,
  onPortfolioChanged,
}) => {
  const endpointUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/mcp` : '/mcp';

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selectedTool, setSelectedTool] = useState('get_holdings');
  const [toolArgs, setToolArgs] = useState('{}');
  const [responseOutput, setResponseOutput] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const claudeConfig = JSON.stringify(
    {
      mcpServers: {
        'meridian-portfolio': {
          url: endpointUrl,
          headers: {
            Authorization: 'Bearer <YOUR_FIREBASE_ID_TOKEN>',
          },
        },
      },
    },
    null,
    2
  );

  const curlExample = `curl -X POST "${endpointUrl}" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer <YOUR_FIREBASE_ID_TOKEN>" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError('Clipboard permission denied. Copy the text manually.');
    }
  };

  const handleCopyIdToken = async () => {
    setError(null);
    if (!auth.currentUser) {
      setError('Sign in with Google first to copy a short-lived ID token.');
      return;
    }
    try {
      const token = await auth.currentUser.getIdToken();
      await copyText('token', token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to retrieve ID token.');
    }
  };

  const handleTestTool = async () => {
    setError(null);
    setResponseOutput(null);
    if (!auth.currentUser) {
      setError('Sign in with Google to call the authenticated MCP endpoint.');
      return;
    }

    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = JSON.parse(toolArgs || '{}');
    } catch {
      setError('Tool arguments must be valid JSON.');
      return;
    }

    setRunning(true);
    try {
      const token = await auth.currentUser.getIdToken();
      const resp = await fetch('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: {
            name: selectedTool,
            arguments: parsedArgs,
          },
        }),
      });
      const json = await resp.json();
      setResponseOutput(JSON.stringify(json, null, 2));
      if (selectedTool === 'add_or_update_holding' && resp.ok) {
        await onPortfolioChanged();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MCP request failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
          <div>
            <h2 className="font-display text-lg font-bold text-[#0F172A]">
              Model Context Protocol (MCP) server
            </h2>
            <p className="text-sm text-[#475569] mt-1 max-w-2xl leading-relaxed">
              Connect Claude Desktop, Cursor, or any Streamable HTTP MCP client
              to read your holdings, inspect deterministic metrics, check your
              latest saved analysis, and add or update lots under strict per-user isolation.
            </p>
          </div>
          {isSampleMode ? (
            <button
              type="button"
              onClick={onSignIn}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] whitespace-nowrap"
            >
              Sign in for MCP token
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCopyIdToken}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] whitespace-nowrap"
            >
              {copiedKey === 'token' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Token copied
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  Copy short-lived ID token
                </>
              )}
            </button>
          )}
        </div>

        <div className="pt-5 grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
          <div className="flex flex-col">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold text-[#0F172A]">
                1. MCP client configuration (JSON)
              </h3>
              <button
                type="button"
                onClick={() => copyText('config', claudeConfig)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4F3B] hover:underline"
              >
                {copiedKey === 'config' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === 'config' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="flex-1 text-xs font-mono bg-[#0F172A] text-[#E2E8F0] rounded-md p-4 overflow-x-auto leading-relaxed">
              {claudeConfig}
            </pre>
          </div>

          <div className="flex flex-col">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold text-[#0F172A]">
                2. Direct curl verification
              </h3>
              <button
                type="button"
                onClick={() => copyText('curl', curlExample)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4F3B] hover:underline"
              >
                {copiedKey === 'curl' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === 'curl' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="flex-1 text-xs font-mono bg-[#0F172A] text-[#E2E8F0] rounded-md p-4 overflow-x-auto leading-relaxed">
              {curlExample}
            </pre>
          </div>
        </div>

        <p className="mt-4 text-xs text-[#64748B]">
          How user isolation works: the server verifies your Google/Firebase ID
          token cryptographically against Google public keys, then forwards your
          own bearer token to Firestore so security rules enforce ownership on
          every read and write. Tokens expire after 1 hour and are never persisted server-side.
        </p>
      </section>

      {/* Available Tools Table */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0]">
          <h3 className="text-base font-semibold text-[#0F172A]">
            Exposed MCP tools
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-left text-xs font-medium text-[#64748B]">
                <th className="py-3 px-6">Tool name</th>
                <th className="py-3 px-4">Access</th>
                <th className="py-3 px-6">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {MCP_TOOLS_DOC.map((t) => (
                <tr key={t.name}>
                  <td className="py-3 px-6 font-mono text-xs font-semibold text-[#0F172A]">
                    {t.name}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-[#475569]">
                    {t.mode}
                  </td>
                  <td className="py-3 px-6 text-xs text-[#475569]">
                    {t.description}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Interactive MCP Tool Tester */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-[#0B4F3B]" />
          <h3 className="text-base font-semibold text-[#0F172A]">
            Interactive MCP tool tester
          </h3>
        </div>
        <p className="text-xs text-[#64748B]">
          Dispatches a live JSON-RPC 2.0 <span className="font-mono">tools/call</span>{' '}
          request to <span className="font-mono">{endpointUrl}</span> using your
          active Google session token.
        </p>

        {error && (
          <div
            role="alert"
            className="p-3 bg-[#FEF2F2] border border-[#FECACA] rounded text-xs text-[#991B1B]"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-4">
            <label
              htmlFor="mcp-tool-select"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              Tool
            </label>
            <select
              id="mcp-tool-select"
              value={selectedTool}
              onChange={(e) => {
                const name = e.target.value;
                setSelectedTool(name);
                if (name === 'add_or_update_holding') {
                  setToolArgs(
                    JSON.stringify(
                      {
                        accountId: 'acc-taxable-brokerage',
                        ticker: 'GOOGL',
                        companyName: 'Alphabet Inc.',
                        quantity: 5,
                        purchasePrice: 175.0,
                        purchaseDate: '2026-12-01',
                        fees: 0,
                        notes: 'Added via MCP tester',
                      },
                      null,
                      2
                    )
                  );
                } else {
                  setToolArgs('{}');
                }
              }}
              className="w-full px-3 py-2 text-xs font-mono border border-[#CBD5E1] rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
            >
              {MCP_TOOLS_DOC.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-8">
            <label
              htmlFor="mcp-args"
              className="block text-xs font-medium text-[#334155] mb-1"
            >
              JSON arguments
            </label>
            <textarea
              id="mcp-args"
              rows={selectedTool === 'add_or_update_holding' ? 8 : 2}
              value={toolArgs}
              onChange={(e) => setToolArgs(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4F3B]/30 focus:border-[#0B4F3B]"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={handleTestTool}
          disabled={running || isSampleMode}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0B4F3B] rounded-md hover:bg-[#083D2D] disabled:opacity-50"
        >
          <Play className="w-3.5 h-3.5" />
          {running ? 'Sending request...' : 'Send tools/call request'}
        </button>

        {responseOutput && (
          <pre className="text-xs font-mono bg-[#0F172A] text-[#E2E8F0] rounded-md p-4 overflow-x-auto max-h-96">
            {responseOutput}
          </pre>
        )}
      </section>
    </div>
  );
};
