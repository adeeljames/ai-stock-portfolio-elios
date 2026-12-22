import { GoogleGenAI } from '@google/genai';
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

export const AGENT_MODEL = 'gemini-helium';
export const AGENT_PROMPT_VERSION = 'v1.2';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const ANALYSIS_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'Concise 2-4 sentence portfolio summary citing exact verified metrics.',
    },
    performanceNotes: {
      type: 'string',
      description: 'Explanation of lot and combined-position unrealized gain/loss across accounts.',
    },
    concentrationNotes: {
      type: 'string',
      description: 'Single-ticker and account concentration findings grounded in computed weights.',
    },
    dataQualityNotes: {
      type: 'string',
      description: 'Explicit callout of any missing, stale, or after-hours quotes and what was excluded.',
    },
    recommendations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          priority: { type: 'string', enum: ['high', 'medium', 'low'] },
          action: { type: 'string' },
          rationale: { type: 'string' },
          basis: { type: 'string' },
          limitations: { type: 'string' },
        },
        required: ['title', 'priority', 'action', 'rationale', 'basis', 'limitations'],
      },
    },
    basisAndLimitations: {
      type: 'string',
      description: 'Plain-language summary of assumptions, limitations, and note that trade execution is excluded.',
    },
  },
  required: [
    'summary',
    'performanceNotes',
    'concentrationNotes',
    'dataQualityNotes',
    'recommendations',
    'basisAndLimitations',
  ],
};

const AGENT_TOOLS = [
  {
    type: 'function' as const,
    name: 'get_verified_portfolio_metrics',
    description:
      'Returns the deterministic USD portfolio totals, account breakdown, and combined ticker positions computed server-side.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function' as const,
    name: 'get_concentration_analysis',
    description:
      'Returns single-ticker portfolio weights and flags positions above 25% (elevated) and 40% (high).',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function' as const,
    name: 'get_data_freshness_report',
    description:
      'Reports which tickers have fresh, stale, or unavailable market quotes and their exact timestamps.',
    parameters: { type: 'object', properties: {} },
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
7. Return valid JSON matching the requested schema.`;

export async function runPortfolioAgentAnalysis(params: {
  ownerId: string;
  accounts: PortfolioAccount[];
  holdings: HoldingLot[];
  quotes: Record<string, MarketQuote>;
  triggerType: 'monthly' | 'on_demand';
  idempotencyKey?: string;
}): Promise<PortfolioAnalysis> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets to run the analysis agent.'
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

  const turn1 = await ai.interactions.create({
    model: AGENT_MODEL,
    input: userPrompt,
    system_instruction: SYSTEM_INSTRUCTION,
    tools: AGENT_TOOLS,
    store: false,
    generation_config: { thinking_level: 'low' },
  });

  const functionCalls = (turn1.steps ?? []).filter(
    (step): step is Extract<typeof step, { type: 'function_call' }> =>
      step.type === 'function_call'
  );

  let finalText = turn1.output_text || '';

  if (functionCalls.length > 0) {
    const resultSteps = functionCalls.map((call) => {
      toolsUsed.add(call.name);
      const output = toolPayloads[call.name] ?? { error: `Unknown tool: ${call.name}` };
      return {
        type: 'function_result' as const,
        call_id: call.id,
        name: call.name,
        result: JSON.stringify(output),
      };
    });

    const turn2 = await ai.interactions.create({
      model: AGENT_MODEL,
      input: [
        { type: 'user_input', content: [{ type: 'text', text: userPrompt }] },
        ...(turn1.steps ?? []),
        ...resultSteps,
      ],
      system_instruction: SYSTEM_INSTRUCTION,
      tools: AGENT_TOOLS,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: ANALYSIS_RESPONSE_SCHEMA,
      },
      generation_config: { thinking_level: 'low' },
    });

    finalText = turn2.output_text || '';
  }

  let parsed: any;
  try {
    parsed = JSON.parse(finalText.trim());
  } catch {
    throw new Error(
      'The analysis agent returned an unexpected response format. Please retry the run.'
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
    model: AGENT_MODEL,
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
