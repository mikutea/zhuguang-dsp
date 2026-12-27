import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { hostProbeProgram, type Reading } from './probe.js'

// The child receives a program in which every host-facing cmdlet has been removed.
// All paths and identities are strings. No task, process, share or file is queried.
const mockNames = {
  'Get-SmbGlobalMapping': 'Read-SpecMapping',
  'Get-CimInstance': 'Read-SpecProcesses',
  'Invoke-CimMethod': 'Read-SpecOwner',
  'Get-Process': 'Read-SpecImage',
  'Get-Item': 'Read-SpecFile',
  'Get-Content': 'Read-SpecSettings',
  'Test-Path': 'Test-SpecEntry',
  'Get-ScheduledTask': 'Read-SpecTask',
  'Start-ScheduledTask': 'Submit-SpecTask',
  'Get-NetAdapterStatistics': 'Read-SpecCounters',
  'Get-NetAdapter': 'Read-SpecNetwork'
}
const mocks = String.raw`
if ($PSVersionTable.PSVersion.Major -ne 5) { throw 'Requires Windows PowerShell 5' }
$clock = [DateTime]::UtcNow.AddHours(-1)
$gameSid = 'S-1-5-21-123-456-789-1001'
function Read-SpecMapping {
  [pscustomobject]@{ LocalPath = 'Q:'; RemotePath = '\\fixture.invalid\volume'; Status = 'OK' }
  if ($cfg.duplicate) { [pscustomobject]@{ LocalPath = 'Q:'; RemotePath = '\\fixture.invalid\other'; Status = 'OK' } }
}
function Read-SpecProcesses($ClassName, $Filter) {
  if ($Filter -like '*steam.exe*') {
    [pscustomobject]@{ SessionId = 4 }
  } elseif (!$cfg.offline) {
    [pscustomobject]@{ ExecutablePath = '\\?\UNC\fixture.invalid\volume\DSP\DSPGAME.exe'; ProcessId = 731;
      CreationDate = $clock; SessionId = 4;
      CommandLine = '"Q:\DSP\DSPGAME.exe" "-batchmode" "-nographics" "-nebula-server" "-ups" "60" "-logFile" "Q:\Log\game.log" "-load" "_lastexit_"' }
  }
}
function Read-SpecOwner($InputObject, $MethodName) {
  if ($MethodName -ne 'GetOwnerSid') { throw 'Unexpected owner query' }
  [pscustomobject]@{ ReturnValue = 0; Sid = $cfg.steamOwner }
}
function Read-SpecImage($Id) {
  [pscustomobject]@{ Id = $Id; Path = 'Q:\DSP\DSPGAME.exe'; StartTime = $clock;
    TotalProcessorTime = [TimeSpan]::FromSeconds(19); WorkingSet64 = 4000000 }
}
function Read-SpecTask($TaskName, $TaskPath) {
  if ($TaskPath -ne '\') { throw 'Non-root task' }
  $ps = [IO.Path]::Combine($env:SystemRoot, 'System32\WindowsPowerShell\v1.0\powershell.exe')
  [pscustomobject]@{
    TaskName = $TaskName; Description = 'DYSON_CONTROL_MANAGED_GAME_START_V1'; State = $cfg.state
    Actions = @([pscustomobject]@{ Execute = $ps; Arguments = $cfg.command; WorkingDirectory = 'Q:\DSP' })
    Settings = [pscustomobject]@{ AllowDemandStart = $true; MultipleInstances = 'IgnoreNew' }
    Principal = [pscustomobject]@{ UserId = $gameSid; LogonType = 'Interactive'; RunLevel = 'Limited' }
  }
}
function Submit-SpecTask($InputObject) {
  if (!$cfg.offline -or $InputObject.TaskName -ne 'Spec') { throw 'Dispatch refused' }
  'submitted'
}
function Read-SpecFile($LiteralPath, [switch]$Force) {
  if ($cfg.missingSidecar -and $LiteralPath.EndsWith('.server')) { throw 'Missing' }
  [pscustomobject]@{ FullName = $LiteralPath; PSIsContainer = $false; Length = 64; Attributes = 0 }
}
function Read-SpecSettings($LiteralPath, [switch]$Raw, $Encoding) {
  if ($cfg.unreadable) { throw 'No read permission' }
  if ($LiteralPath.EndsWith('.cfg')) {
    '# BepInEx'
    '[Bridge]'
    'ControlDirectory = Q:\Bridge'
    'SecretFile = Q:\Protected\key'
    'ExpectedSaveDirectory = Q:\Save'
    if ($cfg.duplicateBinding) { 'ControlDirectory = Q:\Other' }
    return
  }
  @{ schema = 1; targetUps = 60; saveName = $cfg.saveName } | ConvertTo-Json
}
function Test-SpecEntry($LiteralPath) { return $cfg.restoring -and $LiteralPath.EndsWith('save-restore\active') }
function Read-SpecNetwork([switch]$Physical) { [pscustomobject]@{ Name = 'spec'; Status = 'Up'; InterfaceGuid = 'sample' } }
function Read-SpecCounters($Name) { [pscustomobject]@{ ReceivedBytes = 100; SentBytes = 200 } }
`
const command = String.raw`-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\Test Panel\scripts\windows\start-game.ps1" -GameRoot "Q:\DSP" -SaveDirectory "Q:\Save" -SettingsPath "C:\Spec\game-startup\settings.json" -LogFile "Q:\Log\game.log" -ProcessPriority AboveNormal`

