import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { requireFirebaseAuth, type AuthenticatedRequest } from './src/server/auth.ts';
import {
  fetchHistory,
  fetchQuotesBatch,
  PROVIDER_LIMITS_NOTE,
  searchTickers,
} from './src/server/marketData.ts';
import { runPortfolioAgentAnalysis } from './src/server/agent.ts';
import { handleMcpRequest } from './src/server/mcp.ts';
import { normalizeTicker, isValidTickerSymbol } from './src/lib/portfolioMath.ts';
import type { HoldingLot, PortfolioAccount } from './src/types/portfolio.ts';

const PORT = Number(process.env.PORT || 3000);

const AnalyzeBodySchema = z.object({
  accounts: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        ownerId: z.string().min(1).max(128),
        name: z.string().min(1).max(80),
        type: z.enum(['taxable', 'roth_ira', 'traditional_ira', '401k', 'hsa', 'other']),
        institution: z.string().max(80),
        currency: z.literal('USD'),
        notes: z.string().max(300),
      })
    )
    .max(50),
  holdings: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        ownerId: z.string().min(1).max(128),
        accountId: z.string().min(1).max(64),
        ticker: z.string().min(1).max(10),
        companyName: z.string().max(120),
        quantity: z.number().finite().positive().max(10_000_000),
        purchasePrice: z.number().finite().positive().max(10_000_000),
        purchaseDate: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
        fees: z.number().finite().min(0).max(1_000_000),
        notes: z.string().max(400),
        idempotencyKey: z.string().max(128),
      })
    )
    .max(200),
  triggerType: z.enum(['monthly', 'on_demand']).default('on_demand'),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    const finnhubReady = Boolean((process.env.FINNHUB_API_KEY || '').trim());
    const groqReady = Boolean((process.env.GROQ_API_KEY || '').trim());
    res.json({
      status: 'ok',
      provider: finnhubReady ? 'Finnhub' : 'Finnhub (fallback: Yahoo Finance)',
      finnhubConfigured: finnhubReady,
      groqConfigured: groqReady,
      aiProvider: 'Groq',
      aiModel: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
      limits: PROVIDER_LIMITS_NOTE,
    });
  });

  // Public market quote endpoint (cached server-side; no user PII)
  app.get('/api/market/quotes', async (req, res) => {
    const raw = typeof req.query.tickers === 'string' ? req.query.tickers : '';
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const tickers = raw
      .split(',')
      .map((t) => normalizeTicker(t))
      .filter((t) => t.length > 0 && isValidTickerSymbol(t))
      .slice(0, 25);

    if (tickers.length === 0) {
      res.status(400).json({ error: 'Provide at least one valid ticker symbol.' });
      return;
    }

    try {
      const quotes = await fetchQuotesBatch(tickers, force);
      res.json({
        quotes,
        fetchedAt: new Date().toISOString(),
        limits: PROVIDER_LIMITS_NOTE,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Market data request failed.',
      });
    }
  });

  // Historical OHLC series for Research view
  app.get('/api/market/history/:ticker', async (req, res) => {
    const ticker = normalizeTicker(req.params.ticker || '');
    const range = typeof req.query.range === 'string' ? req.query.range : '6mo';
    if (!isValidTickerSymbol(ticker)) {
      res.status(400).json({ error: 'Invalid ticker symbol.' });
      return;
    }
    const result = await fetchHistory(ticker, range);
    if (result.error && result.points.length === 0) {
      res.status(502).json(result);
      return;
    }
    res.json(result);
  });

  // Ticker search for Research & Add Holding
  app.get('/api/market/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    if (!q.trim()) {
      res.json({ results: [] });
      return;
    }
    const results = await searchTickers(q);
    res.json({ results });
  });

  // Managed portfolio analysis agent (requires verified Google/Firebase ID token)
  app.post(
    '/api/agent/analyze',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const parsed = AnalyzeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid portfolio payload.',
          details: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        });
        return;
      }

      // Enforce that every submitted account and holding belongs to the authenticated user
      const accounts: PortfolioAccount[] = parsed.data.accounts.filter(
        (a) => a.ownerId === user.uid
      );
      const holdings: HoldingLot[] = parsed.data.holdings.filter(
        (h) => h.ownerId === user.uid
      );

      if (holdings.length !== parsed.data.holdings.length) {
        res.status(403).json({
          error: 'Ownership mismatch detected. You may only analyze your own portfolio.',
        });
        return;
      }

      try {
        const tickers = holdings.map((h) => normalizeTicker(h.ticker));
        const quotes =
          tickers.length > 0 ? await fetchQuotesBatch(tickers, false) : {};

        const analysis = await runPortfolioAgentAnalysis({
          ownerId: user.uid,
          accounts,
          holdings,
          quotes,
          triggerType: parsed.data.triggerType,
          idempotencyKey: parsed.data.idempotencyKey,
        });

        res.json({ analysis });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Agent analysis failed.';
        const status = message.includes('GROQ_API_KEY') ? 503 : 500;
        res.status(status).json({ error: message });
      }
    }
  );

  // Serve README text for in-app documentation reference
  app.get('/api/docs/readme', (_req, res) => {
    try {
      const readmePath = path.resolve(process.cwd(), 'README.md');
      const content = fs.readFileSync(readmePath, 'utf-8');
      res.type('text/plain').send(content);
    } catch {
      res.status(404).json({ error: 'README.md not found.' });
    }
  });

  // Model Context Protocol (MCP) JSON-RPC 2.0 Streamable HTTP endpoint
  app.post('/mcp', handleMcpRequest);
  app.get('/mcp', (_req, res) => {
    res.json({
      name: 'meridian-portfolio-mcp',
      version: '1.0.0',
      protocolVersion: '2025-03-26',
      transport: 'streamable-http',
      auth: 'Authorization: Bearer <Firebase ID Token>',
      endpoint: '/mcp',
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Meridian Portfolio Ledger listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
