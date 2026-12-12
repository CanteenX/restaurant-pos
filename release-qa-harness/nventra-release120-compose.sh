#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
export JWT_SECRET="$(openssl rand -hex 32)" UPDATER_TOKEN="$(openssl rand -hex 32)" POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export FRONTEND_ORIGIN=http://localhost:4320
project="nventra-v120-qa-$$"
old="$work/old.yml"
override="$work/isolated.yml"
git show v1.1.2:docker-compose.yml >"$old"
cat >"$override" <<'YAML'
services:
  postgres:
    container_name: !reset null
  db-setup:
    container_name: !reset null
  backend:
    container_name: !reset null
  web:
    container_name: !reset null
    ports: !override ["127.0.0.1:4320:3000"]
  updater:
    profiles: ["unused"]
YAML
# Strip the hardware mount from both disposable definitions. No printer is attached.
sed -i.bak '/\/dev\/bus\/usb:\/dev\/bus\/usb/d' "$old"
sed '/\/dev\/bus\/usb:\/dev\/bus\/usb/d' docker-compose.yml >"$work/new.yml"
compose() {
  APP_VERSION="$version" docker compose --project-directory "$PWD" -p "$project" -f "$definition" -f "$override" "$@"
}
cleanup() {
  compose down --remove-orphans >/dev/null 2>&1 || true
  for suffix in pg_data db_runtime_auth uploads_data; do
    volume="${project}_$suffix"
    if [ "$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$volume" 2>/dev/null)" = "$project" ]; then
      docker volume rm "$volume" >/dev/null
    fi
  done
  rm -f "$work"/{old.yml,old.yml.bak,new.yml,isolated.yml,isolated.yml.bak,backup.dump}
  rmdir "$work"
}
sql() { compose exec -T postgres psql -XAt -v ON_ERROR_STOP=1 -U nventra -d nventra_pos -c "$1"; }
healthy() {
  for ((n=0;n<60;n++)); do
    curl -fsS http://localhost:4320/api/health >/dev/null 2>&1 && return
    sleep 2
  done
  compose ps
  return 1
}
boot() { compose up -d --no-build --pull never postgres db-setup backend web; healthy; }
seed() { compose exec -T backend ./container-entrypoint.sh node dist/prisma/seed.js >/dev/null; }
fingerprint() {
  sql "SELECT 'orders|'||count(*)||'|'||md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) FROM orders t UNION ALL SELECT 'payments|'||count(*)||'|'||md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) FROM payments t;"
  compose exec -T backend sha256sum /data/uploads/release-qa-before.txt
}
definition="$work/new.yml"
version=qa-v120-89f54876
if [ "${1:-}" = fresh ]; then
  trap cleanup EXIT
  boot
  seed
  curl -fsS http://localhost:4320/login >/dev/null
  test "$(sql "SELECT count(*) FROM pg_stat_activity WHERE application_name='nventra-writer-lock'")" = 1
  echo 'Fresh staging Compose stack healthy, demo seed loaded, login rendered, writer count 1.'
  if [ -n "${RELEASE_QA_WIDTH:-}" ]; then
    sql 'INSERT INTO customers (id,"branchId",name,"loyaltyPoints") SELECT $q$release-qa-customer$q$,id,$q$Release QA Customer$q$,50 FROM branches LIMIT 1;' >/dev/null
    (cd e2e && BASE_URL=http://localhost:4320 node node_modules/@playwright/test/cli.js test --headed -c playwright.release120.config.ts release120-focused.spec.ts release120-split.spec.ts release120-qr.spec.ts release120-loyalty.spec.ts release120-hindi.spec.ts --grep 'dine-in order|split a bill|guest QR order|checkout redeems|localizes customer cards')
  fi
  exit
fi
definition="$old"
version=1.1.2
trap cleanup EXIT
boot
seed
compose exec -T postgres pg_dump -U nventra -d nventra_pos -Fc >"$work/backup.dump"
test -s "$work/backup.dump"
compose exec -T postgres pg_restore --list <"$work/backup.dump" >/dev/null
compose exec -T backend sh -c 'printf "pre-upgrade fixture\n" > /data/uploads/release-qa-before.txt'
before="$(fingerprint)"
printf '%s\n' "$before"
compose stop web backend
definition="$work/new.yml"
version=qa-v120-89f54876
boot
test "$before" = "$(fingerprint)"
writer="SELECT count(*) FROM pg_stat_activity WHERE application_name='nventra-writer-lock'"
test "$(sql "$writer")" = 1
set +e
second=$(compose run --rm --no-deps -e NVENTRA_WRITER_LOCK_TIMEOUT_MS=2000 backend 2>&1)
status=$?
set -e
test "$status" = 1
grep -q 'could not take the single-writer database lock' <<<"$second"
test "$(sql "$writer")" = 1
echo 'Upgrade from v1.1.2 preserved orders, payments and uploads. Second writer exited 1. Writer count remained 1.'
compose exec -T backend sh -c 'printf "post-upgrade fixture\n" > /data/uploads/release-qa-after.txt'
after="$(compose exec -T backend sha256sum /data/uploads/release-qa-after.txt)"
sql "CREATE TABLE release_qa_fixture (value text NOT NULL); INSERT INTO release_qa_fixture VALUES ('staging write');" >/dev/null
compose stop web backend
test "$(sql "$writer")" = 0
definition="$old"
version=1.1.2
boot
test "$before" = "$(fingerprint)"
test "$after" = "$(compose exec -T backend sha256sum /data/uploads/release-qa-after.txt)"
test "$(sql 'SELECT value FROM release_qa_fixture')" = 'staging write'
test "$(sql "$writer")" = 0
echo 'Rollback to v1.1.2 healthy. Orders, payments, both uploads and post-upgrade database fixture survived; v1.1.2 has no writer lock.'
