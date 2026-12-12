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
# --env-file`): never from argv or the calling environment. The script re-runs
# itself under `env -i`, so psql and prisma see only PATH, HOME, the locale and
# the allow-listed keys below. The file must be yours, mode 600, with no ACL.
# Values are never printed. --check validates the file and the tools and stops
# before any database connection.
set +x
set -eu
umask 077

# Stage 1: start again from an empty environment. Only non-secret values cross
# here (no env file value is read yet), so nothing secret reaches env's argv.
if [ "${1:-}" != --clean-env ]; then
  exec env -i PATH="$PATH" ${HOME:+"HOME=$HOME"} ${LANG:+"LANG=$LANG"} ${LC_ALL:+"LC_ALL=$LC_ALL"} \
    ${LC_CTYPE:+"LC_CTYPE=$LC_CTYPE"} sh "$0" --clean-env "$@"
fi
shift

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
API_DIR="$ROOT/apps/control-api"
KEYS="PGHOST PGPORT PGDATABASE PGSSLMODE PGSSLROOTCERT CONTROL_ADMIN_USER CONTROL_ADMIN_PASSWORD
CONTROL_OWNER_PASSWORD CONTROL_RUNTIME_PASSWORD CONTROL_PORTAL_PASSWORD
CONTROL_OPERATOR_PASSWORD CONTROL_MAIL_PASSWORD CONTROL_PRISMA_URL_PARAMS"
REQUIRED="PGHOST PGDATABASE PGSSLMODE CONTROL_ADMIN_USER CONTROL_ADMIN_PASSWORD CONTROL_OWNER_PASSWORD
CONTROL_RUNTIME_PASSWORD CONTROL_PORTAL_PASSWORD CONTROL_OPERATOR_PASSWORD CONTROL_MAIL_PASSWORD"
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

# --- the env file: present, a regular file, yours, mode 600 or stricter, no ACL ---
[ -e "$env_file" ] || fail "env file not found: $env_file"
[ -f "$env_file" ] || fail "env file is not a regular file: $env_file"
[ -O "$env_file" ] || fail "env file is not owned by you: $env_file"
listing="$(ls -lL "$env_file")"
[ "$(printf '%s' "$listing" | cut -c5-10)" = "------" ] \
  || fail "env file is readable by group or others; run: chmod 600 $env_file"
acl_found=0
[ "$(printf '%s' "$listing" | cut -c11)" = "+" ] && acl_found=1
if [ "$(uname -s)" = Darwin ] && [ -n "$(ls -leL "$env_file" | sed -n 2p)" ]; then acl_found=1; fi
[ "$acl_found" = 0 ] || fail "env file has an ACL that may grant others access; remove it (macOS: chmod -N $env_file)"

# --- nothing allow-listed may come from outside the file ---
for key in $KEYS; do unset "$key"; done

# --- parse KEY=VALUE lines without eval or sourcing; allow-listed keys only ---
seen=' '
line_no=0
while IFS= read -r line || [ -n "$line" ]; do
  line_no=$((line_no + 1))
  line="$(printf '%s' "$line" | tr -d '\r')"
  case "$line" in ''|'#'*) continue ;; esac
  key="${line%%=*}"
  case "$line" in *=*) ;; *) fail "line $line_no: invalid key (expected KEY=VALUE)" ;; esac
  case "$key" in
    ''|[!A-Z_]*|*[!A-Z0-9_]*) fail "line $line_no: invalid key (expected KEY=VALUE)" ;;
  esac
  value="${line#*=}"
  case " $(echo $KEYS) " in
    *" $key "*) ;;
    *) fail "line $line_no: unknown key $key (allowed: $(echo $KEYS))" ;;
  esac
  case "$seen" in *" $key "*) fail "$key is set more than once in $env_file" ;; esac
  seen="$seen$key "
  case "$value" in
    *[[:space:]]*|\"*|\'*) fail "$key: the value must be plain, with no spaces, quotes or trailing comment" ;;
  esac
  export "$key=$value"
done < "$env_file"

for key in $REQUIRED; do
  eval "present=\${$key:+yes}"
  [ "$present" = yes ] || fail "$key is missing or empty in $env_file"
done

# --- bootstrap needs a real session: the DIRECT host, never a pooler ---
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
case "$(lower "$PGHOST") $(lower "${CONTROL_PRISMA_URL_PARAMS:-}")" in
  *-pooler*|*pgbouncer*) fail "PGHOST looks like a connection pooler; bootstrap needs the DIRECT host (no -pooler, no pgbouncer)" ;;
esac

# --- TLS: always on, except for a local rehearsal database ---
case "$PGHOST" in
  localhost|127.0.0.1|::1) local_host=1 ;;
  *) local_host=0 ;;
esac
case "$PGSSLMODE" in
  require|verify-ca|verify-full) ;;
  disable) [ "$local_host" = 1 ] \
    || fail "PGSSLMODE=disable is only allowed for localhost; use verify-full (or require)" ;;
  *) fail "PGSSLMODE must be verify-full, verify-ca or require (disable only for localhost)" ;;
esac
case "${PGSSLROOTCERT:-system}" in
  system) ;;
  /*) [ -r "$PGSSLROOTCERT" ] || fail "PGSSLROOTCERT: file not readable" ;;
  *) fail "PGSSLROOTCERT must be system or an absolute path" ;;
esac
case "&$(lower "${CONTROL_PRISMA_URL_PARAMS:-}")" in
  *'&ssl'*|*'&schema='*) fail "CONTROL_PRISMA_URL_PARAMS may not set ssl* or schema; use PGSSLMODE and PGSSLROOTCERT" ;;
esac
case "${PGPORT:-5432}" in *[!0-9]*) fail "PGPORT must be digits" ;; esac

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
# (bootstrap.sh validates PGHOST, PGPORT, PGDATABASE and the hex passwords.)
export CONTROL_OPERATOR_DIR="$API_DIR/operator" CHECKPOINT_DISABLE=1
cd "$API_DIR"
if [ "$check_only" = 1 ]; then exec sh "$ROOT/deploy/control/bootstrap.sh" --check; fi
exec sh "$ROOT/deploy/control/bootstrap.sh"
