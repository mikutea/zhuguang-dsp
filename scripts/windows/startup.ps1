# Only manage the panel's exact task. The game task is never passed to a mutating cmdlet.
$panelTaskName = 'Dyson Control Next'
$panelTaskMarker = 'DYSON_CONTROL_NEXT_LOCAL_PANEL_V1'

function New-PanelLaunch([string]$Folder, [string]$Node, [string]$Config, [object]$Settings, [string]$Version) {
    $entry = Get-PanelFile ([IO.Path]::Combine($Folder, 'dist\server\index.js'))
    $hostHeader = '127.0.0.1:' + [string]$Settings.port
    if ($Settings.PSObject.Properties['publicOrigin']) {
        $origin = [Uri]$Settings.publicOrigin
        Assert-PanelCondition ($origin.Scheme -eq 'https' -and $origin.AbsolutePath -eq '/' -and !$origin.UserInfo) 'Invalid public origin.'
        $hostHeader = $origin.Authority
    }
    return [pscustomobject]@{ folder = $Folder; node = $Node; version = $Version; port = [int]$Settings.port
        hostHeader = $hostHeader; arguments = ('"{0}" --config "{1}"' -f $entry, $Config) }
}

function Get-OwnedPanelTask([object]$Expected) {
    $tasks = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -eq $panelTaskName })
    if (!$tasks.Count) { return $null }
    Assert-PanelCondition ($tasks.Count -eq 1 -and $null -ne $Expected) 'Existing startup task does not belong to this installation.'
    $task = $tasks[0]
    $actions = @($task.Actions)
    $principal = [string]$task.Principal.UserId
    if ($principal -ne 'S-1-5-19') {
        $principal = [Security.Principal.NTAccount]::new($principal).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    Assert-PanelCondition ($task.Description -ceq $panelTaskMarker -and $actions.Count -eq 1 -and
        $actions[0].Execute -ieq $Expected.node -and $actions[0].Arguments -ceq $Expected.arguments -and
        $actions[0].WorkingDirectory -ieq $Expected.folder -and $task.Principal.RunLevel -eq 'Limited' -and
        $principal -eq 'S-1-5-19' -and $task.Principal.LogonType -eq 'ServiceAccount') 'Panel task identity changed. No task was replaced.'
    return $task
}

function Wait-PanelHealthy([object]$Launch) {
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    $client.DefaultRequestHeaders.Host = $Launch.hostHeader
    $until = [DateTime]::UtcNow.AddSeconds(75)
    try {
        while ([DateTime]::UtcNow -lt $until) {
            Start-Sleep -Milliseconds 900
            $task = Get-OwnedPanelTask $Launch
            if (!$task -or $task.State -ne 'Running') { continue }
            $ports = @(Get-NetTCPConnection -LocalPort $Launch.port -LocalAddress '127.0.0.1' -State Listen -ErrorAction SilentlyContinue)
            if ($ports.Count -ne 1) { continue }
            $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$ports[0].OwningProcess) -ErrorAction Stop
            if (!$owner -or $owner.ExecutablePath -ine $Launch.node -or !([string]$owner.CommandLine).EndsWith(' ' + $Launch.arguments, [StringComparison]::Ordinal)) { continue }
            try {
                $uri = 'http://127.0.0.1:' + $Launch.port + '/healthz'
                $body = $client.GetStringAsync($uri).GetAwaiter().GetResult() | ConvertFrom-Json
                $matchesBase = $body.PSObject.Properties['baseVersion'] -and $body.baseVersion -ceq $Launch.version
                if ($body.ready -is [bool] -and $body.ready -and ($body.version -ceq $Launch.version -or $matchesBase)) { return }
            } catch { continue }
        }
        throw 'Panel: Startup health verification failed.'
    } finally { $client.Dispose() }
}

function Register-PanelCandidate([object]$To, [bool]$Replace) {
    $ports = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    Assert-PanelCondition (!($ports | Where-Object { $_.Port -eq $To.port })) 'Panel port is already occupied.'
    $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited
    $action = New-ScheduledTaskAction -Execute $To.node -Argument $To.arguments -WorkingDirectory $To.folder
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
    $definition = New-ScheduledTask -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Description $panelTaskMarker
    Register-ScheduledTask -TaskPath '\' -TaskName $panelTaskName -InputObject $definition -Force:$Replace -ErrorAction Stop | Out-Null
}

function Start-PanelCandidate([object]$To) {
    $task = Get-OwnedPanelTask $To
    Assert-PanelCondition ($null -ne $task) 'Cannot verify startup task registration.'
    Start-ScheduledTask -InputObject $task -ErrorAction Stop
    Wait-PanelHealthy $To
}

function Set-PanelTask([object]$From, [object]$To) {
    $existing = Get-OwnedPanelTask $From
    if ($null -ne $From) {
        Assert-PanelCondition ($existing -and $existing.State -eq 'Ready') 'Finish jobs and stop only the existing new-panel task before maintenance.'
    }
    if ($null -eq $To) {
        if ($existing) { Unregister-ScheduledTask -InputObject $existing -Confirm:$false -ErrorAction Stop }
        return
    }
    $registered = $false
    try {
        Register-PanelCandidate $To ([bool]$existing)
        $registered = $true
        Start-PanelCandidate $To
    } catch {
        if (!$registered) { throw 'Panel: Registration failed. Check ownership and account rights before retrying.' }
        try {
            Remove-PanelCandidate $To
            if ($From) { Set-PanelTask $null $From }
        } catch { throw 'Panel: Startup failed and recovery could not be verified. Stop and inspect the installation.' }
        if ($From) { throw 'Panel: Candidate did not become healthy. Previous panel restored and verified.' }
        throw 'Panel: Candidate did not become healthy. Its startup task was removed.'
    }
}

function Remove-PanelCandidate([object]$Candidate) {
    $task = Get-OwnedPanelTask $Candidate
    Assert-PanelCondition ($null -ne $task) 'Candidate task identity is unavailable.'
    if ($task.State -eq 'Running') {
        Stop-ScheduledTask -InputObject $task -ErrorAction Stop
        $until = [DateTime]::UtcNow.AddSeconds(20)
        do {
            Start-Sleep -Milliseconds 500
            $task = Get-OwnedPanelTask $Candidate
        } while ($task.State -eq 'Running' -and [DateTime]::UtcNow -lt $until)
    }
    Assert-PanelCondition ($task.State -eq 'Ready') 'Candidate panel did not stop.'
    Unregister-ScheduledTask -InputObject $task -Confirm:$false -ErrorAction Stop
}
