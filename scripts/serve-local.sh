#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
umask 077

unset DATABASE_URL ONTOLOGY_DB_PASSWORD
source "$root/scripts/local-db-env.sh"
read_local_db_settings "$root/.env"
resolve_local_database
# A login agent cannot read Desktop Git sources under macOS file privacy.
# Source sync remains an explicit Terminal operation; serving uses the native DB.
unset ONTOLOGY_SYNC_CONFIG
export ONTOLOGY_PORT=47831
cd "$root"
exec "$root/target/debug/ontology" serve
