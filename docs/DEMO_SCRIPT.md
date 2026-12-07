# Demo video script (about 4½ minutes)

**Setup before recording**
- Deployed app, or local `npm run build && npm run dev`.
- Browser at 1280×800, zoom 100%.
- Two tabs:
  - **User:** a fresh incognito window.
  - **Admin:** `/admin/login`.
- For the live sandbox: Paystack test keys and the Dojah sandbox set; Paystack test card ready for the admin pay-in.
- Optional: a second, already-seeded user (`npm run seed` locally) to show history in the charts.

Each step gives a time, the action on screen, and what to say.

---

### 0:00 – 0:20 · The problem
**On screen:** the landing/sign-in page.

**Say:** "PaySplit splits your salary automatically. You set rules once: a percentage here, a fixed amount to Mum, something into savings. Every payday the money is routed for you, with a record of every naira. Everything here runs on real provider sandboxes: Paystack test mode for payments and Dojah for identity."

### 0:20 – 1:05 · Sign-up and KYC
1. Register, then open the verification email (Brevo).
2. Onboarding:
   - country Nigeria and a phone number
   - BVN lookup (sandbox test BVN)
   - selfie liveness with the webcam
   - payday on the 25th

**Say:** "Money can't move until identity is verified. This is the Nigerian path: BVN or NIN, then a liveness check matched to the ID photo. When it's approved, PaySplit creates a dedicated salary account for me. It's a Paystack virtual account, so my own bank account is never debited."

**Show:** the dashboard's salary account card with its account number.

### 1:05 – 2:05 · Destinations and rules (the brief's example)
1. Wallets → **+ New wallet** "House savings", target ₦2,000,000 → *Save and create split rule* → fixed ₦200,000, priority 4 → review → **Confirm and activate**.
2. Beneficiaries → **+ Add beneficiary** "Mum". The account name resolves live. Save.
3. Add rules (fast-forward this part of the recording):
   - Tithe: 10%, priority 1
   - Mum: ₦100,000, priority 2
   - Brother: ₦50,000, priority 3
4. Split rules page → the payday preview for ₦600,000.

**Say:** "Rules are fixed amounts or a percentage of the original salary, with priorities from 1 to 10. Ties go to whichever rule was created first. There's one rule per destination, and every rule gets a review step before it goes live. The preview shows exactly what next payday will do, including what stays behind."

### 2:05 – 3:05 · Payday
1. Switch to the **Admin** tab. Users → the user is marked eligible → **Pay in** ₦600,000 → confirm → Paystack test checkout (test card) → back on the pay-in page, which confirms and shows the split result.
   - Locally: use **Simulate salary** on the dashboard instead.
2. Back in the **User** tab: dashboard → stats, the salary vs allocation chart, and the salary partition donut. ₦190,000 is left.
3. Split history → open the split. Show each rule, requested vs allocated, and the status of each transfer.

**Say:** "Salary lands, the webhook is verified, and the split runs once for this pay cycle. Wallet moves are instant ledger entries. Transfers to people go through Paystack, and we track each one until the bank confirms it."

### 3:05 – 3:45 · When things go wrong
1. Show a split where savings was **skipped: insufficient funds**. A smaller second pay-in works, or a rule on a beneficiary ending `0000` locally.
2. Show a **failed** transfer and the note "Returned to salary account".
3. Transactions → open one → **Ledger entries** (Dr/Cr) → **Download receipt**.

**Say:** "If a rule can't be fully funded, it's skipped, never part-paid. If a bank rejects a transfer, the held money comes straight back. If a request times out, we check with Paystack before retrying, so nobody is ever paid twice. Every movement is a balanced double-entry record."

### 3:45 – 4:15 · Records and settings
1. Transactions → **Download statement** as CSV or PDF.
2. Notifications.
3. Settings → notification preferences → active sessions → **Download my data**.

### 4:15 – 4:40 · Admin and operations
1. Admin → Overview → Salary transactions → **Reconciliation: Run now** (all checks pass) → Audit log.

**Say:** "Operations staff get a separate console: users, every salary payment, sandbox pay-ins for eligible users only, hourly reconciliation against the ledger and the provider, and an append-only audit log."

### 4:40 – 4:55 · Close
**On screen:** the README.

**Say:** "It's TypeScript end to end: React and Vite in front, Express and Postgres behind, deployed free on Render and Neon. The repo covers setup, the approach and why each tool was chosen. Thanks for watching."
