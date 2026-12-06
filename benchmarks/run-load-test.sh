#!/usr/bin/env bash
# Runs the k6 load test against /search at several concurrency levels and
# writes benchmarks/load-<mode>-<users>-users.json and benchmarks/LOAD_RESULTS.md.
#
# Before running:
#   1. bun run eval                      # builds the SciFact namespace
#   2. bun run build
#   3. RATE_LIMIT_PER_MINUTE=1000000 bun run start    # production server,
#      with the per-key rate limit raised out of the way
#   4. install k6: https://grafana.com/docs/k6/latest/set-up/install-k6/
#
# Usage: API_KEY=... NAMESPACE_ID=... benchmarks/run-load-test.sh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${API_KEY:?Set API_KEY}"
: "${NAMESPACE_ID:?Set NAMESPACE_ID}"
export BASE_URL="${BASE_URL:-http://localhost:3000}"
export DURATION="${DURATION:-60s}"
LEVELS="${LEVELS:-1 2 5 10 25}"
MODES="${MODES:-hybrid semantic}"

for mode in $MODES; do
  for users in $LEVELS; do
    echo "== $mode search, $users concurrent users for $DURATION"
    MODE="$mode" VUS="$users" k6 run --quiet benchmarks/load-test.js
  done
done

LEVELS="$LEVELS" MODES="$MODES" bun run load-report
