import request from 'supertest';
import { buildApp } from '../src/app.js';
import type { Ctx } from '../src/context.js';
import { createDb } from '../src/db/db.js';
import { OutboxEmailProvider } from '../src/providers/email/email.js';
import { SimulatedKycProvider } from '../src/providers/kyc/simulator.js';
import { SimulatedPaymentProvider } from '../src/providers/payments/simulator.js';
import { handlePaymentEvent } from '../src/services/webhooks.js';
import { drainOnce } from '../src/worker/worker.js';

export const ORIGIN = 'http://localhost:5173';

export async function createTestEnv() {
  const db = await createDb({ pgliteDir: 'memory' });
  const payments = new SimulatedPaymentProvider();
  payments.webhookDelayMs = 0;
  const email = new OutboxEmailProvider();
  const kyc = new SimulatedKycProvider();
  let offsetMs = 0;
  const ctx: Ctx = { db, payments, email, kycFor: (c) => (c === 'NG' ? kyc : null), now: () => new Date(Date.now() + offsetMs) };
  payments.now = () => ctx.now();
  payments.deliver = async (event) => {
    await handlePaymentEvent(ctx, event, { event: event.kind });
  };
  const app = buildApp(ctx);

  /** Let async simulated webhooks land, then run every due job until the queue is idle. */
  async function settle(rounds = 20) {
    for (let i = 0; i < rounds; i++) {
      await new Promise((r) => setTimeout(r, 5));
      const n = await drainOnce(ctx, 50);
      if (n === 0) {
        await new Promise((r) => setTimeout(r, 5));
        if ((await drainOnce(ctx, 50)) === 0) return;
      }
    }
  }

  function advance(ms: number) {
    offsetMs += ms;
  }

  /** A logged-in, email-verified agent; optionally KYC-approved with an active salary account. */
  async function signUp(opts: { email: string; kyc?: boolean; firstName?: string }) {
    const agent = request.agent(app);
    const password = 'Str0ngPassw0rd!';
    await agent
      .post('/api/auth/register')
      .set('Origin', ORIGIN)
      .send({ firstName: opts.firstName ?? 'Ada', lastName: 'Obi', email: opts.email, password, confirmPassword: password })
      .expect(202);
    await settle();
    const mail = email.messages.find((m) => m.to.email === opts.email && m.subject.includes('Verify'));
    const token = mail!.text.match(/token=([\w-]+)/)![1];
    await agent.post('/api/auth/verify-email').set('Origin', ORIGIN).send({ token }).expect(200);
    await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ email: opts.email, password }).expect(200);
    await agent.patch('/api/me').set('Origin', ORIGIN).send({ country: 'NG', phone: '+2348012345678', expectedSalaryDay: 25 }).expect(200);
    if (opts.kyc) {
      await agent.post('/api/kyc/identity').set('Origin', ORIGIN).send({ idType: 'bvn', idNumber: '22222222222' }).expect(200);
      const res = await agent.post('/api/kyc/liveness').set('Origin', ORIGIN).send({ image: 'A'.repeat(6000) }).expect(200);
      if (res.body.status !== 'approved') throw new Error('kyc not approved');
      await settle();
    }
    return { agent, password };
  }

  return { ctx, db, app, payments, email, settle, advance, signUp };
}

export const post = (agent: request.Agent, url: string, body: unknown = {}, headers: Record<string, string> = {}) => {
  let r = agent.post(url).set('Origin', ORIGIN);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return r.send(body as object);
};
