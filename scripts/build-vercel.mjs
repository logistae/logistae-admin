/**
 * Builds the portal for Vercel (Build Output API): the web app as static files, and the API as one
 * function behind /api. Runs from apps/web, the Vercel project's root directory.
 */
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const web = path.join(root, 'apps/web');
const out = path.join(web, '.vercel/output');
const fn = path.join(out, 'functions/api.func');

execSync('npx vite build', { cwd: web, stdio: 'inherit' });
rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });
cpSync(path.join(web, 'dist'), path.join(out, 'static'), { recursive: true });

await build({
  entryPoints: [path.join(root, 'apps/api/src/vercel.ts')],
  outfile: path.join(fn, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  logLevel: 'warning',
});
const json = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));
json(path.join(fn, 'package.json'), { type: 'commonjs' });
json(path.join(fn, '.vc-config.json'), {
  runtime: 'nodejs22.x',
  handler: 'index.js',
  launcherType: 'Nodejs',
  shouldAddHelpers: false, // Express reads the request itself
  maxDuration: 30,
  regions: ['iad1'], // beside the tables, in us-east-1
});
// The same headers the Node server sets on every response (helmet, in app.ts).
const headers = {
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
};
json(path.join(out, 'config.json'), {
  version: 3,
  routes: [
    { src: '/(.*)', headers, continue: true },
    { src: '/assets/(.*)', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '/api(?:/.*)?', dest: '/api' },
    { handle: 'filesystem' },
    { src: '/(.*)', dest: '/index.html' },
  ],
});
console.log(`Built ${path.relative(root, out)}`);
