#!/usr/bin/env bash
# Run the portal locally against REAL Complao logs, not demo data.
#
#   CloudWatch /complao/dev ──(ingest handler, every 30 s)──▶ local DynamoDB ◀── API :8787 ◀── portal :5173
#
# Usage, from complao-admin-main/:
#   local/run.sh                          # reads /complao/dev
#   LOG_GROUPS=/complao/prod local/run.sh # reads prod instead
#
# Needs: npm install, and a working AWS profile (default: complao) that can read the log
# group. Data is kept in local/.data, so a restart does not re-read 14 days of logs; delete
# that folder to start clean. It only sets environment variables and runs the ingest handler,
# API and web app as they are.
set -euo pipefail
cd "$(dirname "$0")/.."

export AWS_PROFILE="${AWS_PROFILE:-complao}"
export AWS_REGION="${AWS_REGION:-us-east-1}"
export LOG_GROUPS="${LOG_GROUPS:-/complao/dev}"
export TABLE_NAME=complao-action-log
DYNAMO_PORT="${DYNAMO_PORT:-4567}"   # not 8000: that is Complao's own api
export DYNAMODB_ENDPOINT="http://localhost:${DYNAMO_PORT}"

if ! aws sts get-caller-identity >/dev/null 2>&1; then
  echo "AWS profile '${AWS_PROFILE}' has no valid session. Sign in first, then re-run." >&2
  exit 1
fi

mkdir -p local/.data
npx dynalite --port "$DYNAMO_PORT" --path local/.data --createTableMs 0 &
DYNALITE_PID=$!
trap 'kill $DYNALITE_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 20); do nc -z localhost "$DYNAMO_PORT" 2>/dev/null && break; sleep 0.5; done

npx tsx local/table.ts

# API: real store, no simulator. Sign-in is skipped locally (the API refuses this when
# NODE_ENV=production). No name lookup yet, so people show as their user IDs.
export STORE=dynamo DEMO=0 AUTH_DISABLED=1

# Keep the real-log portal loopback-only, even when this script runs inside Replit.
npx concurrently -k -n pull,api,web -c yellow,blue,magenta \
  "AWS_ENDPOINT_URL_DYNAMODB=$DYNAMODB_ENDPOINT npx tsx local/pull.ts" \
  "npm run dev -w @complao/api" \
  "env -u REPL_ID npm run dev -w @complao/web"
