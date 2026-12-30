# Complao action log portal

This is the admin portal described in *Complao Action Log Portal: Requirements and Acceptance Criteria* (13 Nov 2026). Every action in Complao (a login, an audit, a registration, an approval) becomes one record with its own ID. Every step that action triggered sits under it, with its latency, response and AI cost.

```
Complao services ──JSON events──▶ CloudWatch Logs ──scheduled pull──▶ DynamoDB action store ◀── Portal API ◀── React portal
 (packages/logger)                                   (apps/ingest Lambda)                     (apps/api)        (apps/web)
```

The design in section 6 is followed as written. The portal never queries CloudWatch directly; it reads only the action store, so every screen is a keyed read (see the FAQ in the doc for why).

## Try it locally (no AWS needed)

```bash
npm install
npm run demo        # API on :8787, portal on http://localhost:5173
```

Demo mode fills separate simulated Production and Dev log groups and in-memory stores. The Production and Dev selector switches every portal view between them; their audits, people, IDs and settings stay separate. Dev uses fewer simulated events and Dev-prefixed people names. The real puller reads each log group into its own store, using the same checkpoint, overlap and pause logic as the Lambda. Sign-in is skipped in demo mode.

**Static preview:** `npm run build:preview -w @complao/web` builds a version that runs entirely in the browser. It has the same separate Production and Dev demo stores and is for showing people, not for real data.

The selected environment is remembered for the current browser tab. A new tab starts in Production. On a deployed portal, Dev is available only when `TABLE_NAME_DEV` is configured; Dev names use `USER_LOOKUP_FUNCTION_DEV` when configured and otherwise display IDs.

## What's in the repo

| Path | What it is |
|---|---|
| `packages/core` | Event schema (Appendix A), status rules (R7), latency histograms, cost, and the `ActionStore` interface with two implementations: `DynamoStore` (Appendix B key design) and `MemoryStore` (demo and tests) |
| `packages/logger` | **Phase 0** library for Complao's services. `startAction`, `step`, `continueAction` (from `traceparent`), `bedrockUsage`. Writes never throw or block (R2). |
| `apps/ingest` | The scheduled Lambda (section 6.3). Reads each log group from its checkpoint, minus a 2-minute overlap, catches up in bounded windows, honours pause and interval, and pulls twice a minute at the 30-second setting. |
| `apps/api` | Express API with password + TOTP sign-in (R13). It resolves user IDs to names at read time (R15), records views (R16), and routes each request to its selected environment's store. |
| `apps/web` | React portal: Mantine 8, mantine-datatable, Mantine Charts, TanStack Query |
| `infra/collector.template.yaml` | One environment's collector: its table and four indexes with no TTL, the Lambda (reserved concurrency 1), its roles, an every-minute schedule and an alarm (R14) |
| `infra/portal-access.yaml` | The one AWS role the portal uses, `logistae-admin-portal`: reads both tables, writes only its own settings and view records |
| `scripts/build-vercel.mjs`, `apps/api/src/vercel.ts` | The only Vercel-specific code |
| `tests/` | Acceptance tests mapped to R-numbers (including R22 to R24 for sessions and Live), plus a DynamoDB-emulator run that checks `DynamoStore` gives the same output as `MemoryStore` for every view |
| `docs/` | The requirements addendum for sessions, Live and multi-person journeys |

## The views

