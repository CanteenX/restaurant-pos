# Exercise the Windows setup policy without starting Docker or elevating.
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $PSScriptRoot 'setup-nventra.ps1'), [ref]$tokens, [ref]$errors
)
if ($errors.Count) { throw ($errors -join [Environment]::NewLine) }
foreach ($definition in $ast.FindAll({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst]
}, $false)) { Invoke-Expression $definition.Extent.Text }

function Assert-Refused([scriptblock]$operation, [string]$message) {
    try { & $operation }
    catch {
        if ($_.Exception.Message -notlike "*$message*") { throw }
        return
    }
    throw "Expected refusal: $message"
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
[void][IO.Directory]::CreateDirectory($scratch)
try {
    $versionFile = Join-Path $scratch 'installed-version'
    $volumeHistory = Join-Path $scratch 'legacy-volumes.json'
    $networkHistory = Join-Path $scratch 'legacy-network-id'
    [IO.File]::WriteAllText($versionFile, '1.2.0')
    $Action = 'start'
    $Version = '1.1.2'
    if ((Get-TargetVersion ([version]'1.2.0') 'test') -ne [version]'1.2.0') {
        throw 'Start picked the shortcut version over the saved version.'
    }
    Assert-Refused { Get-TargetVersion ([version]'1.3.0') 'test' } 'newer release'
    $Action = 'install'
    Assert-Refused { Get-TargetVersion ([version]'1.2.0') 'test' } 'downgrade'

    $project = 'nventrapos'
    $volume = "${project}_pg_data"
    $ownerId = [guid]::NewGuid().ToString()
    $global:fixtureVolumeMountpoint = '/volumes/legacy'
    $global:fixtureVolumeOwner = $null
    $global:fixtureNetworkId = 'legacy-network-fixture'
    $global:fixtureNetworkOwner = $null
    $global:fixtureEndpoints = [pscustomobject]@{'verified-postgres' = [pscustomobject]@{}}
    $network = "${project}_default"
    function docker {
        $global:LASTEXITCODE = 0
        if (($args -join ' ') -ceq 'volume ls --quiet') { return $volume }
        if (($args -join ' ') -ceq "network ls --format {{.Name}}") { return $network }
        throw 'Unexpected Docker command in fixture.'
    }
    function Get-DockerMetadata([string]$command, [string]$id, [string]$format) {
        if ($command -eq 'volume') {
            return [pscustomobject]@{
                Driver = 'local'
                CreatedAt = '2026-12-11T00:00:00Z'
                Mountpoint = $global:fixtureVolumeMountpoint
                Labels = [pscustomobject]@{
                    'com.docker.compose.project' = $project
                    'com.docker.compose.volume' = 'pg_data'
                    'io.nventra.windows.installation' = $global:fixtureVolumeOwner
                }
            }
        }
        if ($command -eq 'network') {
            if ($id -cne $network) { throw 'Probed the wrong Docker network.' }
            return [pscustomobject]@{
                Id = $global:fixtureNetworkId
                Name = $network
                Containers = $global:fixtureEndpoints
                Labels = [pscustomobject]@{
                    'com.docker.compose.project' = $project
                    'com.docker.compose.network' = 'default'
                    'io.nventra.windows.installation' = $global:fixtureNetworkOwner
                }
            }
        }
        if ($id -cne 'verified-postgres') { throw 'Unexpected fixture container.' }
        if ($format -ceq '{{json .Config.Labels}}') {
            return [pscustomobject]@{'com.docker.compose.service' = 'postgres'}
        }
        return [pscustomobject]@{Type = 'volume'; Name = $volume; Destination = '/var/lib/postgresql/data'}
    }

    Assert-Refused { Assert-OwnedVolumes $project $ownerId @() } 'no verified Windows package ownership'
    Assert-OwnedVolumes $project $ownerId @('verified-postgres')
    $Action = 'start'
    Assert-OwnedVolumes $project $ownerId @()
    $global:fixtureVolumeMountpoint = '/volumes/replaced'
    Assert-Refused { Assert-OwnedVolumes $project $ownerId @() } 'no longer matches'
    $global:fixtureVolumeOwner = [guid]::NewGuid().ToString()
    Assert-Refused { Assert-OwnedVolumes $project $ownerId @() } 'different Windows package installation'
    $global:fixtureVolumeOwner = $ownerId
    Assert-OwnedVolumes $project $ownerId @()
    $Action = 'install'
    $global:fixtureEndpoints = [pscustomobject]@{}
    Assert-Refused { Assert-OwnedNetwork $project $ownerId @() } 'no verified Windows package ownership'
    $global:fixtureEndpoints = [pscustomobject]@{'verified-postgres' = [pscustomobject]@{}}
    Assert-OwnedNetwork $project $ownerId @('verified-postgres')
    $Action = 'start'
    $global:fixtureEndpoints = [pscustomobject]@{}
    Assert-OwnedNetwork $project $ownerId @()
    $global:fixtureNetworkId = 'different-docker-context-fixture'
    Assert-Refused { Assert-OwnedNetwork $project $ownerId @() } 'no longer matches'
    $global:fixtureNetworkOwner = [guid]::NewGuid().ToString()
    Assert-Refused { Assert-OwnedNetwork $project $ownerId @() } 'different Windows package installation'
    $global:fixtureNetworkOwner = $ownerId
    Assert-OwnedNetwork $project $ownerId @()
    $global:fixtureEndpoints = [pscustomobject]@{'foreign-container' = [pscustomobject]@{}}
    Assert-Refused { Assert-OwnedNetwork $project $ownerId @() } 'foreign endpoint'
    Write-Host 'Windows version and Compose resource ownership policies passed.'
} finally {
    [IO.Directory]::Delete($scratch, $true)
}
