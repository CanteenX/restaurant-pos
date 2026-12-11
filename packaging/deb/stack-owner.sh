#!/bin/sh
# Own only projects and Docker resources created by the Linux package.
set -eu
project=nventra-pos-package
envfile=/etc/nventra-pos/nventra-pos.env
compose=/usr/lib/nventra-pos/docker-compose.yml
fail() { echo "nventra-pos: $*" >&2; exit 1; }

[ -f "$envfile" ] && grep -Fxq 'NVENTRA_PACKAGE_STACK=1' "$envfile" ||
  fail "The package stack marker is missing. See INSTALL-LINUX.md before migrating a legacy installation."
[ -r "$compose" ] || fail "The package Compose definition is missing."
containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
networks=$(docker network ls -q --filter "label=com.docker.compose.project=$project")

for id in $containers; do
  [ "$(docker inspect --format '{{ index .Config.Labels "io.nventra.installation" }}' "$id")" = linux-package ] &&
  [ "$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project.config_files" }}' "$id")" = "$compose" ] ||
    fail "Container $id has ambiguous package ownership; refusing to change the stack."
done
for id in $volumes; do
  [ "$(docker volume inspect --format '{{ index .Labels "io.nventra.installation" }}' "$id")" = linux-package ] ||
    fail "Volume $id has ambiguous package ownership; refusing to change the stack."
done
for id in $networks; do
  [ "$(docker network inspect --format '{{ index .Labels "io.nventra.installation" }}' "$id")" = linux-package ] ||
    fail "Network $id has ambiguous package ownership; refusing to change the stack."
done
# Compose also addresses its generated volume and network names directly.
# Reject matching names with missing project labels before Compose sees them.
existing=$(docker volume ls -q)
for name in pg_data db_runtime_auth uploads_data state; do
  id="${project}_$name"
  if printf '%s\n' "$existing" | grep -Fxq "$id"; then
    printf '%s\n' "$volumes" | grep -Fxq "$id" ||
      fail "Volume $id exists outside the package project; refusing to change the stack."
  fi
done
if docker network inspect "${project}_default" >/dev/null 2>&1; then
  [ "$(docker network inspect --format '{{ index .Labels "com.docker.compose.project" }}' "${project}_default")" = "$project" ] ||
    fail "The default network exists outside the package project."
fi

case "${1:-}" in
  up) set -- up -d --wait --wait-timeout 600 ;;
  down) set -- down ;;
  purge) set -- down --volumes ;;
  check) exit 0 ;;
  *) fail "Unknown stack operation." ;;
esac
exec docker compose --project-name "$project" --env-file "$envfile" -f "$compose" "$@"
