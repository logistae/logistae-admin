import bcrypt from 'bcryptjs';
import { createServer } from 'node:http';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

async function entry(vars: Record<string, string>) {
  vi.resetModules();
  for (const k of ['AWS_ROLE_ARN', 'ADMIN_PASSWORD_HASH', 'ADMIN_TOTP_SECRET', 'SESSION_SECRET']) vi.stubEnv(k, vars[k] ?? '');
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  const { default: handler } = await import('../apps/api/src/vercel');
  return createServer((req, res) => void handler(req, res));
}
const settings = {
  AWS_ROLE_ARN: 'arn:aws:iam::000000000000:role/test',
  ADMIN_PASSWORD_HASH: bcrypt.hashSync('correct horse battery', 4),
  ADMIN_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
  SESSION_SECRET: 'x'.repeat(40),
  TABLE_NAME_DEV: 'complao-action-log-dev',
};
afterEach(() => vi.unstubAllEnvs());

describe('the Vercel entry', () => {
  it('serves nothing until its settings are there', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(await entry({})).get('/api/meta');
    expect(res.status).toBe(503);
  });

  it('asks for a sign-in on every data route, even if the host tries to switch it off', async () => {
    const app = await entry({ ...settings, AUTH_DISABLED: '1', DEMO: '1', STORE: 'memory', NODE_ENV: 'development' });
    for (const path of ['/meta', '/live', '/actions', `/actions/${'a'.repeat(32)}`, '/sessions', '/health', '/cost', '/steps?component=x', '/search?q=x', '/settings/pull', '/settings/config']) {
      for (const environment of ['production', 'dev']) {
        expect((await request(app).get(`/api${path}`).set('X-Environment', environment)).status, path).toBe(401);
      }
    }
    expect((await request(app).put('/api/settings/pull').send({ intervalSeconds: 60, paused: true })).status).toBe(401);
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
  });
});
