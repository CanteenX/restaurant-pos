# Windows PowerShell 5.1 setup. Keep machine configuration outside the install directory.
param(
    [Parameter(Mandatory)][string]$AppDir,
    [Parameter(Mandatory)][string]$Version,
    [ValidateSet('install', 'start', 'stop', 'down')][string]$Action = 'install'
)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$') {
    throw 'The installer requires a pinned release image version.'
}

# Shortcuts run from a normal desktop shell. Protect the machine-wide dotenv
# and Docker controls by using the same administrator context as Setup.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -AppDir "{1}" -Version "{2}" -Action {3}' -f $PSCommandPath, $AppDir, $Version, $Action
    $child = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $arguments -Wait -PassThru
    exit $child.ExitCode
}

$stateDir = Join-Path $env:ProgramData 'NventraPOS'
$envPath = Join-Path $stateDir '.env'
$log = Join-Path $stateDir 'setup.log'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
& icacls.exe $stateDir '/inheritance:r' '/grant:r' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' *> $null
if ($LASTEXITCODE -ne 0) { throw 'Could not restrict access to the Nventra POS configuration directory.' }
function Log($message) {
    $line = "$(Get-Date -Format s) $message"
    Add-Content -LiteralPath $log -Value $line
    Write-Host $line
}

function New-Secret([int]$bytes) {
    $buffer = New-Object byte[] $bytes
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($buffer) } finally { $random.Dispose() }
    ([BitConverter]::ToString($buffer) -replace '-', '').ToLowerInvariant()
}

function Test-DockerReady {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { return $false }
    docker info *> $null
    return ($LASTEXITCODE -eq 0)
}

function Assert-Prerequisites {
    $wslOk = $false
    try { wsl.exe --status *> $null; $wslOk = ($LASTEXITCODE -eq 0) } catch { }
    if (-not $wslOk) {
        throw 'WSL2 is required. Run wsl --install in an administrator PowerShell, restart, then rerun Setup.'
    }
    if (-not (Test-DockerReady)) {
        throw 'Start Docker Desktop with Linux containers and the WSL2 backend before running Setup.'
    }
    $engineOS = docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0 -or $engineOS -ne 'linux') {
        throw 'Switch Docker Desktop to Linux containers before running Setup.'
    }
    docker compose version *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose v2.24.4 or newer is required.' }
}

function Write-EnvFile {
    if (Test-Path -LiteralPath $envPath) {
        $text = [IO.File]::ReadAllText($envPath)
    } else {
        $legacyEnv = Join-Path $AppDir '.env'
        if (Test-Path -LiteralPath $legacyEnv) {
            $text = [IO.File]::ReadAllText($legacyEnv)
        } else {
            $text = [IO.File]::ReadAllText((Join-Path $AppDir '.env.example'))
            $text = $text -replace '(?m)^POSTGRES_PASSWORD=.*$', "POSTGRES_PASSWORD=$(New-Secret 16)"
            $text = $text -replace '(?m)^JWT_SECRET=.*$', "JWT_SECRET=$(New-Secret 32)"
        }
    }
    $tokenLine = [regex]::Matches($text, '(?m)^UPDATER_TOKEN[ \t]*=[ \t]*([^\r\n]*)')
    if (-not $tokenLine.Count -or $tokenLine[$tokenLine.Count - 1].Groups[1].Value.Trim().Trim([char[]]@(34, 39)) -match '^(?:\s*#.*)?$') {
        $text = $text -replace '(?m)^UPDATER_TOKEN[ \t]*=[^\r\n]*\r?\n?', ''
        $text = $text.TrimEnd() + "`r`nUPDATER_TOKEN=$(New-Secret 32)`r`n"
    }
    if ((Test-Path -LiteralPath $envPath) -and ([IO.File]::ReadAllText($envPath) -ceq $text)) { return }
    $tempPath = Join-Path $stateDir ([guid]::NewGuid().ToString() + '.tmp')
    try {
        [IO.File]::WriteAllText($tempPath, $text, (New-Object Text.UTF8Encoding($false)))
        if (Test-Path -LiteralPath $envPath) { [IO.File]::Replace($tempPath, $envPath, $null) }
        else { [IO.File]::Move($tempPath, $envPath) }
    } finally {
        if (Test-Path -LiteralPath $tempPath) { Remove-Item -LiteralPath $tempPath }
    }
    Log 'Saved machine configuration.'
}

$env:APP_VERSION = $Version
$compose = @('--project-name', 'nventrapos', '--project-directory', $AppDir, '--env-file', $envPath,
    '-f', (Join-Path $AppDir 'docker-compose.yml'), '-f', (Join-Path $AppDir 'compose.windows.yml'))

function Invoke-Compose([string[]]$command) {
    docker compose @compose @command
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose failed running $($command[0]). See Docker Desktop diagnostics." }
}

function Wait-Healthy {
    $binding = (Invoke-Compose @('port', 'web', '3000') | Select-Object -First 1).Trim()
    if ($binding -notmatch ':(\d+)$') { throw 'Could not identify the Nventra web port.' }
    $url = 'http://127.0.0.1:' + $Matches[1]
    $deadline = (Get-Date).AddMinutes(3)
    do {
        try {
            $response = Invoke-WebRequest -Uri "$url/api/health" -UseBasicParsing -TimeoutSec 5
            if ($response.StatusCode -eq 200) { Log "Nventra POS is healthy at $url"; return }
        } catch { }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    throw 'Nventra POS did not become healthy within three minutes. Inspect Docker Desktop logs.'
}

try {
    switch ($Action) {
        'install' {
            Assert-Prerequisites
            Write-EnvFile
            Invoke-Compose @('config', '--quiet')
            Invoke-Compose @('pull', 'postgres', 'backend', 'web')
            Invoke-Compose @('build', 'updater')
            Invoke-Compose @('up', '-d', '--no-build')
            Wait-Healthy
        }
        'start' {
            Assert-Prerequisites
            if (-not (Test-Path -LiteralPath $envPath)) { throw 'Run the installer before starting services.' }
            Invoke-Compose @('up', '-d', '--no-build')
            Wait-Healthy
        }
        'stop' { if (Test-Path -LiteralPath $envPath) { Invoke-Compose @('stop') } }
        'down' {
            if ((Test-Path -LiteralPath $envPath) -and (Test-DockerReady)) { Invoke-Compose @('down') }
        }
    }
} catch {
    Log $_.Exception.Message
    exit 1
}
