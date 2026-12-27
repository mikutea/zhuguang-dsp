#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Install','Upgrade','Rollback','Uninstall','Status','Check')]
    [string]$Action = 'Status',
    [string]$InstallRoot = ([IO.Path]::Combine($env:ProgramFiles, 'Dyson Control Next')),
    [string]$Archive,
    [string]$Sha256,
    [string]$ConfigPath,
    [string]$NodeExe,
    [string]$NpmCli,
    [switch]$Offline,
    [switch]$StartupTask,
    [switch]$Apply
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'release.ps1')
. (Join-Path $PSScriptRoot 'startup.ps1')

function Get-PanelFolder([object]$Release) {
    Assert-PanelVersion $Release.version
    $path = [IO.Path]::Combine($versions, $Release.version)
    return (Resolve-PlainPanelPath $path -Missing)
}

function Assert-InstalledPanel([object]$Release) {
    $folder = Get-PanelFolder $Release
    Assert-PanelCondition ($Release.sha256 -cmatch '^[0-9a-f]{64}$' -and $Release.tree -cmatch '^[0-9a-f]{64}$') 'Installed release record is invalid.'
    Assert-PanelCondition ((Get-PanelTreeDigest $folder) -ceq $Release.tree) 'Installed version has changed. Keep it for review.'
}

