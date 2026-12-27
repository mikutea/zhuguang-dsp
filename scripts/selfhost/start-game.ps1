#requires -Version 5.1
# Adapted from Dyson Control 0.1.7. The installer prepares the binding once.
# This on-demand action never edits paths, updates plugins or repairs permissions.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GameRoot,
    [Parameter(Mandatory)][string]$SaveDirectory,
    [Parameter(Mandatory)][string]$SettingsPath,
    [Parameter(Mandatory)][string]$LogFile,
    [Parameter(Mandatory)][ValidateSet('AboveNormal')][string]$ProcessPriority
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'path-policy.ps1')
$homeDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if ($SettingsPath -ine (Join-Path $homeDir 'game-startup\settings.json')) { throw 'Unexpected settings file.' }
$installed = Read-DysonJson (Join-Path $homeDir 'installed.json') 4096
$plan = Read-DysonJson (Join-Path $homeDir 'plan.json') 4096
if ($installed.schema -ne 1 -or $installed.id -cne $plan.id -or $installed.identity -cne $plan.identity -or
    $installed.dataDir -isnot [string] -or $installed.dataDir -ine $plan.dataDir -or
    $installed.configFile -isnot [string] -or $installed.configFile -ine $plan.configFile -or
    [IO.Path]::GetFileName($installed.configFile) -cne $installed.configFile) {
    throw 'Invalid installed vault binding.'
}
# Keep the game task arguments unchanged. The protected installation record
# pins the data directory even when the task is called without a running panel.
function Assert-CurrentVault {
    $file = [IO.Path]::Combine([IO.Path]::GetDirectoryName($homeDir),$installed.configFile)
    $cfg = Read-DysonJson $file 262144
    if ($cfg.mode -cne 'windows' -or $cfg.dataDir -isnot [string] -or $cfg.dataDir -ine $installed.dataDir -or
        $cfg.game.root -ine $GameRoot -or $cfg.game.saveDirectory -ine $SaveDirectory -or $cfg.game.logFile -ine $LogFile) {
        throw 'The managed vault or game binding changed. Verify the original private configuration.'
    }
    Assert-DysonVaultClear $installed.dataDir
}
Assert-CurrentVault
Assert-DysonPath (Join-Path $homeDir 'save-restore\active') New
$settings = Read-DysonJson $SettingsPath 4096
if (($settings.PSObject.Properties.Name | Sort-Object) -join ',' -cne 'saveName,schema,targetUps' -or
    $settings.schema -ne 1 -or $settings.saveName -cne '_lastexit_' -or
    ($settings.targetUps -isnot [int] -and $settings.targetUps -isnot [long]) -or
    $settings.targetUps -lt 10 -or $settings.targetUps -gt 240) { throw 'Invalid managed startup settings.' }

$exe = Join-Path $GameRoot 'DSPGAME.exe'
Assert-DysonPath $exe File
Assert-DysonLoader $GameRoot
Assert-DysonPath (Join-Path $GameRoot 'BepInEx\plugins\dyson-control\DysonControlBridge.dll') File
Assert-DysonPath (Join-Path $GameRoot 'BepInEx\config\org.zhuguang.dsp.bridge.cfg') File
Assert-DysonSeparate @($GameRoot, $SaveDirectory, $homeDir, [IO.Path]::GetDirectoryName($LogFile))
Assert-DysonLog $LogFile
Assert-DysonBinding $GameRoot $homeDir $SaveDirectory
Assert-DysonWorld $SaveDirectory
Assert-DysonSteam
Assert-DysonStopped

$info = [Diagnostics.ProcessStartInfo]::new()
$info.FileName = $exe
$info.WorkingDirectory = $GameRoot
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.Arguments = '"-batchmode" "-nographics" "-nebula-server" "-ups" "{0}" "-logFile" "{1}" "-load" "_lastexit_"' -f $settings.targetUps,$LogFile
Assert-CurrentVault
$process = [Diagnostics.Process]::Start($info)
if (!$process) { throw 'The server did not return a process handle.' }
try {
    try { $process.PriorityClass = [Diagnostics.ProcessPriorityClass]::AboveNormal }
    catch { Write-Warning 'Priority unavailable. Keeping the game running with its current priority.' }
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw 'Game exited with an error. Check the private server log.' }
} finally { $process.Dispose() }
