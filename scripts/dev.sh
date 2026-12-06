#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
dev_port="${ONTOLOGY_PORT:-47832}"
unset DATABASE_URL
source scripts/local-db-env.sh
read_local_db_settings .env
: "${ONTOLOGY_DB_PASSWORD:?Set ONTOLOGY_DB_PASSWORD; keep the same password when reusing the app volume}"
if [[ ! "$ONTOLOGY_DB_PASSWORD" =~ ^[A-Za-z0-9_-]{16,128}$ ]]; then
  echo 'Use a 16–128 character alphanumeric, underscore or dash database password' >&2
  exit 1
fi
resolve_local_database
docker compose up -d --wait --wait-timeout 45 postgres
export ONTOLOGY_PORT="$dev_port"
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
exec cargo run --locked -- serve
