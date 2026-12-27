import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { HostOptions } from '../../shared/host.js'
import { check, HostError } from './io.js'

export type WindowsOptions = Extract<HostOptions, { mode: 'windows' }>

const reading = z.object({
  at: z.number().int().positive(),
  proc: z
    .object({
      pid: z.number().int().positive(),
      started: z.number().int().positive(),
      cpuMs: z.number().nonnegative(),
      memory: z.number().nonnegative(),
      save: z
        .string()
        .min(1)
        .max(120)
        .regex(/^[^\x00-\x1f\\/:*?"<>|]+$/u)
        .nullable()
    })
    .nullable(),
  taskReady: z.boolean(),
  taskManaged: z.boolean(),
  taskBusy: z.boolean(),
  steamSession: z.boolean(),
  bridgeBound: z.boolean(),
  legacyRestore: z.boolean(),
  cores: z.number().int().positive(),
  network: z
    .array(
      z.object({
        id: z.string().min(1),
        rx: z.number().int().nonnegative(),
        tx: z.number().int().nonnegative()
      })
    )
    .nullable()
})
export type Reading = z.infer<typeof reading>
export type Probe = (start: boolean, signal?: AbortSignal, checkTask?: boolean) => Promise<Reading>

// The task owner marker alone is insufficient. Accept only the configured launcher layout.
export const taskPattern = String.raw`^\s*-NoLogo\s+-NoProfile\s+-NonInteractive\s+-ExecutionPolicy\s+Bypass\s+-File\s+"(?<script>[^"]+\\scripts\\windows\\start-game\.ps1)"\s+-GameRoot\s+"(?<root>[^"]+)"\s+-SaveDirectory\s+"(?<save>[^"]+)"\s+-SettingsPath\s+"(?<settings>[^"]+\\game-startup\\settings\.json)"\s+-LogFile\s+"(?<log>[^"]+)"\s+-ProcessPriority\s+AboveNormal\s*$`

// Static PowerShell 5.1 program. Config values are data in a private child environment,
// never command fragments. Do not emit command lines, credentials or task definitions.
export const hostProbeProgram = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$cfg = $env:DYSON_LOCAL_PROBE | ConvertFrom-Json
$globalShares = @{}
$badShares = @{}
if (Get-Command -Name Get-SmbGlobalMapping -ErrorAction SilentlyContinue) {
  try {
    foreach ($mapping in @(Get-SmbGlobalMapping -ErrorAction Stop)) {
      $drive = ([string]$mapping.LocalPath).TrimEnd('\')
      if ($drive -notmatch '^[A-Za-z]:$') { continue }
      $remote = ([string]$mapping.RemotePath).TrimEnd('\')
      if ($globalShares.ContainsKey($drive) -or $remote -notmatch '^\\\\[^\\]+\\[^\\]+' -or
          [string]$mapping.Status -notin @('OK','0')) { $badShares[$drive] = $true; continue }
      $globalShares[$drive] = $remote
    }
  } catch { $globalShares.Clear() }
}
function Resolve-HostIdentityPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path) -or $path -notmatch '^(?:[A-Za-z]:\\|\\\\)') { throw 'No absolute path' }
  if ($path.StartsWith('\\?\UNC\', [StringComparison]::OrdinalIgnoreCase)) { $path = '\\' + $path.Substring(8) }
  elseif ($path.StartsWith('\\?\', [StringComparison]::OrdinalIgnoreCase)) { $path = $path.Substring(4) }
  $value = [IO.Path]::GetFullPath($path).TrimEnd('\')
  if ($value -match '^[A-Za-z]:\\') {
    $letter = $value.Substring(0,2)
    if ($badShares[$letter]) { throw 'Ambiguous SMB drive' }
    $remote = $globalShares[$letter]
    if ($remote) { $value = $remote + $value.Substring(2) }
    elseif ([IO.DriveInfo]::new($value.Substring(0,3)).DriveType -ne [IO.DriveType]::Fixed) {
      throw 'Missing verified global mapping'
    }
  } elseif ($value.StartsWith('\\')) {
    foreach ($drive in $globalShares.Keys) {
      if (!$badShares[$drive] -and $value.StartsWith(($globalShares[$drive] + '\'), [StringComparison]::OrdinalIgnoreCase)) { return $value }
    }
    throw 'Missing verified UNC mapping'
  }
  return $value
}
function Test-HostSteamSession($principal, $game) {
  $sid = [string]$principal.UserId
  if ([string]::IsNullOrWhiteSpace($sid)) { return $false }
  if ($sid -notmatch '^S-1-[0-9]+(?:-[0-9]+)+$') {
    $sid = [Security.Principal.NTAccount]::new($sid).Translate([Security.Principal.SecurityIdentifier]).Value
  }
  foreach ($steam in @(Get-CimInstance -ClassName Win32_Process -Filter "Name='steam.exe'")) {
    if ($steam.SessionId -le 0 -or ($game -and $steam.SessionId -ne $game.SessionId)) { continue }
    $owner = Invoke-CimMethod -InputObject $steam -MethodName GetOwnerSid
    if ($owner.ReturnValue -eq 0 -and $owner.Sid -eq $sid) { return $true }
  }
  return $false
}
function Test-HostBridgeBinding {
  $plugin = [IO.Path]::Combine($cfg.root,'BepInEx\plugins\dyson-control\DysonControlBridge.dll')
  $binding = [IO.Path]::Combine($cfg.root,'BepInEx\config\org.zhuguang.dsp.bridge.cfg')
  foreach ($path in @($plugin, $binding)) {
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer -or $item.Length -le 0 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  }
  if ($item.Length -gt 65536) { return $false }
  $inSection = $false
  $expectedFields = @{ ControlDirectory = $cfg.bridge; SecretFile = $cfg.key; ExpectedSaveDirectory = $cfg.save }
  $seen = @{}
  foreach ($line in @(Get-Content -LiteralPath $binding -Encoding UTF8)) {
    if ($line -match '^\s*\[([^\]]+)\]\s*$') { $inSection = $Matches[1] -ceq 'Bridge'; continue }
    if (!$inSection -or $line -notmatch '^\s*(ControlDirectory|SecretFile|ExpectedSaveDirectory)\s*=\s*(.+?)\s*$') { continue }
    $field = $Matches[1]
    $value = $Matches[2]
    if ($seen.ContainsKey($field) -or (Resolve-HostIdentityPath $value) -ne (Resolve-HostIdentityPath $expectedFields[$field])) { return $false }
    $seen[$field] = $true
  }
  return $seen.Count -eq $expectedFields.Count
}
$exe = Get-Item -LiteralPath ([IO.Path]::Combine($cfg.root, 'DSPGAME.exe')) -Force
if ($exe.PSIsContainer -or ($exe.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid executable' }
$expected = Resolve-HostIdentityPath $exe.FullName
$proc = $null
$game = $null
foreach ($candidate in @(Get-CimInstance -ClassName Win32_Process -Filter "Name='DSPGAME.exe'")) {
  if ((Resolve-HostIdentityPath $candidate.ExecutablePath) -ne $expected) { continue }
  if ($null -ne $proc -or $candidate.CommandLine -notmatch '(?:^|\s)"?-nebula-server"?(?=\s|$)') { throw 'Ambiguous game' }
  $observed = Get-Process -Id $candidate.ProcessId
  $game = $candidate
  if ((Resolve-HostIdentityPath $observed.Path) -ne $expected) { throw 'Changed process' }
  $started = ([DateTimeOffset]$observed.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
  if ([Math]::Abs($started - ([DateTimeOffset]$candidate.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds()) -gt 1) { throw 'Changed process' }
  $save = $null
  if ($candidate.CommandLine -match '(?:^|\s)"?-load"?\s+(?:"([^"]+)"|(\S+))') {
    $save = [string]$Matches[1] + [string]$Matches[2]
  }
  $proc = @{ pid = $observed.Id; started = $started; cpuMs = $observed.TotalProcessorTime.TotalMilliseconds;
             memory = $observed.WorkingSet64; save = $save }
}
$taskReady = $false
$taskManaged = $false
$taskBusy = $false
$steamSession = $false
$bridgeBound = $false
$legacyRestore = $false
if ($null -eq $proc -or $cfg.checkTask) {
  try {
    $tasks = @(Get-ScheduledTask -TaskName $cfg.task -TaskPath '\' | Where-Object { $_.TaskName -ceq $cfg.task })
    if ($tasks.Count -ne 1) { throw 'Missing task' }
    $task = $tasks[0]
    $taskBusy = $task.State -in @('Running','Queued')
    $actions = @($task.Actions)
    if ($task.Description -cne 'DYSON_CONTROL_MANAGED_GAME_START_V1' -or $task.State -notin @('Ready','Running') -or
        $actions.Count -ne 1 -or $task.Principal.RunLevel -ne 'Limited' -or $task.Principal.LogonType -ne 'Interactive' -or
        $task.Settings.AllowDemandStart -eq $false -or $task.Settings.MultipleInstances -ne 'IgnoreNew') { throw 'Unmanaged task' }
    $action = $actions[0]
    $ps = [IO.Path]::Combine($env:SystemRoot, 'System32\WindowsPowerShell\v1.0\powershell.exe')
    if ($action.Execute -ne $ps -or (Resolve-HostIdentityPath $action.WorkingDirectory) -ne (Resolve-HostIdentityPath $cfg.root)) { throw 'Unexpected host' }
    $pattern = '${taskPattern}'
    $parsed = [regex]::Match($action.Arguments,$pattern,[Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if (!$parsed.Success) { throw 'Unexpected task arguments' }
    $launcher = $parsed.Groups['script'].Value
    $settingsPath = $parsed.Groups['settings'].Value
    $priorData = [IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($settingsPath))
    if ($settingsPath -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($settingsPath) -ne $settingsPath) { throw 'Invalid settings path' }
    $legacyRestore = Test-Path -LiteralPath ([IO.Path]::Combine($priorData,'save-restore\active'))
    if ($legacyRestore) { throw 'Unfinished legacy restore' }
    $policy = [IO.Path]::Combine([IO.Path]::GetDirectoryName($launcher), 'path-policy.ps1')
    foreach ($path in @($launcher, $policy, $settingsPath)) {
      if (![IO.Path]::IsPathRooted($path) -or [IO.Path]::GetFullPath($path) -ne $path) { throw 'Invalid task path' }
      $item = Get-Item -LiteralPath $path -Force
      if ($item.PSIsContainer -or $item.Length -le 0 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid task file' }
    }
    if ($item.Length -lt 2 -or $item.Length -gt 4096) { throw 'Invalid startup settings' }
    $settings = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ((($settings.PSObject.Properties.Name | Sort-Object) -join ',') -ne 'saveName,schema,targetUps' -or
        $settings.schema -ne 1 -or $settings.saveName -isnot [string] -or $settings.saveName -cne '_lastexit_' -or
        ($settings.targetUps -isnot [int] -and $settings.targetUps -isnot [long]) -or
        $settings.targetUps -lt 10 -or $settings.targetUps -gt 240) { throw 'Invalid startup settings' }
    $taskManaged = ((Resolve-HostIdentityPath $parsed.Groups['root'].Value) -eq (Resolve-HostIdentityPath $cfg.root)) -and
                 ((Resolve-HostIdentityPath $parsed.Groups['save'].Value) -eq (Resolve-HostIdentityPath $cfg.save)) -and
                 ((Resolve-HostIdentityPath $parsed.Groups['log'].Value) -eq (Resolve-HostIdentityPath $cfg.log))
    if ($taskManaged) {
      foreach ($ext in @('dsv','server','moddsv')) {
        $member = [IO.Path]::Combine($cfg.save, ('_lastexit_.' + $ext))
        if ($ext -eq 'moddsv' -and !(Test-Path -LiteralPath $member)) { continue }
        $item = Get-Item -LiteralPath $member -Force
        if ($item.PSIsContainer -or $item.Length -le 0 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid save group' }
      }
      try { $steamSession = Test-HostSteamSession $task.Principal $game } catch { $steamSession = $false }
      try { $bridgeBound = Test-HostBridgeBinding } catch { $bridgeBound = $false }
    }
    $taskReady = $taskManaged -and $steamSession -and $bridgeBound -and $task.State -eq 'Ready' -and $null -eq $proc
  } catch { $taskReady = $false; $taskManaged = $false }
}
if ($cfg.start) {
  if (!$taskReady -or !$taskManaged -or $null -ne $proc) { throw 'Start refused' }
  Start-ScheduledTask -InputObject $task
}
$adapters = $null
try {
  $adapters = @(foreach ($adapter in @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })) {
    $counts = @(Get-NetAdapterStatistics -Name ([Management.Automation.WildcardPattern]::Escape([string]$adapter.Name)) -ErrorAction Stop)
    if ($counts.Count -ne 1) { throw 'Ambiguous adapter' }
    $counts = $counts[0]
    if ($null -eq $counts.ReceivedBytes -or $null -eq $counts.SentBytes) { throw 'Missing counters' }
    @{ id = [string]$adapter.InterfaceGuid; rx = $counts.ReceivedBytes; tx = $counts.SentBytes }
  })
} catch { $adapters = $null }
@{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); proc = $proc; taskReady = $taskReady; taskManaged = $taskManaged;
   taskBusy = $taskBusy; steamSession = $steamSession; bridgeBound = $bridgeBound; legacyRestore = $legacyRestore;
   cores = [Environment]::ProcessorCount; network = $adapters } | ConvertTo-Json -Depth 4 -Compress
`

// A read can lose the process between the CIM snapshot and Get-Process.
// Keep observation errors distinct from action failures and invalid save paths.
export class ProbeReadError extends HostError {}

const run = promisify(execFile)
export function windowsProbe(options: WindowsOptions, checkTask = false): Probe {
  check(process.platform === 'win32' && process.env.SystemRoot, '真实宿主仅支持 Windows。')
  check(/^[^\\/:*?"<>|\[\]\x00-\x1f]{1,220}$/u.test(options.startTaskName), '启动任务名称无效。')
  const executable = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const config = {
    root: options.root,
    save: options.saveDirectory,
    log: options.logFile,
    task: options.startTaskName,
    bridge: options.bridgeDirectory,
    key: options.bridgeSecretFile
  }
  return async (start, signal, inspectTask = checkTask) => {
    try {
      const { stdout } = await run(
        executable,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', hostProbeProgram],
        {
          windowsHide: true,
          timeout: 25_000,
          maxBuffer: 256 * 1024,
          signal,
          env: {
            ...process.env,
            DYSON_LOCAL_PROBE: JSON.stringify({ ...config, start, checkTask: inspectTask })
          }
        }
      )
      return reading.parse(JSON.parse(stdout))
    } catch {
      signal?.throwIfAborted()
      if (start) throw new HostError('未确认启动任务已执行，请核对任务归属、配置及进程。')
      throw new ProbeReadError('无法确认受管游戏进程，请核对路径、权限和多实例状态。')
    }
  }
}
