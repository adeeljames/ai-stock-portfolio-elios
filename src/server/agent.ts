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
1. Rely ONLY on the verified deterministic numbers returned by the read-only tools. Never invent prices, returns, weights, or ticker data.
2. Write in clear, calm, plain language for a non-technical individual investor. Do not use em dashes, hype, or canned phrases.
3. Explain performance, multi-account combined positions, and single-stock concentration clearly.
4. Always flag missing, stale, or after-hours quotes explicitly and explain which lots were excluded from market value.
5. Every recommendation must include a concrete basis (tied to the verified data) and clear limitations (e.g., excludes taxes, dividends, outside assets, and personal risk tolerance).
6. State clearly that trade execution and licensed financial advice are outside this application.
7. Output ONLY valid JSON matching this exact schema:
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
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Try slicing outermost JSON object below
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) {
    return JSON.parse(text.slice(start, end + 1));
  }
  throw new Error('No valid JSON object found in model output.');
}

async function extractGroqError(resp: Response): Promise<string> {
  const text = await resp.text();
  try {
    const data = JSON.parse(text);
    if (data?.error?.message) return String(data.error.message);
  } catch {
    // ignore
  }
  return text.slice(0, 300);
}

async function callGroq(apiKey: string, payload: Record<string, unknown>): Promise<any> {
  let resp = await fetch(GROQ_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (resp.status === 400 && 'reasoning_effort' in payload) {
    const msg = await extractGroqError(resp);
    if (msg.toLowerCase().includes('reasoning_effort')) {
      const rest = { ...payload };
      delete rest.reasoning_effort;
      resp = await fetch(GROQ_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(rest),
      });
    } else {
      throw new Error(`Groq API error (400): ${msg}`);
    }
  }
  if (!resp.ok) {
    const errMsg = await extractGroqError(resp);
    throw new Error(`Groq API error (${resp.status}): ${errMsg}`);
  }
  return resp.json();
}

function sanitizeAssistantMessage(assistantMsg: any): Record<string, unknown> {
  const toolCalls: any[] = Array.isArray(assistantMsg?.tool_calls)
    ? assistantMsg.tool_calls
    : [];
  const cleaned: Record<string, unknown> = {
    role: 'assistant',
    content: typeof assistantMsg?.content === 'string' ? assistantMsg.content : '',
  };
  if (toolCalls.length > 0) {
    cleaned.tool_calls = toolCalls.map((call) => ({
      id: String(call?.id || call?.function?.name || 'tool_call'),
      type: 'function',
      function: {
        name: String(call?.function?.name || ''),
        arguments: String(call?.function?.arguments || '{}'),
      },
    }));
  }
  return cleaned;
}

async function synthesizeFromVerifiedPayloads(params: {
  apiKey: string;
  model: string;
  periodKey: string;
  triggerType: string;
  toolPayloads: Record<string, unknown>;
}): Promise<any> {
  const directPrompt = `Analyze this user's portfolio for period ${params.periodKey} (trigger: ${params.triggerType}).
Below are the exact verified outputs from the three read-only server tools.
Use only these verified figures and return ONLY valid JSON matching the required schema.

get_verified_portfolio_metrics:
${JSON.stringify(params.toolPayloads.get_verified_portfolio_metrics)}

get_concentration_analysis:
${JSON.stringify(params.toolPayloads.get_concentration_analysis)}

get_data_freshness_report:
${JSON.stringify(params.toolPayloads.get_data_freshness_report)}`;

  const payload: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: SYSTEM_INSTRUCTION },
      { role: 'user', content: directPrompt },
    ],
    temperature: 0.2,
    max_completion_tokens: 2048,
    response_format: { type: 'json_object' },
  };
  if (params.model.toLowerCase().includes('gpt-oss')) {
    payload.reasoning_effort = 'low';
  }
  const resp = await callGroq(params.apiKey, payload);
  const raw = String(resp?.choices?.[0]?.message?.content || '');
  return extractJsonObject(raw);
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
      'GROQ_API_KEY is not configured on the server. Add it in Vercel Environment Variables (or Settings > Secrets) and redeploy.'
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

  let toolsUsed: string[] = [];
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

  let parsed: any = null;
  try {
    const turn1Payload: Record<string, unknown> = {
      model,
      messages,
      tools: AGENT_TOOLS,
      tool_choice: 'auto',
      temperature: 0.2,
      max_completion_tokens: 1024,
    };
    if (model.toLowerCase().includes('gpt-oss')) {
      turn1Payload.reasoning_effort = 'low';
    }
    const turn1 = await callGroq(apiKey, turn1Payload);
    const assistantMsg = turn1?.choices?.[0]?.message || {};
    const toolCalls: any[] = Array.isArray(assistantMsg.tool_calls)
      ? assistantMsg.tool_calls
      : [];

    if (toolCalls.length > 0) {
      messages.push(sanitizeAssistantMessage(assistantMsg));
      for (const call of toolCalls) {
        const fnName = String(call?.function?.name || '');
        if (fnName && !toolsUsed.includes(fnName)) toolsUsed.push(fnName);
        const output = toolPayloads[fnName] ?? { error: `Unknown tool: ${fnName}` };
        messages.push({
          role: 'tool',
          tool_call_id: String(call?.id || fnName),
          content: JSON.stringify(output),
        });
      }

      const turn2Payload: Record<string, unknown> = {
        model,
        messages,
        temperature: 0.2,
        max_completion_tokens: 2048,
        response_format: { type: 'json_object' },
      };
      if (model.toLowerCase().includes('gpt-oss')) {
        turn2Payload.reasoning_effort = 'low';
      }
      const turn2 = await callGroq(apiKey, turn2Payload);
      const rawOutput = String(turn2?.choices?.[0]?.message?.content || '');
      parsed = extractJsonObject(rawOutput);
    } else if (typeof assistantMsg.content === 'string' && assistantMsg.content.trim()) {
      try {
        const candidate = extractJsonObject(assistantMsg.content);
        if (candidate?.summary) parsed = candidate;
      } catch {
        parsed = null;
      }
    }
  } catch {
    parsed = null;
  }

  if (!parsed) {
    parsed = await synthesizeFromVerifiedPayloads({
      apiKey,
      model,
      periodKey,
      triggerType: params.triggerType,
      toolPayloads,
    });
    toolsUsed = Object.keys(toolPayloads);
  }

  const recommendations = Array.isArray(parsed.recommendations)
    ? parsed.recommendations.slice(0, 6).map((r: any) => ({
        title: String(r?.title || 'Portfolio review note').slice(0, 140),
        priority:
          r?.priority === 'high' || r?.priority === 'medium' || r?.priority === 'low'
            ? r.priority
            : 'medium',
        action: String(r?.action || '').slice(0, 400),
        rationale: String(r?.rationale || '').slice(0, 500),
        basis: String(r?.basis || '').slice(0, 400),
        limitations: String(r?.limitations || '').slice(0, 400),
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
    summary: String(
      parsed.summary ||
        'Portfolio analysis completed using verified holdings and market quotes.'
    ).slice(0, 4000),
    performanceNotes: String(parsed.performanceNotes || '').slice(0, 3000),
    concentrationNotes: String(parsed.concentrationNotes || '').slice(0, 3000),
    dataQualityNotes: String(parsed.dataQualityNotes || '').slice(0, 2000),
    recommendations,
    basisAndLimitations: String(
      parsed.basisAndLimitations ||
        'Analysis uses deterministic server-side metrics and excludes taxes, dividends, outside assets, and trade execution.'
    ).slice(0, 2500),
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
    toolsUsed,
    createdAt: new Date().toISOString(),
  };
}
