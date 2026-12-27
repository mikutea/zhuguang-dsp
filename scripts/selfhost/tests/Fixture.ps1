# Test doubles. verify.ts rewrites all host-facing commands before execution.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$global:queued = $null
$global:ran = $null
$global:steam = $true
$global:pseudoSid = 'S-1-5-21-123-456-789-1001'
function Read-SpecIdentity { [pscustomobject]@{ Name=$global:pseudoSid; User=[pscustomobject]@{ Value=$global:pseudoSid } } }
function Read-SpecProcess($ClassName,$Filter) {
    if ($Filter -like '*steam.exe*' -and $global:steam) { [pscustomobject]@{ SessionId=7 } }
}
function Read-SpecOwner($InputObject,$MethodName) { [pscustomobject]@{ ReturnValue=0; Sid=$global:pseudoSid } }
function Read-SpecMapping { }
function Read-SpecNetwork { }
function Reject-SpecAction { throw 'Unexpected host operation.' }
function Read-SpecTask($TaskPath,$TaskName) {
    if ($TaskPath -ne '\') { throw 'Bad task path.' }
    if ($global:queued) { $global:queued }
}
function New-SpecAction($Execute,$Argument,$WorkingDirectory) {
    [pscustomobject]@{ Execute=$Execute; Arguments=$Argument; WorkingDirectory=$WorkingDirectory }
}
function New-SpecPrincipal($UserId,$LogonType,$RunLevel) {
    [pscustomobject]@{ UserId=$UserId; LogonType=$LogonType; RunLevel=$RunLevel }
}
function New-SpecSettings($ExecutionTimeLimit,$MultipleInstances,[switch]$AllowStartIfOnBatteries,[switch]$DontStopIfGoingOnBatteries) {
    if ($ExecutionTimeLimit -ne [TimeSpan]::Zero) { throw 'Unexpected time limit.' }
    [pscustomobject]@{ AllowDemandStart=$true; MultipleInstances=$MultipleInstances }
}
function New-SpecDefinition($Action,$Principal,$Settings,$Description) {
    [pscustomobject]@{ TaskName=''; Actions=@($Action); Triggers=$null; Principal=$Principal; Settings=$Settings; Description=$Description; State='Ready' }
}
function Submit-SpecTask($TaskName,$TaskPath,$InputObject) {
    if ($global:queued -or $TaskPath -ne '\') { throw 'Task collision.' }
    $InputObject.TaskName = $TaskName
    $global:queued = $InputObject
}
function Remove-SpecTask($InputObject,[switch]$Confirm) {
    if ($InputObject -ne $global:queued) { throw 'Wrong fixture task.' }
    $global:queued = $null
}
function Start-SpecGame($Info) {
    $global:ran = $Info
    $handle = [pscustomobject]@{ PriorityClass=$null; ExitCode=0 }
    $handle | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value {}
    $handle | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}
    return $handle
}
function New-SpecDirectory($Path,$Descriptor) {
    if ($Descriptor.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]).Count -ne 3) { throw 'Invalid directory ACL.' }
    [IO.Directory]::CreateDirectory($Path)
}
function New-SpecKeyStream($File,$Descriptor) {
    if (!$Descriptor.AreAccessRulesProtected -or $Descriptor.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]).Count -ne 3) {
        throw 'Invalid key ACL.'
    }
    return [IO.File]::Open($File,'CreateNew','Write','None')
}
function Read-SpecAcl($LiteralPath) {
    $acl = New-DysonSecurity
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($global:pseudoSid))
    return $acl
}

