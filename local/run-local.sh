#!/usr/bin/env bash
# Run the portal against a LOCAL Complao, with no AWS at all.
#
#   Complao api container ──(docker compose logs)──▶ local/.data-local/complao-actions.log
#        ──(local/pull-file.ts, the portal's real puller)──▶ local DynamoDB ◀── API :8787 ◀── portal :5173
#
# Usage, from complao-admin-main/:
#   local/run-local.sh
#
# Start Complao first, from a Complao checkout, with the branch you want to see:
#   docker compose up -d --build api web     (Complao on http://localhost:5174)
# and point this at that checkout:   COMPLAO_DIR=~/path/to/complao local/run-local.sh
# (not needed when this portal sits inside the Complao checkout, as complao-admin-main/).
#
# Then use Complao, and watch the portal at http://localhost:5173. A pull happens every 30 to
# 60 seconds (Settings → pull interval; 30 s is the shortest).
#
# Separate from local/run.sh: its own data folder (local/.data-local) and log file, so a
# local run never mixes with what run.sh pulled from /complao/dev. Delete local/.data-local
# to start clean. It only sets environment variables and runs the portal's own code.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -n "${COMPLAO_DIR:-}" ]; then
  REPO_ROOT="$(cd "$COMPLAO_DIR" && pwd)"
elif [ -f ../docker-compose.yml ]; then
  REPO_ROOT="$(cd .. && pwd)"
else
  echo "Set COMPLAO_DIR to your Complao checkout (the folder with its docker-compose.yml)." >&2
  exit 1
fi

DATA_DIR=local/.data-local
mkdir -p "$DATA_DIR"
export LOG_FILE="$PWD/$DATA_DIR/complao-actions.log"
export LOG_GROUP_NAME=/complao/local
export TABLE_NAME=complao-action-log
DYNAMO_PORT="${DYNAMO_PORT:-4568}"   # not 4567: that is run.sh's, so both can run at once
export DYNAMODB_ENDPOINT="http://localhost:${DYNAMO_PORT}"

# Local DynamoDB takes any credentials. Fixed ones keep every real AWS profile out of this.
export AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local AWS_REGION=us-east-1
unset AWS_PROFILE

if ! docker compose --project-directory "$REPO_ROOT" ps --status running api 2>/dev/null | grep -q api; then
  echo "Complao's api container is not running. From $REPO_ROOT run:" >&2
  echo "  docker compose up -d --build api web" >&2
  echo "Starting anyway; lines will appear once it is up." >&2
fi

npx dynalite --port "$DYNAMO_PORT" --path "$DATA_DIR/dynamo" --createTableMs 0 &
DYNALITE_PID=$!
trap 'kill $DYNALITE_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 20); do nc -z localhost "$DYNAMO_PORT" 2>/dev/null && break; sleep 0.5; done

npx tsx local/table.ts

# API: real store, no simulator, sign-in skipped (refused when NODE_ENV=production). No name
# lookup (D14), so people show as their ids.
export STORE=dynamo DEMO=0 AUTH_DISABLED=1

# capture: follow the api container's output and keep only the action log's lines. `--since`
# from now, so an old container's history is not replayed as new; the file is appended to.
CAPTURE="docker compose --project-directory '$REPO_ROOT' logs -f --no-log-prefix --since 1s api \
  | grep --line-buffered '\[complao.actionlog\]' >> '$LOG_FILE'"

npx concurrently -k -n capture,pull,api,web -c green,yellow,blue,magenta \
  "while true; do $CAPTURE; sleep 2; done" \
  "AWS_ENDPOINT_URL_DYNAMODB=$DYNAMODB_ENDPOINT npx tsx local/pull-file.ts" \
  "npm run dev -w @complao/api" \
  "npm run dev -w @complao/web"
