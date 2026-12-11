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
$marker = Join-Path $stateDir 'compose-project'
$baseCompose = Join-Path $AppDir 'docker-compose.yml'
$legacyEnv = Join-Path $AppDir '.env'

function Get-OwnedContainers([string]$project) {
    $containers = @(docker ps -aq --filter "label=com.docker.compose.project=$project")
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect Docker Compose project ownership.' }
    foreach ($container in $containers) {
        $labels = docker inspect --format '{{json .Config.Labels}}' $container
        if ($LASTEXITCODE -ne 0) { throw 'Could not inspect Docker container ownership.' }
        $files = ($labels | ConvertFrom-Json).'com.docker.compose.project.config_files'
        if (-not $files -or (($files -split ',')[0] -ine $baseCompose)) {
            throw "Docker project $project includes containers from a different installation."
        }
    }
    return $containers
}

function Get-ComposeProject {
    if (Test-Path -LiteralPath $marker) {
        $saved = [IO.File]::ReadAllText($marker).Trim()
        if ($saved -notin @('nventrapos', 'nventra-pos-windows')) {
            throw 'The saved Docker project identifier is invalid.'
        }
        $null = Get-OwnedContainers $saved
        return $saved
    }
    if ($Action -ne 'install') { throw 'Run the installer before controlling services.' }

    $project = 'nventra-pos-windows'
    # Use the original nventrapos project only when the old installer dotenv
    # and matching live or stopped containers jointly identify that install.
    if ((Test-Path -LiteralPath $legacyEnv) -or (Test-Path -LiteralPath $envPath)) {
        if (@(Get-OwnedContainers 'nventrapos').Count -gt 0) {
            $project = 'nventrapos'
        } else {
            $oldVolumes = @(docker volume ls --quiet --filter 'name=^nventrapos_')
            if ($LASTEXITCODE -ne 0) { throw 'Could not inspect legacy Docker volumes.' }
            if ($oldVolumes.Count -gt 0) {
                throw 'Legacy Docker volumes could not be verified. Keep them intact and restore the previous installer containers before retrying.'
            }
        }
    }
    if ($project -eq 'nventra-pos-windows') {
        $volumes = @(docker volume ls --quiet --filter "name=^${project}_")
        if ($LASTEXITCODE -ne 0) { throw 'Could not inspect existing Docker volumes.' }
        if (@(Get-OwnedContainers $project).Count -gt 0 -or $volumes.Count -gt 0) {
            throw 'The Windows installer project is already in use without a saved ownership record.'
        }
    }
    return $project
}

function Assert-PackageContainerNames([string]$project) {
    $owned = @(Get-OwnedContainers $project)
    foreach ($service in @('postgres', 'db-setup', 'backend', 'web', 'updater')) {
        $namedContainers = @(docker ps -aq --filter "name=^/nventra-pos-windows-$service$")
        if ($LASTEXITCODE -ne 0) { throw 'Could not inspect Windows package container names.' }
        if ($namedContainers | Where-Object { $_ -notin $owned }) {
            throw "The Windows package container name for $service belongs to a different installation."
        }
    }
}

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
    if ($Action -eq 'down' -and (-not (Test-Path -LiteralPath $marker) -or -not (Test-DockerReady))) { exit 0 }
    if ($Action -eq 'install' -or $Action -eq 'start') { Assert-Prerequisites }
    $project = Get-ComposeProject
    Assert-PackageContainerNames $project
    $compose = @('--project-name', $project, '--project-directory', $AppDir, '--env-file', $envPath,
        '-f', $baseCompose, '-f', (Join-Path $AppDir 'compose.windows.yml'))
    switch ($Action) {
        'install' {
            Write-EnvFile
            Invoke-Compose @('config', '--quiet')
            Invoke-Compose @('pull', 'postgres', 'backend', 'web')
            Invoke-Compose @('build', 'updater')
            if (-not (Test-Path -LiteralPath $marker)) {
                [IO.File]::WriteAllText($marker, $project)
            }
            if ($project -eq 'nventrapos') {
                # Check again on a retry after a failed migration.
                foreach ($container in @(Get-OwnedContainers $project)) {
                    $name = docker inspect --format '{{.Name}}' $container
                    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect legacy container names.' }
                    if ($name -match '^/nventra-pos-(postgres|db-setup|backend|web|updater)$') {
                        Invoke-Compose @('down')
                        break
                    }
                }
            }
            Invoke-Compose @('up', '-d', '--no-build')
            Wait-Healthy
        }
        'start' {
            if (-not (Test-Path -LiteralPath $envPath)) { throw 'Run the installer before starting services.' }
            Invoke-Compose @('up', '-d', '--no-build')
            Wait-Healthy
        }
        'stop' { Invoke-Compose @('stop') }
        'down' { Invoke-Compose @('down') }
    }
} catch {
    Log $_.Exception.Message
    exit 1
}
