# Shared Bash setup for the checkout and the installed local service.
read_local_db_settings() {
  if [[ -f "$1" ]]; then
    case $- in
      *a*) source "$1" >/dev/null 2>&1 ;;
      *) set -a; source "$1" >/dev/null 2>&1; set +a ;;
    esac
  fi
}

resolve_local_database() {
  if [[ -z "${DATABASE_URL:-}" ]]; then
    if [[ ! "${ONTOLOGY_DB_PASSWORD:-}" =~ ^[A-Za-z0-9_-]{16,128}$ ]]; then
      echo 'Use the existing local database password' >&2
      return 1
    fi
    DATABASE_URL="postgresql://ontology:${ONTOLOGY_DB_PASSWORD}@127.0.0.1:55432/ontology"
  fi
  export DATABASE_URL
}
