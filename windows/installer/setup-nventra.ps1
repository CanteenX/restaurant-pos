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

$marker = Join-Path $stateDir 'compose-project'
$baseCompose = Join-Path $AppDir 'docker-compose.yml'
$legacyEnv = Join-Path $AppDir '.env'

function Get-OwnedContainers([string]$project) {
    $containers = @(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$project")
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
        $namedContainers = @(docker ps -aq --no-trunc --filter "name=^/nventra-pos-windows-$service$")
        if ($LASTEXITCODE -ne 0) { throw 'Could not inspect Windows package container names.' }
        if ($namedContainers | Where-Object { $_ -notin $owned }) {
            throw "The Windows package container name for $service belongs to a different installation."
        }
    }
}

$ownerPath = Join-Path $stateDir 'installation-id'
$volumeHistory = Join-Path $stateDir 'legacy-volumes.json'
$networkHistory = Join-Path $stateDir 'legacy-network-id'
$versionFile = Join-Path $stateDir 'installed-version'

function Get-DockerMetadata([string]$command, [string]$id, [string]$format) {
    $result = docker $command inspect --format $format $id
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect Docker $command metadata." }
    return $result | ConvertFrom-Json
}

function Assert-OwnedVolumes([string]$project, [string]$ownerId, [string[]]$containers) {
    $expected = @{
        pg_data = @{ Service = 'postgres'; Path = '/var/lib/postgresql/data' }
        db_runtime_auth = @{ Service = 'db-setup'; Path = '/run/nventra-db' }
        uploads_data = @{ Service = 'backend'; Path = '/data/uploads' }
        state = @{ Service = 'backend'; Path = '/data/state' }
    }
    $existing = @(docker volume ls --quiet)
    if ($LASTEXITCODE -ne 0) { throw 'Could not list Docker volumes.' }
    $recorded = @{}
    if (Test-Path -LiteralPath $volumeHistory) {
        $history = [IO.File]::ReadAllText($volumeHistory) | ConvertFrom-Json
        foreach ($property in $history.PSObject.Properties) {
            $recorded[$property.Name] = [string]$property.Value
        }
    }
    $changed = $false
    foreach ($logicalName in $expected.Keys) {
        $volume = "${project}_$logicalName"
        if ($volume -notin $existing) { continue }
        $info = Get-DockerMetadata 'volume' $volume '{{json .}}'
        if ($info.Labels.'com.docker.compose.project' -cne $project -or
            $info.Labels.'com.docker.compose.volume' -cne $logicalName) {
            throw "Volume $volume is not part of the package Compose project."
        }
        if ($info.Labels.'io.nventra.windows.installation' -ceq $ownerId) { continue }
        if ($info.Labels.'io.nventra.windows.installation') {
            throw "Volume $volume belongs to a different Windows package installation."
        }
        # Docker labels on existing volumes cannot be amended in place.
        # Record identity only for volumes mounted by a verified old package
        # container. Later runs must match that exact recorded volume.
        if (-not $info.CreatedAt -or -not $info.Mountpoint -or $info.Driver -cne 'local') {
            throw "Volume $volume has no stable identity."
        }
        $identity = "$($info.CreatedAt)|$($info.Driver)|$($info.Mountpoint)"
        if ($recorded.ContainsKey($volume)) {
            if ($recorded[$volume] -cne $identity) { throw "Volume $volume no longer matches the recorded legacy volume." }
            continue
        }
        $mounted = $false
        if ($Action -eq 'install') {
            foreach ($container in $containers) {
                $labels = Get-DockerMetadata 'container' $container '{{json .Config.Labels}}'
                if ($labels.'com.docker.compose.service' -cne $expected[$logicalName].Service) { continue }
                $mounts = @(Get-DockerMetadata 'container' $container '{{json .Mounts}}')
                $mounted = [bool]($mounts | Where-Object {
                    $_.Type -ceq 'volume' -and $_.Name -ceq $volume -and $_.Destination -ceq $expected[$logicalName].Path
                })
                if ($mounted) { break }
            }
        }
        if (-not $mounted) { throw "Volume $volume has no verified Windows package ownership." }
        $recorded[$volume] = $identity
        $changed = $true
    }
    if ($changed) {
        [IO.File]::WriteAllText($volumeHistory, ($recorded | ConvertTo-Json -Compress))
    }
}

