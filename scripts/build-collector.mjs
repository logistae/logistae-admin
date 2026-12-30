/**
 * Builds infra/dist/collector.yaml: infra/collector.template.yaml with the collector's code inside it,
 * so a deployment needs no storage bucket. The AWS SDK comes with the Lambda runtime.
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { outputFiles } = await build({
  entryPoints: [`${root}apps/ingest/src/handler.ts`],
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['@aws-sdk/*'],
  write: false,
});
const template = readFileSync(`${root}infra/collector.template.yaml`, 'utf8');
const slot = /^( +)__INDEX_JS__$/m;
const indent = slot.exec(template)[1];
const code = outputFiles[0].text.trimEnd().split('\n').map((line) => (line ? indent + line : '')).join('\n');
const yaml = template.replace(slot, () => code);
if (Buffer.byteLength(yaml) > 51_200) throw new Error('Over CloudFormation\'s 51,200 byte limit for a template sent directly.');
mkdirSync(`${root}infra/dist`, { recursive: true });
writeFileSync(`${root}infra/dist/collector.yaml`, yaml);
console.log(`Built infra/dist/collector.yaml (${Buffer.byteLength(yaml)} bytes)`);
