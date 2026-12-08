# Tool choices

The brief asked for real sandbox integrations on free tools. My test for every choice was the same: *does this make it harder to lose or double-count someone's money, and does it keep the whole thing free and runnable by a reviewer in one command?*

## Summary

| Area | Choice | Main reason |
|---|---|---|
| Language | TypeScript (strict), front and back | One language and shared mental model; types catch money/unit mistakes early |
| Runtime | Node.js 24 | Mature Paystack/Dojah ecosystem, native `fetch` and `crypto` |
| API framework | Express 5 | Small, well understood, async errors handled natively in v5 |
| Validation | Zod | One schema gives runtime validation, types and field-level error messages |
| Database | PostgreSQL (Neon free tier) | Transactions, constraints and triggers to *enforce* ledger rules |
| Local/test DB | PGlite (embedded Postgres in WASM) | Same SQL as production with zero setup; in-memory for tests |
| Payments | Paystack **test mode** | Dedicated virtual accounts, transfers, account resolution and signed webhooks for Nigeria |
| KYC | Dojah **sandbox** | BVN and NIN lookup plus selfie liveness/face match in one Nigerian provider |
| Email | Brevo (free tier) | 300 emails/day free, simple HTTP API, no SMTP setup |
| Frontend | React 19 + Vite 8 | Fast builds, huge ecosystem, matches the Figma's component-style UI |
| Data fetching | TanStack Query | Caching, polling for pending transfers, retries and invalidation |
| Routing | React Router 7 | Nested layouts for the user app and the separate admin console |
| Styling | Hand-written CSS design system | Full control to match the Figma, no runtime cost, easy contrast tuning |
| PDFs | PDFKit | Receipts and statements generated server-side without a headless browser |
| Logging | Pino | Structured JSON logs with built-in redaction of personal data |
| Error tracking | Sentry (free tier, optional) | Alerts on 5xx errors and permanently failed jobs, with personal data stripped |
| Security headers / limits | Helmet, express-rate-limit | Standard, audited middleware instead of hand-rolled versions |
| Testing | Vitest + Supertest | Fast, TypeScript-native; drives the real HTTP API end to end |
| Hosting | Render (free web service) | Deploys from GitHub with a blueprint file, HTTPS, health checks |
| Scheduling | GitHub Actions cron | Free scheduler that wakes the sleeping free instance |
| CI | GitHub Actions | Typecheck, tests and build on every push, free for public repos |

## Sandboxes and platforms
| Platform | Used for | Status on the live demo |
|---|---|---|
| **Paystack test mode** | Salary virtual accounts, account-name lookup, transfers, signed webhooks | Live, real test-mode API (`sk_test_` key) |
| **Brevo** (free tier) | Verification, receipts, failed-transfer and summary emails | Live, real API |
| **Dojah sandbox** | BVN/NIN lookup, selfie liveness and face match | Adapter built and tested; the live demo uses the built-in simulator (see below) |
| **Neon** (free tier) | Production PostgreSQL, AWS us-east-1 | Live |
| **Render** (free web service) | Hosts the API and serves the built web app, region Virginia, next to Neon | Live at https://paysplit-vjvc.onrender.com |
| **GitHub** | Public repository; GitHub Actions for CI and the 15-minute cron | Live |
| **Sentry** (free tier) | Error tracking for 5xx errors and failed jobs | Optional, off until `SENTRY_DSN` is set |

## Why each one

### TypeScript everywhere, in strict mode
Money bugs are often unit bugs: naira vs kobo, a percentage vs basis points, a nullable amount. With strict TypeScript on both sides, plus Zod at the API boundary, a value's shape is checked at compile time and again at runtime. Using one language also means the allocation rules the UI previews are described the same way the server executes them.

*Considered:* Go or Java (Spring) for the backend. Both are excellent for payments, but a second language would have slowed delivery of a full-stack product with little gain at this scale.

### Node.js 24 + Express 5
Express is deliberately boring. Version 5 forwards rejected promises to the error handler, which removes a whole class of "unhandled async error" bugs. The app is a modular monolith (domain → services → HTTP), so the framework is a thin layer and could be swapped.

*Considered:* NestJS, which adds structure but also a lot of ceremony for a project this size. Fastify is faster, but speed isn't the bottleneck for a salary app.

### PostgreSQL on Neon, with PGlite locally
A money app needs a database that can enforce its rules itself, not just store data:
- a **deferred constraint trigger** rejects any journal entry whose debits and credits don't balance
- triggers make the ledger and audit log **append-only**
- partial **unique indexes** guarantee one live rule per destination and one automatic split per pay cycle
- `FOR UPDATE SKIP LOCKED` gives a safe job queue without extra infrastructure

Neon's free tier is serverless Postgres with no expiry. **PGlite** runs the same Postgres engine in-process, so tests use real SQL semantics (including those triggers) with no Docker, and a reviewer can run the app with `npm run dev` and nothing else.

*Considered:* SQLite, which is simpler but lacks deferred constraint triggers and `SKIP LOCKED`. MongoDB doesn't fit a double-entry ledger that needs multi-row transactions and constraints. Supabase would also work; Neon was chosen because only the database was needed, not its auth and storage.

