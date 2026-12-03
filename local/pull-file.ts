/**
 * The portal's real puller, fed from a local file instead of CloudWatch.
 *
 *   Complao api (docker) ── action-log lines ──▶ LOG_FILE ──▶ this ──▶ local DynamoDB
 *
 * Same `runInvocation` and the same `DynamoStore` the ingest Lambda uses
 * (apps/ingest/src/handler.ts); only the `LogSource` is different. Like CloudWatch's `"action_id"` filter, only lines carrying an action id are
 * handed on.
 *
 * Each line is stamped with the moment this script first read it, which is what CloudWatch's
 * ingestion time is to the real puller. Lines are re-offered while they sit inside the
 * puller's window; the store drops the duplicates, exactly as it does for CloudWatch's
 * overlap.
 *
 * The pull setting on the portal's Settings page still decides when a pull happens (30 s is
 * the shortest it allows), and Pause still works.
 */
import { closeSync, existsSync, openSync, readSync, statSync, writeFileSync } from 'node:fs';
import { DynamoStore } from '@complao/core';
import { DEFAULT_OPTIONS, runInvocation, type LogSource } from '../apps/ingest/src/puller';

const LOG_FILE = required('LOG_FILE');
const GROUP = process.env.LOG_GROUP_NAME ?? '/complao/local';
const EVERY_MS = 10_000;
const KEEP_MS = 24 * 60 * 60_000;

if (!existsSync(LOG_FILE)) writeFileSync(LOG_FILE, '');

let offset = 0;
let remainder = '';
const seen: { message: string; timestamp: number }[] = [];

/** Read whatever was appended since the last call, and stamp it no later than `latestMs`:
 * the window being fetched, so a line read during a pull is part of that pull. */
function readNew(latestMs: number): void {
  const size = statSync(LOG_FILE).size;
  if (size < offset) {
    // Truncated or replaced: start again from the top. The store drops what it already has.
    offset = 0;
    remainder = '';
  }
  if (size === offset) return;
  const fd = openSync(LOG_FILE, 'r');
  try {
    const buffer = Buffer.alloc(size - offset);
    readSync(fd, buffer, 0, buffer.length, offset);
    offset = size;
    const text = remainder + buffer.toString('utf8');
    const lines = text.split('\n');
    remainder = lines.pop() ?? '';
    const now = Math.min(Date.now(), latestMs);
    for (const line of lines) {
      if (line.includes('"action_id"')) seen.push({ message: line, timestamp: now });
    }
  } finally {
    closeSync(fd);
  }
  const cutoff = Date.now() - KEEP_MS;
  while (seen.length && seen[0].timestamp < cutoff) seen.shift();
}

const fileSource: LogSource = {
  async listGroups() {
    return [GROUP];
  },
  async fetch(_group, startMs, endMs, onPage) {
    readNew(endMs);
    const page = seen.filter((m) => m.timestamp >= startMs && m.timestamp <= endMs);
    if (page.length) await onPage(page);
  },
};

const store = new DynamoStore({ tableName: required('TABLE_NAME') });
const options = { ...DEFAULT_OPTIONS, initialBackfillMs: KEEP_MS };
const context = { getRemainingTimeInMillis: () => 60_000 };

console.log(`[pull-file] reading ${LOG_FILE} as ${GROUP}`);
for (;;) {
  try {
    const deadline = Date.now() + context.getRemainingTimeInMillis() - 20_000;
    const results = await runInvocation(store, fileSource, deadline, options);
    for (const r of results) {
      if (r.pulled) console.log(`${r.events} events (${r.invalid} invalid, ${r.newSteps} new steps)`);
    }
  } catch (e) {
    console.error(`failed: ${(e as Error).name}: ${(e as Error).message}`);
  }
  await new Promise((r) => setTimeout(r, EVERY_MS));
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}
