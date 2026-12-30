import { DEFAULT_CONFIG, MemoryStore, ingestEvents, validateEvent, type ActionStore, type LogEvent } from '@complao/core';
import bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../apps/api/src/app';
import { loadEnv } from '../apps/api/src/env';
import { cached, idResolver } from '../apps/api/src/names';
import { A, T0, sampleAudit } from './helpers';

const secret = authenticator.generateSecret();
const env = loadEnv({
  NODE_ENV: 'test',
  ADMIN_PASSWORD_HASH: bcrypt.hashSync('correct horse battery', 4),
  ADMIN_TOTP_SECRET: secret,
  SESSION_SECRET: 'x'.repeat(40),
} as NodeJS.ProcessEnv);

async function setup() {
  const store = new MemoryStore();
  const evs = sampleAudit(A(1), Date.now() - 120_000).map((x) => validateEvent(x.e).event!) as LogEvent[];
  await ingestEvents(store, evs, DEFAULT_CONFIG);
  const names = cached(async (ids) => Object.fromEntries(ids.map((i) => [i, i === 'usr_auditor17' ? 'Auditor 17' : i])));
  return { store, app: createApp(env, store, names) };
}

async function signIn(app: ReturnType<typeof createApp>) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email: 'admin@complao.com', password: 'correct horse battery' }).expect(200);
  await agent.post('/api/auth/mfa').send({ code: authenticator.generate(secret) }).expect(200);
  return agent;
}

describe('R13: one login with multi-factor authentication', () => {
  it('no API route responds without the session', async () => {
    const { app } = await setup();
    for (const path of ['/api/meta', '/api/actions', `/api/actions/${A(1)}`, '/api/cases/x', '/api/live', '/api/sessions', '/api/sessions/x', '/api/health', '/api/health/x', '/api/cost', '/api/steps?component=x', '/api/settings/pull', '/api/settings/config', '/api/search?q=x'])
      await request(app).get(path).expect(401);
    await request(app).put('/api/settings/pull').send({ intervalSeconds: 60, paused: true }).expect(401);
  });

  it('a password alone is not enough', async () => {
    const { app } = await setup();
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: 'admin@complao.com', password: 'correct horse battery' }).expect(200);
    await agent.get('/api/meta').expect(401);
    await agent.post('/api/auth/mfa').send({ code: '000000' }).expect(401);
    await agent.get('/api/meta').expect(401);
  });

  it('rejects a wrong password and other emails', async () => {
    const { app } = await setup();
    await request(app).post('/api/auth/login').send({ email: 'admin@complao.com', password: 'nope' }).expect(401);
    await request(app).post('/api/auth/login').send({ email: 'someone@complao.com', password: 'correct horse battery' }).expect(401);
  });

  it('password plus code grants the session', async () => {
    const { app } = await setup();
    const agent = await signIn(app);
    const meta = await agent.get('/api/meta').expect(200);
    expect(meta.body.types).toContain('Audit');
  });
});

