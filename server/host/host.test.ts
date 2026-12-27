import { strict as assert } from 'node:assert'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createHost, demoHistory, ensureDemoRoot, validateDemoRestore } from './index.js'
import { readLogs } from './logs.js'
import { createWindows, rates } from './windows.js'
import { ProbeReadError, taskPattern, type Reading, type WindowsOptions } from './probe.js'

const temp = resolve(tmpdir())
const workspace = await mkdtemp(join(temp, 'dyson-host-spec-'))
after(async () => {
  assert.equal(dirname(resolve(workspace)), temp)
  assert.match(basename(workspace), /^dyson-host-spec-[A-Za-z0-9]+$/u)
  assert((await lstat(workspace)).isDirectory())
  await rm(workspace, { recursive: true, force: true })
})

test('demo is isolated, durable, and never reuses a connection after restart', async () => {
  const saveDirectory = join(workspace, 'demo')
  const config = { mode: 'demo' as const, saveDirectory }
  const host = await createHost(config)
  await assert.rejects(host.sample(AbortSignal.abort()), { name: 'AbortError' })
  const first = await host.sample()
  assert.equal(first.source, 'demo')
  assert.equal(first.players?.length, 3)
  assert.deepEqual(
    first.players?.map(p => p.name),
    ['星海', 'Nova', '北辰']
  )
  const id = first.players![0]!.id
  await host.kick(id)
  await assert.rejects(host.kick(id), /失效/u)
  const { members } = await host.save()
  assert.deepEqual(members, ['_lastexit_.dsv', '_lastexit_.server', '_lastexit_.moddsv'])
  const reopened = await createHost(config)
  assert.equal((await reopened.sample()).playerCount, 2)
  await reopened.stop()
  assert.equal((await reopened.sample()).metrics.ups, null)
  const restored = await createHost(config)
  assert.equal((await restored.sample()).state, 'stopped')
  await assert.rejects(restored.save(), /停止/u)
  await restored.start()
  await assert.rejects(restored.kick(id), /失效/u)
  assert.equal((await restored.sample()).state, 'running')
  assert((await restored.logs()).some(row => row.message.includes('退出')))
  const history = demoHistory()
  assert.equal(history.length, 120)
  assert.equal(Date.parse(history[1]!.sampledAt) - Date.parse(history[0]!.sampledAt), 30_000)
  assert(history.every(h => h.source === 'demo' && h.metrics.ups! > h.metrics.tps!))
  assert(new Set(history.map(h => h.metrics.ups)).size > 3)
  await writeFile(join(saveDirectory, members[0]!), 'foreign data')
  await assert.rejects(restored.save(), /演示存档/u)
  assert.equal(await readFile(join(saveDirectory, members[0]!), 'utf8'), 'foreign data')
  let probed = false
  const real = createWindows(windowsConfig(saveDirectory), async () => {
    probed = true
    throw new Error('forbidden')
  })
  assert.equal((await real.sample()).state, 'unknown')
  await assert.rejects(real.start(), /演示/u)
  assert.equal(probed, false)
})

test('demo refuses existing data and mixed configuration', async () => {
  const saveDirectory = join(workspace, 'foreign')
  await mkdir(saveDirectory)
  await writeFile(join(saveDirectory, '_lastexit_.dsv'), 'sentinel')
  await assert.rejects(createHost({ mode: 'demo', saveDirectory }), /非空目录/u)
  const mixed = { mode: 'demo' as const, saveDirectory, root: workspace }
  await assert.rejects(createHost(mixed), /真实宿主/u)
  assert.deepEqual(await readdir(saveDirectory), ['_lastexit_.dsv'])
})

