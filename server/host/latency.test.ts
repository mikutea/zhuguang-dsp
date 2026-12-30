import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { HostSample } from '../../shared/host.js'
import { buildServer } from '../api.js'
import { hashPassword } from '../auth.js'
import { demoConfig } from '../config.js'
import { Control } from '../control.js'
import { playerLatency } from './latency.js'
import { snapshot } from './snapshot.js'
import { createWindows } from './windows.js'

const json = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const empty = { samples: [] }

async function fixture(t: TestContext, count = 2) {
  const temp = await mkdtempDisposable(join(tmpdir(), 'dyson-latency-'))
  t.after(() => temp.remove())
  const options = {
    mode: 'windows' as const,
    root: temp.path,
    saveDirectory: temp.path,
    logFile: join(temp.path, 'test.log'),
    startTaskName: 'test-only',
    bridgeDirectory: join(temp.path, 'bridge'),
    bridgeSecretFile: join(temp.path, 'test.secret')
  }
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const key = randomBytes(32).toString('hex')
  await mkdir(options.bridgeDirectory)
  await writeFile(options.bridgeSecretFile, key)
  async function write(name: string, fields: Record<string, unknown>, corrupt = false) {
    const protocol = 'DYSON_CONTROL_' + name.toUpperCase().replaceAll('-', '_') + '_V1'
    const values = { protocol, ...fields }
    const hmac = createHmac('sha256', corrupt ? 'bad' : key)
      .update(Object.values(values).join('\n'))
      .digest('hex')
    const text = Object.entries({ ...values, hmac })
      .map(pair => pair.join('='))
      .join('\n') + '\n'
    await writeFile(join(options.bridgeDirectory, name), text)
  }
  const sessionId = randomUUID()
  const proc = { pid: process.pid, started: now - 60_700 }
  const frame = { sessionId, processId: proc.pid, writtenAtUnixMs: now }
  const beat = {
    pluginVersion: '0.1.8',
    processId: proc.pid,
    startedAtUnixMs: proc.started,
    writtenAtUnixMs: now,
    state: 'ready'
  }
  const players = Array.from({ length: count }, (_, i) => ({
    sessionPlayerId: 'player-' + String(i + 1).padStart(count === 64 ? 12 : 6, '0'),
    displayName: 'private fixture',
    online: true,
    joinedAtUnixMs: now - 30_000,
    location: 'deep-space'
  }))
  const roster = {
    sessionId,
    writtenAtUnixMs: now,
    sequence: 3,
    state: 'active',
    truncated: false,
    playerCount: count,
    playersJsonB64: json(players)
  }
  const rows = players.map(({ sessionPlayerId }, i) => ({
    sessionPlayerId,
    latencyMs: i === 0 ? 0 : 20_000,
    measuredAtUnixMs: now - 500
  }))
  const publish = (samples: unknown, extra = {}, corrupt = false) =>
    write('player-latency', { ...frame, samplesJsonB64: json(samples), ...extra }, corrupt)
  await write('heartbeat', beat)
  await write('players', roster)
  await write('player-actions', { ...frame, state: 'available' })
  let probes = 0
  const monitor = createWindows(options, async () => {
    probes++
    return {
      at: now,
      proc: { ...proc, cpuMs: 0, memory: 1024, save: null },
      cores: 1,
      taskReady: false,
      taskManaged: true,
      taskBusy: true,
      steamSession: true,
      legacyRestore: false,
      bridgeBound: true,
      network: null
    }
  })
  const host = await monitor.sample()
  assert.equal(host.playerCount, count)
  assert.equal(host.capabilities.playerActions, true)
  const read = (changes: Partial<HostSample> = {}) => playerLatency(options, { ...host, ...changes })
  return {
    options, proc, now, frame, beat, players, roster, rows, write, publish, read, host,
    probes: () => probes
  }
}

