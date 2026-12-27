import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { plainDirectory, readText } from '../../server/host/io.js'
import type { Reading } from '../../server/host/probe.js'
import { createWindows } from '../../server/host/windows.js'

// Only the reviewed standalone classes may be compiled. No game or project files.
const reference = {
  'BridgeProtocol.cs': '5215fb4f9ea6c8c0e0f50d9b03dfd51a8001a3568af428a3825d89a0a27f7e97',
  'BridgeFileStore.cs': '908c58e5a2a2f6effa22ae57e702bb44e44ffd3034a8cc91b5dd7bb2c32b788e',
  'SaveVerification.cs': 'ea2c90df0020e46015d25826146e35c90f1f58aaffe851d7507d03ec9cc6a32c'
}
const [source, ...extra] = process.argv.slice(2)
assert(source && !extra.length, 'Supply the reviewed integrations/bridge source directory')
const temp = resolve(tmpdir())
const root = await mkdtemp(join(temp, 'dyson-protocol-'))
const marker = randomUUID()
const execute = promisify(execFile)
const dotnet = (args: string[], timeout = 15_000) =>
  execute('dotnet', args, {
    cwd: root,
    windowsHide: true,
    timeout,
    env: {
      ...process.env,
      DYSON_PEER_MARKER: marker,
      DOTNET_CLI_HOME: root,
      DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
      DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
      DOTNET_NOLOGO: '1'
    }
  })

async function compile(directory: string) {
  await plainDirectory(directory)
  for (const [name, hash] of Object.entries(reference)) {
    const text = (await readText(join(directory, name), 128 * 1024)).replaceAll('\r\n', '\n')
    assert.equal(createHash('sha256').update(text).digest('hex'), hash, 'Unreviewed reference file ' + name)
    await writeFile(join(root, name), text, { flag: 'wx' })
  }
  await writeFile(join(root, 'Peer.cs'), await readFile(new URL('./Peer.cs', import.meta.url)), {
    flag: 'wx'
  })
  // Invoke the SDK compiler directly, without project imports, NuGet restore or build servers.
  const installed = (await dotnet(['--list-sdks'])).stdout.trim().split(/\r?\n/u)
  const sdk = installed
    .map(line => /^((\d+)\.\d+\.\d+) \[(.+)\]$/u.exec(line))
    .filter(m => m && Number(m[2]) >= 8)
    .at(-1)
  assert(sdk, 'Requires a .NET SDK version 8 or later')
  const framework = 'net' + sdk[2] + '.0'
  const packs = join(dirname(sdk[3]!), 'packs', 'Microsoft.NETCore.App.Ref')
  const version = (await readdir(packs))
    .filter(v => v.startsWith(sdk[2] + '.') && /^\d+\.\d+\.\d+$/u.test(v))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1)
  assert(version, 'The .NET reference pack is missing')
  const referenceDir = join(packs, version, 'ref', framework)
  const refs = (await readdir(referenceDir)).filter(f => /^[\w.-]+\.dll$/u.test(f))
  await writeFile(join(root, 'refs.rsp'), refs.map(f => '-r:"' + join(referenceDir, f) + '"').join('\n'))
  const compiler = join(sdk[3]!, sdk[1]!, 'Roslyn', 'bincore', 'csc.dll')
  await dotnet(
    [
      compiler,
      '-nologo',
      '-noconfig',
      '-nostdlib+',
      '-target:exe',
      '-out:peer.dll',
      '@refs.rsp',
      'Peer.cs',
      ...Object.keys(reference)
    ],
    45_000
  )
  await writeFile(
    join(root, 'peer.runtimeconfig.json'),
    JSON.stringify({
      runtimeOptions: {
        tfm: framework,
        framework: { name: 'Microsoft.NETCore.App', version: sdk[2] + '.0.0' }
      }
    })
  )
  console.log('Verified 3 source hashes, compiled standalone peer with SDK ' + sdk[1])
}