test('demo root is reserved before SQLite, including when pointing at a game folder', async () => {
  const game = join(workspace, 'fake-game')
  await mkdir(game)
  await writeFile(join(game, 'DSPGAME.exe'), 'non-executable fixture')
  await assert.rejects(ensureDemoRoot(game), /拒绝/u)
  assert.deepEqual(await readdir(game), ['DSPGAME.exe'])
  const unmarked = join(workspace, 'unowned')
  await createHost({ mode: 'demo', saveDirectory: join(unmarked, 'world') })
  await assert.rejects(ensureDemoRoot(unmarked), /拒绝/u)
  const fresh = join(workspace, 'demo-root', 'new')
  await ensureDemoRoot(fresh)
  await ensureDemoRoot(fresh)
  await writeFile(join(fresh, 'unmanaged.server'), 'mock')
  await assert.rejects(ensureDemoRoot(fresh), /拒绝/u)
})

test('demo does not create a subdirectory through a junction', async t => {
  const actual = join(workspace, 'real-folder')
  const root = join(workspace, 'protected-demo')
  await ensureDemoRoot(root)
  await mkdir(join(root, 'vault'))
  const linked = join(root, 'vault', 'test-junction')
  await mkdir(actual)
  try {
    await symlink(actual, linked, 'junction')
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM')
      return t.skip('Windows sandbox cannot create junctions')
    throw error
  }
  try {
    await assert.rejects(createHost({ mode: 'demo', saveDirectory: join(linked, 'new') }), /链接/u)
    await assert.rejects(ensureDemoRoot(join(linked, 'new')), /链接/u)
    await assert.rejects(ensureDemoRoot(root), /拒绝/u)
    assert.deepEqual(await readdir(actual), [])
  } finally {
    await unlink(linked)
  }
})

test('restore validates staged extensions, content, generation and bounded size', async () => {
  const saveDirectory = join(workspace, 'demo-stage')
  const host = await createHost({ mode: 'demo', saveDirectory })
  const staged = ['dsv', 'server', 'moddsv'].map(ext => join(saveDirectory, 'new.' + ext))
  const source = (ext: string) => readFile(join(saveDirectory, '_lastexit_.' + ext))
  await writeFile(staged[0]!, await source('dsv'))
  await writeFile(staged[1]!, await source('server'))
  await writeFile(staged[2]!, await source('moddsv'))
  await validateDemoRestore(staged)
  await validateDemoRestore(staged.slice(0, 2))
  await assert.rejects(validateDemoRestore(staged.slice(1)))
  await host.save()
  await writeFile(staged[0]!, await source('dsv'))
  await assert.rejects(validateDemoRestore(staged))
  await writeFile(staged[0]!, await readFile(staged[1]!))
  await assert.rejects(validateDemoRestore(staged))
  await writeFile(staged[0]!, 'x'.repeat(4097))
  await assert.rejects(validateDemoRestore(staged))
})

test('log rows have no invented timestamps, addresses, tokens, paths or NUL bytes', async () => {
  const file = join(workspace, 'test.log')
  await writeFile(
    file,
    [
      '[2026-12-02 04:00:11Z] [Error] Unexpected response from 192.0.2.5:8888',
      '12:23:32 joined wss://example.test/socket',
      '[Warning] Password = not-a-real-password',
      'local C:\\Example\\user\\file',
      '\x00\x00',
      '17:20:21 2026-11-07 text without a full timestamp'
    ].join('\n')
  )
  const rows = await readLogs(file)
  assert.equal(rows.length, 5)
  assert.equal(rows[0]!.time, null)
  assert.equal(rows[2]!.level, 'warning')
  assert.deepEqual(rows.at(-1), {
    time: '2026-12-02T04:00:11.000Z',
    level: 'error',
    message: '[Error] Unexpected response from [地址]'
  })
  assert.doesNotMatch(JSON.stringify(rows), /192\.0\.2|example\.test|Example|password|not-a-real/u)
})

function reading(started: number): Reading {
  return {
    at: started + 5000,
    proc: { pid: 1244, started, save: '_lastexit_', cpuMs: 4000, memory: 1024 },
    cores: 4,
    taskReady: false,
    taskManaged: true,
    taskBusy: true,
    steamSession: true,
    legacyRestore: false,
    bridgeBound: true,
    network: [{ id: 'nic', tx: 2000, rx: 1000 }]
  }
}