### Paystack test mode (payments)
Paystack covers everything the brief needs in the Nigerian market:
- **dedicated virtual accounts**, so each user has a salary account and the user's own bank account is never debited
- **account name resolution** for beneficiaries
- **transfers** with a client-supplied reference, which doubles as an idempotency key
- **HMAC-signed webhooks**

The test mode is free and close to production. The adapter refuses `sk_live_` keys outright.

*Considered:* Flutterwave, which is comparable, but Paystack's virtual-account and transfer APIs are simpler and better documented. Monnify has strong virtual accounts, but its sandbox onboarding is heavier. Stripe doesn't offer NGN virtual accounts or local transfers.

### Dojah sandbox (KYC)
The Nigerian path needs BVN or NIN verification **plus** liveness. Dojah offers both lookups, selfie liveness and face matching against the ID photo behind one API, with a free sandbox. KYC sits behind a region router, so adding Ghana or Kenya means adding an adapter, not changing the flow.

*Considered:* Smile ID, which is strong across Africa but needs a heavier SDK and sandbox setup. Prembly/IdentityPass is similar in scope.

**What happened in practice:** by deployment, Dojah's sign-up no longer accepted personal email addresses, and it now arranges sandbox access through an onboarding call. So the live demo runs identity checks on the built-in KYC simulator. It follows the same flow and statuses, with test BVN `22222222222` or NIN `70123456789`. The Dojah adapter is complete: setting `DOJAH_APP_ID` and `DOJAH_SECRET_KEY` in Render switches it on, with no code change.

### Brevo (email)
Brevo's free tier allows 300 emails a day through a plain HTTP API, which is enough for verification, receipts and alerts. Templates live in code, so emails are reviewed and versioned with everything else.

*Considered:* Resend, which has a nice API but its free tier requires a verified domain. SendGrid's free tier has become restrictive.

### Offline simulators for every provider
Each provider is an interface with two implementations: the real sandbox adapter and a simulator. The simulators reproduce the hard parts:
- asynchronous webhooks
- definitive failures
- pending transfers that settle later
- a timeout where the transfer actually succeeded

The tests exercise the **same code** as production, failure paths included, without network access or keys. This was a deliberate choice for testing, not a substitute for the real integrations, which are implemented and used whenever keys are present.

### React 19 + Vite + TanStack Query + React Router
React fits the Figma's card-and-component design. Vite gives sub-second builds. TanStack Query handles the parts of a payments UI that are easy to get wrong:
- polling a split until pending transfers settle
- invalidating balances after an action
- not retrying client errors

React Router's nested layouts cleanly separate the user app from the admin console.

*Considered:* Next.js. Server rendering adds little to an authenticated dashboard, and serving a static build from the API keeps deployment to a single free service.

### Hand-written CSS design system
The Figma has a specific look: a dark navy hero, white stat cards and blue primary actions. Writing the design tokens and components myself made that easy to match and kept accessibility under direct control: contrast, focus rings, target sizes, and status that never relies on colour alone. It also adds nothing to the JS bundle.

*Considered:* Tailwind or a component library (MUI, Chakra). Both are fine, but overriding a library to match a bespoke design often costs more than writing about 20 focused components.

### PDFKit, Pino, Helmet, express-rate-limit
- **PDFKit** produces receipts and statements on the server without shipping a headless browser to a 512 MB free instance.
- **Pino** gives structured logs with a redaction list (passwords, tokens, BVN/NIN, account numbers).
- **Sentry** is off unless `SENTRY_DSN` is set. It reports only unexpected errors (5xx responses, jobs that failed every retry, startup crashes), and a `beforeSend` hook removes request bodies, cookies, auth headers and user details first.
- **Helmet** and **express-rate-limit** are standard, maintained middleware for the CSP and headers and for rate limiting auth, KYC and money endpoints.

### Vitest + Supertest
Vitest runs TypeScript directly and fast. Supertest drives the real Express app, so tests cover middleware, auth, idempotency and SQL constraints, not mocks of them. A property test runs the allocation engine over 2,000 random rule sets and checks its invariants: it never over-allocates, it never part-pays a rule, and it respects priority order.

### Render + GitHub Actions
Render's free web service deploys straight from GitHub using a checked-in `render.yaml`, with HTTPS and health checks included. It runs in Render's Virginia region, the same AWS region as the Neon database, so each query avoids a transatlantic round trip. Its catch is that it **sleeps when idle**, which would pause background work. A free **GitHub Actions** cron pings a secret-protected endpoint every 15 minutes to wake the service and run due work. Because every scheduled job is deduplicated per period, extra or late pings are harmless. Paystack retries webhooks, so a sleeping instance never loses a payment. The same Actions setup runs CI.

*Considered:* Fly.io and Railway, which no longer have dependable free tiers. Vercel and Netlify suit the frontend but not a long-running worker plus webhooks.

## Languages
- **TypeScript:** backend, frontend and tests.
- **SQL:** schema, constraints, triggers and the ledger queries.
- **CSS:** the design system.
- **YAML:** OpenAPI spec, Render blueprint and CI.