function Get-JwtConfigMode([string]$contents) {
    $entries = [regex]::Matches($contents, '(?m)^[ \t]*(?:export[ \t]+)?JWT_SECRET[ \t]*(?:=[ \t]*([^\r\n]*))?\r?$')
    if (-not $entries.Count) { return 'fallback' }
    $literal = $entries[$entries.Count - 1].Groups[1].Value.Trim()
    if ($literal.StartsWith("'")) {
        if ($literal -notmatch "^'([^']*)'(?:[ \t]+#.*)?$") { return 'unverified' }
        $literal = $Matches[1]
    } elseif ($literal.StartsWith('"')) {
        if ($literal -notmatch '^"([^"\\$]*)"(?:[ \t]+#.*)?$') { return 'unverified' }
        $literal = $Matches[1]
    } else {
        $literal = ($literal -split '[ \t]+#', 2)[0].Trim()
        if ($literal.StartsWith('#')) { return 'fallback' }
        if ($literal -match '[$"''\\]') { return 'unverified' }
    }
    # Match the backend's minimum length and known public placeholders.
    if ($literal.Trim().Length -lt 32 -or $literal.Trim() -in @(
        'please-change-this-to-a-long-random-string', 'change-me-to-a-long-random-string'
    )) { return 'fallback' }
    return 'configured'
}

function Assert-PersistedJwtState([string]$project, [string[]]$containers) {
    $stateVolume = "${project}_state"
    foreach ($container in $containers) {
        $labels = Get-DockerMetadata 'container' $container '{{json .Config.Labels}}'
        if ($labels.'com.docker.compose.service' -cne 'backend') { continue }
        $mounts = @(Get-DockerMetadata 'container' $container '{{json .Mounts}}')
        if (-not ($mounts | Where-Object {
            $_.Type -ceq 'volume' -and $_.Name -ceq $stateVolume -and $_.Destination -ceq '/data/state'
        })) {
            throw 'The old backend may keep its JWT key in its writable layer or another mount. Setup left it intact. Back up the original installation and have its administrator recover the key into the protected dotenv before retrying.'
        }
    }

    $existing = @(docker volume ls --quiet)
    if ($LASTEXITCODE -ne 0 -or $stateVolume -cnotin $existing) {
        throw 'The old JWT state volume is unavailable. Setup left the original containers intact. Recover the existing JWT configuration before retrying.'
    }
    # Ownership has already been verified. Only the exact persisted format
    # generated by the backend can prove that it will reuse the old key.
    # Keep the probe offline and read-only. No key bytes leave the container.
    $stateProbe = 'file=/state/jwt-secret; test -f "$file" && test ! -L "$file" && test "$(wc -c < "$file")" -eq 64 && LC_ALL=C grep -Eq ''^[0-9a-f]{64}$'' "$file"'
    docker run --rm --network none --pull never --read-only --mount "type=volume,source=$stateVolume,target=/state,readonly,volume-nocopy" --entrypoint sh postgres:16-alpine -c $stateProbe *> $null
    if ($LASTEXITCODE -ne 0) {
        throw 'Persisted JWT state could not be verified safely. Setup left the original containers intact. Verify the state volume and local postgres:16-alpine image before retrying, or have its administrator recover the original JWT configuration.'
    }
}