test('a scheduler-ready entry with an unknown command never dispatches a start', async () => {
  const grammar = new RegExp(taskPattern, 'i')
  const valid = String.raw`-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\Test Panel\scripts\windows\start-game.ps1" -GameRoot "D:\Game" -SaveDirectory "D:\Save" -SettingsPath "C:\Data\game-startup\settings.json" -LogFile "D:\Game\Log.txt" -ProcessPriority AboveNormal`
  assert(grammar.test(valid))
  assert(!grammar.test(valid.replace('start-game.ps1', 'other.ps1')))
  assert(!grammar.test(valid + ' -Other 42'))
  assert(!grammar.test(valid.replace('-File', '-Command')))
  const folder = join(workspace, 'wrong-launch')
  await mkdir(folder)
  let dispatches = 0
  const host = createWindows(windowsConfig(folder), async start => {
    if (start) dispatches++
    return { ...reading(Date.now() - 5000), proc: null, taskBusy: false, taskReady: true, taskManaged: false }
  })
  assert.equal((await host.sample()).capabilities.start, false)
  await assert.rejects(host.start(), /受管启动任务/u)
  assert.equal(dispatches, 0)
})

test('rates distinguish missing, reset, replaced and measured counters', () => {
  const a = reading(10000)
  const b = reading(10000)
  b.at += 1000
  b.proc!.cpuMs += 1000
  b.network![0]!.tx += 3000
  b.network![0]!.rx += 600
  assert.equal(rates(null, a).cpuPercent, null)
  assert.deepEqual(rates(a, b), {
    cpuPercent: 25,
    networkReceiveBytesPerSecond: 600,
    networkSendBytesPerSecond: 3000
  })
  b.proc!.started++
  b.network![0]!.rx = 0
  assert.deepEqual(rates(a, b), {
    cpuPercent: null,
    networkReceiveBytesPerSecond: null,
    networkSendBytesPerSecond: null
  })
})

function windowsConfig(saveDirectory: string): WindowsOptions {
  return {
    mode: 'windows',
    root: saveDirectory,
    saveDirectory,
    logFile: join(saveDirectory, 'game.log'),
    startTaskName: 'test-only',
    bridgeDirectory: join(saveDirectory, 'bridge'),
    bridgeSecretFile: join(saveDirectory, 'test.secret')
  }
}