describe('isolated Production and Dev environments', () => {
  const productionId = A(101);
  const devId = A(202);
  const productionCase = 'production-case';
  const devCase = 'dev-case';
  const productionSession = 'production-session';
  const devSession = 'dev-session';

  async function loadEnvironmentStore(store: ActionStore, actionId: string, caseId: string, actorId: string, sessionId: string, tokenMultiplier = 1) {
    const events = sampleAudit(actionId, Date.now() - 120_000, { caseId, actor: actorId })
      .map(({ e }) => {
        const event: Record<string, unknown> = { ...e, session_id: sessionId, actor_role: 'Auditor' };
        if (tokenMultiplier !== 1 && event.details && typeof event.details === 'object') {
          const details = { ...event.details as Record<string, unknown> };
          for (const key of ['input_tokens', 'output_tokens']) {
            if (typeof details[key] === 'number') details[key] = Number(details[key]) * tokenMultiplier;
          }
          event.details = details;
        }
        return validateEvent(event).event!;
      })
      .filter(Boolean) as LogEvent[];
    await ingestEvents(store, events, DEFAULT_CONFIG);
  }

  async function setupEnvironments() {
    const production = new MemoryStore();
    const dev = new MemoryStore();
    await loadEnvironmentStore(production, productionId, productionCase, 'usr_production', productionSession);
    await loadEnvironmentStore(dev, devId, devCase, 'usr_dev', devSession, 2);
    await production.putPullSetting({ intervalSeconds: 60, paused: false });
    await dev.putPullSetting({ intervalSeconds: 300, paused: true });
    await production.putConfig({ ...DEFAULT_CONFIG, currency: { ...DEFAULT_CONFIG.currency, primary: 'AUD' } });
    await dev.putConfig({ ...DEFAULT_CONFIG, currency: { ...DEFAULT_CONFIG.currency, primary: 'USD' } });
    const names = {
      production: cached(async (ids) => Object.fromEntries(ids.map((id) => [id, `Production ${id}`]))),
      dev: idResolver,
    };
    const app = createApp(env, { production, dev }, names);
    return { production, dev, app, agent: await signIn(app) };
  }

  it('defaults to Production and reports the configured environments', async () => {
    const { agent } = await setupEnvironments();
    const meta = await agent.get('/api/meta').expect(200);
    expect(meta.body).toMatchObject({ environment: 'production', environments: ['production', 'dev'] });
    const list = await agent.get('/api/actions').expect(200);
    expect(list.body.items.map((row: { actionId: string }) => row.actionId)).toContain(productionId);
    expect(list.body.items.map((row: { actionId: string }) => row.actionId)).not.toContain(devId);
  });

  it('returns only the selected environment for list, detail, case, sessions, live, health, cost, logs and settings', async () => {
    const { agent } = await setupEnvironments();
    const totals: Record<string, number> = {};
    for (const [environment, ownId, otherId, caseId, sessionId, ownCurrency] of [
      ['production', productionId, devId, productionCase, productionSession, 'AUD'],
      ['dev', devId, productionId, devCase, devSession, 'USD'],
    ] as const) {
      const headers = { 'X-Environment': environment };
      expect((await agent.get(`/api/search?q=${ownId}`).set(headers).expect(200)).body).toMatchObject({ kind: 'action', actionId: ownId });
      expect((await agent.get(`/api/search?q=${otherId}`).set(headers).expect(200)).body.kind).toBe('none');
      const list = await agent.get('/api/actions').set(headers).expect(200);
      expect(list.body.items.map((row: { actionId: string }) => row.actionId)).toContain(ownId);
      expect(list.body.items.map((row: { actionId: string }) => row.actionId)).not.toContain(otherId);

      const detail = await agent.get(`/api/actions/${ownId}`).set(headers).expect(200);
      expect(detail.body.action.actionId).toBe(ownId);
      expect(detail.body.names[environment === 'dev' ? 'usr_dev' : 'usr_production']).toBe(environment === 'dev' ? 'usr_dev' : 'Production usr_production');
      await agent.get(`/api/actions/${otherId}`).set(headers).expect(404);
      expect((await agent.get(`/api/cases/${caseId}`).set(headers).expect(200)).body.actions.map((row: { actionId: string }) => row.actionId)).toContain(ownId);
      await agent.get(`/api/cases/${environment === 'dev' ? productionCase : devCase}`).set(headers).expect(404);

      const sessions = await agent.get('/api/sessions').set(headers).expect(200);
      expect(sessions.body.items.map((row: { sessionId: string }) => row.sessionId)).toContain(sessionId);
      expect(sessions.body.items.map((row: { sessionId: string }) => row.sessionId)).not.toContain(environment === 'dev' ? productionSession : devSession);
      expect((await agent.get(`/api/sessions/${sessionId}`).set(headers).expect(200)).body.session.sessionId).toBe(sessionId);
      await agent.get(`/api/sessions/${environment === 'dev' ? productionSession : devSession}`).set(headers).expect(404);

      const live = await agent.get('/api/live').set(headers).expect(200);
      expect(live.body.groups.some((group: { caseId: string }) => group.caseId === caseId)).toBe(true);
      expect(live.body.groups.some((group: { caseId: string }) => group.caseId === (environment === 'dev' ? productionCase : devCase))).toBe(false);

      const health = await agent.get('/api/health?period=7d').set(headers).expect(200);
      expect(health.body.rows.map((row: { component: string }) => row.component)).toContain('Audit engine');
      const healthDrill = await agent.get('/api/health/Audit%20engine?period=7d').set(headers).expect(200);
      expect(healthDrill.body.slowest.map((row: { actionId: string }) => row.actionId)).toContain(ownId);
      const cost = await agent.get('/api/cost?days=14').set(headers).expect(200);
      expect(cost.body.series.some((row: { calls: number }) => row.calls > 0)).toBe(true);
      totals[environment] = cost.body.series.reduce((sum: number, row: { costUsd: number }) => sum + row.costUsd, 0);
      const logs = await agent.get('/api/steps?component=Audit%20engine').set(headers).expect(200);
      expect(logs.body.items.map((row: { actionId: string }) => row.actionId)).toContain(ownId);

      const meta = await agent.get('/api/meta').set(headers).expect(200);
      expect(meta.body.environment).toBe(environment);
      expect(meta.body.config.currency.primary).toBe(ownCurrency);
      expect((await agent.get('/api/settings/config').set(headers).expect(200)).body.currency.primary).toBe(ownCurrency);
      expect((await agent.get('/api/settings/pull').set(headers).expect(200)).body.paused).toBe(environment === 'dev');
    }
    expect(totals.dev).toBeGreaterThan(totals.production);
  });

  it('saves configuration and pause settings only to the selected environment', async () => {
    const { agent, production, dev } = await setupEnvironments();
    await agent.put('/api/settings/pull').set({ 'X-Environment': 'dev' }).send({ intervalSeconds: 900, paused: false }).expect(200);
    await agent.put('/api/settings/config').set({ 'X-Environment': 'dev' }).send({ ...DEFAULT_CONFIG, stalledMinutes: 22 }).expect(200);
    expect(await dev.getPull()).toMatchObject({ intervalSeconds: 900, paused: false });
    expect(await production.getPull()).toMatchObject({ intervalSeconds: 60, paused: false });
    expect((await dev.getConfig()).stalledMinutes).toBe(22);
    expect((await production.getConfig()).stalledMinutes).toBe(DEFAULT_CONFIG.stalledMinutes);
  });

  it('rejects unknown and unconfigured environments rather than falling back', async () => {
    const { agent, production } = await setupEnvironments();
    await agent.get('/api/actions').set({ 'X-Environment': 'staging' }).expect(400, { error: 'Unknown environment "staging". Use "production" or "dev".' });
    const singleStoreApp = createApp(env, production, idResolver);
    const singleStoreAgent = await signIn(singleStoreApp);
    await singleStoreAgent.get('/api/meta').set({ 'X-Environment': 'dev' }).expect(400, { error: 'The Dev environment is not configured.' });
  });
});

