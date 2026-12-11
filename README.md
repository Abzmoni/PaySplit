# PaySplit

PaySplit splits your salary automatically. Each user gets a dedicated salary account (a Paystack virtual account). When salary lands there, the user's rules run in priority order: some money moves into savings wallets, some is sent to family or a landlord, and whatever is left stays in the salary account. Every naira is recorded in a double-entry ledger.

> **Live demo:** https://paysplit-vjvc.onrender.com (free tier: the first request after a quiet spell can take about a minute) · **API spec:** https://paysplit-vjvc.onrender.com/api/openapi.yaml · **Tool choices:** [TOOL_CHOICES.md](TOOL_CHOICES.md) · **Demo video:** [docs/PaySplit-Demo.mp4](docs/PaySplit-Demo.mp4) (3½ min, narrated)
>
> This is a sandbox build. Payments use Paystack **test mode**, identity checks use the built-in KYC simulator (the Dojah sandbox adapter is ready; see Scope decisions), and no real money moves.

The brief's example works out like this. A ₦600,000 salary with these rules:

| Priority | Rule | Allocation | Result |
|---|---|---|---|
| 1 | Tithe | 10% of salary | ₦60,000 to Church tithe |
| 2 | Send to Mum | ₦100,000 | ₦100,000 to Mum |
| 3 | Support Tunde | ₦50,000 | ₦50,000 to brother |
| 4 | House savings | ₦200,000 | ₦200,000 to the savings wallet |
| | | | **₦190,000 stays in the salary account** |

---