async function fixture() {
  const saveDirectory = join(workspace, randomUUID())
  const cfg = windowsConfig(saveDirectory)
  const dir = cfg.bridgeDirectory
  for (const folder of ['requests', 'receipts', 'player-requests', 'player-responses']) {
    await mkdir(join(dir, folder), { recursive: true })
  }
  const key = randomBytes(32).toString('hex')
  await writeFile(cfg.bridgeSecretFile, key)
  const sid = randomUUID()
  const now = Date.now()
  const state = reading(now - 50_000)
  state.at = now
  const initial = { ...state.proc! }
  const inspections: { start: boolean; checkTask?: boolean }[] = []
  let cleanup = 0
  const exitReads: (Error | (() => void))[] = []
  const host = createWindows(cfg, async (start, _signal, checkTask) => {
    inspections.push({ start, checkTask })
    if (start) Object.assign(state, { proc: { ...initial }, taskBusy: true, taskReady: false })
    if (cleanup && exitReads.length) {
      const next = exitReads.shift()!
      if (next instanceof Error) throw next
      next()
    }
    if (cleanup && --cleanup === 0) Object.assign(state, { taskBusy: false, taskReady: true })
    return structuredClone(state)
  })
  function signature(values: string[]) {
    return createHmac('sha256', key).update(values.join('\n')).digest('hex')
  }
  async function frame(name: string, protocol: string, fields: Record<string, unknown>, corrupt = false) {
    const rows = Object.entries({ protocol: 'DYSON_CONTROL_' + protocol, ...fields })
    const hmac = corrupt ? '0'.repeat(64) : signature(rows.map(([, val]) => String(val)))
    const text = [...rows, ['hmac', hmac]].map(pair => pair.join('=')).join('\n') + '\n'
    const file = join(dir, name)
    await writeFile(file + '.tmp', text)
    await rename(file + '.tmp', file)
  }
  function json(rows: unknown) {
    return Buffer.from(JSON.stringify(rows)).toString('base64url')
  }
  const heartbeat = {
    pluginVersion: '1.1',
    processId: initial.pid,
    startedAtUnixMs: initial.started,
    writtenAtUnixMs: now,
    state: 'ready'
  }
  const pid = { processId: initial.pid, writtenAtUnixMs: now }
  const player = { sessionPlayerId: 'player-000001', displayName: 'test' }
  const actions = { sessionId: sid, ...pid, state: 'available' }
  await frame('heartbeat', 'HEARTBEAT_V1', heartbeat)
  await frame('versions', 'VERSIONS_V1', {
    ...pid,
    game: '1.2.3',
    nebula: '0.9.27',
    bepinex: '5.4.17',
    bridge: '1.1'
  })
  await frame('metrics', 'METRICS_V1', {
    sessionId: randomUUID(),
    ...pid,
    state: 'active',
    ups: 59.9,
    tps: 59.8,
    gameTick: 152
  })
  await frame('player-actions', 'PLAYER_ACTIONS_V1', actions)
  await frame('players', 'PLAYERS_V1', {
    sessionId: sid,
    writtenAtUnixMs: now,
    sequence: 23,
    state: 'active',
    truncated: false,
    playerCount: 1,
    playersJsonB64: json([{ ...player, online: true, joinedAtUnixMs: now - 301, location: 'planet:123' }])
  })
  await frame('player-events', 'PLAYER_EVENTS_V1', {
    sessionId: sid,
    ...pid,
    firstSequence: 3,
    lastSequence: 3,
    eventCount: 1,
    eventsJsonB64: json([{ sequence: 3, type: 'firstObserved', ...player, observedAtUnixMs: now - 301 }])
  })

  async function waitRequest(kick: boolean) {
    const pending = join(dir, kick ? 'player-requests' : 'requests')
    const deadline = performance.now() + 3500
    while (performance.now() < deadline) {
      const file = (await readdir(pending)).find(name => name.endsWith('.request'))
      if (file) {
        const path = join(pending, file)
        const text = await readFile(path, 'utf8')
        const pairs = text
          .trim()
          .split('\n')
          .map(line => line.split('='))
        const digest = pairs.pop()!
        assert.deepEqual(digest, ['hmac', signature(pairs.map(pair => pair[1]!))])
        const row = Object.fromEntries(pairs) as Record<string, string>
        assert.deepEqual(Object.keys(row), [
          'protocol',
          'requestId',
          'createdAtUnixMs',
          'expiresAtUnixMs',
          'action',
          ...(kick ? ['sessionId', 'sessionPlayerId'] : []),
          'nonce'
        ])
        assert.equal(file, row.requestId + '.request')
        assert.match(row.nonce!, /^[a-f0-9]{32}$/u)
        assert(Number(row.expiresAtUnixMs) > Date.now())
        assert.equal(
          Number(row.expiresAtUnixMs) - Number(row.createdAtUnixMs),
          row.action === 'stop' ? 15_000 : 45_000
        )
        assert.equal(row.protocol, kick ? 'DYSON_CONTROL_PLAYER_ACTION_V1' : 'DYSON_CONTROL_REQUEST_V1')
        await unlink(path)
        return row
      }
      await delay(10)
    }
    throw new Error('Fixture received no request')
  }

  async function respond(action: 'save' | 'stop' | 'kick-player', variant = 'valid') {
    const kick = action === 'kick-player'
    const row = await waitRequest(kick)
    assert.equal(row.action, action)
    const base = { requestId: row.requestId, action }
    const success = { state: 'succeeded', startedAtUnixMs: Date.now(), finishedAtUnixMs: Date.now() }
    if (variant === 'early' || variant === 'expired') {
      success.startedAtUnixMs = Number(row.createdAtUnixMs) - (variant === 'early' ? 40 : 5001)
    }
    const name = (kick ? 'player-responses/' : 'receipts/') + row.requestId + '.receipt'
    if (kick) {
      assert.equal(row.sessionId, sid)
      assert.equal(row.sessionPlayerId, player.sessionPlayerId)
      await frame(name, 'PLAYER_ACTION_RECEIPT_V1', {
        ...base,
        sessionId: variant === 'swapped' ? randomUUID() : sid,
        sessionPlayerId: row.sessionPlayerId,
        ...success,
        errorCode: 'NONE'
      })
    } else if (action === 'stop') {
      if (variant === 'valid') {
        state.proc = null
        cleanup = 2
      }
      await frame(name, 'ACTION_V1', { ...base, ...success, errorCode: 'NONE' }, variant === 'corrupt')
    } else {
      const data: Record<string, unknown> = {}
      for (const ext of ['dsv', 'server', 'moddsv']) {
        const file = join(saveDirectory, '_lastexit_.' + ext)
        await writeFile(file, 'simulated-' + randomUUID())
        const stat = await lstat(file, { bigint: true })
        data[ext + 'Bytes'] = stat.size
        data[ext + 'WriteTimeUtcTicks'] = stat.mtimeNs / 100n + 621355968000000000n
        if (ext === 'moddsv' && variant === 'missing') await unlink(file)
      }
      await frame(
        name,
        'RECEIPT_V3',
        {
          ...base,
          ...success,
          saveName: '_lastexit_',
          saveTimeBefore: 1,
          saveTimeAfter: variant === 'unchanged' ? 1 : 2,
          ...data,
          dsvChanged: true,
          serverChanged: true,
          moddsvChanged: true,
          errorCode: 'NONE'
        },
        variant === 'corrupt'
      )
    }
  }
  return { cfg, dir, host, state, sid, initial, frame, heartbeat, actions, respond, inspections, exitReads }
}