function Set-ComposeJwtMode([string]$project, [string[]]$containers) {
    # Compose interpolates JWT_SECRET even for stop/down. A public placeholder
    # on these read/stop-only paths never changes an existing container.
    if ($Action -in @('stop', 'down')) {
        $env:JWT_SECRET = 'change-me-to-a-long-random-string'
        return
    }
    if (Test-Path Env:JWT_SECRET) {
        throw 'Remove the process JWT_SECRET override and rerun Setup with the intended protected dotenv.'
    }
    $settings = if (Test-Path -LiteralPath $envPath) { $envPath }
                elseif (Test-Path -LiteralPath $legacyEnv) { $legacyEnv }
    if (-not $settings) {
        $volumes = @(docker volume ls --quiet)
        if ($LASTEXITCODE -ne 0) { throw 'Could not list Docker volumes.' }
        if ($Action -ne 'install' -or $containers.Count -gt 0 -or
            "${project}_pg_data" -cin $volumes -or "${project}_state" -cin $volumes) {
            throw 'The protected dotenv is missing for an existing package. Restore its original settings before rerunning Setup.'
        }
        return # Fresh Setup generates the credential in its dotenv.
    }
    $mode = Get-JwtConfigMode ([IO.File]::ReadAllText($settings))
    if ($mode -eq 'unverified') {
        throw 'The saved JWT configuration is ambiguous. Have its administrator verify it before rerunning Setup.'
    }
    if ($mode -eq 'fallback') {
        Assert-PersistedJwtState $project $containers
        # The base Compose file requires a nonempty placeholder. The backend
        # recognizes it as public and reuses its already persisted key.
        $env:JWT_SECRET = 'change-me-to-a-long-random-string'
    }
}

function Assert-OwnedNetwork([string]$project, [string]$ownerId, [string[]]$containers) {
    $name = "${project}_default"
    $existing = @(docker network ls --format '{{.Name}}')
    if ($LASTEXITCODE -ne 0) { throw 'Could not list Docker networks.' }
    if ($name -cnotin $existing) { return }
    $network = Get-DockerMetadata 'network' $name '{{json .}}'
    if (-not $network.Id -or $network.Name -cne $name -or
        $network.Labels.'com.docker.compose.project' -cne $project -or
        $network.Labels.'com.docker.compose.network' -cne 'default') {
        throw "Network $name is not the default network of the package Compose project."
    }
    $endpoints = @()
    if ($network.Containers) {
        $endpoints = @($network.Containers.PSObject.Properties | ForEach-Object { $_.Name })
    }
    if ($endpoints | Where-Object { $_ -cnotin $containers }) {
        throw "Network $name contains a foreign endpoint."
    }

    $label = $network.Labels.'io.nventra.windows.installation'
    if ($label -ceq $ownerId) { return }
    if ($label) { throw "Network $name belongs to a different Windows package installation." }
    if (Test-Path -LiteralPath $networkHistory) {
        if ([IO.File]::ReadAllText($networkHistory).Trim() -cne $network.Id) {
            throw "Network $name no longer matches the recorded legacy network."
        }
        return
    }
    # An unlabeled network is eligible only when a verified package container
    # is actually attached during install. An empty lookalike is not evidence.
    if ($Action -ne 'install' -or $endpoints.Count -eq 0) {
        throw "Network $name has no verified Windows package ownership."
    }
    [IO.File]::WriteAllText($networkHistory, [string]$network.Id)
}

function Get-InstalledVersion([string[]]$containers) {
    $observed = @()
    foreach ($container in $containers) {
        $labels = Get-DockerMetadata 'container' $container '{{json .Config.Labels}}'
        $service = $labels.'com.docker.compose.service'
        if ($service -notin @('backend', 'web', 'db-setup')) { continue }
        $repository = if ($service -eq 'web') { 'web' } else { 'backend' }
        $image = Get-DockerMetadata 'container' $container '{{json .Config.Image}}'
        if ($image -notmatch "^ghcr\.io/canteenx/nventra-pos-${repository}:(\d+\.\d+\.\d+)$") {
            throw 'The installed app image has an unrecognized release version.'
        }
        $observed += [version]$Matches[1]
    }
    if (Test-Path -LiteralPath $versionFile) {
        $saved = [IO.File]::ReadAllText($versionFile).Trim()
        if ($saved -notmatch '^\d+\.\d+\.\d+$') { throw 'The stored app release version is invalid.' }
        $observed += [version]$saved
    }
    if ($observed.Count -gt 0) {
        return $observed | Sort-Object -Descending | Select-Object -First 1
    }
}

