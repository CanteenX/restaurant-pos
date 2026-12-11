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
check "no workflow files touched" '[ -z "$(git status --porcelain ../../.github 2>/dev/null)" ]'
check "docs exist" '[ -f ../../docs/WINDOWS-INSTALL.md ]'
check "installer bundles the updater build context" 'grep -Fq "updater\Dockerfile" nventra.iss && grep -Fq "updater\server.js" nventra.iss'
check "installer pins a release and pulls app images without a source build" 'grep -Fq "[string]\$Version" setup-nventra.ps1 && grep -Fq "APP_VERSION = " setup-nventra.ps1 && grep -q "pull.*postgres.*backend.*web" setup-nventra.ps1 && grep -Fq -- "--no-build" setup-nventra.ps1'
check "setup migrates and preserves the durable env" 'grep -Fq "ProgramData" setup-nventra.ps1 && grep -Fq "legacyEnv" setup-nventra.ps1 && grep -Fq -- "--env-file" setup-nventra.ps1'
check "setup generates a real updater token" 'grep -Fq "UPDATER_TOKEN=\$(New-Secret" setup-nventra.ps1'
check "installer waits for health and propagates setup failure" 'grep -Fq "/api/health" setup-nventra.ps1 && grep -Fq "ewWaitUntilTerminated" nventra.iss && grep -Fq "ResultCode <> 0" nventra.iss'
exit $fail