test('bound signed frames differ from process-only, offline and stale status', async () => {
  const f = await fixture()
  const ok = await f.host.sample()
  assert(ok.bridgeReady && ok.capabilities.playerActions)
  assert.equal(ok.players![0]!.id, f.sid + ':player-000001')
  assert.equal(ok.events![0]!.sequence, 3)
  assert.equal(ok.metrics.ups, 59.9)
  assert.equal(ok.versions.nebula, '0.9.27')
  await f.frame('player-actions', 'PLAYER_ACTIONS_V1', { ...f.actions, sessionId: randomUUID() })
  assert.equal((await f.host.sample()).players, null)
  await f.frame('heartbeat', 'HEARTBEAT_V1', f.heartbeat, true)
  const unverified = await f.host.sample()
  assert.equal(unverified.state, 'running')
  assert.equal(unverified.playerCount, null)
  assert.equal(unverified.metrics.ups, null)
  assert(!unverified.capabilities.stop)
  await f.frame('heartbeat', 'HEARTBEAT_V1', { ...f.heartbeat, writtenAtUnixMs: Date.now() - 16_000 })
  assert.equal((await f.host.sample()).bridgeReady, false)
  await f.frame('heartbeat', 'HEARTBEAT_V1', f.heartbeat)
  f.state.proc!.started++
  assert.equal((await f.host.sample()).bridgeReady, false)
  f.state.proc = null
  const pending = await f.host.sample()
  assert.equal(pending.state, 'unknown')
  assert.equal(pending.playerCount, null)
  assert(!pending.capabilities.start)
  f.state.taskBusy = false
  f.state.legacyRestore = true
  assert.equal((await f.host.sample()).state, 'unknown')
  f.state.legacyRestore = false
  const offline = await f.host.sample()
  assert.equal(offline.state, 'stopped')
  assert.equal(offline.events?.[0]?.type, 'firstObserved')
  await assert.rejects(f.host.start(), /启动任务/u)
  f.state.taskReady = true
  await f.host.start()
  assert((await f.host.sample()).bridgeReady)
})

