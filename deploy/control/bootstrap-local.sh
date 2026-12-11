#!/bin/sh
# Control database bootstrap WITHOUT Docker, from a repo checkout.
#
#   sh deploy/control/bootstrap-local.sh <env-file> [--check]
#
# Runs exactly what the control-api `migrate` image runs (deploy/control/
# bootstrap.sh: roles, prisma migrate deploy, operator grants, same order, same
# SQL), but with the local toolchain: psql 16+, Node.js 22+ and the repo's
# pinned prisma from `pnpm install --frozen-lockfile`. Idempotent like the image.
#
# Secrets come ONLY from <env-file> (same KEY=VALUE format as `docker run
# --env-file`): never from argv or the calling environment. The file must be
# owned by you and not readable by group or others (chmod 600). Values are
# never printed. --check validates the file and the tools and stops before any
# database connection.
set +x
set -eu
umask 077

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
API_DIR="$ROOT/apps/control-api"
KEYS="PGHOST PGPORT PGDATABASE PGSSLMODE CONTROL_ADMIN_USER CONTROL_ADMIN_PASSWORD
CONTROL_OWNER_PASSWORD CONTROL_RUNTIME_PASSWORD CONTROL_PORTAL_PASSWORD
CONTROL_OPERATOR_PASSWORD CONTROL_MAIL_PASSWORD CONTROL_PRISMA_URL_PARAMS"
MIN_PSQL=16
MIN_NODE=22

fail() { echo "bootstrap-local: $*" >&2; exit 1; }

env_file="${1:-}"
check_only=0
case "${2:-}" in
  '') ;;
  --check) check_only=1 ;;
  *) env_file='' ;;
esac
if [ -z "$env_file" ] || [ "$#" -gt 2 ]; then
  echo "usage: sh deploy/control/bootstrap-local.sh <env-file> [--check]" >&2
  exit 2
fi

# --- the env file: present, a regular file, yours, mode 600 or stricter ---
[ -e "$env_file" ] || fail "env file not found: $env_file"
[ -f "$env_file" ] || fail "env file is not a regular file: $env_file"
[ -O "$env_file" ] || fail "env file is not owned by you: $env_file"
perms="$(ls -lL "$env_file" | cut -c5-10)"
[ "$perms" = "------" ] || fail "env file is readable by group or others; run: chmod 600 $env_file"

# --- start clean: nothing that steers psql or prisma leaks in from outside ---
for key in $KEYS; do unset "$key"; done
unset PGUSER PGPASSWORD PGPASSFILE PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS \
  CONTROL_DATABASE_URL CONTROL_OPERATOR_DIR CONTROL_BOOTSTRAP_CHECK_ONLY

# --- parse KEY=VALUE lines without eval or sourcing; allowlisted keys only ---
line_no=0
while IFS= read -r line || [ -n "$line" ]; do
  line_no=$((line_no + 1))
  line="$(printf '%s' "$line" | tr -d '\r')"
  case "$line" in ''|'#'*) continue ;; esac
  case "$line" in *=*) ;; *) fail "line $line_no is not KEY=VALUE" ;; esac
  key="${line%%=*}"
  value="${line#*=}"
  case " $(echo $KEYS) " in
    *" $key "*) ;;
    *) fail "line $line_no: unknown key '$key' (allowed: $(echo $KEYS))" ;;
  esac
  case "$value" in
    *[[:space:]]*|\"*|\'*) fail "$key: the value must be plain, with no spaces, quotes or trailing comment" ;;
  esac
  export "$key=$value"
done < "$env_file"

# Same required set as bootstrap.sh, checked here so the error is plain.
for key in PGHOST PGDATABASE CONTROL_ADMIN_USER CONTROL_ADMIN_PASSWORD CONTROL_OWNER_PASSWORD \
           CONTROL_RUNTIME_PASSWORD CONTROL_PORTAL_PASSWORD CONTROL_OPERATOR_PASSWORD CONTROL_MAIL_PASSWORD; do
  eval "present=\${$key:+yes}"
  [ "$present" = yes ] || fail "$key is missing or empty in $env_file"
done

# --- bootstrap needs a real session: the DIRECT host, never a pooler ---
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
case "$(lower "${PGHOST:-}") $(lower "${CONTROL_PRISMA_URL_PARAMS:-}")" in
  *-pooler*|*pgbouncer*) fail "PGHOST looks like a connection pooler; bootstrap needs the DIRECT host (no -pooler, no pgbouncer)" ;;
esac

# --- tools ---
psql_major="$(psql --version 2>/dev/null | sed -n 's/^psql (PostgreSQL) \([0-9][0-9]*\).*/\1/p')" || true
[ -n "$psql_major" ] && [ "$psql_major" -ge "$MIN_PSQL" ] \
  || fail "psql $MIN_PSQL or newer is required on PATH (found: ${psql_major:-none}); macOS: brew install postgresql@16"
node_major="$(node -p 'process.versions.node' 2>/dev/null | cut -d. -f1)" || true
case "$node_major" in ''|*[!0-9]*) node_major='' ;; esac
[ -n "$node_major" ] && [ "$node_major" -ge "$MIN_NODE" ] \
  || fail "Node.js $MIN_NODE or newer is required on PATH (found: ${node_major:-none})"
[ -x "$API_DIR/node_modules/.bin/prisma" ] \
  || fail "the repo's prisma is not installed; from the repo root run: pnpm install --frozen-lockfile"

# --- hand over to the same script the migrate image runs ---
export CONTROL_OPERATOR_DIR="$API_DIR/operator" CHECKPOINT_DISABLE=1
if [ "$check_only" = 1 ]; then export CONTROL_BOOTSTRAP_CHECK_ONLY=1; fi
cd "$API_DIR"
exec sh "$ROOT/deploy/control/bootstrap.sh"