function Test-PrivatePanelSettings([string]$File) {
    $configuration = Read-PanelDocument $File
    Assert-PanelCondition ($configuration.mode -eq 'windows') 'Only a separate Windows configuration is accepted.'
    $locations = @($File, $configuration.dataDir, $configuration.backupDir, $configuration.packagesDir,
        $configuration.lockFile, $configuration.game.root, $configuration.game.saveDirectory, $configuration.game.logFile,
        $configuration.game.bridgeDirectory, $configuration.game.bridgeSecretFile)
    if ($configuration.PSObject.Properties['directZip']) { $locations += $configuration.directZip }
    if ($configuration.PSObject.Properties['steam']) { $locations += $configuration.steam.executable }
    foreach ($location in $locations) {
        $canonical = [IO.Path]::GetFullPath($location).TrimEnd('\') + '\'
        $base = $root + '\'
        Assert-PanelCondition (!$base.StartsWith($canonical, [StringComparison]::OrdinalIgnoreCase) -and
            !$canonical.StartsWith($base, [StringComparison]::OrdinalIgnoreCase)) 'Panel installation must be separate from all private data and game paths.'
    }
    return $configuration
}

function Assert-PanelConfiguration([string]$Folder, [string]$Role) {
    $cli = Get-PanelFile ([IO.Path]::Combine($Folder, 'dist\server\cli.js'))
    if (!$privateFile) { return }
    # Never forward native output or error details from a private configuration.
    try {
        & $node $cli validate $privateFile *> $null
        $valid = $LASTEXITCODE -eq 0
    } catch { $valid = $false }
    Assert-PanelCondition $valid "Private configuration did not validate against the $Role."
}

function Install-PanelFiles([object]$Preview) {
    $destination = Get-PanelFolder $Preview
    Assert-PanelCondition (!(Test-Path -LiteralPath $destination)) 'Do not overwrite an installed version.'
    $stage = [IO.Path]::Combine($versions, 'staging-' + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($stage)
    $release = Invoke-PanelArchive $Archive $Preview.sha256 $stage
    Assert-PanelCondition ($release.version -ceq $Preview.version) 'Staging release has changed.'
    $npm = $NpmCli
    if (!$npm) { $npm = [IO.Path]::Combine([IO.Path]::GetDirectoryName($node), 'node_modules\npm\bin\npm-cli.js') }
    $npm = Get-PanelFile $npm
    $npmArgs = @('ci','--omit=dev','--ignore-scripts','--no-fund','--no-audit','--bin-links=false')
    if ($Offline) { $npmArgs += '--offline' }
    Push-Location -LiteralPath $stage
    try {
        & $node $npm @npmArgs *> $null
        Assert-PanelCondition ($LASTEXITCODE -eq 0) 'Dependency preparation failed. Check npm and its cache. The previous version is unchanged.'
        Assert-PanelConfiguration $stage 'candidate'
    } finally { Pop-Location }
    $tree = Get-PanelTreeDigest $stage
    # Both paths are our own immediate children of the same checked local versions directory.
    Assert-PanelCondition (([IO.Path]::GetDirectoryName((Resolve-PlainPanelPath $stage))) -ieq $versions -and
        [IO.Path]::GetDirectoryName($destination) -ieq $versions) 'Staging location changed.'
    [IO.Directory]::Move($stage, $destination)
    return [pscustomobject]@{ version = $release.version; sha256 = $release.sha256; tree = $tree }
}

function Invoke-PanelManagement {
    $root = Resolve-PlainPanelPath $InstallRoot -Missing
    Assert-PanelCondition ([IO.Path]::GetFileName($root) -ceq 'Dyson Control Next') 'Use a dedicated directory named Dyson Control Next.'
    $versions = Resolve-PlainPanelPath ([IO.Path]::Combine($root, 'versions')) -Missing
    $record = [IO.Path]::Combine($root, 'panel-next.json')
    $owner = 'DYSON_CONTROL_NEXT_INSTALL_V1'
    $state = [pscustomobject]@{ owner = $owner; active = $null; previous = $null; startup = $false }
    $initialized = [IO.File]::Exists($record)
    if ($initialized) {
        $state = Read-PanelDocument $record
        Assert-PanelCondition ($state.owner -ceq $owner -and $state.startup -is [bool]) 'Unrecognized installation.'
        if ($state.active) { Assert-InstalledPanel $state.active }
    } else {
        Assert-PanelCondition (!(Test-Path -LiteralPath $root) -or ([IO.Directory]::Exists($root) -and !(Get-ChildItem -LiteralPath $root -Force))) 'Refusing to adopt a nonempty directory.'
    }
    $active = if ($state.active) { [string]$state.active.version } else { '' }
    $incoming = $null
    $privateFile = $null
    $settings = $null
    $isRelease = $Action -in @('Install','Upgrade')
    if ($isRelease) {
        $incoming = Invoke-PanelArchive $Archive $Sha256
        Assert-PanelCondition (!(Test-Path -LiteralPath (Get-PanelFolder $incoming))) 'This release already exists. Do not overwrite it.'
    }
    if ($Action -eq 'Install') {
        Assert-PanelCondition (!$active) 'Use Upgrade for an existing installation.'
    } elseif ($Action -ne 'Status') {
        Assert-PanelCondition ([bool]$active) 'No installed panel to manage.'
    }
    if ($Action -eq 'Rollback') {
        Assert-PanelCondition ($null -ne $state.previous) 'No previous release.'
        $incoming = $state.previous
        Assert-InstalledPanel $incoming
    }
    if ($Action -ne 'Status') {
        Assert-PanelCondition (!$state.startup -or $StartupTask -or $Action -eq 'Check') 'This installation owns a task. Explicitly select -StartupTask for maintenance.'
        Assert-PanelCondition (!$StartupTask -or $ConfigPath) 'Provide the absolute private configuration path for the task.'
        Assert-PanelCondition ($Action -ne 'Check' -or $ConfigPath) 'Check requires an absolute private configuration path.'
        if ($ConfigPath) {
            $privateFile = Get-PanelFile $ConfigPath
            if ($Action -ne 'Rollback' -or !$Apply) { $settings = Test-PrivatePanelSettings $privateFile }
        }
    }
    $target = if ($incoming) { [string]$incoming.version } else { '' }
    if (!$Apply -or $Action -eq 'Status') {
        return [pscustomobject]@{ operation = $Action; preview = $true; active = $active; target = $target; startupRegistered = $state.startup; requestedStartup = [bool]$StartupTask }
    }
    $node = if ($NodeExe) { Get-PanelFile $NodeExe } else { Get-PanelFile (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source }
    $nodeVersion = & $node --version
    Assert-PanelCondition ($nodeVersion -match '^v24\.(\d+)\.\d+$' -and [int]$Matches[1] -ge 14) 'Node.js 24.14 or later in the 24 LTS line is required.'
    if ($Action -eq 'Check') {
        $helper = Get-PanelFile ([IO.Path]::Combine((Get-PanelFolder $state.active),'dist\server\host\check.js'))
        & $node $helper --config $privateFile
        Assert-PanelCondition ($LASTEXITCODE -eq 0) 'Host check did not pass. No task or game changes were made.'
        return
    }
    if (!$initialized) {
        [void][IO.Directory]::CreateDirectory($root)
        Assert-PanelCondition (!(Get-ChildItem -LiteralPath $root -Force)) 'Installation root changed.'
    }
    $lockPath = [IO.Path]::Combine($root, '.panel-operation.lock')
    $rollbackConfig = $null
    $lock = [IO.FileStream]::new($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::DeleteOnClose)
    try {
        if (!$initialized) { Set-PanelDocument $record $state }
        else {
            $again = Read-PanelDocument $record
            Assert-PanelCondition (($again | ConvertTo-Json -Depth 8 -Compress) -ceq ($state | ConvertTo-Json -Depth 8 -Compress)) 'Installation changed during review.'
        }
        [void][IO.Directory]::CreateDirectory($versions)
        if ($Action -eq 'Rollback' -and $privateFile) {
            # Keep the same file readable but protected from writes and replacement
            # through validation, task activation (including recovery) and commit.
            $rollbackConfig = [IO.File]::OpenRead($privateFile)
            $settings = Test-PrivatePanelSettings $privateFile
        }
        $oldTask = $null
        $newTask = $null
        if ($state.startup) {
            $oldTask = New-PanelLaunch (Get-PanelFolder $state.active) $node $privateFile $settings $state.active.version
        }
        if ($StartupTask) {
            $task = Get-OwnedPanelTask $oldTask
            Assert-PanelCondition ((!$oldTask -and !$task) -or ($task -and $task.State -eq 'Ready')) 'Complete maintenance and stop the previous panel task first.'
        }
        if ($isRelease) { $incoming = Install-PanelFiles $incoming }
        if ($incoming) {
            Assert-InstalledPanel $incoming
            if ($rollbackConfig) {
                Assert-InstalledPanel $state.active
                Assert-PanelConfiguration (Get-PanelFolder $state.active) 'active release'
                Assert-PanelConfiguration (Get-PanelFolder $incoming) 'rollback target'
            }
            if ($StartupTask) {
                $newTask = New-PanelLaunch (Get-PanelFolder $incoming) $node $privateFile $settings $incoming.version
            }
        }
        if ($Action -eq 'Uninstall') {
            Assert-PanelCondition (!$StartupTask -or $null -ne $oldTask) 'No managed startup task to remove.'
            foreach ($item in (Get-ChildItem -LiteralPath $versions -Force)) {
                Assert-PanelCondition ($item.PSIsContainer -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) 'Unrecognized versions folder.'
            }
        }
        if ($StartupTask) { Set-PanelTask $oldTask $newTask }
        $retired = $null
        try {
            if ($Action -eq 'Uninstall') {
                # Archive under the same dedicated root. Never recursively remove files.
                $retired = [IO.Path]::Combine($root, 'retired-' + [Guid]::NewGuid().ToString('N'))
                Assert-PanelCondition ([IO.Path]::GetDirectoryName((Resolve-PlainPanelPath $versions)) -ieq $root -and
                    [IO.Path]::GetDirectoryName((Resolve-PlainPanelPath $retired -Missing)) -ieq $root) 'Uninstall path changed.'
                [IO.Directory]::Move($versions, $retired)
            }
            $previous = if ($incoming) { $state.active } else { $null }
            Set-PanelDocument $record ([pscustomobject]@{ owner = $owner; active = $incoming; previous = $previous; startup = ($null -ne $newTask) })
        } catch {
            if ($retired -and [IO.Directory]::Exists($retired) -and ![IO.Directory]::Exists($versions)) {
                Assert-PanelCondition ([IO.Path]::GetDirectoryName((Resolve-PlainPanelPath $retired)) -ieq $root -and
                    [IO.Path]::GetDirectoryName((Resolve-PlainPanelPath $versions -Missing)) -ieq $root) 'Recovery path changed.'
                [IO.Directory]::Move($retired, $versions)
            }
            if ($newTask) { Remove-PanelCandidate $newTask }
            if ($oldTask) { Set-PanelTask $null $oldTask }
            throw 'Panel: Could not commit the new selection. Inspect current status before retrying.'
        }
        return [pscustomobject]@{ operation = $Action; preview = $false; active = $target; startupRegistered = ($null -ne $newTask); healthChecked = ($null -ne $newTask) }
    } finally {
        if ($rollbackConfig) { $rollbackConfig.Dispose() }
        $lock.Dispose()
    }
}

try { Invoke-PanelManagement }
catch {
    if ($_.Exception.Message.StartsWith('Panel: ')) { throw $_.Exception.Message }
    throw 'Panel: Operation failed. Check local permissions, free space, package structure and current installation status.'
}
