#!/usr/bin/env bash
# Export / check the Control audit-chain checkpoint (tip sequence + event hash).
#
#   ./audit-checkpoint.sh export [DIR]    write DIR/audit-checkpoint-<utc>.json
#   ./audit-checkpoint.sh verify FILE     check a saved checkpoint against the live DB
#
# The JSON is exactly {"sequence":"<n>","hash":"<64 hex>"}: the shape accepted by
# verifyAuditCheckpoint in apps/control-api/src/audit/audit.ts. Store exports
# OFF this host (a USB drive, another machine); a checkpoint kept next to the
# database it vouches for proves nothing after a compromise. Each event hash
# folds in the previous one, so a matching hash at sequence N vouches for the
# whole prefix 1..N.
#
# Run from deploy/control (needs the same .env as the stack). Read-only.
set -euo pipefail
cd "$(dirname "$0")"
ENV_FILE="${CONTROL_ENV_FILE:-.env}"
compose() { docker compose --env-file "$ENV_FILE" -f docker-compose.yml "$@"; }
sql() { # read-only query as the schema owner inside the postgres container
  local pw; pw="$(grep -E '^CONTROL_OWNER_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)"
  compose exec -T -e PGPASSWORD="$pw" postgres psql -X -q -A -t -U control_owner -d control -v ON_ERROR_STOP=1 -c "$1"
}
GENESIS=$(printf '0%.0s' $(seq 64))

case "${1:-}" in
  export)
    dir="${2:-.}"; mkdir -p "$dir"
    row="$(sql "SELECT sequence::text || '|' || event_hash FROM control.audit_event ORDER BY sequence DESC LIMIT 1")"
    seq="${row%%|*}"; hash="${row##*|}"
    [ -n "$row" ] || { seq=0; hash="$GENESIS"; }
    out="$dir/audit-checkpoint-$(date -u +%Y%m%dT%H%M%SZ).json"
    umask 077; printf '{"sequence":"%s","hash":"%s"}\n' "$seq" "$hash" > "$out"
    echo "$out"
    ;;
  verify)
    file="${2:?usage: audit-checkpoint.sh verify FILE}"
    seq="$(sed -n 's/.*"sequence":"\([0-9]*\)".*/\1/p' "$file")"
    hash="$(sed -n 's/.*"hash":"\([a-f0-9]\{64\}\)".*/\1/p' "$file")"
    [ -n "$seq" ] && [ -n "$hash" ] || { echo "bad checkpoint file" >&2; exit 2; }
    if [ "$seq" = 0 ]; then live="$GENESIS"
    else live="$(sql "SELECT event_hash FROM control.audit_event WHERE sequence = $seq")"; fi
    if [ "$live" = "$hash" ]; then echo "OK: audit chain matches checkpoint at sequence $seq"
    else echo "MISMATCH at sequence $seq (database has '${live:-no such event}')" >&2; exit 1; fi
    ;;
  *) echo "usage: $0 export [DIR] | verify FILE" >&2; exit 2 ;;
esac
