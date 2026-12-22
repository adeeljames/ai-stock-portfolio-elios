# Meridian Portfolio Ledger

Elios Academy Forward Deployed Engineer Capstone submission: a multi-account stock portfolio tracker with Google OAuth sign-in, persistent Cloud Firestore storage, live Finnhub market quotes, deterministic position math, a Groq-powered (`openai/gpt-oss-20b`) monthly analysis agent, and a standards-compliant Model Context Protocol (MCP) server.

## 1. Client Outcome

Individual investors holding the same stocks (for example Alphabet and Apple) across taxable brokerage, Roth IRA, and 401(k) accounts often struggle to see combined exposure and true weighted cost basis. Meridian Portfolio Ledger unifies those lots into one calm ledger, flags quote freshness transparently, explains concentration risks in plain language, and lets authenticated users work with their portfolio through any MCP-compatible assistant.

Trade execution, tax-loss harvesting, and licensed financial advice are intentionally outside the scope of this project.

## 2. Architecture and Tradeoffs

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Recharts, Lucide icons.
- **Production Backend (Vercel)**: Python FastAPI (`api/index.py` and `backend/*.py`) deployed as a Vercel Serverless Function via `vercel.json`. Proxies Finnhub market data (with Yahoo Finance fallback for free-tier historical candles), runs the Groq (`openai/gpt-oss-20b`) portfolio agent with read-only deterministic tools, and exposes `POST /mcp` (JSON-RPC 2.0 Streamable HTTP) with Pydantic input validation.
- **Local Preview Compatibility**: `server.ts` provides the same API contract, Groq `openai/gpt-oss-20b` agent, and MCP endpoint for container environments that run Node.js on port 3000 without Python `pip` installed.
- **Identity and Database**: Firebase Auth (Google OAuth only, no local passwords) and Cloud Firestore. All user data lives under `/users/{uid}/...` with strict owner-only security rules (`firestore.rules`).
- **Why Firestore + Bearer Forwarding for MCP**: Instead of deploying a privileged server-side service account key, the FastAPI backend cryptographically verifies the caller's Firebase ID token against Google's public JWKS keys (`backend/auth.py`) and forwards that exact user bearer token to the Firestore REST API (`backend/firestore_rest.py`). Firestore Security Rules therefore enforce identical per-user isolation on UI, backend, and MCP access.
- **Alternatives Considered**:
  - PostgreSQL / Drizzle: Strong relational joins for tax lots, but requires managing database migrations and connection pooling. Firestore provides instant document-level isolation and simpler client handoff.
  - Local username/password auth: Excluded per capstone brief in favor of Google OAuth.

## 3. Data Model

All collections are nested under `/users/{userId}` and require `request.auth.uid == userId` and `request.auth.token.email_verified == true`:

- `/users/{userId}`: Private profile, currency (`USD`), monthly cadence, and sample seed flag.
- `/users/{userId}/accounts/{accountId}`: Investment or retirement account (`taxable`, `roth_ira`, `traditional_ira`, `401k`, `hsa`, `other`).
- `/users/{userId}/holdings/{holdingId}`: Individual purchase lot (`ticker`, `quantity`, `purchasePrice`, `purchaseDate`, `fees`, `idempotencyKey`). Creation validates the parent `accountId` exists.
- `/users/{userId}/favorites/{ticker}`: Watchlist ticker for research.
- `/users/{userId}/priceHistory/{snapshotId}`: Append-only historical market quote snapshots.
- `/users/{userId}/analyses/{analysisId}`: Append-only saved agent reports storing model ID (`openai/gpt-oss-20b`), prompt version (`v2.0`), tool trace, and verified metrics snapshot.

Full JSON schema IR is maintained in `firebase-blueprint.json`. Security invariants and adversarial test payloads live in `security_spec.md`.

## 4. Calculation Assumptions

All numbers are computed deterministically in `backend/portfolio_math.py` and mirrored in `src/lib/portfolioMath.ts` (never by the LLM):

1. Reporting currency is USD.
2. Lot cost basis equals `(quantity * purchasePrice) + fees`.
3. Combined position average cost equals total lot cost basis divided by total shares across accounts.
4. Unrealized gain/loss reflects price return only. Dividends, taxes, and realized sales are excluded.
5. Concentration alerts trigger at 25% (elevated) and 40% (high) of priced market value.
6. Lots with unavailable market quotes are excluded from market-value totals and flagged explicitly.

## 5. Deploy to Vercel

