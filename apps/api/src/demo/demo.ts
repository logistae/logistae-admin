import type { ActionStore } from '@complao/core';
import { DEFAULT_OPTIONS, pullOnce, runInvocation, type LogSource } from '@complao/ingest/puller';
import { cached, type NameResolver } from '../names';
import { AuditEngagement, auditWithDroppedEvent, browseVisit, buildRoster, registrationJourney, rng, testAction, type Emitted } from './simulator';
import type { Roster } from './simulator';

/**
 * Demo mode: a fake CloudWatch log group fed by the simulator, read by the real puller
 * (same checkpoint, overlap and pause logic as the Lambda) into the store.
 */
export type DemoEnvironment = 'production' | 'dev';

export class FakeCloudWatch implements LogSource {
  private events: Emitted[] = [];
  private sorted = true;
  constructor(private environment: DemoEnvironment, private now: () => number = Date.now) {}
  add = (evs: Emitted[]) => {
    this.events.push(...evs);
    this.sorted = false;
  };
  async listGroups() {
    return [`/complao/demo/${this.environment === 'production' ? 'prod' : 'dev'}`];
  }
  async fetch(_g: string, startMs: number, endMs: number, onPage: (m: { message: string; timestamp: number }[]) => Promise<void>) {
    if (!this.sorted) {
      this.events.sort((a, b) => a.ts - b.ts);
      this.sorted = true;
    }
    const visibleUntil = Math.min(endMs, this.now());
    const page = this.events
      .filter((e) => e.ts >= startMs && e.ts <= visibleUntil)
      .map((e) => ({ timestamp: e.ts, message: `${new Date(e.ts).toISOString()}\tINFO\t${JSON.stringify(e.event)}` }));
    for (let i = 0; i < page.length; i += 10_000) await onPage(page.slice(i, i + 10_000));
  }
  get size() {
    return this.events.length;
  }
}

type Timer = { unref?: () => void };

export function createDemoRuntime(environment: DemoEnvironment) {
  const isDev = environment === 'dev';
  const r = rng(isDev ? 20261230 : 20261113);
  const roster = buildRoster(r);
  if (isDev) {
    for (const person of allPeople(roster)) person.name = `Dev ${person.name}`;
  }
  const people = new Map(allPeople(roster).map((p) => [p.id, p.name]));
  people.set('svc_synthetic_monitor', isDev ? 'Dev Synthetic monitor' : 'Synthetic monitor');
  const names: NameResolver = cached(async (ids) => Object.fromEntries(ids.map((id) => [id, people.get(id) ?? id])));
  const liveAudits = isDev ? 2 : 5;
  const livePace: [number, number] = isDev ? [150_000, 360_000] : [90_000, 300_000];

  async function start(store: ActionStore, days = isDev ? 3 : 7, log: (m: string) => void = console.log) {
    const now = Date.now();
    const cw = new FakeCloudWatch(environment);
    const start = now - days * 86_400_000;
    const historyEnd = now - 90 * 60_000;

    // The dev environment has shorter history and fewer generated events.
    for (let t = start; t < historyEnd; ) {
      const hourUtc = new Date(t).getUTCHours();
      const busy = hourUtc >= 21 || hourUtc <= 8 ? 1 : 0.15;
      t += Math.round((r.int(3, 12) * 60_000 * (isDev ? 3 : 1)) / busy / 2);
      const roll = r.next();
      if (roll < 0.62) browseVisit(r, roster, t, cw.add);
      else if (roll < 0.8) {
        const e = new AuditEngagement(r, roster, t, [5 * 60_000, 90 * 60_000], cw.add);
        e.playUntil(historyEnd);
      } else registrationJourney(r, roster, t, historyEnd, cw.add);
    }

    // Keep recognizable failure and incomplete examples in both isolated stores.
    const stalled = new AuditEngagement(r, roster, now - 38 * 60_000, [2 * 60_000, 4 * 60_000], cw.add, { stall: true });
    stalled.playUntil(now);
    auditWithDroppedEvent(r, roster, now - 3 * 3_600_000, cw.add);
    testAction(r, now - 26 * 60_000, cw.add);

    const live: AuditEngagement[] = [];
    for (let i = 0; i < liveAudits; i++) {
      const e = new AuditEngagement(r, roster, now - (i === 0 ? 30 : r.int(5, 35)) * 60_000, livePace, cw.add, { live: true });
      if (i === 0) e.playToAiReview(now - 2 * 60_000, now - 40_000);
      else e.playUntil(now - 30_000);
      live.push(e);
    }
    for (let t = historyEnd; t < now; t += r.int(4, 9) * 60_000 * (isDev ? 2 : 1)) browseVisit(r, roster, t, cw.add);

    await store.putPullSetting({ intervalSeconds: 30, paused: false });
    const res = await pullOnce(store, cw, Date.now() + 600_000, { ...DEFAULT_OPTIONS, initialBackfillMs: (days + 1) * 86_400_000, maxWindowMs: 6 * 3_600_000 });
    log(`[demo:${environment}] ingested ${res.events} events (${res.newSteps} steps) from a simulated CloudWatch log group`);

    (setInterval(() => {
      const t = Date.now();
      for (let i = 0; i < live.length; i++) {
        if (live[i].done) live[i] = new AuditEngagement(r, roster, t, livePace, cw.add, { live: true });
        if (live[i].next <= t) live[i].step(t);
      }
      if (r.chance(isDev ? 0.04 : 0.12)) browseVisit(r, roster, t, cw.add);
      if (r.chance(isDev ? 0.005 : 0.02)) registrationJourney(r, roster, t, t + 1, cw.add);
    }, 5_000) as unknown as Timer).unref?.();

    const tick = () => runInvocation(store, cw, Date.now() + 58_000).catch((e) => console.error(`[demo:${environment}] pull failed`, e));
    (setInterval(tick, 60_000) as unknown as Timer).unref?.();
    (setTimeout(tick, 5_000) as unknown as Timer).unref?.();
  }
  return { names, start };
}

function allPeople(roster: Roster) {
  return [...roster.auditors, ...roster.tic, ...roster.cb, ...roster.admins];
}
