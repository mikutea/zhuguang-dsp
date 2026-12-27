// Compile-only fixture. The production scripts are copied and instrumented before
// execution. No Task Scheduler, interactive session, real game or ACL writes.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { hostProbeProgram } from '../../../server/host/probe.js'

assert(process.platform === 'win32')
const repo = resolve(import.meta.dirname, '../../..')
const scratch = join(repo, '_work')
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(join(scratch, 'bridge-check-'))
const win = process.env.SystemRoot!
const shell = join(win, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const compiler = join(win, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
// Exercise the longest supported setup paths, including the subsequent rollback.
const home = join(root, 'private home').padEnd(177, 'h')
const game = {
  root: join(root, 'game library').padEnd(183, 'g'),
  logFile: join(home, 'Logs/game.log'),
  saveDirectory: join(root, 'custom world').padEnd(195, 's'),
  bridgeDirectory: join(home, 'Bridge'),
  bridgeSecretFile: join(home, 'Private/bridge.key'),
  startTaskName: 'Fixture-Game'
}
const config = {
  mode: 'windows',
  dataDir: join(home, 'Data'),
  backupDir: join(home, 'Backups'),
  packagesDir: join(home, 'Packages'),
  game
}
const output = join(root, 'build')
const env = {
  ...process.env,
  TMP: root,
  TEMP: root,
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
  DOTNET_NOLOGO: '1',
  DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
  DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
  DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: '0',
  DOTNET_CLI_HOME: root,
  DYSON_SPEC_ROOT: root,
  DYSON_SPEC_HOME: home,
  DYSON_LOCAL_PROBE: JSON.stringify({
    root: game.root,
    log: game.logFile,
    save: game.saveDirectory,
    key: game.bridgeSecretFile,
    bridge: game.bridgeDirectory,
    task: game.startTaskName,
    start: false,
    checkTask: true
  })
}
const ps = (...args: string[]) =>
  execFileSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
    windowsHide: true, stdio: 'inherit', env, cwd: repo, timeout: 120000
  })

async function fixture(path: string, value = 'fixture') {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, value, { flag: 'wx' })
}

const substitutions: Record<string,string> = {
  'Unregister-ScheduledTask': 'Remove-SpecTask',
  'Register-ScheduledTask': 'Submit-SpecTask',
  'Start-ScheduledTask': 'Reject-SpecAction',
  'Get-ScheduledTask': 'Read-SpecTask',
  'New-ScheduledTaskSettingsSet': 'New-SpecSettings',
  'New-ScheduledTaskAction': 'New-SpecAction',
  'New-ScheduledTaskPrincipal': 'New-SpecPrincipal',
  'New-ScheduledTask': 'New-SpecDefinition',
  'Get-SmbGlobalMapping': 'Read-SpecMapping',
  'Get-CimInstance': 'Read-SpecProcess',
  'Invoke-CimMethod': 'Read-SpecOwner',
  'Get-NetAdapterStatistics': 'Reject-SpecAction',
  'Get-NetAdapter': 'Read-SpecNetwork',
  'Get-Process': 'Reject-SpecAction',
  'Get-Acl': 'Read-SpecAcl',
  '[Security.Principal.WindowsIdentity]::GetCurrent()': '(Read-SpecIdentity)',
  '[Diagnostics.Process]::GetCurrentProcess().SessionId': '7',
  '[Diagnostics.Process]::Start($info)': 'Start-SpecGame $info',
  '[IO.Directory]::CreateDirectory($stage, (New-DysonSecurity -Directory))': '(New-SpecDirectory $stage (New-DysonSecurity -Directory))'
}

