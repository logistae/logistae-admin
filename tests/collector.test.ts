import type { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { MemoryStore, parseLogMessage, parseLogMessages } from '@complao/core';
import { cloudWatchSource, pullOnce } from '@complao/ingest';
import { describe, expect, it } from 'vitest';
import { A, T0, iso, sampleAudit } from './helpers';

const start = { event_type: 'action_start', action_id: A(1), action_type: 'Login', component: 'Login service', actor_id: 'u1', started_at: iso(T0) };
const end = { event_type: 'action_end', action_id: A(1), component: 'Login service', actor_id: 'u1', started_at: iso(T0), latency_ms: 40, status: 'success', details: { note: 'a "quoted" } brace' } };

describe('reading log lines', () => {
  it('keeps an event that has other output stuck to it', () => {
    const r = parseLogMessage(`INFO [complao.actionlog] ${JSON.stringify(end)}\n\nTraceback (most recent call last): {oops`);
    expect(r.event).toMatchObject({ event_type: 'action_end', status: 'success' });
  });

  it('keeps both events when two share a line', () => {
    const { events } = parseLogMessages(`INFO ${JSON.stringify(start)}INFO ${JSON.stringify(end)}`);
    expect(events.map((e) => e.event_type)).toEqual(['action_start', 'action_end']);
  });

  it('looks past braces in the text before the event', () => {
    expect(parseLogMessage(`INFO {worker 3} ${JSON.stringify(start)}`).event?.action_type).toBe('Login');
  });

  it('still rejects a line with no whole event', () => {
    expect(parseLogMessage(JSON.stringify(start).slice(0, -20))).toEqual({ error: 'invalid json' });
    expect(parseLogMessage('plain text')).toEqual({ error: 'not json' });
  });
});

/** CloudWatch as seen on a busy log group: later pages of a window silently lose their first event. */
function lossyCloudWatch(events: { timestamp: number; message: string }[], pageSize: number) {
  let calls = 0;
  const send = async (cmd: { input: { startTime: number; endTime: number; nextToken?: string } }) => {
    calls++;
    const { startTime, endTime, nextToken } = cmd.input;
    const from = Number(nextToken ?? 0);
    const hits = events.map((e, i) => ({ ...e, eventId: String(i) })).filter((e) => e.timestamp >= startTime && e.timestamp <= endTime);
    const page = hits.slice(from ? from + 1 : 0, from + pageSize);
    return { events: page, nextToken: from + pageSize < hits.length ? String(from + pageSize) : undefined };
  };
  return { client: { send } as unknown as CloudWatchLogsClient, calls: () => calls };
}

describe('reading a busy window', () => {
  it('saves every event when a window spans several pages', async () => {
    const lines = Array.from({ length: 40 }, (_, n) => sampleAudit(A(n + 1), T0 + n * 1000)).flat();
    const { client } = lossyCloudWatch(lines.map((l) => ({ timestamp: l.ts, message: JSON.stringify(l.e) })), 25);
    const now = T0 + 600_000;
    const store = new MemoryStore();
    await store.putCheckpoint('/complao/test', T0);
    const r = await pullOnce(store, cloudWatchSource({ groups: ['/complao/test'], client }), now + 60_000, undefined, { now: () => now, sleep: async () => {} });
    expect(r.events).toBe(lines.length);
    expect(r.duplicates).toBe(0);
  });

  it('follows empty pages without splitting', async () => {
    let n = 0;
    const client = { send: async () => (++n < 4 ? { events: [], nextToken: String(n) } : { events: [{ eventId: 'x', timestamp: T0, message: '{}' }] }) } as unknown as CloudWatchLogsClient;
    const got: string[] = [];
    await cloudWatchSource({ groups: ['g'], client }).fetch('g', T0, T0 + 1000, async (m) => void got.push(...m.map((x) => x.message)));
    expect([n, got]).toEqual([4, ['{}']]);
  });
});
