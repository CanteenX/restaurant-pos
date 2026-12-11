#!/usr/bin/env bash
# Static sanity checks for the Windows installer sources (runs on any OS).
set -u
cd "$(dirname "$0")"
fail=0
check() { if ! eval "$2"; then echo "FAIL: $1"; fail=1; else echo "ok:   $1"; fi; }
check "nventra.iss exists" '[ -f nventra.iss ]'
check "setup-nventra.ps1 exists" '[ -f setup-nventra.ps1 ]'
check "build-installer.ps1 exists" '[ -f build-installer.ps1 ]'
check "installer is per-machine and has an uninstaller entry" 'grep -q "^AppId=" nventra.iss && grep -q "UninstallDisplayName" nventra.iss'
check "installer creates shortcuts" 'grep -q "^\[Icons\]" nventra.iss'
check "installer runs the setup script" 'grep -q "setup-nventra.ps1" nventra.iss'
check "uninstall stops services" 'grep -q "UninstallRun" nventra.iss && grep -q "down" nventra.iss'
check "setup checks Docker and WSL2" 'grep -q "docker" setup-nventra.ps1 && grep -qi "wsl" setup-nventra.ps1'
check "setup generates secrets (none committed)" 'grep -q "New-Secret" setup-nventra.ps1'
check "no .env or secrets committed here" '! ls .env* >/dev/null 2>&1'
check "docs exist" '[ -f ../../docs/WINDOWS-INSTALL.md ]'
check "installer pins a release and pulls app images without a source build" 'grep -Fq "[string]\$Version" setup-nventra.ps1 && grep -Fq "APP_VERSION = " setup-nventra.ps1 && grep -q "pull.*postgres.*backend.*web" setup-nventra.ps1 && grep -Fq -- "--no-build" setup-nventra.ps1'
check "setup migrates and preserves the durable env" 'grep -Fq "ProgramData" setup-nventra.ps1 && grep -Fq "legacyEnv" setup-nventra.ps1 && grep -Fq -- "--env-file" setup-nventra.ps1'
check "setup generates a real updater token" 'grep -Fq "UPDATER_TOKEN=\$(New-Secret" setup-nventra.ps1'
check "installer waits for health and propagates setup failure" 'grep -Fq "/api/health" setup-nventra.ps1 && grep -Fq "ewWaitUntilTerminated" nventra.iss && grep -Fq "ResultCode <> 0" nventra.iss'
check "installer disables the in-app updater" 'grep -Fq "updater: !reset null" compose.windows.yml'
check "installer retains an installed release and checks volume provenance" 'grep -Fq "installed-version" setup-nventra.ps1 && grep -Fq "Assert-OwnedVolumes" setup-nventra.ps1'
check "installer checks exact default network ownership" 'grep -Fq "Assert-OwnedNetwork" setup-nventra.ps1'
check "installer checks legacy JWT persistence before recreating containers" 'grep -Fq "Assert-PersistedJwtState" setup-nventra.ps1'
if command -v python3 >/dev/null; then
  if python3 - <<'PYTEST'
from pathlib import Path
import re
import subprocess
import tempfile

source = Path("setup-nventra.ps1").read_text(encoding="utf-8")
match = re.search(r"^    \$stateProbe = '((?:[^']|'')*)'$", source, re.MULTILINE)
assert match, "Missing JWT state probe"
command = match.group(1).replace("''", "'")
command = command.replace("file=/state/jwt-secret", 'file="$1"', 1)

with tempfile.TemporaryDirectory() as scratch:
    key = Path(scratch) / "key"
    def check(expected):
        result = subprocess.run(
            ["sh", "-c", command, "fixture", str(key)],
            capture_output=True,
        )
        assert (result.returncode == 0) == expected, "Accepted wrong JWT state fixture"
        assert not result.stdout and not result.stderr, "Probe produced output"

    check(False)
    for malformed in (b"", b"q" * 64, b"f" * 63, b"f" * 65, b"F" * 64, b"f" * 64 + b"\n"):
        key.write_bytes(malformed)
        check(False)
    key.write_bytes(b"f" * 64)
    check(True)
    key.rename(key.with_suffix(".target"))
    key.symlink_to(key.with_suffix(".target"))
    check(False)
PYTEST
  then
    echo "ok:   JWT probe rejects malformed state without producing output"
  else
    echo "FAIL: JWT state validation"
    fail=1
  fi
fi
if command -v python3 >/dev/null && docker compose version >/dev/null 2>&1; then
  check_rendered_stack() {
    (
      set -o pipefail
      APP_VERSION=1.1.2 JWT_SECRET=configuration-check UPDATER_TOKEN=configuration-check NVENTRA_WINDOWS_INSTALLATION_ID=fixture-id \
        docker compose --project-name "$1" -f ../../docker-compose.yml -f compose.windows.yml config --format json |
        python3 -c '
import json, sys
config = json.load(sys.stdin)
services = config["services"]
assert set(services) == {"postgres", "db-setup", "backend", "web"}
for name, service in services.items():
    assert service["container_name"] == "nventra-pos-windows-" + name
assert services["backend"]["environment"]["UPDATER_URL"] == ""
assert services["backend"]["environment"]["UPDATER_TOKEN"] == ""
assert services["db-setup"]["image"] == services["backend"]["image"]
assert not services["backend"].get("device_cgroup_rules")
assert config["networks"]["default"]["name"] == sys.argv[1] + "_default"
assert config["networks"]["default"]["labels"]["io.nventra.windows.installation"] == "fixture-id"
assert {mount["target"] for mount in services["backend"]["volumes"]} == {"/data/uploads", "/run/nventra-db", "/data/state"}
for name in ("pg_data", "db_runtime_auth", "uploads_data", "state"):
    assert config["volumes"][name]["name"] == sys.argv[1] + "_" + name
    assert config["volumes"][name]["labels"]["io.nventra.windows.installation"] == "fixture-id"
' "$1"
    )
  }
  check "rendered Windows project isolates containers and disables the updater" 'check_rendered_stack nventra-pos-windows'
  check "legacy project keeps its original volume names" 'check_rendered_stack nventrapos'
fi
exit $fail