async function verify() {
  const bridgeDirectory = join(root, 'bridge')
  const saveDirectory = join(root, 'world')
  const bridgeSecretFile = join(root, 'fixture.key')
  await mkdir(saveDirectory)
  await writeFile(bridgeSecretFile, randomBytes(32).toString('hex') + '\r\n', { flag: 'wx' })
  const identity = { pid: 61429, started: Date.now() - 120_000, save: '_lastexit_', cpuMs: 10, memory: 512 }
  const peer = (mode: string) => dotnet(['peer.dll', mode, String(identity.started)])
  const state: Reading = {
    at: Date.now(),
    proc: { ...identity },
    taskReady: false,
    taskBusy: false,
    taskManaged: false,
    steamSession: false,
    bridgeBound: false,
    legacyRestore: false,
    cores: 4,
    network: null
  }
  let swapOnRead = 0
  const host = createWindows(
    {
      mode: 'windows',
      root,
      saveDirectory,
      bridgeDirectory,
      bridgeSecretFile,
      logFile: join(root, 'unused'),
      startTaskName: 'unused'
    },
    async start => {
      assert(!start, 'Unexpected task dispatch')
      if (swapOnRead && --swapOnRead === 0) state.proc!.started++
      return structuredClone({ ...state, at: Date.now() })
    }
  )
  async function exchange<T>(mode: string, act: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const cancel = new AbortController()
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(24_000)])
    const action = act(signal).then(
      value => ({ value }),
      (error: unknown) => ({ error })
    )
    try {
      await peer(mode)
      if (mode === 'stop') state.proc = null
      const result = await action
      if ('error' in result) throw result.error
      return result.value
    } finally {
      cancel.abort()
      await action
    }
  }

  await peer('publish-stale')
  assert(!(await host.sample()).bridgeReady)
  await peer('publish-truncated')
  assert.equal((await host.sample()).players, null)
  await peer('publish-ready')
  state.proc!.pid++
  assert(!(await host.sample()).bridgeReady)
  await assert.rejects(host.save(), /进程/u)
  assert.deepEqual(await readdir(join(bridgeDirectory, 'requests')), [])
  state.proc = { ...identity }
  const sample = await host.sample()
  assert(sample.bridgeReady && sample.capabilities.playerActions)
  assert.deepEqual(
    sample.players?.map(p => p.name),
    ['星海 "A" \\ 星', 'Nova']
  )
  const target = sample.players![0]!.id
  assert.equal(sample.events?.[0]?.playerId, target)
  assert.equal(sample.events?.[0]?.sequence, 87)
  assert.equal(sample.metrics.ups, 59.931)
  assert.equal(sample.metrics.tps, 59.66)
  assert.equal(sample.versions.nebula, 'fixture-2')
  console.log('Verified heartbeat, process binding, roster, events, metrics and versions')

  const kick = (signal: AbortSignal) => host.kick(target, signal)
  await assert.rejects(exchange('kick-timeout', kick), /KICK_TIMEOUT/u)
  await exchange('kick', kick)
  assert.equal((await readdir(join(bridgeDirectory, 'player-processed'))).length, 2)
  console.log('Verified player request, signed timeout and successful receipt')

  await peer('publish-ready')
  const pair = await exchange('save-pair', host.save)
  assert.deepEqual(pair.members, ['_lastexit_.dsv', '_lastexit_.server'])
  const group = await exchange('save-triple', host.save)
  assert.deepEqual(group.members, [...pair.members, '_lastexit_.moddsv'])
  await assert.rejects(exchange('save-partial', host.save), /MODDSV_UNCHANGED/u)
  await assert.rejects(host.stop(), /请先保存/u)
  swapOnRead = 2
  await assert.rejects(exchange('save-triple', host.save), /实例发生变化/u)
  state.proc = { ...identity }
  console.log('Verified V3 pair, optional file, unchanged sidecar rejection and process replacement')

  await peer('publish-ready')
  await exchange('save-triple', host.save)
  const start = performance.now()
  await assert.rejects(exchange('omit-stop', host.stop), /等待游戏签名回执超时/u)
  assert(performance.now() - start >= 15_000 && state.proc)
  assert.equal((await readdir(join(bridgeDirectory, 'processing'))).length, 1)
  await peer('recover-stop')
  await assert.rejects(host.stop(), /请先保存/u)
  assert.deepEqual(await readdir(join(bridgeDirectory, 'requests')), [])
  console.log('Verified real 15 second timeout, recovered claim and no automatic replay')

  await peer('publish-ready')
  await exchange('save-triple', host.save)
  await exchange('stop', host.stop)
  assert.equal((await host.sample()).state, 'stopped')
  console.log('Verified signed stop with simulated process exit')
}

try {
  await writeFile(join(root, '.fixture'), marker, { flag: 'wx' })
  await compile(resolve(source))
  await verify()
} finally {
  assert.equal(dirname(resolve(root)), temp)
  assert.match(basename(root), /^dyson-protocol-[A-Za-z0-9]+$/u)
  assert((await lstat(root)).isDirectory())
  assert.equal(await readFile(join(root, '.fixture'), 'utf8'), marker)
  await rm(root, { recursive: true })
}