function Get-TargetVersion([version]$installed, [string]$project) {
    if ($Action -eq 'install') {
        if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Installation requires a published numeric release.' }
        $target = [version]$Version
        if ($installed -and $target -lt $installed) {
            throw "This installer would downgrade the installed release from $installed to $target."
        }
        if (-not $installed) {
            $existing = @(docker volume ls --quiet)
            if ($LASTEXITCODE -ne 0) { throw 'Could not list Docker volumes.' }
            if ($existing -contains "${project}_pg_data") {
                throw 'The release for the existing database volume cannot be verified.'
            }
        }
        return $target
    }

    if (-not (Test-Path -LiteralPath $versionFile)) { throw 'Run Setup to verify the installed release.' }
    $target = [version]([IO.File]::ReadAllText($versionFile).Trim())
    if ($installed -gt $target) { throw "An app container uses a newer release ($installed). Run that release's Setup before continuing." }
    return $target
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
    $ownedContainers = @(Get-OwnedContainers $project)
    if (-not (Test-Path -LiteralPath $ownerPath)) {
        if ($Action -ne 'install') { throw 'Run Setup to verify this installation before controlling services.' }
        [IO.File]::WriteAllText($ownerPath, [guid]::NewGuid().ToString())
    }
    $ownerId = [IO.File]::ReadAllText($ownerPath).Trim()
    if ($ownerId -notmatch '^[0-9a-f-]{36}$') { throw 'The saved installation identity is invalid.' }
    Assert-OwnedNetwork $project $ownerId $ownedContainers
    Assert-OwnedVolumes $project $ownerId $ownedContainers
    Set-ComposeJwtMode $project $ownedContainers
    $env:NVENTRA_WINDOWS_INSTALLATION_ID = $ownerId

    $target = Get-TargetVersion (Get-InstalledVersion $ownedContainers) $project
    $env:APP_VERSION = $target.ToString()
    $compose = @('--project-name', $project, '--project-directory', $AppDir, '--env-file', $envPath,
        '-f', $baseCompose, '-f', (Join-Path $AppDir 'compose.windows.yml'))
    switch ($Action) {
        'install' {
            Write-EnvFile
            Invoke-Compose @('config', '--quiet')
            Invoke-Compose @('pull', 'postgres', 'backend', 'web')
            # Once an upgrade may change the database, old installers must
            # never start an older app, even if the first health check fails.
            [IO.File]::WriteAllText($versionFile, $target.ToString())
            foreach ($container in $ownedContainers) {
                $info = Get-DockerMetadata 'container' $container '{{json .Config.Labels}}'
                if ($info.'com.docker.compose.service' -ceq 'updater') {
                    docker container rm -f $container *> $null
                    if ($LASTEXITCODE -ne 0) { throw 'Could not remove the retired updater container.' }
                }
            }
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
            Invoke-Compose @('up', '-d', '--no-build', '--pull', 'never')
            Wait-Healthy
        }
        'start' {
            if (-not (Test-Path -LiteralPath $envPath)) { throw 'Run the installer before starting services.' }
            Invoke-Compose @('up', '-d', '--no-build', '--pull', 'never')
            Wait-Healthy
        }
        'stop' { Invoke-Compose @('stop') }
        'down' { Invoke-Compose @('down') }
    }
} catch {
    Log $_.Exception.Message
    exit 1
}
