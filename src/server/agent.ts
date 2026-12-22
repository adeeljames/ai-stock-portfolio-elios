import {
  computePortfolioMetrics,
  currentMonthKey,
  makeDeterministicId,
} from '../lib/portfolioMath.ts';
import type {
  HoldingLot,
  MarketQuote,
  PortfolioAccount,
  PortfolioAnalysis,
} from '../types/portfolio.ts';

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const AGENT_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
export const AGENT_PROMPT_VERSION = 'v2.0';

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_verified_portfolio_metrics',
      description:
        'Returns the deterministic USD portfolio totals, account breakdown, and combined ticker positions computed server-side.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_concentration_analysis',
      description:
        'Returns single-ticker portfolio weights and flags positions above 25% (elevated) and 40% (high).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_data_freshness_report',
      description:
        'Reports which tickers have fresh, stale, or unavailable market quotes and their exact timestamps.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

const SYSTEM_INSTRUCTION = `You are a careful portfolio analysis assistant inside Meridian Portfolio Ledger.
Follow these strict rules:
1. Call the provided read-only tools first to retrieve verified deterministic numbers. Never invent prices, returns, weights, or ticker data.
2. Write in clear, calm, plain language for a non-technical individual investor. Do not use em dashes, hype, or canned phrases.
3. Explain performance, multi-account combined positions, and single-stock concentration clearly.
4. Always flag missing, stale, or after-hours quotes explicitly and explain which lots were excluded from market value.
5. Every recommendation must include a concrete basis (tied to the verified data) and clear limitations (e.g., excludes taxes, dividends, outside assets, and personal risk tolerance).
6. State clearly that trade execution and licensed financial advice are outside this application.
7. Return ONLY valid JSON matching this schema:
{
  "summary": "string",
  "performanceNotes": "string",
  "concentrationNotes": "string",
  "dataQualityNotes": "string",
  "recommendations": [
    {
      "title": "string",
      "priority": "high | medium | low",
      "action": "string",
      "rationale": "string",
      "basis": "string",
      "limitations": "string"
    }
  ],
  "basisAndLimitations": "string"
}`;

function extractJsonObject(raw: string): any {
  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  return JSON.parse(text.trim());
}