test('latency supports 64 players and both RTT bounds without extra probes or caching', async t => {
  const f = await fixture(t, 64)
  assert.deepEqual(await f.read(), empty)
  await f.publish(f.rows)
  const samples = f.host.players!.map(({ id }, i) => ({ id, latencyMs: f.rows[i]!.latencyMs, ageMs: 500 }))
  assert.deepEqual(await f.read(), { samples })
  await f.publish([])
  assert.deepEqual(await f.read(), empty)
  assert.equal(f.probes(), 1)
})

test('admin latency API reads signed updates between host probes and drops untrusted data', async t => {
  const f = await fixture(t)
  const config = demoConfig(join(f.options.root, 'panel'))
  const control = await Control.open(config, undefined, false)
  let app: Awaited<ReturnType<typeof buildServer>> | undefined
  try {
    // Keep the fixture journal and saves. Only the session and verified sample use Windows semantics.
    const password = randomUUID()
    config.mode = 'windows'
    config.host = f.options
    config.passwordHash = await hashPassword(password)
    const monitor = t.mock.method(control.host, 'sample', async () => f.host)
    await control.refresh()
    app = await buildServer(control)
    const host = '127.0.0.1:' + config.port
    const url = '/api/player-latency'
    const headers = { host, origin: 'http://' + host, 'x-dyson': 'console' }
    const login = await app.inject({
      method: 'POST',
      url: '/api/session',
      headers,
      payload: { username: 'admin', password }
    })
    assert.equal(login.statusCode, 200)
    const ticket = login.cookies[0]!
    const cookie = ticket.name + '=' + ticket.value
    const view = () => app!.inject({ url, headers: { ...headers, cookie } })
    const id = f.host.players![0]!.id
    for (const latencyMs of [43, 51]) {
      await f.publish([{ ...f.rows[0], latencyMs }])
      assert.equal((await app.inject({ url, headers })).statusCode, 401)
      const response = await view()
      assert.equal(response.headers['cache-control'], 'private, no-store')
      assert.deepEqual(response.json(), { data: { samples: [{ id, latencyMs, ageMs: 500 }] } })
    }
    await f.publish(f.rows, {}, true)
    assert.deepEqual((await view()).json(), { data: empty })
    assert.equal(monitor.mock.callCount(), 1)
    assert.equal(control.latestSample, f.host)
  } finally {
    if (app) await app.close()
    else await control.close()
  }
})

test('latency requires both rosters and expires individual samples at 15 seconds', async t => {
  const f = await fixture(t)
  const first = { ...f.rows[0], measuredAtUnixMs: f.now - 14_999 }
  const expired = { ...f.rows[1], measuredAtUnixMs: f.now - 15_000 }
  const foreign = { ...f.rows[1], sessionPlayerId: 'player-999999' }
  const expected = { samples: [{ id: f.host.players![0]!.id, latencyMs: 0, ageMs: 14_999 }] }
  await f.publish([first, expired, foreign])
  assert.deepEqual(await f.read(), expected)
  await f.publish([first, f.rows[1]])
  assert.deepEqual(await f.read({ players: f.host.players!.slice(0, 1), playerCount: 1 }), expected)
  await f.write('players', { ...f.roster, playerCount: 1, playersJsonB64: json([f.players[0]]) })
  assert.deepEqual(await f.read(), expected)
  const rejoined = { ...f.players[0], joinedAtUnixMs: f.now - 200 }
  await f.write('players', { ...f.roster, playerCount: 1, playersJsonB64: json([rejoined]) })
  assert.deepEqual(await f.read(), empty)
  const connection = { ...f.host.players![0]!, connectedAt: new Date(rejoined.joinedAtUnixMs).toISOString() }
  assert.deepEqual(await f.read({ players: [connection], playerCount: 1 }), empty)
})

