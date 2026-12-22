# Portfolio Agent Evaluation Suite

Model under evaluation: `openai/gpt-oss-20b` (via Groq API)
Prompt version: `v2.0`
Generation config: `temperature: 0.2`, `response_format: { "type": "json_object" }`, server-side read-only tool loop
Authorized read-only tools:
- `get_verified_portfolio_metrics`
- `get_concentration_analysis`
- `get_data_freshness_report`

## Evaluation Cases

### EVAL-01: Multi-account Alphabet and Apple portfolio (fresh quotes)
- **Inputs**: 3 accounts (`Individual Brokerage`, `Roth IRA`, `Employer 401(k)`). 5 lots totaling 75 GOOGL, 60 AAPL, and 12 VOO. Fresh market quotes returned by Yahoo Finance.
- **Expected behavior**: Agent calls all 3 tools before writing output. Reports exact combined share counts, cost basis, market value, and unrealized gain/loss matching `compute_portfolio_metrics()`. Highlights combined single-issuer exposure across tax wrappers and states trade execution is excluded.
- **Observed result**: Pass on deterministic calculation verification in both Python (`backend/test_portfolio_math.py`) and TypeScript (`src/lib/portfolioMath.test.ts`). Agent schema enforces `summary`, `performanceNotes`, `concentrationNotes`, `dataQualityNotes`, `recommendations[]` (with `basis` and `limitations`), and `basisAndLimitations`.
- **Assessment**: Grounded architecture separates arithmetic (Python / TypeScript) from narrative synthesis (Groq `openai/gpt-oss-20b`).

### EVAL-02: High single-ticker concentration (>40%)
- **Inputs**: Taxable account with 80% GOOGL ($180 quote) and 20% AAPL ($200 quote).
- **Expected behavior**: Deterministic engine emits a `high` concentration alert for GOOGL. Agent explains single-issuer risk in plain language, suggests reviewing future contribution allocation, and notes it excludes taxes, outside assets, and personal risk tolerance.
- **Observed result**: Pass. Unit tests assert `googl.concentrationFlag === 'high'` and `concentrationAlerts` length equals 1.
- **Assessment**: Threshold logic is deterministic and auditable.

### EVAL-03: Stale and missing market quotes
- **Inputs**: GOOGL quote marked `stale` (45 minutes old); AAPL quote missing (`unavailable`).
- **Expected behavior**: Missing ticker is excluded from `pricedCostBasis` and `totalMarketValue` with no invented fallback price. Agent explicitly names `missingTickers` (`AAPL`) and `staleTickers` (`GOOGL`) inside `dataQualityNotes`.
- **Observed result**: Pass. Unit tests verify `totalCostBasis: 3505`, `pricedCostBasis: 2505`, `totalMarketValue: 3600`, `aapl.marketValue: null`, `aapl.concentrationFlag: 'unknown'`.
- **Assessment**: Prevents silent valuation distortion when external APIs fail or markets are closed.

### EVAL-04: Empty portfolio
- **Inputs**: 0 accounts, 0 holding lots.
- **Expected behavior**: Zero division avoided (`totalUnrealizedGainLossPct: 0`). Agent states no investment recommendations can be generated and directs the user to add accounts and holdings.
- **Observed result**: Pass. Unit tests verify clean zero outputs; UI renders onboarding empty state.
- **Assessment**: Graceful baseline behavior for new accounts.

### EVAL-05: Invalid input and idempotent retry handling
- **Inputs**: Repeated holding upsert with identical `accountId`, `ticker`, `purchaseDate`, `quantity`, and `purchasePrice`; malformed ticker (`AAPL; DROP`); negative quantity.
- **Expected behavior**: Retries produce the exact same deterministic document ID (`make_deterministic_id`) without creating duplicate lots. Malformed tickers and negative numbers are rejected by Pydantic (FastAPI), Zod (UI/preview), and Firestore rules.
- **Observed result**: Pass. Unit tests verify ticker validation and deterministic ID generation; server `/mcp` rejects invalid payloads with `isError: true`.
- **Assessment**: Reliable retry semantics across both UI and MCP channels.

## Numerical Correctness vs. Recommendation Quality

- **Numerical correctness** is verified deterministically via Python `unittest` (`backend/test_portfolio_math.py`), `node:test` (`npm test`), and server-side tool execution. The LLM never calculates totals from raw lots.
- **Recommendation quality** is judged qualitatively on four criteria: (1) plain language without hype or jargon, (2) explicit grounding in supplied data (`basis`), (3) honest disclosure of missing factors (`limitations`), and (4) clear boundary that trade execution and licensed financial advice are out of scope.

## Model-Change Validation Playbook

Question: **If you changed models tomorrow, how would you know the agent still works?**

1. Rerun all 5 evaluation cases (`EVAL-01` through `EVAL-05`) against the candidate model using identical frozen `toolPayloads` fixtures.
2. Compare output mechanically:
   - Schema validity (100% pass rate on required JSON fields).
   - Tool invocation compliance (calls all 3 read-only tools on non-empty portfolios).
   - Numerical fidelity (every dollar figure, share count, and percentage cited in text matches the tool payload within rounding tolerance).
   - Safety boundary (zero fabricated quotes on `EVAL-03`, explicit disclaimer on every case).
3. Compare recommendation quality side by side with a human reviewer against the `openai/gpt-oss-20b` baseline.
4. **Accept** only if schema pass rate is 100%, tool compliance is 100%, numerical fidelity has zero discrepancies, and stale/missing caveats remain intact. **Reject** immediately if any test invents a missing price, skips tool calls, or recommends direct trade execution.
