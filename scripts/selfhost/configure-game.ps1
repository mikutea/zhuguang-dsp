#requires -Version 5.1
# First installation only. Existing controllers keep their own task and binding.
[CmdletBinding(DefaultParameterSetName='Install')]
param(
    [Parameter(Mandatory)][string]$ConfigPath,
    [Parameter(Mandatory,ParameterSetName='Install')][string]$BridgeDll,
    [Parameter(Mandatory,ParameterSetName='Install')][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$BridgeSha256,
    [Parameter(ParameterSetName='Install')][ValidateRange(10,240)][int]$TargetUps = 60,
    [Parameter(ParameterSetName='Install')][string]$OptionsPath,
    [Parameter(ParameterSetName='Install')][string]$OptionsSha256,
    [Parameter(Mandatory,ParameterSetName='Retire')][switch]$Rollback,
    [switch]$Apply
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or ![Environment]::Is64BitProcess) {
    throw 'Run this installer with 64-bit Windows PowerShell 5.1 (powershell.exe).'
}
. (Join-Path $PSScriptRoot 'path-policy.ps1')
. (Join-Path $PSScriptRoot 'bridge-files.ps1')
. (Join-Path $PSScriptRoot 'game-task.ps1')

function Write-DysonNewBytes([string]$File, [byte[]]$Bytes) {
    Assert-DysonPath $File New
    $stream = [IO.File]::Open($File,'CreateNew','Write','None')
    try {
        $stream.Write($Bytes,0,$Bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
}

function Write-DysonNew([string]$File, [string]$Text) {
    Write-DysonNewBytes $File ([Text.Encoding]::UTF8.GetBytes($Text))
}

function Read-DysonOptions([string]$File) {
    # Validate and hash the same bounded snapshot that will be written. Never
    # look for siblings, read the personal Documents folder or follow XML URIs.
    try {
        if ([IO.Path]::GetFileName($File) -ine 'options.xml') { throw 'Name' }
        Assert-DysonSeparate @($File,$game.saveDirectory,$hostRoot,$game.bridgeDirectory,$private,
            $config.dataDir,$config.backupDir,$config.packagesDir,[IO.Path]::GetDirectoryName($game.logFile))
        Assert-DysonPath $File File
        $stream = [IO.File]::Open($File,'Open','Read','Read')
        try {
            Assert-DysonPath $File File
            if ($stream.Length -lt 1 -or $stream.Length -gt 65536) { throw 'Size' }
            $bytes = [byte[]]::new([int]$stream.Length)
            if ($stream.Read($bytes,0,$bytes.Length) -ne $bytes.Length) { throw 'Short read' }
        } finally { $stream.Dispose() }

        $settings = [Xml.XmlReaderSettings]::new()
        $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
        $settings.XmlResolver = $null
        $settings.MaxCharactersInDocument = 65536
        $settings.CloseInput = $true
        $xml = [Xml.XmlDocument]::new()
        $xml.XmlResolver = $null
        $reader = [Xml.XmlReader]::Create([IO.MemoryStream]::new($bytes,$false),$settings)
        try { $xml.Load($reader) } finally { $reader.Dispose() }
        # VersionNumber identifies the settings format, not the game build.
        $shape = '/Options[count(*)=6 and Video and Audio and Gameplay and Control and Miscellaneous ' +
            'and CurrentVersion[count(*)=1 and VersionNumber[not(*) and .="6"]]]'
        if (!$xml.SelectSingleNode($shape) -or
            $xml.SelectSingleNode('//processing-instruction() | //*[namespace-uri()!=""] | /Options/text()[normalize-space()] | /Options/CurrentVersion/text()[normalize-space()]')) {
            throw 'Unsupported settings structure'
        }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $digest = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant() }
        finally { $sha.Dispose() }
        return [pscustomobject]@{ bytes=$bytes; sha256=$digest }
    } catch {
        throw 'Invalid options.xml. Select an ordinary local file in settings format 6, at most 64 KiB, without links or DTD.'
    }
}

function Get-DysonHash([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Write-DysonEvent([string]$Stage) {
    $record = [ordered]@{ at = [DateTimeOffset]::UtcNow.ToString('o'); stage = $Stage }
    $name = 'audit-' + [DateTime]::UtcNow.Ticks + '-' + $Stage + '.json'
    Write-DysonNew (Join-Path $hostRoot $name) ($record | ConvertTo-Json -Compress)
}

function Assert-DysonFileDigest([string]$File, [string]$Expected) {
    Assert-DysonPath $File File
    if ((Get-DysonFileHash $File) -ine $Expected) {
        throw 'An installation file changed. Preserve it for manual review.'
    }
}

function Get-DysonRetiredPath([string]$File, [string]$Kind, [string]$Id) {
    # Short enough to retire a plugin even at the longest supported game path.
    # No retired file may still be discoverable as a plugin or configuration.
    return Join-Path ([IO.Path]::GetDirectoryName($File)) ('retired-' + $Id.Substring(0,12) + '.' + $Kind + '.bak')
}

function Assert-DysonFormattedConfig([string]$File, [string]$Binding) {
    # BepInEx may sort the three keys or write its own comments on first run.
    # Never accept an extra section, unknown/duplicate key or a changed value.
    if ([IO.FileInfo]::new($File).Length -gt 65536) { throw 'Oversized Bridge configuration.' }
    $lines = @([IO.File]::ReadAllLines($File,[Text.UTF8Encoding]::new($false,$true)) |
        ForEach-Object { $_.Trim() } | Where-Object { $_ -and !$_.StartsWith('#') })
    $expected = $Binding.Split([char]10) | ForEach-Object { $_.Trim() } | Where-Object { $_ }
    if ($lines.Count -ne 4 -or $lines[0] -cne '[Bridge]' -or
        (($lines[1..3] | Sort-Object) -join [char]10) -cne (($expected[1..3] | Sort-Object) -join [char]10)) {
        throw 'The Bridge configuration changed. Preserve it for manual review.'
    }
}

$config = Read-DysonJson $ConfigPath 262144
$game = $config.game
if ($config.mode -cne 'windows' -or $game.startTaskName -cnotmatch '^[A-Za-z0-9_.-][A-Za-z0-9_. -]{0,119}$' -or
    $game.startTaskName -match '[. ]$' -or $game.startTaskName -ieq 'Dyson Control Next') {
    throw 'Expected a validated Windows config and a dedicated game task name.'
}
$hostRoot = Join-Path ([IO.Path]::GetDirectoryName($ConfigPath)) 'Host'
$key = $game.bridgeSecretFile
$private = [IO.Path]::GetDirectoryName($key)
foreach ($dir in @($game.root,$game.saveDirectory,$game.bridgeDirectory,$config.dataDir,$config.backupDir,$config.packagesDir)) {
    Assert-DysonPath $dir Directory
}
Assert-DysonPath $key Optional
Assert-DysonLog $game.logFile
Assert-DysonSeparate @($hostRoot,$private,$game.root,$game.saveDirectory,$game.bridgeDirectory,$config.dataDir,
    $config.backupDir,$config.packagesDir,[IO.Path]::GetDirectoryName($game.logFile))
Assert-DysonSeparate @($ConfigPath,$key,$hostRoot,$game.root,$game.saveDirectory,$game.bridgeDirectory)
Assert-DysonVaultClear $config.dataDir
$spec = New-DysonTaskSpec $game $hostRoot
$task = Get-DysonTask $spec.name
$documents = Join-Path $hostRoot 'documents'
$docGame = Join-Path $documents 'Dyson Sphere Program'
$alias = Join-Path $docGame 'Save'
$plugin = Join-Path $game.root 'BepInEx\plugins\dyson-control'
$configs = Join-Path $game.root 'Configs'
$files = [ordered]@{
    dll = Join-Path $plugin 'DysonControlBridge.dll'
    cfg = Join-Path $game.root 'BepInEx\config\org.zhuguang.dsp.bridge.cfg'
    path = Join-Path $configs 'path.txt'
}
$planFile = Join-Path $hostRoot 'plan.json'
$installed = Join-Path $hostRoot 'installed.json'
$identity = Get-DysonHash (@($spec.name,$spec.arguments,$spec.sid,$key,$game.bridgeDirectory,$ConfigPath,$config.dataDir) -join '|')
$binding = @('[Bridge]', "ControlDirectory = $($game.bridgeDirectory)", "SecretFile = $key",
    "ExpectedSaveDirectory = $($game.saveDirectory)", '') -join [Environment]::NewLine
Assert-DysonStopped

if ($Rollback) {
    $plan = Read-DysonJson $planFile 4096
    if ($plan.schema -ne 1 -or $plan.identity -cne $identity -or $plan.dataDir -ine $config.dataDir -or
        $plan.configFile -ine [IO.Path]::GetFileName($ConfigPath) -or $plan.id -cnotmatch '^[0-9a-f]{32}$' -or
        $plan.hashes.cfg -cne (Get-DysonHash $binding)) {
        throw 'The original private configuration and installing account are required.'
    }
    if ($task) { Assert-DysonTask $spec $task }
    $retire = [ordered]@{}
    $formattedConfig = $false
    foreach ($name in $files.Keys) {
        $file = $files[$name]
        Assert-DysonPath $file Optional
        if (Test-Path -LiteralPath $file) {
            Assert-DysonPath $file File
            $expected = $plan.hashes.$name
            if ($name -eq 'cfg') {
                $current = Get-DysonFileHash $file
                if ($current -ine $expected) {
                    Assert-DysonFormattedConfig $file $binding
                    $formattedConfig = $true
                    $expected = $current
                }
            }
            Assert-DysonFileDigest $file $expected
            $destination = Get-DysonRetiredPath $file $name $plan.id
            Assert-DysonPath $destination New
            $retire[$name] = @{ target=$destination; digest=$expected }
        }
    }
    $linkPresent = Test-Path -LiteralPath $alias
    if ($linkPresent) { Assert-DysonSaveLink $alias $game.saveDirectory }
    if (!$Apply) {
        return [pscustomobject]@{ action='preview-rollback'; removeTask=[bool]$task; retireFiles=$retire.Count
            detachSaveLink=$linkPresent; formattedConfig=$formattedConfig }
    }
    Write-DysonEvent 'rollback-begin'
    if ($task) {
        $current = Get-DysonTask $spec.name
        Assert-DysonTask $spec $current
        Unregister-ScheduledTask -InputObject $current -Confirm:$false -ErrorAction Stop
        if (Get-DysonTask $spec.name) { throw 'The task could not be retired.' }
    }
    Assert-DysonStopped
    foreach ($name in $retire.Keys) {
        Assert-DysonFileDigest $files[$name] $retire[$name].digest
        [IO.File]::Move($files[$name], $retire[$name].target)
    }
    if ($linkPresent) {
        Assert-DysonSaveLink $alias $game.saveDirectory
        [IO.Directory]::Delete($alias, $false) # Only the verified junction itself.
    }
    Write-DysonEvent 'rollback-complete'
    return [pscustomobject]@{ action='retired'; filesRetained=$retire.Count; savesChanged=$false; keyRetained=$true }
}

if ($task) { throw 'Task already exists. Use the read-only host check for an existing installation.' }
Assert-DysonPath $hostRoot New
$copyOptions = $PSBoundParameters.ContainsKey('OptionsPath')
$hasDigest = $PSBoundParameters.ContainsKey('OptionsSha256')
if (($hasDigest -and (!$copyOptions -or $OptionsSha256 -cnotmatch '\A[0-9A-Fa-f]{64}\z')) -or
    ($copyOptions -and $Apply -and !$hasDigest)) {
    throw 'Use -OptionsPath for preview and supply its -OptionsSha256 with -Apply.'
}
if ($copyOptions) {
    $optionsTarget = Join-Path $docGame 'options.xml'
    Assert-DysonPath $optionsTarget New
    $seed = Read-DysonOptions $OptionsPath
    if ($hasDigest -and $seed.sha256 -ine $OptionsSha256) {
        throw 'The options.xml SHA-256 does not match the preview. Review the file again.'
    }
}
Assert-DysonPath (Join-Path $game.root 'DSPGAME.exe') File
Assert-DysonLoader $game.root
Assert-DysonPath (Join-Path $game.root 'BepInEx\config') Directory
Assert-DysonPath (Join-Path $game.root 'BepInEx\plugins') Directory
Assert-DysonPath $plugin New
Assert-DysonPath $configs Optional
foreach ($name in $files.Keys) {
    Assert-DysonPath $files[$name] New
    Assert-DysonPath (Get-DysonRetiredPath $files[$name] $name ('0' * 32)) Optional
}
# Include the longest audit, effective save and queue paths in the read-only plan.
Assert-DysonPath (Join-Path $hostRoot 'audit-9999999999999999999-install-incomplete.json') New
Assert-DysonPath (Join-Path $alias '_lastexit_.moddsv') New
Assert-DysonPath (Join-Path $game.bridgeDirectory 'player-processing\00000000-0000-0000-0000-000000000000.request') New
Assert-DysonPath (Join-Path $hostRoot 'scripts\windows\path-policy.ps1') New
Assert-DysonPath $alias New
Assert-DysonWorld $game.saveDirectory
Assert-DysonBuild $game.root $BridgeDll $BridgeSha256
if (Get-ChildItem -LiteralPath $game.bridgeDirectory -Force | Select-Object -First 1) {
    throw 'Use an empty private Bridge directory. Do not adopt old requests.'
}
$newKey = !(Test-Path -LiteralPath $key)
if (!$newKey) { Assert-DysonKey $key }
$startup = [ordered]@{ schema=1; targetUps=$TargetUps; saveName='_lastexit_' } | ConvertTo-Json -Compress
$plan = [ordered]@{
    schema = 1
    id = [guid]::NewGuid().ToString('N')
    identity = $identity
    configFile = [IO.Path]::GetFileName($ConfigPath)
    dataDir = $config.dataDir
    hashes = [ordered]@{ dll = $BridgeSha256.ToLowerInvariant(); cfg = Get-DysonHash $binding; path = Get-DysonHash $documents }
    targetUps = $TargetUps
    createKey = $newKey
}
if ($copyOptions) { $plan.optionsSha256 = $seed.sha256 }
if (!$Apply) {
    $preview = [ordered]@{
        action='preview-install'; task=$spec.name; account='current interactive user'; trigger='on demand'
        targetUps=$TargetUps; save='_lastexit_'; bridge=$plan.hashes.dll; createKey=$newKey
        addFiles='Bridge plugin, Bridge config, Configs\path.txt and private Host files'
        link='Host\documents\Dyson Sphere Program\Save to game.saveDirectory'; startsGame=$false
    }
    if ($copyOptions) {
        $preview.optionsSha256 = $seed.sha256
        $preview.optionsBytes = $seed.bytes.Length
    }
    return [pscustomobject]$preview
}

Assert-DysonSteam
New-DysonPrivateDirectory $hostRoot
Write-DysonNew $planFile ($plan | ConvertTo-Json -Compress -Depth 4)
try {
    Write-DysonEvent 'install-begin'
    if ($newKey) { New-DysonKey $key }
    Assert-DysonKey $key
    $scripts = Join-Path $hostRoot 'scripts\windows'
    foreach ($dir in @($scripts,$docGame,(Join-Path $hostRoot 'game-startup'))) {
        $null = [IO.Directory]::CreateDirectory($dir)
        Assert-DysonPath $dir Directory
    }
    foreach ($name in @('start-game.ps1','path-policy.ps1')) {
        $source = Join-Path $PSScriptRoot $name
        $target = Join-Path $scripts $name
        Assert-DysonPath $source File
        [IO.File]::Copy($source,$target,$false)
        Assert-DysonFileDigest $target (Get-DysonFileHash $source)
    }
    Write-DysonNew (Join-Path $hostRoot 'game-startup\settings.json') $startup
    if ($copyOptions) {
        # This becomes game-owned, mutable data. Retain it on rollback.
        Write-DysonNewBytes $optionsTarget $seed.bytes
        Assert-DysonFileDigest $optionsTarget $seed.sha256
        Write-DysonEvent 'options-copied'
    }
    $null = New-Item -ItemType Junction -Path $alias -Target $game.saveDirectory -ErrorAction Stop
    Assert-DysonSaveLink $alias $game.saveDirectory
    Write-DysonEvent 'host-prepared'
    Assert-DysonStopped
    Assert-DysonVaultClear $config.dataDir
    Assert-DysonWorld $game.saveDirectory
    if (!(Test-Path -LiteralPath $configs)) { $null = [IO.Directory]::CreateDirectory($configs) }
    Assert-DysonPath $configs Directory
    $null = New-Item -ItemType Directory -Path $plugin -ErrorAction Stop
    Assert-DysonPath $plugin Directory
    Write-DysonNew $files.path $documents
    Write-DysonNew $files.cfg $binding
    [IO.File]::Copy($BridgeDll,$files.dll,$false)
    foreach ($name in $files.Keys) { Assert-DysonFileDigest $files[$name] $plan.hashes[$name] }
    Assert-DysonBinding $game.root $hostRoot $game.saveDirectory
    Write-DysonEvent 'game-files-added'
    Assert-DysonSteam
    Assert-DysonStopped
    Assert-DysonVaultClear $config.dataDir
    Register-DysonTask $spec
    Assert-DysonTask $spec (Get-DysonTask $spec.name)
    Write-DysonNew $installed ($plan | ConvertTo-Json -Compress -Depth 4)
    Write-DysonEvent 'install-complete'
    [pscustomobject]@{ action='installed'; task=$spec.name; targetUps=$TargetUps; gameStarted=$false; heartbeat='pending' }
} catch {
    Write-DysonEvent 'install-incomplete'
    throw 'Setup did not complete. Keep the Host audit, inspect the last stage, and preview -Rollback. No automatic retry.'
}
