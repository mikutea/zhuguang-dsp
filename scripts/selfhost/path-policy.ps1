# Local self-host installation. Existing managed/SMB hosts keep their own launcher.
# The verifier and the installed launcher must agree on the same physical paths.
function Assert-DysonPath([string]$Path, [ValidateSet('Directory','File','New','Optional')][string]$Kind) {
    if ($Path -notmatch '^[a-z]:\\.' -or $Path.Substring(3) -match '[:*?"<>|/%\x00-\x1f]' -or
        [IO.Path]::GetFullPath($Path) -ine $Path -or $Path.Length -gt 247) {
        throw 'Use normalized absolute local paths, without environment variables or trailing separators.'
    }
    $part = $Path.Substring(0,3)
    $drive = [IO.DriveInfo]::new($part)
    if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { throw 'Use a local NTFS drive.' }
    $names = $Path.Substring(3).Split('\')
    # A missing parent must not hide a reserved name further down a new path.
    foreach ($name in $names) {
        if (!$name -or $name -match '[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)') { throw 'Invalid path component.' }
    }
    foreach ($name in $names) {
        $part = [IO.Path]::Combine($part, $name)
        try { $entry = Get-Item -LiteralPath $part -Force -ErrorAction Stop }
        catch [Management.Automation.ItemNotFoundException] {
            if ($Kind -in @('New','Optional')) { return }
            throw 'A required self-host path is missing. Check the paths in the private configuration.'
        }
        if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (!$entry.PSIsContainer -and $part -ine $Path)) { throw 'Links and invalid parent paths are not allowed.' }
    }
    if ($Kind -eq 'New') { throw 'An installation target already exists. Nothing will be replaced.' }
    if ($Kind -eq 'Directory' -and !$entry.PSIsContainer) { throw 'An ordinary directory is required.' }
    if ($Kind -eq 'File' -and ($entry.PSIsContainer -or $entry.Length -le 0 -or $entry.LinkType -eq 'HardLink')) {
        throw 'A non-empty, unlinked file is required.'
    }
}

function Assert-DysonSeparate([string[]]$Roots) {
    for ($i = 0; $i -lt $Roots.Count; $i++) {
        $a = $Roots[$i] + '\'
        for ($j = 0; $j -lt $i; $j++) {
            $b = $Roots[$j] + '\'
            if ($a.StartsWith($b,[StringComparison]::OrdinalIgnoreCase) -or $b.StartsWith($a,[StringComparison]::OrdinalIgnoreCase)) {
                throw 'Game, saves, logs, host, key and panel data paths must be separate.'
            }
        }
    }
}

function Read-DysonJson([string]$File, [long]$MaxBytes) {
    Assert-DysonPath $File File
    if ([IO.FileInfo]::new($File).Length -gt $MaxBytes) { throw 'JSON file size limit exceeded.' }
    try { return ([IO.File]::ReadAllText($File, [Text.UTF8Encoding]::new($false,$true)) | ConvertFrom-Json) }
    catch { throw 'Expected a valid private UTF-8 JSON file.' }
}

# The current vault journal is rooted in the panel's dataDir, not in Host.
# Reject all entries (including empty files and links) and unreadable paths.
function Assert-DysonVaultClear([string]$DataDirectory) {
    try {
        Assert-DysonPath $DataDirectory Directory
        Assert-DysonPath ([IO.Path]::Combine($DataDirectory,'vault','vault-restore.json')) New
    } catch {
        throw 'Vault restore pending or not verifiable. Let the panel recover first. Do not remove the journal.'
    }
}

function Assert-DysonWorld([string]$SaveDirectory) {
    Assert-DysonPath $SaveDirectory Directory
    Assert-DysonPath (Join-Path $SaveDirectory '.dyson-fixture-v1.json') New
    foreach ($extension in @('dsv','server','moddsv')) {
        $member = Join-Path $SaveDirectory ('_lastexit_.' + $extension)
        if ($extension -eq 'moddsv') {
            Assert-DysonPath $member Optional
            if (!(Test-Path -LiteralPath $member)) { continue }
        }
        Assert-DysonPath $member File
    }
}