function Assert-SpecRefused([scriptblock]$Operation, [string]$Expected) {
    try { & $Operation | Out-Null } catch {
        if ($_.Exception.Message -notmatch $Expected) { throw }
        return
    }
    throw "Expected refusal: $Expected"
}
function Invoke-SpecOptions($Root,$Installer,$Front,$Install,$Answers) {
    # Second home and inert game, independent of the ordinary install below.
    $folder = Join-Path $Root 'options home'
    $inputDir = Join-Path $Root 'known working fixture'
    foreach ($dir in $folder,$inputDir) { [void][IO.Directory]::CreateDirectory($dir) }
    $source = Join-Path $inputDir 'options.xml'
    $other = Join-Path $inputDir 'unrelated.txt'
    $hostDir = Join-Path $folder 'Host'
    $target = Join-Path $hostDir 'documents\Dyson Sphere Program\options.xml'
    $cfg = [IO.File]::ReadAllText($Install.ConfigPath) | ConvertFrom-Json
    $gameCopy = Join-Path $Root 'options game'
    Copy-Item -LiteralPath $cfg.game.root -Destination $gameCopy -Recurse
    $cfg.game.root = $gameCopy
    $cfg.game.bridgeSecretFile = Join-Path $folder 'Private\bridge.key'
    $opts = $Install.Clone()
    $opts.ConfigPath = Join-Path $folder 'control.config.json'
    [IO.File]::WriteAllText($opts.ConfigPath,($cfg | ConvertTo-Json -Depth 8))
    $valid = '<Options><CurrentVersion><VersionNumber>6</VersionNumber></CurrentVersion>' +
        '<Video><Test>fixture-only-value</Test></Video><Audio/><Gameplay/><Control/><Miscellaneous/></Options>'
    [IO.File]::WriteAllText($other,$valid)
    foreach ($bad in @($other,'options.xml',(Join-Path $cfg.game.saveDirectory 'options.xml'))) {
        Assert-SpecRefused { & $Installer @opts -OptionsPath $bad } 'Invalid options.xml'
    }
    foreach ($text in @('',('x' * 65537),'<Options>',('<!DOCTYPE Options SYSTEM "unread.dtd">' + $valid),
        ('<!DOCTYPE Options [<!ENTITY item "invalid">]>' + $valid),$valid.Replace('>6<','>5<'),
        $valid.Replace('Audio','Video'),$valid.Replace('<Options>','<Options xmlns="urn:fixture">'),
        $valid.Replace('<Options>','<Options><Extra/>'),$valid.Replace('VersionNumber','Other'))) {
        [IO.File]::WriteAllText($source,$text)
        Assert-SpecRefused { & $Installer @opts -OptionsPath $source } 'Invalid options.xml'
    }
    [IO.File]::WriteAllText($source,$valid,[Text.UTF8Encoding]::new($true))
    $link = Join-Path $Root 'options link'
    $null = New-Item -ItemType Junction -Path $link -Target $inputDir
    Assert-SpecRefused { & $Installer @opts -OptionsPath (Join-Path $link 'options.xml') } 'Invalid options.xml'
    [IO.Directory]::Delete($link,$false)
    $hard = Join-Path $inputDir 'hardlink'
    $null = New-Item -ItemType HardLink -Path $hard -Target $source
    Assert-SpecRefused { & $Installer @opts -OptionsPath $source } 'Invalid options.xml'
    [IO.File]::Delete($hard)
    $plan = & $Installer @opts -OptionsPath $source
    $hash = Get-DysonFileHash $source
    $json = $plan | ConvertTo-Json -Compress
    if ($plan.optionsSha256 -cne $hash -or $plan.optionsBytes -ne [IO.FileInfo]::new($source).Length -or
        $json -match 'known working fixture|fixture-only-value') { throw 'Bad options preview or disclosure.' }
    Assert-SpecRefused { & $Installer @opts -Apply -OptionsPath $source } 'OptionsSha256'
    Assert-SpecRefused { & $Installer @opts -OptionsSha256 $hash } 'OptionsPath'
    [IO.File]::WriteAllText($source,$valid)
    Assert-SpecRefused { & $Installer @opts -OptionsPath $source -OptionsSha256 $hash -Apply } 'does not match'
    [IO.File]::WriteAllText($source,$valid,[Text.UTF8Encoding]::new($true))
    foreach ($answer in @('3',$source,'')) { $Answers.Enqueue($answer) }
    & $Front -ConfigPath $opts.ConfigPath -Root $Root
    if ($Answers.Count -or $global:queued -or (Test-Path -LiteralPath $hostDir) -or
        (Test-Path -LiteralPath $cfg.game.bridgeSecretFile)) { throw 'Options preflight wrote data.' }
    foreach ($answer in @('3',('"' + $source + '"'),'INSTALL')) { $Answers.Enqueue($answer) }
    & $Front -ConfigPath $opts.ConfigPath -Root $Root
    if ($Answers.Count -or !$global:queued -or $global:ran -or (Get-DysonFileHash $target) -cne $hash -or
        (Get-DysonFileHash $source) -cne $hash -or (Test-Path -LiteralPath (Join-Path (Split-Path $target) 'unrelated.txt'))) {
        throw 'Options were not imported as one unchanged file.'
    }
    foreach ($file in 'plan.json','installed.json') {
        $record = [IO.File]::ReadAllText((Join-Path $hostDir $file))
        if ($record -match 'known working fixture|fixture-only-value' -or
            ($record | ConvertFrom-Json).optionsSha256 -cne $hash) { throw 'Unsafe options record.' }
    }
    [IO.File]::WriteAllText($target,'game-updated')
    $null = & $Installer -ConfigPath $opts.ConfigPath -Rollback -Apply
    Assert-SpecRefused { & $Installer @opts -OptionsPath $source -OptionsSha256 $hash -Apply } 'already exists'
    if ($global:queued -or [IO.File]::ReadAllText($target) -cne 'game-updated') { throw 'Existing options were replaced.' }
    Write-Output 'Verified options preview, strict XML, local paths, consent, byte pinning and retention.'
}
function Invoke-SpecChecks {
    $root = $env:DYSON_SPEC_ROOT
    $configFile = Join-Path $env:DYSON_SPEC_HOME 'control.config.json'
    $config = [IO.File]::ReadAllText($configFile) | ConvertFrom-Json
    $game = $config.game
    $hostRoot = Join-Path $env:DYSON_SPEC_HOME 'Host'
    $installer = Join-Path $root 'scripts\configure-game.ps1'
    $dll = Join-Path $root 'build\DysonControlBridge.dll'
    . (Join-Path $root 'scripts\bridge-files.ps1')
    . (Join-Path $root 'scripts\path-policy.ps1')
    Assert-SpecRefused { Assert-DysonPath (Join-Path $hostRoot 'NUL\foo') New } 'Invalid path component'
    Assert-SpecRefused { Assert-DysonPath (Join-Path $game.root ('x' * 64)) New } 'normalized absolute local paths'
    $params = @{ ConfigPath=$configFile; BridgeDll=$dll; BridgeSha256=(Get-DysonFileHash $dll); TargetUps=75 }
    $preview = & $installer @params
    if ($preview.action -ne 'preview-install' -or $global:queued -or (Test-Path -LiteralPath $hostRoot) -or
        (Test-Path -LiteralPath $game.bridgeSecretFile)) { throw 'Preview wrote installation data.' }
    $front = Join-Path $root 'scripts\interactive.ps1'
    [IO.Directory]::CreateDirectory((Join-Path $root 'bridge')) | Out-Null
    foreach ($item in 'DysonControlBridge.dll','bridge-manifest.json') {
        [IO.File]::Copy((Join-Path $root ('build\' + $item)),(Join-Path $root ('bridge\' + $item)))
    }
    $answers = New-Object 'System.Collections.Generic.Queue[string]'
    function Read-Host($Prompt) { return $answers.Dequeue() }
    $answers.Enqueue('1')
    $answers.Enqueue('')
    & $front -ConfigPath $configFile -Root $root
    if ($answers.Count -or $global:queued -or (Test-Path -LiteralPath $hostRoot) -or (Test-Path -LiteralPath $game.bridgeSecretFile)) {
        throw 'The cancelled desktop preview left changes.'
    }
    Invoke-SpecOptions $root $installer $front $params $answers
    $global:steam = $false
    Assert-SpecRefused { & $installer @params -Apply } 'Sign into Steam'
    $global:steam = $true
    $bad = $params.Clone()
    $bad.BridgeSha256 = '0' * 64
    Assert-SpecRefused { & $installer @bad } 'SHA-256'
    $boot = Join-Path $game.root 'doorstop_config.ini'
    $bootConfig = [IO.File]::ReadAllText($boot)
    [IO.File]::WriteAllText($boot,$bootConfig.Replace('enabled=true','enabled=false'))
    Assert-SpecRefused { & $installer @params -Apply } 'Doorstop'
    [IO.File]::WriteAllText($boot,$bootConfig)
    $candidate = Join-Path $game.root 'BepInEx\core\BepInEx.dll'
    $previous = [IO.File]::ReadAllBytes($candidate)
    [IO.File]::AppendAllText($candidate,'changed')
    Assert-SpecRefused { & $installer @params } 'game libraries have changed'
    [IO.File]::WriteAllBytes($candidate,$previous)
    $side = Join-Path $game.saveDirectory '_lastexit_.server'
    [IO.File]::Move($side, "$side.held")
    Assert-SpecRefused { & $installer @params } 'missing'
    [IO.File]::Move("$side.held",$side)
    $extra = Join-Path $game.saveDirectory '_lastexit_.moddsv'
    [IO.File]::WriteAllText($extra,'')
    Assert-SpecRefused { & $installer @params } 'non-empty'
    [IO.File]::WriteAllText($extra,'fixture')
    $foreign = Join-Path $game.root 'Configs\path.txt'
    [IO.File]::WriteAllText($foreign,'fixture')
    Assert-SpecRefused { & $installer @params -Apply } 'already exists'
    if ([IO.File]::ReadAllText($foreign) -cne 'fixture') { throw 'Foreign binding changed.' }
    [IO.File]::Move($foreign,"$foreign.held")
    if ($global:queued -or (Test-Path -LiteralPath $hostRoot)) { throw 'Failed preflight wrote installation data.' }
    $vault = Join-Path $config.dataDir 'vault'
    [void][IO.Directory]::CreateDirectory($vault)
    $guard = Join-Path $vault 'vault-restore.json'
    [IO.File]::WriteAllText($guard,'{"phase":"partial"}')
    Assert-SpecRefused { & $installer @params } 'Vault restore'
    Assert-SpecRefused { & $installer @params -Apply } 'Vault restore'
    if ($global:queued -or (Test-Path -LiteralPath $hostRoot) -or (Test-Path -LiteralPath $foreign) -or
        (Test-Path -LiteralPath $game.bridgeSecretFile)) { throw 'Pending restore wrote installation files.' }
    [IO.File]::Move($guard,"$guard.held")
    $setup = & $installer @params -Apply
    if ($setup.action -ne 'installed' -or $global:ran -or !$global:queued -or
        (Test-Path -LiteralPath (Join-Path $hostRoot 'documents\Dyson Sphere Program\options.xml')) -or
        [IO.FileInfo]::new($game.bridgeSecretFile).Length -ne 64) { throw 'Invalid install state.' }
    Assert-SpecRefused { & $installer @params -Apply } 'Task already exists'
    $sample = (& (Join-Path $root 'scripts\probe.ps1') | ConvertFrom-Json)
    if (!$sample.taskReady -or !$sample.taskManaged -or !$sample.bridgeBound -or !$sample.steamSession) {
        throw 'Control panel rejected the generated task.'
    }
    $settings = Join-Path $hostRoot 'game-startup\settings.json'
    $start = Join-Path $hostRoot 'scripts\windows\start-game.ps1'
    $launch = @{ GameRoot=$game.root; SaveDirectory=$game.saveDirectory; SettingsPath=$settings; LogFile=$game.logFile; ProcessPriority='AboveNormal' }
    foreach ($recordName in 'plan.json','installed.json') {
        $record = [IO.File]::ReadAllText((Join-Path $hostRoot $recordName)) | ConvertFrom-Json
        if ($record.dataDir -ine $config.dataDir -or $record.configFile -cne 'control.config.json') { throw 'Missing vault binding.' }
    }
    # Each save file is present and non-empty. An interrupted transaction still blocks startup.
    Assert-DysonWorld $game.saveDirectory
    [IO.File]::Move("$guard.held",$guard)
    Assert-SpecRefused { & $start @launch } 'Vault restore'
    Assert-SpecRefused { & $installer -ConfigPath $configFile -Rollback -Apply } 'Vault restore'
    if ($global:ran -or !$global:queued -or [IO.File]::ReadAllText($guard) -cne '{"phase":"partial"}') { throw 'Pending restore was ignored or changed.' }
    $privateText = [IO.File]::ReadAllText($configFile)
    $other = $privateText | ConvertFrom-Json
    $other.dataDir = Join-Path $env:DYSON_SPEC_HOME 'OtherData'
    [void][IO.Directory]::CreateDirectory($other.dataDir)
    try {
        [IO.File]::WriteAllText($configFile,($other | ConvertTo-Json -Depth 8))
        Assert-SpecRefused { & $start @launch } 'vault or game binding changed'
    } finally { [IO.File]::WriteAllText($configFile,$privateText) }
    [IO.File]::WriteAllText($guard,'')
    Assert-SpecRefused { & $start @launch } 'Vault restore'
    if ($global:ran) { throw 'Invalid or redirected vault allowed startup.' }
    [IO.File]::Move($guard,"$guard.held")
    $original = [IO.File]::ReadAllText($settings)
    [IO.File]::WriteAllText($settings,$original.Replace('_lastexit_','other'))
    Assert-SpecRefused { & $start @launch } 'Invalid managed startup'
    [IO.File]::WriteAllText($settings,$original)
    [IO.File]::WriteAllText($boot,$bootConfig.Replace('BepInEx.Preloader.dll','other.dll'))
    Assert-SpecRefused { & $start @launch } 'Doorstop'
    if ($global:ran) { throw 'An invalid loader was allowed to start.' }
    [IO.File]::WriteAllText($boot,$bootConfig)
    & $start @launch
    if ($global:ran.FileName -ine (Join-Path $game.root 'DSPGAME.exe') -or $global:ran.UseShellExecute -or
        $global:ran.Arguments -cne ('"-batchmode" "-nographics" "-nebula-server" "-ups" "75" "-logFile" "{0}" "-load" "_lastexit_"' -f $game.logFile)) {
        throw 'Unexpected simulated game command.'
    }
    $review = & $installer -ConfigPath $configFile -Rollback
    if (!$review.removeTask -or $review.retireFiles -ne 3 -or !$review.detachSaveLink) { throw 'Unsafe rollback preview.' }
    $global:queued.Description = 'foreign'
    Assert-SpecRefused { & $installer -ConfigPath $configFile -Rollback -Apply } 'exact on-demand task'
    $global:queued.Description = 'DYSON_CONTROL_MANAGED_GAME_START_V1'
    $path = [IO.File]::ReadAllText($foreign)
    [IO.File]::WriteAllText($foreign,'changed')
    Assert-SpecRefused { & $installer -ConfigPath $configFile -Rollback -Apply } 'file changed'
    [IO.File]::WriteAllText($foreign,$path)
    $cfg = Join-Path $game.root 'BepInEx\config\org.zhuguang.dsp.bridge.cfg'
    $entries = [IO.File]::ReadAllLines($cfg)
    $formatted = @('## Test plugin config', '', '[Bridge]', '# description', $entries[1], $entries[3], $entries[2], '') -join [Environment]::NewLine
    [IO.File]::WriteAllText($cfg,($formatted + $entries[1]))
    Assert-SpecRefused { & $installer -ConfigPath $configFile -Rollback -Apply } 'configuration changed'
    [IO.File]::WriteAllText($cfg,$formatted.Replace($game.bridgeDirectory,'different'))
    Assert-SpecRefused { & $installer -ConfigPath $configFile -Rollback -Apply } 'configuration changed'
    [IO.File]::WriteAllText($cfg,$formatted)
    $review = & $installer -ConfigPath $configFile -Rollback
    if (!$review.formattedConfig -or !$global:queued) { throw 'Expected a verified, reformatted configuration.' }
    $answers.Enqueue('2')
    $answers.Enqueue('INSTALL')
    & $front -ConfigPath $configFile -Root $root
    if ($answers.Count -or !$global:queued) { throw 'Rollback accepted unrelated confirmation.' }
    $answers.Enqueue('2')
    $answers.Enqueue('ROLLBACK')
    & $front -ConfigPath $configFile -Root $root
    if ($answers.Count -or $global:queued -or !(Test-Path -LiteralPath $game.bridgeSecretFile) -or
        (Test-Path -LiteralPath $foreign) -or [IO.File]::ReadAllText($side) -cne 'fixture') { throw 'Unsafe rollback.' }
    $kept = @(Get-ChildItem -LiteralPath ([IO.Path]::GetDirectoryName($cfg)) -Filter 'retired-*.cfg.bak' -File)
    if ($kept.Count -ne 1 -or [IO.File]::ReadAllText($kept[0].FullName) -cne $formatted) { throw 'Formatting was not preserved.' }
    Write-Output 'Verified path limits, preview, safeguards, installation, actual host probe, inert game arguments and rollback.'
}
