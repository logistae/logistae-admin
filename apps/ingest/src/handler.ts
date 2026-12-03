import { DynamoStore } from '@complao/core';
import { cloudWatchSource } from './cloudwatch';
import { DEFAULT_OPTIONS, runInvocation } from './puller';

/**
 * EventBridge schedule target (rate(1 minute)). Runs with reserved concurrency 1
 * so two pulls never overlap (section 6.3).
 *
 * Env:
 *   TABLE_NAME             action store table
 *   LOG_GROUPS             comma-separated log group names, e.g. /complao/prod
 *   LOG_GROUP_PREFIX       and/or a prefix to discover groups, e.g. /complao/ (all environments)
 *   FILTER_PATTERN         CloudWatch filter, default "action_id"
 *   INITIAL_BACKFILL_DAYS  first-run lookback per group, default 14
 */
const store = new DynamoStore({ tableName: required('TABLE_NAME') });
const configured = {
  groups: (process.env.LOG_GROUPS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  prefix: process.env.LOG_GROUP_PREFIX || undefined,
};
const cloudWatch = cloudWatchSource({ ...configured, filterPattern: process.env.FILTER_PATTERN || undefined });

// Nothing to read is a misconfiguration, never a quiet minute: a prefix that matches no group
// (`/complao/prod/` for the group `/complao/prod`) would otherwise leave the portal empty with
// every run reporting success. Failing raises the IngestErrors alarm instead.
const source: typeof cloudWatch = {
  ...cloudWatch,
  async listGroups() {
    const groups = await cloudWatch.listGroups();
    if (groups.length === 0) {
      throw new Error(
        `No log group to read: LOG_GROUPS=${JSON.stringify(configured.groups.join(','))}, ` +
          `LOG_GROUP_PREFIX=${JSON.stringify(configured.prefix ?? '')}. Name the group exactly, e.g. /complao/prod.`,
      );
    }
    return groups;
  },
};
const options = {
  ...DEFAULT_OPTIONS,
  initialBackfillMs: Number(process.env.INITIAL_BACKFILL_DAYS ?? 14) * 86_400_000,
};

export const handler = async (_event: unknown, context: { getRemainingTimeInMillis(): number }) => {
  const deadline = Date.now() + context.getRemainingTimeInMillis() - 20_000;
  const results = await runInvocation(store, source, deadline, options);
  console.log(JSON.stringify({ msg: 'pull complete', results: results.map(({ groups, ...r }) => ({ ...r, groups: groups.length })) }));
  return results;
};

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}
