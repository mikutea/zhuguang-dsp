# Windows PowerShell 5.1. All mutations are called only after the explicit
# install/rollback decision. No startup triggers, saved passwords or elevation.
function Get-DysonTask([string]$Name) {
    try { $found = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -ieq $Name }) }
    catch {
        # A new host may have no root-level tasks. Access errors still fail closed.
        if ($_.CategoryInfo.Category -eq 'ObjectNotFound' -and
            $_.FullyQualifiedErrorId -like 'CmdletizationQuery_NotFound_TaskPath,*') { return }
        throw
    }
    if ($found.Count -gt 1) { throw 'Ambiguous task identity.' }
    if ($found.Count) { return $found[0] }
}

function New-DysonTaskSpec([object]$Game, [string]$HostRoot) {
    $launcher = Join-Path $HostRoot 'scripts\windows\start-game.ps1'
    $settings = Join-Path $HostRoot 'game-startup\settings.json'
    $arguments = @(
        '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass',
        ('-File "{0}"' -f $launcher),
        ('-GameRoot "{0}"' -f $Game.root),
        ('-SaveDirectory "{0}"' -f $Game.saveDirectory),
        ('-SettingsPath "{0}"' -f $settings),
        ('-LogFile "{0}"' -f $Game.logFile),
        '-ProcessPriority AboveNormal'
    ) -join ' '
    $user = [Security.Principal.WindowsIdentity]::GetCurrent()
    return [pscustomobject]@{
        name = $Game.startTaskName
        marker = 'DYSON_CONTROL_MANAGED_GAME_START_V1'
        execute = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        arguments = $arguments
        root = $Game.root
        user = $user.Name
        sid = $user.User.Value
    }
}

function Register-DysonTask([object]$Spec) {
    $action = New-ScheduledTaskAction -Execute $Spec.execute -Argument $Spec.arguments -WorkingDirectory $Spec.root
    $principal = New-ScheduledTaskPrincipal -UserId $Spec.user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $task = New-ScheduledTask -Action $action -Principal $principal -Settings $settings -Description $Spec.marker
    if (Get-DysonTask $Spec.name) { throw 'The task appeared during setup. No task was replaced.' }
    $null = Register-ScheduledTask -TaskPath '\' -TaskName $Spec.name -InputObject $task -ErrorAction Stop
}

function Assert-DysonTask([object]$Spec, [object]$Task) {
    if (!$Task -or $Task.TaskName -cne $Spec.name -or $Task.Description -cne $Spec.marker -or $Task.State -ne 'Ready' -or
        $Task.Triggers -or @($Task.Actions).Count -ne 1 -or $Task.Actions[0].Execute -ine $Spec.execute -or
        $Task.Actions[0].Arguments -cne $Spec.arguments -or $Task.Actions[0].WorkingDirectory -ine $Spec.root -or
        $Task.Principal.LogonType -ne 'Interactive' -or $Task.Principal.RunLevel -ne 'Limited' -or
        $Task.Settings.MultipleInstances -ne 'IgnoreNew' -or !$Task.Settings.AllowDemandStart) {
        throw 'Cannot verify the exact on-demand task. Inspect Task Scheduler before continuing.'
    }
    $identity = [string]$Task.Principal.UserId
    if ($identity -ne $Spec.sid) {
        $identity = [Security.Principal.NTAccount]::new($identity).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($identity -ne $Spec.sid) { throw 'The game task belongs to another account.' }
}

function New-DysonSecurity([switch]$Directory) {
    $acl = if ($Directory) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
    $acl.SetAccessRuleProtection($true,$false)
    $inherit = if ($Directory) { 'ObjectInherit,ContainerInherit' } else { 'None' }
    foreach ($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')) {
        $id = [Security.Principal.SecurityIdentifier]::new($sid)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl',$inherit,'None','Allow'))
    }
    return $acl
}

function New-DysonPrivateDirectory([string]$Path) {
    Assert-DysonPath $Path New
    $parent = [IO.Path]::GetDirectoryName($Path)
    Assert-DysonPath $parent Directory
    # CreateDirectory can silently adopt an existing directory. Move a protected
    # empty sibling into place so a competing creator always causes a refusal.
    $stage = Join-Path $parent ('.host-' + [guid]::NewGuid().ToString('N'))
    Assert-DysonPath $stage New
    $null = [IO.Directory]::CreateDirectory($stage, (New-DysonSecurity -Directory))
    try {
        Assert-DysonPath $stage Directory
        if (!(Get-Acl -LiteralPath $stage).AreAccessRulesProtected) { throw 'Cannot protect private directory.' }
        [IO.Directory]::Move($stage,$Path)
    } catch {
        Assert-DysonPath $stage Directory
        [IO.Directory]::Delete($stage,$false)
        throw
    }
    Assert-DysonPath $Path Directory
}

function New-DysonKey([string]$File) {
    $parent = [IO.Path]::GetDirectoryName($File)
    if (!(Test-Path -LiteralPath $parent)) { New-DysonPrivateDirectory $parent }
    Assert-DysonPath $parent Directory
    # Apply the security descriptor at creation. Never write to an inherited file
    # first, and never rotate or relax an existing key.
    $stream = [IO.FileStream]::new($File,'CreateNew',[Security.AccessControl.FileSystemRights]::FullControl,
        'None',4096,'None',(New-DysonSecurity))
    try {
        $bytes = [byte[]]::new(32)
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $text = [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
        $encoded = [Text.Encoding]::ASCII.GetBytes($text)
        $stream.Write($encoded,0,$encoded.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
}

function Assert-DysonKey([string]$File) {
    Assert-DysonPath $File File
    $acl = Get-Acl -LiteralPath $File
    $allowed = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) {
        throw 'The Bridge key is owned by another identity. No permissions were changed.'
    }
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) {
            throw 'The Bridge key grants access to another identity. No permissions were changed.'
        }
    }
    if ([IO.FileInfo]::new($File).Length -gt 2048 -or
        [IO.File]::ReadAllText($File,[Text.UTF8Encoding]::new($false,$true)).Trim() -notmatch '^[^\r\n\x00]{32,512}$') {
        throw 'Invalid Bridge key. No key was replaced.'
    }
}
