#!/usr/bin/env bash
# Installs the .deb on this machine (needs root, systemd and Docker), waits for the app to answer over HTTP,
# then reinstalls, removes and purges it. Usage: sudo DEB=/path/to/pkg.deb packaging/deb/test.sh
# RPM usage: sudo RPM_FILE=/path/to/pkg.rpm packaging/deb/test.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/product.conf"
step() { printf '\n== %s\n' "$*"; }

# Static checks: need no root, systemd or Docker. Run with: STATIC=1 packaging/deb/test.sh
if [ "${STATIC:-}" = 1 ]; then
  fail() { echo "FAIL: $*" >&2; exit 1; }
  step "product names"
  [ "$PKG" = nventra-pos ] || fail "PKG is '$PKG', expected nventra-pos"
  [ "$PROJECT" = nventra-pos-package ] || fail "Wrong package Compose project: $PROJECT"
  ! grep -rIli 'nodedr\|orderrestro' "$here" --exclude=test.sh | grep -q . || fail "old names remain: $(grep -rIli 'nodedr\|orderrestro' "$here" --exclude=test.sh | tr '\n' ' ')"
  for f in "$PKG.service" "$PKG.env" build-rpm.sh nventra-pos.spec.in; do [ -f "$here/$f" ] || fail "missing $f"; done
  step "scripts parse"
  for f in build.sh build-rpm.sh install-linux.sh postinst prerm postrm preflight.sh stack-owner.sh; do [ -f "$here/$f" ] || fail "missing $f"; bash -n "$here/$f" || fail "syntax $f"; done
  step "service unit"
  grep -q 'stack-owner.sh up' "$here/$PKG.service" || fail "unit bypasses package provenance check"
  grep -q "^project=$PROJECT$" "$here/stack-owner.sh" || fail "unit does not use package project $PROJECT"
  step "packaged stack uses scoped database setup and a generated session secret"
  grep -q 'condition: service_completed_successfully' "$here/docker-compose.yml" || fail "backend is not gated on database setup"
  ! grep -q '^      DATABASE_URL:' "$here/docker-compose.yml" || fail "backend directly connects as database owner"
  grep -q '^JWT_SECRET=@SECRET@$' "$here/$PKG.env" || fail "JWT secret is not generated"
  grep -q 'JWT_SECRET:' "$here/docker-compose.yml" || fail "JWT secret is not passed to the backend"
  step "installer supports rpm and uninstall"
  grep -q 'dnf' "$here/install-linux.sh" || fail "installer has no dnf/rpm path"
  grep -q -- '--uninstall' "$here/install-linux.sh" || fail "installer has no --uninstall"
  step "deb builds with the new name"
  out=$(mktemp -d); OUT_DIR="$out" RPM=0 bash "$here/build.sh" 0.0.1 amd64 >/dev/null
  [ -f "$out/${PKG}_0.0.1_amd64.deb" ] || fail "deb not built"
  dpkg-deb -I "$out/${PKG}_0.0.1_amd64.deb" | grep -q "Package: $PKG" || fail "deb package name wrong"
  dpkg-deb -c "$out/${PKG}_0.0.1_amd64.deb" | grep -q "lib/systemd/system/$PKG.service" || fail "deb lacks service"
  rm -rf "$out"; echo OK; exit 0
fi

package="${DEB:-${RPM_FILE:-}}"
: "${package:?set DEB or RPM_FILE to the package path}"
if [ -e "/etc/$PKG" ] || [ -e "/usr/lib/$PKG/docker-compose.yml" ]; then
  echo "Run this destructive package drill only on a fresh test host." >&2
  exit 1
fi

step "install with the one-command installer"; PKG_FILE="$package" bash "$here/install-linux.sh"
systemctl is-enabled "$PKG.service"
[ "$(stat -c %a "/etc/$PKG/$PKG.env")" = 600 ] || { echo "env file is not mode 600" >&2; exit 1; }
! grep -q '@SECRET@' "/etc/$PKG/$PKG.env" || { echo "unreplaced secret placeholder" >&2; exit 1; }
step "wait for the proxied backend health endpoint"
ok=0; code=000
for _ in $(seq 1 120); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)
  case "$code" in 200) ok=1; break;; esac; sleep 5
