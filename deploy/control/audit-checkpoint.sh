#!/usr/bin/env bash
# Export / verify the Control audit-chain checkpoint (tip sequence + event hash).
#
#   ./audit-checkpoint.sh export [DIR]    write DIR/audit-checkpoint-<utc>.json
#   ./audit-checkpoint.sh verify FILE     recompute the chain and check it against FILE
#
# The JSON is exactly {"sequence":"<n>","hash":"<64 hex>"}: the shape accepted by
# verifyAuditCheckpoint in apps/control-api/src/audit/audit.ts. Store exports
# OFF this host (a USB drive, another machine); a checkpoint kept next to the
# database it vouches for proves nothing after a compromise.
#
# `verify` runs the API image's dist/audit/verify-checkpoint.js (compose service
# control-audit, profile ops) as the read-only control_api login. It RECOMPUTES
# every event hash and previous-hash link from sequence 1 to the checkpoint, so
# a rewritten event, a truncated chain or a wrong database all fail. No
# password reaches a command line and the schema owner is not used.
#
# Run from deploy/control (needs the same .env as the stack). Read-only.
set -euo pipefail
cd "$(dirname "$0")"
ENV_FILE="${CONTROL_ENV_FILE:-.env}"
audit() { docker compose --env-file "$ENV_FILE" -f docker-compose.yml --profile ops run --rm -T control-audit "$@"; }

case "${1:-}" in
  export)
    dir="${2:-.}"; mkdir -p "$dir"
    json="$(audit export </dev/null)"
    case "$json" in
      \{\"sequence\":\"*\",\"hash\":\"*\"\}) ;;
      *) echo "unexpected export output" >&2; exit 1 ;;
    esac
    out="$dir/audit-checkpoint-$(date -u +%Y%m%dT%H%M%SZ).json"
    umask 077; printf '%s\n' "$json" > "$out"
    echo "$out"
    ;;
  verify)
    file="${2:?usage: audit-checkpoint.sh verify FILE}"
    [ -f "$file" ] || { echo "no such checkpoint file" >&2; exit 2; }
    audit verify < "$file"
    ;;
  *) echo "usage: $0 export [DIR] | verify FILE" >&2; exit 2 ;;
esac
