# Security Specification (Meridian Portfolio Ledger)

## 1. Data Invariants
- Every user document (`users/{userId}`) and all subcollections (`accounts`, `holdings`, `favorites`, `priceHistory`, `analyses`) are strictly scoped to `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
- A `Holding` cannot be created or updated unless its `accountId` references an existing `Account` owned by the same `userId`.
- Ownership fields (`uid`, `ownerId`) and creation timestamps (`createdAt`, `addedAt`, `recordedAt`) are immutable after creation and validated against `request.time`.
- All numeric quantities and purchase prices must be strictly positive and bounded (`<= 10,000,000`). Fees must be non-negative (`<= 1,000,000`).
- All tickers must match `^[A-Z0-9.-]{1,10}$` and all document IDs must match `^[a-zA-Z0-9_-]+$` (`<= 128` chars).
- Shadow/extra keys are blocked on create via `hasOnly(...)` and on update via `affectedKeys().hasOnly(...)`.
- Saved `analyses` and `priceHistory` records are append-only (no client updates) to preserve an auditable history; retries use deterministic IDs derived from `idempotencyKey`.

## 2. Dirty Dozen Payloads (Must Return PERMISSION_DENIED)
1. Cross-user read: User B requests `GET /users/userA/holdings/lot1`.
2. Cross-user list: User B executes `LIST /users/userA/accounts`.
3. Identity spoofing on create: User A creates a holding in `/users/userA/holdings/lot1` with `ownerId: "userB"`.
4. Unverified email write: User with `email_verified: false` creates `/users/userA/accounts/acc1`.
5. Orphaned holding: User A creates a holding referencing non-existent `accountId: "ghost_acc"`.
6. Shadow field injection: User A creates an account with extra field `isAdmin: true`.
7. Negative quantity / price: User A creates a holding with `quantity: -5` or `purchasePrice: 0`.
8. Invalid ticker format: User A creates a holding with `ticker: "AAPL; DROP TABLE"`.
9. ID poisoning: User A creates a holding with a 300-character document ID containing special characters.
10. Timestamp tampering: User A creates a holding with client-supplied `createdAt: "1999-01-01T00:00:00Z"` instead of server timestamp.
11. Mutating immutable owner/createdAt on update: User A updates a holding changing `ownerId` or `createdAt`.
12. Mutating saved analysis record: User A attempts `UPDATE /users/userA/analyses/run1` to rewrite agent recommendations.