1. Push this repository to GitHub.
2. Open [Vercel](https://vercel.com) and click **Add New > Project**, then import the repository.
3. Vercel automatically reads `vercel.json`:
   - Builds the React frontend into `dist/`.
   - Deploys `api/index.py` (with `requirements.txt`) as a Python FastAPI Serverless Function handling `/api/*` and `/mcp`.
4. Add these **Environment Variables** in Vercel (**Project Settings > Environment Variables**):
   - `FINNHUB_API_KEY`: Your Finnhub API key from finnhub.io/dashboard (kept strictly server-side).
   - `GROQ_API_KEY`: Your Groq API key from console.groq.com (kept strictly server-side).
   - `GROQ_MODEL`: `openai/gpt-oss-20b`
   - `FIREBASE_PROJECT_ID`: `gen-lang-client-0902567482`
   - `FIRESTORE_DATABASE_ID`: `ai-studio-f5acd7b3-17a0-4c9c-b387-751387506efc`
   - `APP_URL`: Your deployed Vercel URL (for example `https://your-app.vercel.app`)
5. **Enable Google Sign-In on your Vercel domain**:
   - Open Firebase Console for project `gen-lang-client-0902567482`.
   - Navigate to **Authentication > Settings > Authorized domains**.
   - Click **Add domain** and add your Vercel hostname (for example `your-app.vercel.app`).
6. Redeploy once if you added environment variables after the first build.

## 6. Local Setup and Testing

### Python FastAPI Backend
1. Create a virtual environment and install dependencies:
   ```bash
   python3 -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   ```
2. Copy `.env.example` to `.env` and set `GROQ_API_KEY` (never commit real secrets).
3. Run Python unit tests:
   ```bash
   python3 -m unittest backend/test_portfolio_math.py
   ```
4. Run FastAPI locally:
   ```bash
   uvicorn api.index:app --reload --port 8000
   ```

### Frontend and TypeScript Checks
1. Install Node dependencies:
   ```bash
   npm install
   ```
2. Run TypeScript unit tests:
   ```bash
   npm test
   ```
3. Build frontend:
   ```bash
   npm run build
   ```
4. Start the combined Node preview server on port 3000 (optional local alternative):
   ```bash
   npm run dev
   ```

## 7. Using the Live Application

1. **Sign In**: Open the app URL and click **Sign in with Google**. Visitors can also explore the read-only sample portfolio first and use **Back to sign in** in the top banner or sidebar anytime. Signed-in first-time reviewers can click **Load sample portfolio (GOOGL & AAPL)** on the empty Overview screen.
2. **Accounts and Holdings**: Add or edit accounts and individual purchase lots under **Holdings**. Submitting invalid inputs (negative quantities, zero prices, malformed tickers) returns inline validation errors without saving.
3. **Market Data and Research**: Click **Refresh** to fetch fresh quotes from Finnhub. Visit **Research** to search symbols, view 1M/3M/6M/1Y price charts, check 52-week ranges, and star favorite tickers.
4. **Triggering the Agent on Demand**: Open **Agent** and click **Run analysis now**. The server fetches live quotes, computes verified metrics deterministically, invokes Groq `openai/gpt-oss-20b` with read-only function tools, and saves the structured report to Firestore.
5. **Connecting via MCP**: Open **MCP** to copy your short-lived Firebase ID token (expires after 1 hour), JSON client config for Claude Desktop/Cursor, or a `curl` command targeting `POST /mcp`. You can also invoke `tools/call` directly inside the in-app tester.

## 8. Exposed MCP Tools

Endpoint: `POST /mcp` (Streamable HTTP, JSON-RPC 2.0, protocol `2025-03-26`).
Header: `Authorization: Bearer <FIREBASE_ID_TOKEN>`.

- `get_holdings`: Retrieve caller accounts and stock lots.
- `get_portfolio_metrics`: Compute deterministic portfolio and combined-position metrics.
- `get_latest_analysis`: Retrieve the newest saved agent report.
- `add_or_update_holding`: Schema-validated idempotent upsert writing via Firestore REST under the caller's token.

## 9. Operating Costs, Provider Limits, and Failure Handling

- **Market Data (Finnhub)**: Free tier supports 60 requests/minute. Quotes are cached 5 minutes server-side, and company profiles plus 52-week ranges are cached 24 hours. Quotes older than 20 minutes or outside regular market hours are marked `stale`. Finnhub free tier restricts historical `/stock/candle` calls, so charts automatically fall back to Yahoo Finance when available. Provider failures never invent prices; they return `unavailable` or last cached `stale` data with an explanation.
- **Groq Agent (`openai/gpt-oss-20b`)**: Called only on monthly or on-demand triggers using OpenAI-compatible chat completions with JSON output format and read-only tools. Cost scales strictly with user-triggered runs.
- **Firestore**: Free tier covers generous daily read/write quotas. Queries are bounded with `limit(...)` and scoped by `ownerId`.
- **Reliability and Retries**: Holding writes and analysis runs use deterministic document IDs derived from `idempotencyKey`. Retrying a failed network request updates the existing record or skips duplicate history insertion rather than creating duplicate holdings or misleading analysis logs.

## 10. Evaluation Evidence

See `evals/evaluation_suite.md` for all five test cases, expected behavior, observed assessments, model/configuration metadata, and the model-change validation playbook.

## 11. Known Limitations and Handoff Notes

- Short-lived Firebase ID tokens expire after 1 hour; external desktop MCP clients must refresh the token after expiry (production evolution: dedicated OAuth 2.1 Authorization Code + PKCE flow for MCP clients).
- Monthly analysis runs on-demand when clicked or via an external scheduler (such as Vercel Cron) triggering an authenticated request.
- Finnhub free tier restricts historical candle series; upgrading Finnhub or replacing the history fetcher in `backend/market_data.py` enables direct paid candle data.
- Dividend reinvestment, realized capital gains, and non-USD currencies are outside v1 scope.