test('restart preflight checks the task, Steam session and exact running process without dispatch', async () => {
  const f = await fixture()
  await f.host.assertRestartable!()
  f.state.steamSession = false
  await assert.rejects(f.host.assertRestartable!(), /Steam/u)
  f.state.steamSession = true
  f.state.bridgeBound = false
  await assert.rejects(f.host.assertRestartable!(), /Bridge/u)
  f.state.bridgeBound = true
  f.state.taskManaged = false
  await assert.rejects(f.host.assertRestartable!(), /受管启动任务/u)
  f.state.taskManaged = true
  f.state.proc!.started++
  await assert.rejects(f.host.assertRestartable!(), /进程/u)
  assert(f.inspections.every(item => item.checkTask && !item.start))
  assert.deepEqual(await readdir(join(f.dir, 'requests')), [])
})

test('sample forwards cancellation and never converts an aborted inspection into an offline observation', async () => {
  const f = await fixture()
  const controller = new AbortController()
  let calls = 0
  const host = createWindows(f.cfg, async (start, signal) => {
    calls++
    assert(!start)
    assert.equal(signal, controller.signal)
    controller.abort()
    throw new Error('cancelled probe')
  })
  await assert.rejects(host.sample(controller.signal), { name: 'AbortError' })
  await assert.rejects(host.sample(controller.signal), { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('the panel does not launch a game it could not observe via Bridge', async () => {
  const f = await fixture()
  Object.assign(f.state, { proc: null, taskBusy: false, taskReady: true })
  await unlink(f.cfg.bridgeSecretFile)
  assert(!(await f.host.sample()).capabilities.start)
  await assert.rejects(f.host.start())
  assert(f.inspections.every(item => !item.start))
})

test('kick rejects stale IDs before dispatch and mismatched receipts after dispatch', async () => {
  const f = await fixture()
  const id = f.sid + ':player-000001'
  await assert.rejects(f.host.kick(randomUUID() + ':player-000001'), /目标连接/u)
  assert.deepEqual(await readdir(join(f.dir, 'player-requests')), [])
  await assert.rejects(
    Promise.all([f.host.kick(id, AbortSignal.timeout(5000)), f.respond('kick-player', 'swapped')]),
    /其他连接/u
  )
  await Promise.all([f.host.kick(id, AbortSignal.timeout(5000)), f.respond('kick-player')])
})

test('a real save requires signed V3, advanced save count and every reported member', async () => {
  const f = await fixture()
  for (const [variant, failure] of [
    ['corrupt', /签名/u],
    ['missing', /存档组/u],
    ['unchanged', /保存计数/u],
    ['expired', /有效时间/u]
  ] as const) {
    await assert.rejects(
      Promise.all([f.host.save(AbortSignal.timeout(5000)), f.respond('save', variant)]),
      failure
    )
    await assert.rejects(f.host.stop(), /请先保存/u)
  }
  const [result] = await Promise.all([f.host.save(AbortSignal.timeout(5000)), f.respond('save', 'early')])
  assert.deepEqual(result.members, ['_lastexit_.dsv', '_lastexit_.server', '_lastexit_.moddsv'])
  f.state.proc!.pid++
  await assert.rejects(f.host.stop(), /请先保存/u)
  f.state.proc = null
  await assert.rejects(f.host.stop(), /未取得签名回执/u)
  assert.deepEqual(await readdir(join(f.dir, 'requests')), [])
})

test('a stop needs both an authentic receipt and observed exit, never force-kills', async () => {
  const f = await fixture()
  await Promise.all([f.host.save(AbortSignal.timeout(5000)), f.respond('save')])
  await assert.rejects(
    Promise.all([f.host.stop(AbortSignal.timeout(5000)), f.respond('stop', 'corrupt')]),
    /签名/u
  )
  await Promise.all([f.host.save(AbortSignal.timeout(5000)), f.respond('save')])
  await assert.rejects(
    Promise.all([f.host.stop(AbortSignal.timeout(550)), f.respond('stop', 'no-exit')]),
    /timeout|abort/iu
  )
  assert.notEqual(f.state.proc, null)
  await Promise.all([f.host.save(AbortSignal.timeout(5000)), f.respond('save')])
  await Promise.all([f.host.stop(AbortSignal.timeout(5000)), f.respond('stop')])
  assert.equal(f.state.taskBusy, false, 'must wait for the launcher to return to Ready')
  assert.equal((await f.host.sample()).state, 'stopped')
  await f.host.start()
  assert.equal(f.inspections.filter(item => item.start).length, 1)
})

test('a missed process read after signed stop is retried without issuing a second command', async () => {
  const f = await fixture()
  await Promise.all([f.host.save(AbortSignal.timeout(5000)), f.respond('save')])
  f.exitReads.push(new ProbeReadError('process disappeared during read'))
  await Promise.all([f.host.stop(AbortSignal.timeout(6500)), f.respond('stop')])
  assert.equal(f.exitReads.length, 0)
  assert.equal(f.state.taskBusy, false)
  assert.equal((await f.host.sample()).state, 'stopped')
  assert.equal(f.inspections.some(item => item.start), false)
  assert.equal((await readdir(join(f.dir, 'receipts'))).length, 2)
  assert.deepEqual(await readdir(join(f.dir, 'requests')), [])
})

test('exit observation never accepts repeated failures, another process or an invalid path', async () => {
  for (const variant of ['unavailable', 'replaced', 'unknown-task', 'path'] as const) {
    const f = await fixture()
    await Promise.all([f.host.save(AbortSignal.timeout(5000)), f.respond('save')])
    if (variant === 'path') f.exitReads.push(new Error('invalid path'))
    else {
      f.exitReads.push(new ProbeReadError('lost process'))
      if (variant === 'unavailable') f.exitReads.push(new ProbeReadError('still unavailable'))
      else if (variant === 'unknown-task') f.exitReads.push(() => { f.state.taskManaged = false })
      else f.exitReads.push(() => { f.state.proc = { ...f.initial, started: f.initial.started + 1 } })
    }
    const expected = variant === 'unavailable' ? /仍无法核实进程/u
      : variant === 'replaced' ? /其他游戏实例/u
        : variant === 'unknown-task' ? /收尾状态/u : /无法核对宿主文件/u
    await assert.rejects(Promise.all([f.host.stop(AbortSignal.timeout(5000)), f.respond('stop')]), expected)
    assert.equal(f.inspections.some(item => item.start), false)
    assert.deepEqual(await readdir(join(f.dir, 'requests')), [])
  }
})

test('empty signed roster and -1 metrics require current Nebula and game pause evidence', async () => {
  const f = await fixture()
  const { initial, cfg, frame, sid, host } = f
  const now = f.heartbeat.writtenAtUnixMs
  const since = now - 15_000
  const pid = { processId: initial.pid, writtenAtUnixMs: now }
  const root = join(cfg.root, 'BepInEx')
  await mkdir(join(root, 'config'), { recursive: true })
  const log = join(root, 'LogOutput.log')
  const config = join(root, 'config', 'nebula.cfg')
  const write = async (file: string, body: string, stamp = now - 24_000) => {
    await writeFile(file, body)
    await utimes(file, new Date(stamp), new Date(stamp))
  }
  const startup = '[Info   :NebulaMultiplayerMod] >> AutoPauseEnabled: True\r\n'
  const paused = 'GameMain.Begin()\r\nGameMain.Pause()\r\n'
  const version = { ...pid, game: '0.10.35.29659', nebula: '0.9.27.3', bepinex: '5.4.17.0', bridge: '0.1.7' }
  const metrics = { sessionId: randomUUID(), ...pid, state: 'unavailable', ups: -1, tps: -1, gameTick: -1 }
  const players = {
    sessionId: sid,
    writtenAtUnixMs: now,
    sequence: 42,
    state: 'active',
    truncated: false,
    playerCount: 0,
    playersJsonB64: 'W10'
  }
  const events = {
    sessionId: sid,
    ...pid,
    firstSequence: 0,
    lastSequence: 0,
    eventCount: 0,
    eventsJsonB64: 'W10'
  }
  const probe = () => host.pauseEvidence!(since, null)
  await frame('versions', 'VERSIONS_V1', version)
  await frame('metrics', 'METRICS_V1', metrics)
  await frame('players', 'PLAYERS_V1', players)
  await frame('player-events', 'PLAYER_EVENTS_V1', events)
  await write(cfg.logFile, 'GameMain.Begin()\n')
  await write(log, startup)
  await write(config, 'AutoPauseEnabled = true\n')
  assert.equal(await probe(), null)
  await write(cfg.logFile, paused)
  const first = await probe()
  assert(first && first.pid === initial.pid && first.rosterAt === now && first.metricsAt === now)
  assert.match(first.fingerprint, /^[\da-f]{64}$/u)
  assert(!JSON.stringify(first).includes(sid))
  assert(!Object.hasOwn(await host.sample(), 'idleFrame'))

  await write(cfg.logFile, paused + 'GameMain.Resume()\n')
  assert.equal(await probe(), null)
  await write(cfg.logFile, paused, initial.started - 12_000)
  await assert.rejects(probe())
  await write(cfg.logFile, paused)
  await write(log, startup + startup.replace('True', 'False'))
  assert.equal(await probe(), null)
  await write(log, startup)
  await write(config, 'AutoPauseEnabled = false\n')
  assert.equal(await probe(), null)
  await write(config, 'AutoPauseEnabled = true\n')
  await frame('versions', 'VERSIONS_V1', { ...version, bridge: '0.1.6' })
  assert.equal(await probe(), null)
  await frame('versions', 'VERSIONS_V1', version)
  await frame('players', 'PLAYERS_V1', { ...players, truncated: true })
  assert.equal(await probe(), null)
  await frame('players', 'PLAYERS_V1', { ...players, sequence: 43 })
  assert.equal((await probe())?.fingerprint, first.fingerprint)
  await frame('player-events', 'PLAYER_EVENTS_V1', { ...events, writtenAtUnixMs: now - 1 })
  assert.equal(await probe(), null)
  await frame('player-events', 'PLAYER_EVENTS_V1', { ...events, sessionId: randomUUID() })
  assert.equal(await probe(), null)
  const left = [
    {
      sequence: 1,
      type: 'leave',
      displayName: 'sample',
      sessionPlayerId: 'player-000001',
      observedAtUnixMs: now - 50
    }
  ]
  await frame('player-events', 'PLAYER_EVENTS_V1', {
    ...events,
    firstSequence: 1,
    lastSequence: 1,
    eventCount: 1,
    eventsJsonB64: Buffer.from(JSON.stringify(left)).toString('base64url')
  })
  assert.equal(await probe(), null)
  await frame('player-events', 'PLAYER_EVENTS_V1', events)
  await frame('metrics', 'METRICS_V1', { ...metrics, state: 'active', ups: 60, tps: 59, gameTick: 199 })
  assert.equal(await probe(), null)
  await frame('metrics', 'METRICS_V1', { ...metrics, writtenAtUnixMs: now - 7000 })
  assert.equal(await probe(), null)
  await frame('metrics', 'METRICS_V1', metrics, true)
  assert.equal(await probe(), null)
  await frame('metrics', 'METRICS_V1', metrics)
  assert.equal((await probe())?.fingerprint, first.fingerprint)
  await frame('metrics', 'METRICS_V1', { ...metrics, sessionId: randomUUID() })
  assert.notEqual((await probe())?.fingerprint, first.fingerprint)
  await assert.rejects(host.pauseEvidence!(since, null, AbortSignal.abort()), { name: 'AbortError' })
  f.state.proc = null
  assert.equal(await probe(), null)
})