1. **Live** (R23, the landing page): everything happening right now, grouped by case with one lane per person (auditor, TIC, CB, admin). Bars are actions, circles are sign-ins and diamonds are sign-outs. Running actions grow until they finish, and failures are red. Select any bar to see its full step tree without leaving the page.
2. **Actions** (R4, R5): newest first, filtered by type, status (including Incomplete), role, initiator and dates. Paste an action ID, a `traceparent` or a case ID into the top search.
3. **Session** (R22): one person's visit, login to logout, marked Active, Idle, Signed out or Expired, with everything they did in order, the gaps between actions and the cases they worked on. Open it by selecting a person on Live or a journey, or from any of their actions.
4. **Action detail** (R6, R7, R18): the indented step tree with a waterfall timeline. The slowest step is highlighted, and failed steps are red and opened. The header shows status, duration, initiator and role, AI cost and tokens. It links to the person's session and to the case journey.
5. **Case journey** (R18, R24): every action on one audit or registration. "Who did what" shows a lane per person across all their sessions; below it is the same work in time order, with the waiting time between turns.
6. **Component health** (R19, R20, R21): requests, success rate, median and 95th percentile for the last hour, 24 hours or 7 days, each compared with the previous period. Components with a server-side failure or a step over 60 seconds are flagged Degraded; a wrong password doesn't count. Select a component to see its failed and slowest steps, and open all of its logs from there. AI cost is shown per day and per week.
7. **Logs by area** (R8, opened from a component on Component health): every step one component recorded, filtered by step name, status, response code, dates and action ID, with an option to sort failures first.

Sessions, Live and multi-person journeys are specified in [`docs/requirements-addendum-sessions.md`](docs/requirements-addendum-sessions.md). That document adds two fields to the log format: `session_id` and `actor_role`.

**Settings** covers the pull interval (30 s to 24 h) and pause (R9), the stalled, degraded and session idle/expiry thresholds, display names for action types and components (R12), the AI price table, and the currency. Costs show in AUD with USD in brackets by default; you can change this.

## Deploying

Three separate pieces. Nothing in AWS depends on where the portal runs.

**1. Collectors, one stack per environment.** Each reads one log group and writes one table, and neither can touch the other's.

```bash
npm run build:collector      # writes infra/dist/collector.yaml, with the code inside it
aws cloudformation deploy --stack-name logistae-action-log-dev --template-file infra/dist/collector.yaml --capabilities CAPABILITY_IAM \
  --parameter-overrides TableName=complao-action-log-dev FunctionName=complao-action-log-ingest-dev LogGroup=/complao/dev
aws cloudformation deploy --stack-name logistae-action-log-prod --template-file infra/dist/collector.yaml --capabilities CAPABILITY_IAM \
  --parameter-overrides TableName=complao-action-log FunctionName=complao-action-log-ingest LogGroup=/complao/prod
```

Deploy to dev first. The function's own log should then show `pull complete` with `"groups":1`. The first run reads back 30 days.

**2. The portal's AWS role.** `infra/portal-access.yaml` lets the portal's Vercel project sign in to AWS with short-lived tokens, so there are no AWS keys to store. It trusts production deployments only. `AllowPreview=yes` adds preview deployments, for showing a version before it goes live; set it back afterwards.

**3. The portal**, on any host that runs Node 22:

| Host | How |
| --- | --- |
| Container or server | The `Dockerfile`, or `npm run build` and `WEB_DIST="$PWD/apps/web/dist" npm start -w @complao/api`. It signs in to AWS through the SDK's standard chain (container role, instance role or profile). |
| Vercel (today) | Root directory `apps/web`. `apps/web/vercel.json` runs `scripts/build-vercel.mjs`, which wraps the same server in a small entry file. |

Settings, the same everywhere (see `.env.example`):

- `ADMIN_PASSWORD_HASH`, `ADMIN_TOTP_SECRET` and `SESSION_SECRET`: run `npm run setup:admin` on your own computer to make them. It asks for a password, shows a code to scan with an authenticator app, and puts the settings on the clipboard (on a Mac) to paste into the host. Keep them nowhere else, and never in this repo.
- `TABLE_NAME`, `TABLE_NAME_DEV` and `ACTION_LOG_REGION`.
- `AWS_ROLE_ARN`, on Vercel only: the role from step 2.

Without the three sign-in settings the portal refuses to start, so real data is never served without a sign-in. The limit of 10 wrong attempts in 15 minutes is counted per running copy of the server. On a host that runs several copies, that makes the long password and the authenticator code the real protection.

**Moving off Vercel:** run the portal on the new host, change who may assume `logistae-admin-portal`, then delete the two Vercel files.

