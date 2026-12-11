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
# Role model (apps/control-api/operator/*.md):
#   control_owner     migration owner; owns the database and schema; used here only
#   control_api       login in group control_runtime        -> CONTROL_DATABASE_URL
#   control_portal    login in group control_portal_runtime -> CONTROL_PORTAL_DATABASE_URL
#   control_operator  login in group control_staff_operator -> CONTROL_OPERATOR_DATABASE_URL
#   control_mail      login in group control_mail_worker    -> CONTROL_MAIL_DATABASE_URL
# The API checks at startup that these logins are not superuser/createrole and
# not members of each other's groups, so do not "simplify" them into one role.
set -eu

: "${PGHOST:?}" "${PGDATABASE:?}" "${CONTROL_ADMIN_USER:?}" "${CONTROL_ADMIN_PASSWORD:?}"
: "${CONTROL_OWNER_PASSWORD:?}" "${CONTROL_RUNTIME_PASSWORD:?}" "${CONTROL_PORTAL_PASSWORD:?}"
: "${CONTROL_OPERATOR_PASSWORD:?}" "${CONTROL_MAIL_PASSWORD:?}"
PGPORT="${PGPORT:-5432}"
OPERATOR_DIR="${CONTROL_OPERATOR_DIR:-/repo/apps/control-api/operator}"

echo "bootstrap: creating roles"
# Passwords are passed as psql variables and quoted with format(%L); they never
# appear in the process list or in a shell-built SQL string.
PGUSER="$CONTROL_ADMIN_USER" PGPASSWORD="$CONTROL_ADMIN_PASSWORD" psql -X -q -v ON_ERROR_STOP=1 \
  -v owner_pw="$CONTROL_OWNER_PASSWORD" -v api_pw="$CONTROL_RUNTIME_PASSWORD" \
  -v portal_pw="$CONTROL_PORTAL_PASSWORD" -v operator_pw="$CONTROL_OPERATOR_PASSWORD" \
  -v mail_pw="$CONTROL_MAIL_PASSWORD" -v dbname="$PGDATABASE" <<'SQL'
SELECT format('CREATE ROLE %I NOLOGIN', g) FROM unnest(ARRAY['control_runtime','control_portal_runtime',
  'control_staff_operator','control_mail_worker']) g
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = g) \gexec

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r)
  FROM unnest(ARRAY['control_owner','control_api','control_portal','control_operator','control_mail']) r
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec

SELECT format('ALTER ROLE %I PASSWORD %L', r, p)
  FROM (VALUES ('control_owner', :'owner_pw'), ('control_api', :'api_pw'), ('control_portal', :'portal_pw'),
               ('control_operator', :'operator_pw'), ('control_mail', :'mail_pw')) AS v(r, p) \gexec

-- Membership is exactly one group each; re-asserted so drift is repaired.
GRANT control_runtime TO control_api;
GRANT control_portal_runtime TO control_portal;
GRANT control_staff_operator TO control_operator;
GRANT control_mail_worker TO control_mail;

SELECT format('ALTER DATABASE %I OWNER TO control_owner', :'dbname') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'dbname') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO control_api, control_portal, control_operator, control_mail', :'dbname') \gexec
SQL

DB_URL() { # $1 role, $2 password. Passwords are hex, so no URL escaping is needed.
  printf 'postgresql://%s:%s@%s:%s/%s?schema=control' "$1" "$2" "$PGHOST" "$PGPORT" "$PGDATABASE"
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