done
if [ "$ok" != 1 ]; then
  systemctl status "$PKG.service" --no-pager || true; docker ps -a || true
  docker compose --project-name "$PROJECT" --env-file "/etc/$PKG/$PKG.env" -f "/usr/lib/$PKG/docker-compose.yml" logs --tail 60 || true
  echo "app did not answer (last code $code)" >&2; exit 1
fi
echo "answered HTTP $code"
endpoint="http://127.0.0.1:$PORT/api/v1/auth"
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
chmod 700 "$fixture"
password=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
email="package-drill@example.test"
register() {
  printf '{"email":"%s","password":"%sAa1!","ownerName":"Package Drill","restaurantName":"Package Drill","branchName":"Main"}' "$email" "$password"
}
login() {
  printf '{"email":"%s","password":"%sAa1!"}' "$email" "$password" |
    curl -fsS -o /dev/null -c "$fixture/cookies" -H 'Content-Type: application/json' --data-binary @- "$endpoint/login"
  curl -fsS -o /dev/null -b "$fixture/cookies" "$endpoint/me"
}
step "register and authenticate a disposable owner"
register | curl -fsS -o /dev/null -H 'Content-Type: application/json' --data-binary @- "$endpoint/register"
login
step "reinstall keeps settings"
sum=$(sha256sum "/etc/$PKG/$PKG.env")
if [ -n "${DEB:-}" ]; then apt-get install -y --reinstall "$package";
elif command -v dnf >/dev/null; then dnf reinstall -y "$package";
else yum reinstall -y "$package"; fi
[ "$sum" = "$(sha256sum "/etc/$PKG/$PKG.env")" ] || { echo "settings changed on reinstall" >&2; exit 1; }
foreign=nventra-pos_package-drill-legacy_$$
docker volume create --label com.docker.compose.project=nventra-pos \
  --label com.docker.compose.volume=pg_data "$foreign" >/dev/null
step "remove"; bash "$here/install-linux.sh" --uninstall
! systemctl is-active --quiet "$PKG.service" || { echo "service still active after remove" >&2; exit 1; }
[ -z "$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT")" ] || { echo "containers still running after remove" >&2; exit 1; }
[ -f "/etc/$PKG/$PKG.env" ] || { echo "settings were removed by apt remove" >&2; exit 1; }
if [ -n "${DEB:-}" ]; then
  step "apt purge keeps settings and data"
  apt-get purge -y "$PKG"
  [ -f "/etc/$PKG/$PKG.env" ] && [ "$sum" = "$(sha256sum "/etc/$PKG/$PKG.env")" ] ||
    { echo "settings changed or vanished on purge" >&2; exit 1; }
fi
step "reinstall reuses settings and data"
PKG_FILE="$package" bash "$here/install-linux.sh"
[ "$sum" = "$(sha256sum "/etc/$PKG/$PKG.env")" ] || { echo "settings regenerated after removal" >&2; exit 1; }
ok=0; for _ in $(seq 1 120); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)
  case "$code" in 200) ok=1; break;; esac; sleep 5
done
[ "$ok" = 1 ] || { docker compose --project-name "$PROJECT" --env-file "/etc/$PKG/$PKG.env" -f "/usr/lib/$PKG/docker-compose.yml" logs --tail 60 || true; echo "app did not answer after reinstall (last code $code)" >&2; exit 1; }
login
echo "authenticated after removal and reinstall"
step "foreign labels in the package project prevent destructive purge"
ambiguous="${PROJECT}_ambiguous_drill_$$"
docker volume create --label "com.docker.compose.project=$PROJECT" "$ambiguous" >/dev/null
if bash "$here/install-linux.sh" --uninstall --purge-data; then
  echo "purge accepted an ambiguous volume" >&2
  exit 1
fi
systemctl is-active --quiet "$PKG.service"
login
docker volume inspect "$ambiguous" >/dev/null
docker volume rm "$ambiguous" >/dev/null
step "explicit purge removes only the package configuration and volumes"
bash "$here/install-linux.sh" --uninstall --purge-data
[ ! -e "/etc/$PKG" ]
[ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT")" ]
docker volume inspect "$foreign" >/dev/null
docker volume rm "$foreign" >/dev/null
echo OK
