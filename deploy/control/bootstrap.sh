#!/bin/sh
# One-shot Control database bootstrap. Idempotent: safe to run on every
# install and every upgrade (the compose `control-migrate` service does).
#
#   1. As the PostgreSQL admin: create the owner, the four NOLOGIN groups and
#      the four dedicated logins, set the passwords from the environment,
#      hand the database to the owner. Nothing else ever uses the admin.
#   2. As the owner (not a superuser): prisma migrate deploy.
#   3. As the owner: operator/install.sql, mail-worker-grants.sql,
#      portal-runtime-grants.sql. They only GRANT and are re-runnable.
#
# Managed Postgres (Neon): the admin may be a non-superuser with CREATEROLE.
# Nothing here needs superuser: install.sql, the migrations and the grants only
# use SECURITY DEFINER functions, GRANT and CREATE SCHEMA, none of which are
# superuser-only. Set PGSSLMODE=require and PGHOST to the DIRECT (non-pooled)
# host; see docs/CONTROL-DEPLOY.md "Free cloud hosting".
#
# Role model (apps/control-api/operator/*.md):
#   control_owner     migration owner; owns the database and schema; used here only
#   control_api       login in group control_runtime        -> CONTROL_DATABASE_URL
#   control_portal    login in group control_portal_runtime -> CONTROL_PORTAL_DATABASE_URL
#   control_operator  login in group control_staff_operator -> CONTROL_OPERATOR_DATABASE_URL
#   control_mail      login in group control_mail_worker    -> CONTROL_MAIL_DATABASE_URL
# The provisioning command and the portal and mail logins check at startup that
# they are not superuser/createrole and not members of each other's groups; this
# script re-asserts the attributes of all five on every run. Do not "simplify"
# them into one role.
set -eu

: "${PGHOST:?}" "${PGDATABASE:?}" "${CONTROL_ADMIN_USER:?}" "${CONTROL_ADMIN_PASSWORD:?}"
: "${CONTROL_OWNER_PASSWORD:?}" "${CONTROL_RUNTIME_PASSWORD:?}" "${CONTROL_PORTAL_PASSWORD:?}"
: "${CONTROL_OPERATOR_PASSWORD:?}" "${CONTROL_MAIL_PASSWORD:?}"

# These five are embedded in connection URLs unescaped (docker-compose.yml),
# so they must be hex. Fail before touching the database; never print them.
for name in CONTROL_OWNER_PASSWORD CONTROL_RUNTIME_PASSWORD CONTROL_PORTAL_PASSWORD \
            CONTROL_OPERATOR_PASSWORD CONTROL_MAIL_PASSWORD; do
  eval "value=\${$name}"
  case "$value" in
    ''|*[!0-9a-f]*) echo "bootstrap: $name must be lowercase hex (openssl rand -hex 24)" >&2; exit 1 ;;
  esac
done
# bootstrap-local.sh --check: validate only, never contact the database.
if [ "${CONTROL_BOOTSTRAP_CHECK_ONLY:-}" = 1 ]; then
  echo "bootstrap: check passed (no database contacted)"
  exit 0
fi
PGPORT="${PGPORT:-5432}"
OPERATOR_DIR="${CONTROL_OPERATOR_DIR:-/repo/apps/control-api/operator}"

echo "bootstrap: creating roles"
# Passwords are passed as psql variables and quoted with format(%L); they never
# appear in the process list or in a shell-built SQL string.
# \getenv reads them from psql's own environment, never from argv, so they are
# not visible in /proc/<pid>/cmdline or `ps`.
PGUSER="$CONTROL_ADMIN_USER" PGPASSWORD="$CONTROL_ADMIN_PASSWORD" psql -X -q -v ON_ERROR_STOP=1 \
  -v dbname="$PGDATABASE" <<'SQL'
\getenv owner_pw CONTROL_OWNER_PASSWORD
\getenv api_pw CONTROL_RUNTIME_PASSWORD
\getenv portal_pw CONTROL_PORTAL_PASSWORD
\getenv operator_pw CONTROL_OPERATOR_PASSWORD
\getenv mail_pw CONTROL_MAIL_PASSWORD
SELECT format('CREATE ROLE %I NOLOGIN', g) FROM unnest(ARRAY['control_runtime','control_portal_runtime',
  'control_staff_operator','control_mail_worker']) g
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = g) \gexec

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r)
  FROM unnest(ARRAY['control_owner','control_api','control_portal','control_operator','control_mail']) r
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec

