# Meridian Portfolio Ledger

Elios Academy Forward Deployed Engineer Capstone submission: a multi-account stock portfolio tracker with Google OAuth sign-in, persistent Cloud Firestore storage, live market quotes, deterministic position math, a Gemini-powered monthly analysis agent, and a standards-compliant Model Context Protocol (MCP) server.

## 1. Client Outcome

Individual investors holding the same stocks (for example Alphabet and Apple) across taxable brokerage, Roth IRA, and 401(k) accounts often struggle to see combined exposure and true weighted cost basis. Meridian Portfolio Ledger unifies those lots into one calm ledger, flags quote freshness transparently, explains concentration risks in plain language, and lets authenticated users work with their portfolio through any MCP-compatible assistant.

Trade execution, tax-loss harvesting, and licensed financial advice are intentionally outside the scope of this project.

## 2. Architecture and Tradeoffs

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Recharts, Lucide icons.
- **Backend**: Express (`server.ts`) running alongside Vite middleware in development and serving static builds in production. Proxies external market data, executes the Gemini portfolio agent, and exposes `POST /mcp` (JSON-RPC 2.0 Streamable HTTP).
- **Identity and Database**: Firebase Auth (Google OAuth only, no local passwords) and Cloud Firestore Enterprise Edition. All user data lives under `/users/{uid}/...` with strict owner-only security rules (`firestore.rules`).
- **Why Firestore + Bearer Forwarding for MCP**: Instead of deploying a privileged server-side service account key, the MCP endpoint cryptographically verifies the caller's Firebase ID token against Google's public JWKS keys (`src/server/auth.ts`) and forwards that exact user bearer token to the Firestore REST API (`src/server/firestoreRest.ts`). Firestore Security Rules therefore enforce identical per-user isolation on UI, backend, and MCP access.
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
- `/users/{userId}/analyses/{analysisId}`: Append-only saved agent reports storing model ID, prompt version, tool trace, and verified metrics snapshot.

Full JSON schema IR is maintained in `firebase-blueprint.json`. Security invariants and adversarial test payloads live in `security_spec.md`.

## 4. Calculation Assumptions

All numbers are computed deterministically in `src/lib/portfolioMath.ts` (never by the LLM):

1. Reporting currency is USD.
2. Lot cost basis equals `(quantity * purchasePrice) + fees`.
3. Combined position average cost equals total lot cost basis divided by total shares across accounts.
4. Unrealized gain/loss reflects price return only. Dividends, taxes, and realized sales are excluded.
5. Concentration alerts trigger at 25% (elevated) and 40% (high) of priced market value.
6. Lots with unavailable market quotes are excluded from market-value totals and flagged explicitly.

## 5. Setup and Local Configuration

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and set `GEMINI_API_KEY` (never commit real secrets).
3. Ensure `firebase-applet-config.json` points to your Firebase project and Firestore database ID, and deploy `firestore.rules`.
4. Run unit tests:
   ```bash
   npm test
   ```
5. Start the development server:
   ```bash
   npm run dev
   ```
6. Build and run in production:
   ```bash
   npm run build
   npm start
   ```

## 6. Using the Live Application

1. **Sign In**: Open the app URL and click **Sign in with Google**. First-time reviewers can click **Load sample portfolio (GOOGL & AAPL)** on the empty Overview screen to populate fictional multi-account lots without typing manually. A read-only sample preview is also available before sign-in.
2. **Accounts and Holdings**: Add or edit accounts and individual purchase lots under **Holdings**. Submitting invalid inputs (negative quantities, zero prices, malformed tickers) returns inline validation errors without saving.
3. **Market Data and Research**: Click **Refresh** to fetch fresh quotes from Yahoo Finance. Visit **Research** to search symbols, view 1M/3M/6M/1Y price charts, check 52-week ranges, and star favorite tickers.
4. **Triggering the Agent on Demand**: Open **Agent** and click **Run analysis now**. The server fetches live quotes, computes verified metrics deterministically, invokes `gemini-helium` with read-only function tools, and saves the structured report to Firestore.
5. **Connecting via MCP**: Open **MCP** to copy your short-lived Firebase ID token (expires after 1 hour), JSON client config for Claude Desktop/Cursor, or a `curl` command targeting `POST /mcp`. You can also invoke `tools/call` directly inside the in-app tester.

## 7. Exposed MCP Tools

Endpoint: `POST /mcp` (Streamable HTTP, JSON-RPC 2.0, protocol `2025-03-26`).
Header: `Authorization: Bearer <FIREBASE_ID_TOKEN>`.

- `get_holdings`: Retrieve caller accounts and stock lots.
- `get_portfolio_metrics`: Compute deterministic portfolio and combined-position metrics.
- `get_latest_analysis`: Retrieve the newest saved agent report.
- `add_or_update_holding`: Zod-validated idempotent upsert writing via Firestore REST under the caller's token.

## 8. Operating Costs, Provider Limits, and Failure Handling

- **Market Data (Yahoo Finance v8 chart API)**: No API key required, no per-call billing. Cached 5 minutes server-side for quotes and 15 minutes for history to prevent rate limiting (HTTP 429). Quotes older than 20 minutes or outside regular market hours are marked `stale`. Provider failures never invent prices; they return `unavailable` or last cached `stale` data with an explanation.
- **Gemini Agent (`gemini-helium`)**: Called only on monthly or on-demand triggers using `thinking_level: "low"` and `store: false`. Cost scales strictly with user-triggered runs.
- **Firestore**: Enterprise Edition free tier includes 50,000 read units and 40,000 write units per day. Queries are bounded with `limit(...)` and scoped by `ownerId`.
- **Reliability and Retries**: Holding writes and analysis runs use deterministic document IDs derived from `idempotencyKey`. Retrying a failed network request updates the existing record or skips duplicate history insertion rather than creating duplicate holdings or misleading analysis logs.

## 9. Evaluation Evidence

See `evals/evaluation_suite.md` for all five test cases, expected behavior, observed assessments, model/configuration metadata, and the model-change validation playbook.

## 10. Known Limitations and Handoff Notes

- Short-lived Firebase ID tokens expire after 1 hour; external desktop MCP clients must refresh the token after expiry (production evolution: dedicated OAuth 2.1 Authorization Code + PKCE flow for MCP clients).
- Monthly analysis runs on-demand when clicked or via an external scheduler triggering an authenticated request; no background cron worker is bundled in the single-container deployment.
- Yahoo Finance public chart endpoints are unofficial and may change rate limits; migrating to a licensed provider (Polygon.io, Alpha Vantage, or Finnhub) only requires replacing `src/server/marketData.ts`.
- Dividend reinvestment, realized capital gains, and non-USD currencies are outside v1 scope.