describe('R5, R15, R16 through the API', () => {
  it('search by action ID or case ID opens the audit; names are resolved but never stored', async () => {
    const { app, store } = await setup();
    const agent = await signIn(app);
    expect((await agent.get(`/api/search?q=${A(1)}`)).body).toMatchObject({ kind: 'action', actionId: A(1) });
    expect((await agent.get(`/api/search?q=00-${A(1)}-0123456789abcdef-01`)).body.actionId).toBe(A(1));
    expect((await agent.get('/api/search?q=c7e2f0aa-1111-4222-8333-944455556666')).body).toMatchObject({ kind: 'action', actionId: A(1) });

    const d = await agent.get(`/api/actions/${A(1)}`).expect(200);
    expect(d.body.names.usr_auditor17).toBe('Auditor 17');
    expect(JSON.stringify([...store.actions.values()].map((a) => ({ ...a, stepIds: [...a.stepIds] })))).not.toContain('Auditor 17');
    expect(await store.countViews(A(1))).toBe(1);
    await agent.get(`/api/actions/${A(1)}?refresh=1`).expect(200);
    expect(await store.countViews(A(1))).toBe(1);
  });

  it('accepts pull intervals from 30 seconds to 24 hours only', async () => {
    const { app } = await setup();
    const agent = await signIn(app);
    await agent.put('/api/settings/pull').send({ intervalSeconds: 10, paused: false }).expect(400);
    await agent.put('/api/settings/pull').send({ intervalSeconds: 90_000, paused: false }).expect(400);
    const ok = await agent.put('/api/settings/pull').send({ intervalSeconds: 30, paused: true }).expect(200);
    expect(ok.body).toMatchObject({ intervalSeconds: 30, paused: true });
  });

  it('meets the R11 latency budget on the in-memory store', async () => {
    const { app } = await setup();
    const agent = await signIn(app);
    const t = performance.now();
    for (let i = 0; i < 20; i++) await agent.get('/api/actions').expect(200);
    expect((performance.now() - t) / 20).toBeLessThan(200);
  });
});

void T0;

describe('R15: names from the RDS lookup Lambda', () => {
  it('invokes the lookup with the IDs, caches, and falls back to IDs on failure', async () => {
    const { lambdaResolver } = await import('../apps/api/src/names-lambda');
    const calls: string[][] = [];
    let fail = false;
    const client = {
      send: async (cmd: { input: { FunctionName?: string; Payload?: Uint8Array } }) => {
        if (fail) return { FunctionError: 'Unhandled' };
        const { ids } = JSON.parse(new TextDecoder().decode(cmd.input.Payload));
        calls.push(ids);
        expect(cmd.input.FunctionName).toBe('complao-user-names');
        return { Payload: new TextEncoder().encode(JSON.stringify(Object.fromEntries(ids.map((i: string) => [i, `Name of ${i}`])))) };
      },
    };
    const r = lambdaResolver('complao-user-names', client as never);
    expect(await r.resolve(['u1', 'u2', 'u1'])).toEqual({ u1: 'Name of u1', u2: 'Name of u2' });
    expect(await r.resolve(['u1'])).toEqual({ u1: 'Name of u1' });
    expect(calls).toEqual([['u1', 'u2']]); // the second page was served from the cache
    fail = true;
    expect(await r.resolve(['u3'])).toEqual({ u3: 'u3' }); // lookup down: show the ID, don't fail the page
  });
});