## Contents
- [Features](#features)
- [Run it locally](#run-it-locally)
- [Configuration](#configuration)
- [Deploying (free tier)](#deploying-free-tier)
- [Approach](#approach)
- [Testing](#testing)
- [Project layout](#project-layout)
- [Scope decisions and next steps](#scope-decisions-and-next-steps)

Tool choices and the reasons for each are in [TOOL_CHOICES.md](TOOL_CHOICES.md). The demo video script is in [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

## Features

**Users**

Sign-up and accounts:
- Sign up with email verification, password reset, a change-password option that signs out other sessions, and a list of active sessions.
- Alerts when someone signs in from a new device.

Identity checks:
- Nigerian identity check: BVN or NIN lookup, then a selfie liveness check with a face match (Dojah).
- Launch market: Nigeria. Verification is routed by country, as the PRD's "configured regional process" describes, and markets outside the launch list see "Identity verification is not yet available in your country". Nobody is ever passed through unverified.

Salary account:
- A dedicated salary account, provisioned only after identity is approved.
- Salary paid into it triggers the split.
- The user's own external bank account is never debited.

Wallets:
- Optional savings targets with progress.
- Move money back to the salary account.

Beneficiaries:
- The account name is looked up before saving.
- Saving a beneficiary never sends money.

Split rules:
- Fixed amount or percentage, with priorities 1–10.
- One rule per destination.
- Draft, active and paused states, with a review step before activation and a payday preview.

The split engine:
- Rules run in priority order. Ties go to the rule created first.
- Percentages are taken from the original salary.
- A rule that can't be fully funded is skipped, never part-paid.
- The automatic split runs once per pay cycle. Any extra payment in the same cycle waits for **Run split now**, which shows a review first.

Records and notifications:
- Dashboard (matching the Figma design), split history with a breakdown per rule, and transactions with filters and search.
- PDF receipts, plus CSV/PDF statements for any date range.
- In-app and email notifications with preferences.
- A JSON export of the user's data.

**Admin console** (`/admin`, separate login and cookie):
- Overview, users (with masked sensitive fields; every view is audited), and all salary transactions.
- **Test pay-ins**, for eligible users only (identity verified and an active salary account). They go through Paystack test checkout and run the user's real rules.
- Reconciliation runs and an append-only audit log.

**Platform**
- Double-entry ledger, enforced by the database.
- Idempotent transfers and webhooks, a background job queue, and reconciliation against the provider.
- Tiered transfer limits: unverified users can't send to beneficiaries; verified users have a per-transfer cap and a rolling 24-hour limit (`TIER2_*`). A rule over the limit is skipped and reported, never part-paid.
- Rate limiting, same-origin checks, encryption of ID and account numbers at rest, WCAG 2.2 AA-minded UI, and an OpenAPI spec.
- Optional error tracking with Sentry (set `SENTRY_DSN`). Request bodies, cookies and auth headers are stripped before anything is sent.

## Run it locally

You need Node 22.12 or later (developed on Node 24). No accounts or keys are needed: with no keys set, offline simulators stand in for Paystack, Dojah and email.

```bash
git clone <this repo> paysplit && cd paysplit
npm run install:all
cp server/.env.example server/.env     # then set ADMIN_PASSWORD (12+ chars) and DATA_ENCRYPTION_KEY
npm run seed                           # optional: demo user with rules and 3 months of history
npm run build                          # builds web/dist, which the API serves
npm run dev                            # http://localhost:4000
```

The commands above use Unix shell syntax. On Windows PowerShell, use `Copy-Item server/.env.example server/.env` instead of `cp`.

- **Demo user** (after `npm run seed`): `demo@paysplit.test` / `Demo-Pass-2026`. These are local test values only.
- **Admin console:** http://localhost:4000/admin/login, using the `ADMIN_EMAIL` and `ADMIN_PASSWORD` from your `.env`.
- **Simulator test values:** BVN `22222222222` or NIN `70123456789`. Any selfie image works.
- **Simulator test accounts:**
  - Beneficiary accounts ending `0000` reject transfers.
  - Accounts ending `9999` stay pending, then succeed by webhook.
  - Accounts ending `5555` time out once, but the transfer did go through. This exercises the verify-before-retry path.
- **Simulating salary:** in simulator mode the dashboard's salary account card has a **Simulate salary** box. It pretends an employer paid in.
- **Reading emails:** captured emails are at `GET /api/dev/outbox`. This exists in development only.

To work on the frontend with hot reload, run `npm run dev:web` as well. It serves http://localhost:5173 and proxies `/api` to port 4000; set `APP_URL=http://localhost:5173` in `server/.env` while doing this.

The embedded database (PGlite) allows one process at a time, so stop the server before running `npm run seed`.

## Configuration

Everything is set through environment variables. See [`server/.env.example`](server/.env.example), where each one is documented.

| Variable | Purpose |
|---|---|
| `APP_URL` | Public URL. Used in email links, provider callbacks and the same-origin check |
| `DATABASE_URL` | Postgres (Neon). Leave empty locally to use embedded PGlite |
| `DATA_ENCRYPTION_KEY` | 32 bytes, base64. AES-256-GCM key for BVN/NIN and account numbers |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Bootstrap admin, created on first start |
| `PAYSTACK_SECRET_KEY` | `sk_test_…` only. Live keys are refused at startup |
| `DOJAH_APP_ID`, `DOJAH_SECRET_KEY` | Dojah sandbox |
| `BREVO_API_KEY`, `EMAIL_FROM_ADDRESS` | Transactional email (the sender must be verified in Brevo) |
| `CRON_SECRET` | Bearer token for `POST /api/internal/cron` |

Production (`NODE_ENV=production`) refuses to start without `DATABASE_URL` and `DATA_ENCRYPTION_KEY`.

## Deploying (free tier)

Everything below has a free plan. The service is one Render web service that serves both the API and the built React app.

1. **Neon:** create a project and copy the connection string (`sslmode=require`). Migrations run automatically on start.
2. **Paystack:** use your test secret key. Create a webhook pointing at `https://<your-app>/api/webhooks/paystack`. Dedicated virtual accounts use the `test-bank` provider in test mode.
3. **Dojah:** create a sandbox app and copy the App ID and secret key.
4. **Brevo:** create an API key and verify a sender address.
5. **Render:** choose New → Blueprint and select this repo. [`render.yaml`](render.yaml) defines the service. Enter the secrets in the dashboard, and set `APP_URL` to the Render URL.
6. **Keep scheduled work running:** Render's free tier sleeps when idle. [`.github/workflows/cron.yml`](.github/workflows/cron.yml) pings `/api/internal/cron` every 15 minutes. Set these in the repo:
   - repository secrets `APP_URL` and `CRON_SECRET`
   - repository variable `CRON_ENABLED=true`

   Webhooks wake the service by themselves. Paystack retries delivery, and processing is idempotent.

If the provider keys are left empty, the deployed app falls back to the simulators. The UI banner says so, and the demo still works end to end.

## Approach

### Money model
- **Integer kobo everywhere.** Money is stored as `BIGINT` and parsed with a range check. Floats never touch money. Percentages are basis points, and rounding always goes down, so the rules can never allocate more than the salary.
- **Double-entry ledger.**
  - Accounts: the provider clearing account, transfers in flight, each user's salary account, and each wallet.
  - Every movement is a journal entry whose lines must balance. A *deferred constraint trigger* in Postgres rejects any unbalanced entry at commit.
  - Journal tables and the audit log are append-only, enforced by triggers. Corrections are new entries, never updates.
- **Balances are derived from the ledger**, not stored in a mutable column.

### The split engine
The engine is a pure function, `planAllocation(base, available, rules)` in [`server/src/domain/allocation.ts`](server/src/domain/allocation.ts), and it is property-tested over 2,000 random rule sets. It works like this:
1. Order the rules by priority, then by creation time.
2. Compute each rule's request: a fixed amount, or a percentage of the *original* salary.
3. If the request fits in what's left, allocate it. Otherwise skip it with `insufficient_funds`. Rules are never part-paid.
4. Whatever is left stays in the salary account.

The funds available to a split are the smaller of the payment amount and the salary account balance.

Executing a plan happens in one database transaction:
- Wallet allocations are ledger moves.
- Beneficiary transfers are **held** (salary → in-flight) and handed to the job queue.

### Exactly once, under retries and duplicate webhooks
- **Pay-ins.** A webhook is first stored, deduplicated on the provider's event id, then processed. The salary receipt is unique on `(provider, reference)`, so the same payment can't be booked twice, whether the duplicate comes from a webhook, the callback page or reconciliation.
- **Splits.** Executions are unique per salary receipt. A partial unique index allows only one *automatic* split per user per pay cycle. Run Now and admin test pay-ins use their own trigger values.
- **Transfers.**
  - Each transfer has a deterministic reference, which is also the idempotency key at Paystack.
  - On a timeout or a 5xx error, the worker **verifies the transfer's status with the provider before retrying**, so an ambiguous failure can never cause a double payment.
  - Held funds are released only on a *definitive* failure or reversal.
  - Late or out-of-order webhooks are applied through a small state machine.
- **API.** Money-moving POSTs require an `Idempotency-Key` header. The stored response is replayed on a retry.
- **Background work** goes through a transactional outbox `jobs` table, claimed with `FOR UPDATE SKIP LOCKED` and retried with backoff. Scheduled jobs are period-deduplicated, so a cron ping that fires twice does nothing the second time.

### Reconciliation
Runs hourly, or on demand from the admin console. It checks:
- the trial balance and that every entry balances
- that no user balance is negative
- that every transaction matches its ledger lines
- that money in flight equals the pending transfers
- that stale transfers and recent pay-ins agree with the provider's records

Safe corrections go through the same idempotent outcome path as webhooks. Mismatches are recorded and shown to admins.

### Security
- **Sessions:** opaque tokens stored as SHA-256 hashes, in httpOnly SameSite=Lax cookies. The admin cookie is scoped to `/api/admin`, and the role is checked on every route.
- **Requests:** a same-origin check on every state-changing request, Helmet with a strict CSP, and rate limits on auth, identity checks and money endpoints.
- **Passwords:** hashed with scrypt. Sign-in locks for 15 minutes after 5 failed attempts. Registration and password reset don't reveal whether an email exists.
- **Personal data:** BVN/NIN and account numbers are encrypted with AES-256-GCM and masked in the UI and the admin console. Logs redact personal data.
- **Providers:** Paystack webhooks are verified with HMAC-SHA512. Live keys are refused at startup.

### Providers behind ports
Payments, identity checks and email are interfaces with two implementations each: a real adapter (Paystack, Dojah, Brevo) and an offline simulator. The simulators behave like the real services, including asynchronous webhooks, failures, timeouts and pending transfers. Tests, local development and keyless demos therefore run the same code paths as production.

Identity checks go through a region router (`kycFor(country)`). This follows the PRD's own approach to international markets: "use jurisdiction-specific configuration and launch only supported markets". Launching a new country means adding that market's provider adapter; the onboarding flow, liveness stage, status handling and eligibility rules are shared and already in place.

### Accessibility (WCAG 2.2 AA)
- Semantic landmarks, a skip link, and focus moved to the main region on each route change.
- Every input has a label, and errors are linked with `aria-describedby`.
- Modals trap focus and close on Escape.
- Status is never shown by colour alone (badges always carry text). Contrast-checked palette, visible focus rings, and targets of at least 24px.
- Toasts announce through `aria-live`.

## Testing

```bash
npm test           # 26 tests: unit, property and end-to-end API flows (in-memory Postgres)
npm run typecheck  # server and web
```

The end-to-end tests run against the real HTTP API with an in-memory Postgres (PGlite) and the simulators. They cover:
- provisioning the salary account only after identity is approved
- the brief's example split
- splitting exactly once, including with duplicate webhooks
- the once-per-cycle rule, with Run Now for the extra payment
- definitive failures, and timeouts that verify before retrying
- out-of-order transfer events
- ledger balance and append-only enforcement
- authorization between users, and identity-check gating
- wallet withdrawals that are safe to retry
- statements that reconcile with transactions, and receipts
- email enumeration resistance and brute-force lockout
- admin pay-in eligibility

CI runs typecheck, tests and build on every push.

## Project layout

```
server/                 Express 5 + TypeScript API, worker and ledger
  src/domain/           pure logic: allocation engine, pay cycles
  src/services/         use cases: splits, transfers, ledger, KYC, reconciliation…
  src/providers/        Paystack, Dojah, Brevo adapters + offline simulators
  src/http/             routes, middleware (auth, CSRF, idempotency, rate limits)
  src/worker/           job queue handlers and schedulers
  src/db/               schema migrations, PGlite/pg adapter, seed
  openapi.yaml          API reference (served at /api/openapi.yaml)
  test/                 vitest unit, property and end-to-end tests
web/                    React 19 + Vite single-page app (user app and admin console)
render.yaml             Render blueprint
.github/workflows/      CI and the scheduled-work ping
```

## Scope decisions and next steps
- **Launch markets.** The PRD leaves the international launch list as an open question ("Confirm which countries and identity documents are supported at launch") and advises launching only supported markets. PaySplit launches with Nigeria, the market the PRD specifies in full (BVN or NIN, then liveness). Each further country plugs into the existing region router with its own provider.
- **The live demo runs identity checks on the built-in simulator.** Dojah's sign-up now asks for a business email and an onboarding call before it issues sandbox keys. The Dojah adapter is complete: set `DOJAH_APP_ID` and `DOJAH_SECRET_KEY` and restart, with no code change. Payments (Paystack test mode) and email (Brevo) are real on the live demo.
- **Dojah's sandbox** returns fixed test identities, so name matching is advisory (`KYC_REQUIRE_NAME_MATCH=false`). Turn it on with production keys.
- **The simulators keep their state in memory.** After a restart, payments made before the restart can't be looked up, and reconciliation reports these as skipped rather than as mismatches. Real providers don't have this limitation.
- **The worker runs inside the web process**, which suits a single free instance. At scale it would move to its own process; the queue already supports several workers through `SKIP LOCKED`.
- **Next steps:** a mobile layout pass beyond the current responsive design, two-factor authentication for admins, and account closure (FR-25).