test(
  'native PowerShell 5.1 resolves global SMB aliases, quoted server flags and the legacy task using inert command doubles',
  {
    skip: process.platform !== 'win32'
  },
  async () => {
    let program = hostProbeProgram
    for (const [name, substitute] of Object.entries(mockNames)) {
      assert(program.includes(name))
      program = program.replaceAll(name, substitute)
    }
    assert.deepEqual(
      new Set(program.match(/\b(?:Get|Invoke|Test|Start)-[A-Za-z]+\b/gu)),
      new Set(['Get-Command', 'Test-HostSteamSession', 'Test-HostBridgeBinding', 'Test-SpecEntry'])
    )
    const shell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const run = async (overrides: Record<string, unknown>) => {
      const input = {
        root: 'Q:\\DSP',
        save: 'Q:\\Save',
        log: 'Q:\\Log\\game.log',
        task: 'Spec',
        command,
        bridge: 'Q:\\Bridge',
        key: 'Q:\\Protected\\key',
        checkTask: true,
        state: 'Running',
        saveName: '_lastexit_',
        steamOwner: 'S-1-5-21-123-456-789-1001',
        ...overrides
      }
      const { stdout } = await promisify(execFile)(
        shell,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', mocks + program],
        {
          timeout: 15_000,
          windowsHide: true,
          env: { ...process.env, DYSON_LOCAL_PROBE: JSON.stringify(input) }
        }
      )
      const rows = stdout.trim().split(/\r?\n/u)
      const reading = JSON.parse(rows.pop()!) as Reading
      return { reading, dispatches: rows }
    }

    const active = await run({})
    assert.deepEqual(active.dispatches, [])
    assert.equal(active.reading.proc?.pid, 731)
    assert.equal(active.reading.proc?.cpuMs, 19000)
    assert.equal(active.reading.proc?.save, '_lastexit_')
    assert.deepEqual(active.reading.network, [{ id: 'sample', rx: 100, tx: 200 }])
    assert(
      active.reading.taskManaged &&
        active.reading.steamSession &&
        active.reading.taskBusy &&
        !active.reading.taskReady
    )
    assert(active.reading.bridgeBound && !active.reading.legacyRestore)

    const idle = { offline: true, state: 'Ready' }
    const good = await run({ ...idle, start: true })
    assert.deepEqual(good.dispatches, ['submitted'])
    assert(good.reading.taskReady && !good.reading.taskBusy)
    for (const overrides of [
      { command: command.replace('start-game.ps1', 'other.ps1') },
      { unreadable: true },
      { restoring: true, unreadable: true },
      { saveName: null },
      { saveName: 'different' },
      { missingSidecar: true },
      { steamOwner: 'wrong-user' },
      { key: 'Q:\\Wrong\\key' },
      { duplicateBinding: true }
    ]) {
      const result = await run({ ...idle, ...overrides })
      assert.equal(result.reading.taskReady, false)
      if ('restoring' in overrides) assert.equal(result.reading.legacyRestore, true)
      assert.deepEqual(result.dispatches, [])
    }
    await assert.rejects(run({ ...idle, start: true, command: command + ' -Unrecognized' }), /Start refused/u)
    await assert.rejects(run({ duplicate: true }), /Ambiguous SMB drive/u)
  }
)
