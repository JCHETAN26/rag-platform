#!/usr/bin/env bash
# Creates .env with a random session secret if there isn't one yet.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "BETTER_AUTH_SECRET=$(openssl rand -base64 32)" > .env
  echo "Created .env"
fi