async function callGroq(apiKey: string, payload: Record<string, unknown>): Promise<any> {
  const resp = await fetch(GROQ_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Groq API error (${resp.status}): ${errText.slice(0, 300)}`);
  }
  return resp.json();
}

export async function runPortfolioAgentAnalysis(params: {
  ownerId: string;
  accounts: PortfolioAccount[];
  holdings: HoldingLot[];
  quotes: Record<string, MarketQuote>;
  triggerType: 'monthly' | 'on_demand';
  idempotencyKey?: string;
}): Promise<PortfolioAnalysis> {
  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  const model = (process.env.GROQ_MODEL || AGENT_MODEL).trim() || 'openai/gpt-oss-20b';
  if (!apiKey) {
    throw new Error(
      'GROQ_API_KEY is not configured on the server. Add it in Vercel Environment Variables (or Settings > Secrets) to run the analysis agent.'
    );
  }

  const metrics = computePortfolioMetrics(
    params.accounts,
    params.holdings,
    params.quotes
  );
  const periodKey = currentMonthKey();
  const idempotencyKey = (
    params.idempotencyKey ||
    (params.triggerType === 'monthly'
      ? `monthly-${periodKey}`
      : `ondemand-${periodKey}-${new Date().toISOString().slice(0, 16).replace(/[^0-9]/g, '')}`)
  ).slice(0, 128);

  const toolsUsed = new Set<string>();
  const toolPayloads: Record<string, unknown> = {
    get_verified_portfolio_metrics: {
      currency: metrics.currency,
      lotCount: metrics.lotCount,
      accountCount: metrics.accountCount,
      positionCount: metrics.positionCount,
      totalCostBasis: metrics.totalCostBasis,
      pricedCostBasis: metrics.pricedCostBasis,
      totalMarketValue: metrics.totalMarketValue,
      totalUnrealizedGainLoss: metrics.totalUnrealizedGainLoss,
      totalUnrealizedGainLossPct: metrics.totalUnrealizedGainLossPct,
      accountSummaries: metrics.accountSummaries.map((a) => ({
        accountName: a.account.name,
        accountType: a.account.type,
        lotCount: a.lotCount,
        totalCostBasis: a.totalCostBasis,
        marketValue: a.marketValue,
        unrealizedGainLoss: a.unrealizedGainLoss,
        portfolioWeightPct: a.portfolioWeightPct,
        hasMissingQuotes: a.hasMissingQuotes,
      })),
      combinedPositions: metrics.combinedPositions.map((p) => ({
        ticker: p.ticker,
        companyName: p.companyName,
        totalQuantity: p.totalQuantity,
        accounts: p.accountNames,
        weightedAvgCost: p.weightedAvgCost,
        currentPrice: p.currentPrice,
        marketValue: p.marketValue,
        unrealizedGainLoss: p.unrealizedGainLoss,
        unrealizedGainLossPct: p.unrealizedGainLossPct,
        portfolioWeightPct: p.portfolioWeightPct,
        quoteStatus: p.quoteStatus,
      })),
      assumptions: metrics.assumptions,
    },
    get_concentration_analysis: {
      alerts: metrics.concentrationAlerts,
      weights: metrics.combinedPositions.map((p) => ({
        ticker: p.ticker,
        weightPct: p.portfolioWeightPct,
        flag: p.concentrationFlag,
        accountCount: p.accountIds.length,
      })),
    },
    get_data_freshness_report: {
      computedAt: metrics.computedAt,
      hasMissingQuotes: metrics.hasMissingQuotes,
      missingTickers: metrics.missingTickers,
      hasStaleQuotes: metrics.hasStaleQuotes,
      staleTickers: metrics.staleTickers,
      quoteDetails: Object.values(params.quotes).map((q) => ({
        ticker: q.ticker,
        status: q.status,
        asOf: q.asOf,
        ageMinutes: q.ageMinutes,
        marketState: q.marketState,
        source: q.source,
        errorMessage: q.errorMessage,
      })),
    },
  };

  const userPrompt = `Analyze this user's portfolio for period ${periodKey} (trigger: ${params.triggerType}).
Use get_verified_portfolio_metrics, get_concentration_analysis, and get_data_freshness_report before writing your final structured JSON analysis.
If the portfolio has zero holdings, explain clearly that no recommendations can be made yet and guide the user to add accounts and holdings first.`;

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: SYSTEM_INSTRUCTION },
    { role: 'user', content: userPrompt },
  ];

  const turn1 = await callGroq(apiKey, {
    model,
    messages,
    tools: AGENT_TOOLS,
    tool_choice: 'auto',
    temperature: 0.2,
  });

  const assistantMsg = turn1?.choices?.[0]?.message || {};
  const toolCalls: any[] = Array.isArray(assistantMsg.tool_calls)
    ? assistantMsg.tool_calls
    : [];
  let rawOutput = String(assistantMsg.content || '');

  if (toolCalls.length > 0) {
    messages.push(assistantMsg);
    for (const call of toolCalls) {
      const fnName = String(call?.function?.name || '');
      if (fnName) toolsUsed.add(fnName);
      const output = toolPayloads[fnName] ?? { error: `Unknown tool: ${fnName}` };
      messages.push({
        role: 'tool',
        tool_call_id: call.id || fnName,
        content: JSON.stringify(output),
      });
    }

    const turn2 = await callGroq(apiKey, {
      model,
      messages,
      temperature: 0.2,
      response_format: { type: 'json_object' },
    });
    rawOutput = String(turn2?.choices?.[0]?.message?.content || '');
  }

  let parsed: any;
  try {
    parsed = extractJsonObject(rawOutput);
  } catch {
    throw new Error(
      'The Groq analysis agent returned an unexpected response format. Please retry the run.'
    );
  }

  const recommendations = Array.isArray(parsed.recommendations)
    ? parsed.recommendations.slice(0, 6).map((r: any) => ({
        title: String(r.title || 'Portfolio review note').slice(0, 140),
        priority:
          r.priority === 'high' || r.priority === 'medium' || r.priority === 'low'
            ? r.priority
            : 'medium',
        action: String(r.action || '').slice(0, 400),
        rationale: String(r.rationale || '').slice(0, 500),
        basis: String(r.basis || '').slice(0, 400),
        limitations: String(r.limitations || '').slice(0, 400),
      }))
    : [];

  return {
    id: makeDeterministicId('an', idempotencyKey),
    ownerId: params.ownerId,
    periodKey,
    triggerType: params.triggerType,
    model,
    promptVersion: AGENT_PROMPT_VERSION,
    idempotencyKey,
    summary: String(parsed.summary || '').slice(0, 4000),
    performanceNotes: String(parsed.performanceNotes || '').slice(0, 3000),
    concentrationNotes: String(parsed.concentrationNotes || '').slice(0, 3000),
    dataQualityNotes: String(parsed.dataQualityNotes || '').slice(0, 2000),
    recommendations,
    basisAndLimitations: String(parsed.basisAndLimitations || '').slice(0, 2500),
    metricsSnapshot: {
      totalMarketValue: metrics.totalMarketValue,
      totalCostBasis: metrics.totalCostBasis,
      totalUnrealizedGainLoss: metrics.totalUnrealizedGainLoss,
      totalUnrealizedGainLossPct: metrics.totalUnrealizedGainLossPct,
      positionCount: metrics.positionCount,
      lotCount: metrics.lotCount,
      hasMissingQuotes: metrics.hasMissingQuotes,
      hasStaleQuotes: metrics.hasStaleQuotes,
    },
    toolsUsed: Array.from(toolsUsed),
    createdAt: new Date().toISOString(),
  };
}