-- Re-assert the attributes every run so drift (a reused cluster, a manual
-- ALTER) cannot leave a login with extra power. PostgreSQL 16 refuses any
-- mention of SUPERUSER, REPLICATION or BYPASSRLS from a non-superuser admin
-- (Neon), even as a no-op, so those are named only when a role actually has
-- one; then a non-superuser admin fails loudly instead of leaving the drift.
SELECT format('ALTER ROLE %I LOGIN NOCREATEDB NOCREATEROLE%s%s%s', rolname,
    CASE WHEN rolsuper THEN ' NOSUPERUSER' ELSE '' END,
    CASE WHEN rolreplication THEN ' NOREPLICATION' ELSE '' END,
    CASE WHEN rolbypassrls THEN ' NOBYPASSRLS' ELSE '' END)
  FROM pg_roles
  WHERE rolname IN ('control_owner','control_api','control_portal','control_operator','control_mail') \gexec

SELECT format('ALTER ROLE %I PASSWORD %L', r, p)
  FROM (VALUES ('control_owner', :'owner_pw'), ('control_api', :'api_pw'), ('control_portal', :'portal_pw'),
               ('control_operator', :'operator_pw'), ('control_mail', :'mail_pw')) AS v(r, p) \gexec

-- Membership is exactly one group each; re-asserted so drift is repaired.
GRANT control_runtime TO control_api;
GRANT control_portal_runtime TO control_portal;
GRANT control_staff_operator TO control_operator;
GRANT control_mail_worker TO control_mail;

-- Managed Postgres (Neon): the admin is CREATEROLE but not a superuser, and
-- ALTER DATABASE ... OWNER needs membership of the new owner. Creating the
-- role gave the admin ADMIN OPTION on it, which is enough to grant itself
-- membership. Skipped for a real superuser. Never done for the five logins.
SELECT format('GRANT control_owner TO %I WITH SET TRUE', current_user)
  WHERE NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    AND NOT pg_has_role(current_user, 'control_owner', 'SET') \gexec

SELECT format('ALTER DATABASE %I OWNER TO control_owner', :'dbname') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'dbname') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO control_api, control_portal, control_operator, control_mail', :'dbname') \gexec

-- Managed Postgres (Neon): drop the temporary membership again so the admin
-- does not keep inheriting owner privileges. Grant, alter, revoke on every
-- run keeps this re-runnable. Only the grant this admin made to itself is
-- removed (the ADMIN OPTION it got by creating the role stays, so the next run
-- can grant again); skipped for a real superuser. The admin keeps CONNECT so
-- the next run can still reach the database.
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'dbname', current_user)
  WHERE NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) \gexec
SELECT format('REVOKE control_owner FROM %I', current_user)
  WHERE NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    AND EXISTS (SELECT 1 FROM pg_auth_members m
      JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member JOIN pg_roles b ON b.oid = m.grantor
      WHERE g.rolname = 'control_owner' AND u.rolname = current_user AND b.rolname = current_user) \gexec
SQL

# PGSSLMODE (e.g. require, for Neon) is honoured by psql and added to the URL
# prisma uses. CONTROL_PRISMA_URL_PARAMS appends further query parameters.
DB_URL() { # $1 role, $2 password. Passwords are hex, so no URL escaping is needed.
  printf 'postgresql://%s:%s@%s:%s/%s?schema=control%s%s' "$1" "$2" "$PGHOST" "$PGPORT" "$PGDATABASE" \
    "${PGSSLMODE:+&sslmode=$PGSSLMODE}" "${CONTROL_PRISMA_URL_PARAMS:+&$CONTROL_PRISMA_URL_PARAMS}"
}

echo "bootstrap: applying prisma migrations as control_owner"
CONTROL_DATABASE_URL="$(DB_URL control_owner "$CONTROL_OWNER_PASSWORD")" \
  node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma

echo "bootstrap: applying operator grants as control_owner"
for file in install.sql mail-worker-grants.sql portal-runtime-grants.sql; do
  PGUSER=control_owner PGPASSWORD="$CONTROL_OWNER_PASSWORD" \
    psql -X -q -v ON_ERROR_STOP=1 -f "$OPERATOR_DIR/$file"
  echo "  applied $file"
done
echo "bootstrap: done"