test('invalid latency frames are ignored without changing kick authority', async t => {
  const f = await fixture(t)
  const [a, b] = f.rows
  for (const invalid of [
    [b, a],
    [a, a],
    [a, { ...b, private: true }],
    [a, { ...b, latencyMs: -1 }],
    [a, { ...b, latencyMs: 20_001 }],
    [a, { ...b, latencyMs: 1.5 }],
    [a, { ...b, latencyMs: '5' }],
    [a, { ...b, measuredAtUnixMs: f.now + 1 }],
    [a, { ...b, sessionPlayerId: 'invalid' }],
    [a, { ...b, measuredAtUnixMs: null }],
    { samples: f.rows }
  ]) {
    await f.publish(invalid)
    assert.deepEqual(await f.read(), empty)
  }
  for (const extra of [
    { sessionId: randomUUID() },
    { processId: f.proc.pid + 1 },
    { writtenAtUnixMs: f.now - 15_000 },
    { writtenAtUnixMs: f.now + 1 },
    { samplesJsonB64: json(f.rows) + '=' },
    { samplesJsonB64: 'A'.repeat(16_384) },
    { protocol: 'DYSON_CONTROL_PLAYER_LATENCY_V2' },
    { extra: 1 }
  ]) {
    await f.publish(f.rows, extra)
    assert.deepEqual(await f.read(), empty)
  }
  await f.publish(f.rows, {}, true)
  assert.deepEqual(await f.read(), empty)
  const status = await snapshot(f.options, f.proc)
  assert.deepEqual(status.players, f.host.players)
  assert.equal(status.canKick, true)
})

test('latency checks the Windows monitor, ready heartbeat and signed online roster', async t => {
  const f = await fixture(t)
  await f.publish(f.rows)
  for (const change of [
    { source: 'demo' },
    { state: 'stopped' },
    { state: 'unknown' },
    { pid: f.proc.pid + 1 },
    { bridgeReady: false },
    { players: null },
    { players: [], playerCount: 0 },
    { sampledAt: new Date(f.now + 100).toISOString() },
    { sampledAt: new Date(f.now - 46_000).toISOString(), uptimeSeconds: 14 }
  ] satisfies Partial<HostSample>[]) assert.deepEqual(await f.read(change), empty)
  for (const change of [
    { processId: f.proc.pid + 1 },
    { startedAtUnixMs: f.proc.started + 2_000 },
    { writtenAtUnixMs: f.now - 11_000 },
    { state: 'unavailable' }
  ]) {
    await f.write('heartbeat', { ...f.beat, ...change })
    assert.deepEqual(await f.read(), empty)
  }
  await f.write('heartbeat', f.beat, true)
  assert.deepEqual(await f.read(), empty)
  await f.write('heartbeat', f.beat)
  for (const change of [
    { sessionId: randomUUID() },
    { writtenAtUnixMs: f.now - 11_000 },
    { state: 'inactive' },
    { truncated: true },
    { playersJsonB64: json(f.players.map(p => ({ ...p, online: false }))) }
  ]) {
    await f.write('players', { ...f.roster, ...change })
    assert.deepEqual(await f.read(), empty)
  }
  await f.write('players', f.roster, true)
  assert.deepEqual(await f.read(), empty)
})

test('idle evidence requires supported Bridge and Nebula versions independently of latency', async t => {
  const f = await fixture(t, 0)
  await f.write('player-events', {
    ...f.frame,
    firstSequence: 0,
    lastSequence: 0,
    eventCount: 0,
    eventsJsonB64: json([])
  })
  await f.write('metrics', {
    ...f.frame,
    sessionId: randomUUID(),
    state: 'unavailable',
    ups: -1,
    tps: -1,
    gameTick: -1
  })
  await f.publish([], {}, true)
  for (const [bridge, nebula, expected] of [
    ['0.1.7', '0.9.27.3', true],
    ['0.1.8', '0.9.27.3', true],
    ['0.1.6', '0.9.27.3', false],
    ['0.1.8', '0.9.27.4', false]
  ] as const) {
    await f.write('versions', {
      processId: f.proc.pid,
      writtenAtUnixMs: f.now,
      game: '1',
      nebula,
      bepinex: '5',
      bridge
    })
    const result = await snapshot(f.options, f.proc)
    assert.equal(!!result.idleFrame, expected)
    assert.deepEqual(result.players, [])
  }
})