function Assert-DysonLoader([string]$GameRoot) {
    # A player-side Doorstop installation may intentionally be disabled or
    # target another profile. Do not let that configuration start this world.
    $ini = Join-Path $GameRoot 'doorstop_config.ini'
    Assert-DysonPath $ini File
    if ([IO.FileInfo]::new($ini).Length -gt 65536) { throw 'Unexpected Doorstop configuration size.' }
    $options = @{}
    foreach ($raw in [IO.File]::ReadAllLines($ini,[Text.UTF8Encoding]::new($false,$true))) {
        $line = $raw.Trim()
        if (!$line -or $line -match '^[;#]|^\[[a-z0-9_]+\]$') { continue }
        if ($line -notmatch '^([a-z0-9_]+)\s*=\s*(.*)$') { throw 'Unexpected Doorstop configuration.' }
        $name = $Matches[1].Replace('_','')
        $value = $Matches[2].Trim()
        if ($options.ContainsKey($name) -or ($name -ine 'targetassembly' -and $value -notmatch '^(true|false|0|1)?$')) {
            throw 'Review duplicate or redirected Doorstop options.'
        }
        $options[$name] = $value
    }
    if ($options['enabled'] -notin @('true','1') -or
        ([string]$options['targetassembly']).Replace('\','/') -notmatch '^(\./)?BepInEx/core/BepInEx\.Preloader\.dll$') {
        throw 'Doorstop must enable the local BepInEx preloader.'
    }
    foreach ($file in @('winhttp.dll','BepInEx\core\BepInEx.dll','BepInEx\core\BepInEx.Preloader.dll',
            'BepInEx\plugins\nebula-NebulaMultiplayerModApi\NebulaAPI.dll')) {
        Assert-DysonPath (Join-Path $GameRoot $file) File
    }
    $nebula = Join-Path $GameRoot 'BepInEx\plugins\nebula-NebulaMultiplayerMod'
    foreach ($file in @('NebulaNetwork.dll','NebulaModel.dll','NebulaWorld.dll','NebulaPatcher.dll','websocket-sharp.dll')) {
        Assert-DysonPath (Join-Path $nebula $file) File
    }
}

function Assert-DysonStopped {
    if (@(Get-CimInstance -ClassName Win32_Process -Filter "Name='DSPGAME.exe'" -ErrorAction Stop).Count) {
        throw 'Close DSP normally before configuring or starting the dedicated game. No process was stopped.'
    }
}

function Assert-DysonSteam {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    if ($session -le 0) { throw 'Use the interactive Steam account.' }
    foreach ($steam in @(Get-CimInstance -ClassName Win32_Process -Filter "Name='steam.exe'" -ErrorAction Stop)) {
        if ($steam.SessionId -ne $session) { continue }
        $owner = Invoke-CimMethod -InputObject $steam -MethodName GetOwnerSid -ErrorAction Stop
        if ($owner.ReturnValue -eq 0 -and $owner.Sid -eq $sid) { return }
    }
    throw 'Sign into Steam in this interactive Windows session first.'
}

function Assert-DysonLog([string]$LogFile) {
    Assert-DysonPath ([IO.Path]::GetDirectoryName($LogFile)) Directory
    if ([IO.Path]::GetExtension($LogFile) -ine '.log') { throw 'Use a dedicated .log file.' }
    Assert-DysonPath $LogFile Optional
    if (Test-Path -LiteralPath $LogFile) {
        $item = Get-Item -LiteralPath $LogFile -Force
        if ($item.PSIsContainer -or $item.LinkType -eq 'HardLink') { throw 'Unsafe log target.' }
    }
}

function Assert-DysonBinding([string]$GameRoot, [string]$HostRoot, [string]$SaveDirectory) {
    $binding = Join-Path $GameRoot 'Configs\path.txt'
    $documents = Join-Path $HostRoot 'documents'
    $alias = Join-Path $documents 'Dyson Sphere Program\Save'
    Assert-DysonPath $binding File
    Assert-DysonPath ([IO.Path]::GetDirectoryName($alias)) Directory
    if ([IO.FileInfo]::new($binding).Length -gt 4096 -or [IO.File]::ReadAllText($binding).Trim() -ine $documents) {
        throw 'Unexpected DSP document root. No automatic rebinding is allowed.'
    }
    Assert-DysonSaveLink $alias $SaveDirectory
}

function Assert-DysonSaveLink([string]$AliasPath, [string]$SaveDirectory) {
    Assert-DysonPath ([IO.Path]::GetDirectoryName($AliasPath)) Directory
    Assert-DysonPath $SaveDirectory Directory
    $item = Get-Item -LiteralPath $AliasPath -Force -ErrorAction Stop
    if (!$item.PSIsContainer -or $item.LinkType -ne 'Junction' -or @($item.Target).Count -ne 1 -or
        [string]@($item.Target)[0] -ine $SaveDirectory) { throw 'Unexpected physical save directory.' }
}
