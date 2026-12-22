import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  extractBearerToken,
  verifyFirebaseIdToken,
  type VerifiedAuthUser,
} from './auth.ts';
import {
  restGetLatestAnalysis,
  restListAccounts,
  restListHoldings,
  restUpsertHolding,
} from './firestoreRest.ts';
import { fetchQuotesBatch } from './marketData.ts';
import {
  computePortfolioMetrics,
  makeDeterministicId,
  normalizeTicker,
} from '../lib/portfolioMath.ts';

const AddOrUpdateHoldingSchema = z.object({
  accountId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  ticker: z
    .string()
    .min(1)
    .max(10)
    .transform((v) => normalizeTicker(v))
    .refine((v) => /^[A-Z0-9.-]{1,10}$/.test(v), 'Invalid ticker symbol format'),
  companyName: z.string().max(120).optional(),
  quantity: z.number().finite().positive().max(10_000_000),
  purchasePrice: z.number().finite().positive().max(10_000_000),
  purchaseDate: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
  fees: z.number().finite().min(0).max(1_000_000).default(0),
  notes: z.string().max(400).default(''),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const MCP_TOOLS = [
  {
    name: 'get_holdings',
    description:
      'Retrieve the authenticated user accounts and individual stock purchase lots.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_portfolio_metrics',
    description:
      'Compute deterministic USD holding, combined-position, account, and portfolio metrics using live market quotes.',
    inputSchema: {
      type: 'object',
      properties: {
        refreshQuotes: {
          type: 'boolean',
          description: 'If true, bypass the 5-minute quote cache.',
        },
      },
    },
  },
  {
    name: 'get_latest_analysis',
    description:
      'Retrieve the latest saved monthly or on-demand analysis produced by the portfolio agent.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'add_or_update_holding',
    description:
      'Add a new stock lot or idempotently update an existing lot inside one of the authenticated user accounts.',
    inputSchema: {
      type: 'object',
      required: ['accountId', 'ticker', 'quantity', 'purchasePrice', 'purchaseDate'],
      properties: {
        accountId: { type: 'string', description: 'Existing account ID owned by the user.' },
        ticker: { type: 'string', description: 'Stock ticker symbol, e.g. GOOGL or AAPL.' },
        companyName: { type: 'string', description: 'Optional company name.' },
        quantity: { type: 'number', description: 'Positive share quantity.' },
        purchasePrice: { type: 'number', description: 'Positive price per share in USD.' },
        purchaseDate: { type: 'string', description: 'YYYY-MM-DD purchase date.' },
        fees: { type: 'number', description: 'Optional non-negative fees in USD.' },
        notes: { type: 'string', description: 'Optional lot notes.' },
        idempotencyKey: {
          type: 'string',
          description: 'Optional key so retries update the same record instead of duplicating.',
        },
      },
    },
  },
];

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

async function executeMcpTool(
  user: VerifiedAuthUser,
  toolName: string,
  rawArgs: unknown
): Promise<{ isError?: boolean; content: Array<{ type: 'text'; text: string }> }> {
  try {
    if (toolName === 'get_holdings') {
      const [accounts, holdings] = await Promise.all([
        restListAccounts(user),
        restListHoldings(user),
      ]);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ownerUid: user.uid, accounts, holdings },
              null,
              2
            ),
          },
        ],
      };
    }

    if (toolName === 'get_portfolio_metrics') {
      const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as {
        refreshQuotes?: boolean;
      };
      const [accounts, holdings] = await Promise.all([
        restListAccounts(user),
        restListHoldings(user),
      ]);
      const tickers = holdings.map((h) => h.ticker);
      const quotes = await fetchQuotesBatch(tickers, Boolean(args.refreshQuotes));
      const metrics = computePortfolioMetrics(accounts, holdings, quotes);
      return {
        content: [{ type: 'text', text: JSON.stringify(metrics, null, 2) }],
      };
    }

    if (toolName === 'get_latest_analysis') {
      const latest = await restGetLatestAnalysis(user);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              latest ?? { message: 'No saved portfolio analysis found yet.' },
              null,
              2
            ),
          },
        ],
      };
    }

    if (toolName === 'add_or_update_holding') {
      const parsed = AddOrUpdateHoldingSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Invalid input: ${parsed.error.issues
                .map((i) => `${i.path.join('.')}: ${i.message}`)
                .join('; ')}`,
            },
          ],
        };
      }
      const data = parsed.data;
      const accounts = await restListAccounts(user);
      const ownsAccount = accounts.some((a) => a.id === data.accountId);
      if (!ownsAccount) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Account "${data.accountId}" was not found in your portfolio. Call get_holdings first to see your valid account IDs.`,
            },
          ],
        };
      }

      const idempotencyKey =
        data.idempotencyKey ||
        `${data.accountId}-${data.ticker}-${data.purchaseDate}-${data.quantity}-${data.purchasePrice}`;
      const holdingId = makeDeterministicId('lot', idempotencyKey);

      const result = await restUpsertHolding(user, {
        id: holdingId,
        accountId: data.accountId,
        ticker: data.ticker,
        companyName: data.companyName || data.ticker,
        quantity: data.quantity,
        purchasePrice: data.purchasePrice,
        purchaseDate: data.purchaseDate,
        fees: data.fees,
        notes: data.notes,
        idempotencyKey,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                status: result.action,
                holdingId: result.holdingId,
                ticker: data.ticker,
                accountId: data.accountId,
                quantity: data.quantity,
                purchasePrice: data.purchasePrice,
                idempotencyKey,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: err instanceof Error ? err.message : 'Tool execution failed.',
        },
      ],
    };
  }
}

export async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res
      .status(401)
      .json(
        jsonRpcError(
          req.body?.id ?? null,
          -32001,
          'Missing Authorization: Bearer <Firebase ID Token> header.'
        )
      );
    return;
  }

  let user: VerifiedAuthUser;
  try {
    user = await verifyFirebaseIdToken(token);
  } catch (err) {
    res
      .status(401)
      .json(
        jsonRpcError(
          req.body?.id ?? null,
          -32001,
          err instanceof Error ? err.message : 'Invalid authentication token.'
        )
      );
    return;
  }

  const body = req.body;
  if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    res.status(400).json(jsonRpcError(body?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 request.'));
    return;
  }

  const { id, method, params } = body;

  if (method === 'initialize') {
    res.json(
      jsonRpcResult(id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: {
          name: 'meridian-portfolio-mcp',
          version: '1.0.0',
        },
      })
    );
    return;
  }

  if (method === 'notifications/initialized') {
    res.status(204).end();
    return;
  }

  if (method === 'ping') {
    res.json(jsonRpcResult(id, {}));
    return;
  }

  if (method === 'tools/list') {
    res.json(jsonRpcResult(id, { tools: MCP_TOOLS }));
    return;
  }

  if (method === 'tools/call') {
    const toolName = typeof params?.name === 'string' ? params.name : '';
    const args = params?.arguments ?? {};
    const result = await executeMcpTool(user, toolName, args);
    res.json(jsonRpcResult(id, result));
    return;
  }

  res.status(404).json(jsonRpcError(id, -32601, `Method not found: ${method}`));
}
