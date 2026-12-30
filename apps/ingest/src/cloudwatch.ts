import {
  CloudWatchLogsClient,
  DescribeLogGroupsCommand,
  FilterLogEventsCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import type { LogSource } from './puller';

export interface CloudWatchSourceOptions {
  /** Explicit log group names. */
  groups?: string[];
  /** Or read every group under this prefix, e.g. "/complao/". */
  prefix?: string;
  /** Text filter so only action log lines are returned. */
  filterPattern?: string;
  client?: CloudWatchLogsClient;
}

export function cloudWatchSource(opts: CloudWatchSourceOptions): LogSource {
  const client = opts.client ?? new CloudWatchLogsClient({ maxAttempts: 8 });
  const filterPattern = opts.filterPattern ?? '"action_id"';

  return {
    async listGroups() {
      const out = new Set(opts.groups ?? []);
      if (opts.prefix) {
        let nextToken: string | undefined;
        do {
          const r = await client.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: opts.prefix, nextToken }));
          r.logGroups?.forEach((g) => g.logGroupName && out.add(g.logGroupName));
          nextToken = r.nextToken;
        } while (nextToken);
      }
      return [...out].sort();
    },

    async fetch(group, startMs, endMs, onPage) {
      await readWindow(client, { logGroupName: group, filterPattern, limit: 10_000 }, startMs, endMs, onPage);
    },
  };
}

type Query = { logGroupName: string; filterPattern: string; limit: number };
type OnPage = (messages: { message: string; timestamp: number }[]) => Promise<void>;

/**
 * Read [startMs, endMs]. When a window is busy enough for its events to span more than one page,
 * FilterLogEvents can skip a few of them between pages (seen on /complao/prod), so such a window
 * is read again as two halves, until each half's events fit in one page.
 */
async function readWindow(client: CloudWatchLogsClient, query: Query, startMs: number, endMs: number, onPage: OnPage): Promise<void> {
  const seen = new Map<string, { message: string; timestamp: number }>();
  let pagesWithEvents = 0;
  let nextToken: string | undefined;
  do {
    const r = await client.send(new FilterLogEventsCommand({ ...query, startTime: startMs, endTime: endMs, nextToken }));
    // An empty page with a token is normal: CloudWatch is still searching. Keep following it.
    if (r.events?.length) pagesWithEvents++;
    if (pagesWithEvents > 1 && endMs > startMs) {
      const middle = Math.floor((startMs + endMs) / 2);
      await readWindow(client, query, startMs, middle, onPage);
      await readWindow(client, query, middle + 1, endMs, onPage);
      return;
    }
    for (const e of r.events ?? []) {
      if (e.message) seen.set(e.eventId ?? `${e.timestamp}:${seen.size}`, { message: e.message, timestamp: e.timestamp ?? 0 });
    }
    nextToken = r.nextToken;
  } while (nextToken);
  if (seen.size) await onPage([...seen.values()]);
}