function replaceHosts(source: string) {
  for (const [cmd, sub] of Object.entries(substitutions)) source = source.replaceAll(cmd, sub)
  // Keep the original PowerShell stack in this synthetic environment only.
  source = source.replace(/throw 'Setup did not complete\.[^']+'/u, 'throw')
  source = source.replace(/\[IO\.FileStream\]::new\(\$File,[^;]+?\(New-DysonSecurity\)\)/u, 'New-SpecKeyStream $File (New-DysonSecurity)')
  assert.doesNotMatch(source, /ScheduledTask|CimInstance|CimMethod|Get-Process|::Start\(|Start-Process|FileStream\]::new|Set-Acl|CreateDirectory\(\$[^,]+,\s*\(New-DysonSecurity/iu)
  return source
}

try {
  for (const dir of [game.bridgeDirectory, config.dataDir, config.backupDir, config.packagesDir, dirname(game.logFile),
    join(game.root,'BepInEx/config'), join(game.root,'Configs')]) await mkdir(dir, { recursive: true })
  await fixture(join(game.root, 'doorstop_config.ini'),
    '[UnityDoorstop]\nenabled=true\ntargetAssembly=BepInEx\\core\\BepInEx.Preloader.dll\n')
  for (const file of ['DSPGAME.exe','winhttp.dll','BepInEx/core/BepInEx.Preloader.dll',
    'BepInEx/plugins/nebula-NebulaMultiplayerMod/NebulaPatcher.dll',
    'BepInEx/plugins/nebula-NebulaMultiplayerMod/NebulaNetwork.dll'])
    await fixture(join(game.root,file))
  for (const ext of ['dsv','server','moddsv']) await fixture(join(game.saveDirectory,'_lastexit_.' + ext))
  await fixture(join(home,'control.config.json'), JSON.stringify(config))
  const project = await readFile(join(repo,'integrations/bridge/DysonControlBridge.csproj'), 'utf8')
  const refs = [...project.matchAll(/HintPath="\$\(DysonServerRoot\)\\([a-z0-9\\._-]+\.dll)"/giu)]
  assert.equal(refs.length,9)
  const inert = join(root,'Empty.cs')
  await fixture(inert,'internal class Empty {}')
  for (const [,file] of refs) {
    assert(file && !file.includes('..'))
    const dll = join(game.root,file)
    await mkdir(dirname(dll),{recursive:true})
    const source = basename(dll) === 'Assembly-CSharp.dll' ? join(import.meta.dirname,'GameStubs.cs') : inert
    // Legacy csc creates extra temporary files beside its output. The real game
    // references already exist, and the Bridge build only reads the long paths.
    const compiled = join(root, basename(dll))
    execFileSync(compiler,['/nologo','/target:library','/out:' + compiled,source],{cwd:root,env,windowsHide:true})
    await copyFile(compiled, dll)
  }
  await cp(join(repo,'integrations/bridge'),join(root,'integrations/bridge'),{
    recursive:true, filter:path => !['bin','obj'].includes(basename(path))
  })
  for (const file of ['build-bridge.ps1','selfhost/path-policy.ps1','selfhost/bridge-files.ps1']) {
    await fixture(join(root,'scripts',file),await readFile(join(repo,'scripts',file),'utf8'))
  }
  ps('-File',join(root,'scripts/build-bridge.ps1'),'-GameRoot',game.root,'-OutputDirectory',output)
  assert.deepEqual((await readdir(output)).sort(),['DysonControlBridge.dll','bridge-manifest.json'])
  const scripts = join(root,'scripts')
  for (const file of ['configure-game.ps1','interactive.ps1','path-policy.ps1','game-task.ps1','start-game.ps1','bridge-files.ps1']) {
    const original = await readFile(join(repo,'scripts/selfhost',file),'utf8')
    await fixture(join(scripts,file),replaceHosts(original))
  }
  await fixture(join(scripts,'probe.ps1'), replaceHosts(hostProbeProgram))
  await fixture(join(scripts,'checks.ps1'), (await readFile(join(import.meta.dirname,'Fixture.ps1'),'utf8')) + '\nInvoke-SpecChecks\n')
  ps('-File',join(scripts,'checks.ps1'))
  for (const ext of ['dsv','server','moddsv']) assert.equal(await readFile(join(game.saveDirectory,'_lastexit_.' + ext),'utf8'),'fixture')
} finally {
  assert.equal(dirname(resolve(root)),scratch)
  assert(/^bridge-check-[a-zA-Z0-9]{6}$/u.test(basename(root)))
  await rm(root,{recursive:true,force:true,maxRetries:3})
}