**User lookup (R15).** Names live in RDS. Set `USER_LOOKUP_FUNCTION` to a small lookup Lambda inside the database's VPC that takes `{"ids": [...]}` and returns `{"<id>": "<name>"}` from a read-only view; the portal invokes it and never connects to RDS. (`USER_LOOKUP_URL` still works for an HTTP endpoint with the same shape.) Names are cached in memory for 5 minutes and are never written to the store. If the lookup is down, the portal shows IDs instead of failing.

The API keeps Production on `TABLE_NAME` and enables Dev only when `TABLE_NAME_DEV` is set. Every signed-in data request uses `X-Environment: production|dev`; an omitted header selects Production. Unknown or unconfigured values return HTTP 400 rather than falling back. Dev name lookup is independent: set `USER_LOOKUP_FUNCTION_DEV` only when the portal should resolve Dev identities.

**Log retention (R17).** The action store has no TTL. Set the Complao log groups to *Never expire*.

## Instrumenting a service (Phase 0)

```ts
import { createActionLogger, bedrockUsage } from '@complao/logger';
const log = createActionLogger({ component: 'Audit engine' });

// sessionId comes from your auth layer (the session or token ID); actorRole is the role they're acting in.
const action = log.startAction({ actionType: 'Audit', actorId: user.id, actorRole: 'Auditor', sessionId: req.session.id, caseId: audit.id });
try {
  await action.run(async () => {
    await log.step('Load audit template', () => loadTemplate(audit));
    await log.step('Bedrock call', async (s) => {
      const res = await bedrock.send(cmd);
      Object.assign(s.details, bedrockUsage(modelId, res));   // model + token counts, never the prompt
      await log.step('Response validation', () => validate(res));  // nests under the call
    }, { component: 'Amazon Bedrock' });
  });
  action.end('success');
} catch (e) { action.end('failure'); throw e; }

// Downstream service: pass action.traceparent() in the traceparent header or a queue attribute
log.continueAction({ traceparent: req.headers.traceparent, actorId, actorRole, sessionId, caseId }, () => …);

// Sign-in and sign-out are ordinary actions: type 'Login' opens a session, 'Logout' closes it.
```

## Decisions worth knowing

- **Idempotent ingestion.** Steps are keyed by action ID, start time and step ID. Counters (AI cost, health windows, daily cost) only move the first time a step is written, so the 2-minute overlap and pause/resume never double count. The tests check this for R9.
- **Status is derived when read,** not stored. That way Stalled reflects "now", and changing the stalled limit applies straight away. Session status (Active, Idle, Signed out, Expired) works the same way.
- **Sessions are built from events,** not from a separate feed. Every event carrying a `session_id` extends that session's record. A `Login` action marks the sign-in and a `Logout` marks the sign-out; a session with no sign-out shows as Expired after the timeout.
- **Incomplete** means the start event is missing, or a step names a parent that never arrived. The tree shows orphans at the top level, marked "parent missing".
- **Percentiles** come from 80 geometric latency buckets per 5-minute window (ratio 1.2), so they are accurate to about ±10%. Section 6.4 explains why histograms are used.
- **Server-side failure** means a failed step with a code of 500 or above (configurable). A failed step with a non-numeric code also counts, unless the code reads like a client error. A 4xx shows in the logs and success rate but never flags Degraded.
- **AI cost** uses the price table in force at pull time. Changing a price applies to calls pulled afterwards, not to history.
- **IAM caveat (R14 vs R16).** Recording views (R16) means the portal must write somewhere other than the pull setting. The portal role may write the `SETTINGS` partition and `V#<actionId>` view items, and nothing else. IAM can't restrict by sort key, so the API itself limits `SETTINGS` writes to `pull` and `config`.

## Scripts

`npm run demo` · `npm run dev` (real store; needs `.env`, see `.env.example`) · `npm test` · `npm run typecheck` · `npm run build` · `npm run setup:admin`
