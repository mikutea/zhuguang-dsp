import assert from 'node:assert/strict'
import test from 'node:test'
import { text } from 'node:stream/consumers'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { RecordPoint, PerformanceReport } from '../shared/contracts.js'
import { cutoff, intervalMs, performanceCsv, summarize } from './performance.js'
import { demoConfig } from './config.js'
import { Control } from './control.js'
import { buildServer } from './api.js'

const at = cutoff()
function reading(
  players: number | null,
  ups: number | null,
  state: RecordPoint['state'] = 'running'
): RecordPoint {
  return {
    state,
    playerCount: players,
    time: at,
    ups,
    tps: null,
    cpuPercent: null,
    memoryBytes: null,
    diskFreeBytes: null,
    totalMemoryBytes: null,
    networkReceiveBytesPerSecond: null,
    networkSendBytesPerSecond: null
  }
}

test('missing UPS, empty servers and unknown rosters cannot inflate the online target rate', () => {
  const rows = [
    reading(null, 60),
    reading(1, 60, 'unknown'),
    reading(0, null, 'stopped'),
    reading(0, 60),
    reading(1, null),
    reading(1, 0),
    reading(1, 59.99),
    reading(2, 60),
    { ...reading(5, 61), cpuPercent: 0, memoryBytes: 8 * 1024 ** 3 }
  ]
  const report = summarize(rows, at - 3600_000, at)
  assert.equal(report.expected, 240)
  assert.equal(report.received, 9)
  assert.equal(report.unknown, 2)
  assert.equal(report.stopped, 1)
  assert.equal(report.peakPlayers, 5)
  const [idle, solo, multi] = report.groups
  assert.equal(idle.achieved, 1)
  assert.deepEqual([solo.observations, solo.measured, solo.achieved, solo.lowUps], [3, 2, 0, 0])
  assert.deepEqual(
    [multi.observations, multi.achieved, multi.highCpu, multi.peakMemory],
    [2, 2, 0, 8 * 1024 ** 3]
  )
  assert.equal(solo.peakMemory, null)
  const empty = summarize([], at - 86400_000, at)
  assert.equal(empty.peakPlayers, null)
  assert.equal(empty.groups[0]!.medianUps, null)
})

test('P5, median, P95 are nearest ranks on non-missing values and CSV is an explicit projection', async () => {
  const data = Array.from({ length: 100 }, (_, i) => ({
    ...reading(2, 100 - i),
    cpuPercent: 100 - i,
    extra: 'hidden-internal-field'
  }))
  const multi = summarize(data, at - 3600_000, at).groups[2]!
  assert.deepEqual([multi.lowUps, multi.medianUps, multi.highCpu], [5, 50, 95])
  const csv = await text(performanceCsv([...data, reading(null, null)], 'demo'))
  assert.ok(!csv.includes('hidden-internal-field'))
  assert.equal(csv.trim().split('\r\n').length, 102)
  assert.match(csv, /demo,[\dT:.-]+Z,running,,,,,,,,/)
})

test('the API exports the same authenticated time buckets used by the report, including gaps', async () => {
  const parent = await realpath(tmpdir())
  const dir = await mkdtemp(join(parent, 'dyson-baseline-'))
  const config = demoConfig(dir)
  const control = await Control.open(config, undefined, false)
  const app = await buildServer(control)
  try {
    const until = cutoff(),
      start = until - 86_400_000
    const host = await control.host.sample()
    for (const [time, playerCount] of [
      [start, 99],
      [start + 1, 11],
      [start + intervalMs, 12],
      [start + intervalMs + 1, 13]
    ]) {
      control.db.record({ ...host, sampledAt: new Date(time).toISOString(), playerCount })
    }
    const buckets = control.db.observations('24h', until).rows
    assert.deepEqual(
      buckets.slice(0, 2).map(r => r.playerCount),
      [12, 13]
    )
    // A dense interval must not turn a seven-day chart into thousands of points.
    assert.ok(control.db.series('7d').length < 8)
    assert.ok(control.db.series('1h').length > 100)
    const headers = {
      host: '127.0.0.1:' + config.port,
      origin: 'http://127.0.0.1:' + config.port,
      'x-dyson': 'console'
    }
    const url = '/api/performance?span=24h'
    assert.equal((await app.inject({ url, headers })).statusCode, 401)
    const login = await app.inject({
      method: 'POST',
      url: '/api/session',
      headers,
      payload: { password: '' }
    })
    const key = login.cookies[0]!
    const auth = { ...headers, cookie: key.name + '=' + key.value }
    const res = await app.inject({ url, headers: auth })
    assert.equal(res.statusCode, 200)
    const report = res.json().data as PerformanceReport
    const file = '/api/performance/download?span=24h&until='
    const download = await app.inject({ url: file + report.until, headers: auth })
    assert.equal(download.statusCode, 200)
    assert.ok(String(download.headers['content-type']).startsWith('text/csv'))
    assert.equal(download.body.trim().split('\r\n').length, report.received + 1)
    assert.doesNotMatch(download.body, /Nova|example\.com|ID|北辰|_lastexit_/)
    assert.equal((await app.inject({ url: file + (until + 1), headers: auth })).statusCode, 400)
    assert.equal((await app.inject({ url: '/api/performance?span=1y', headers: auth })).statusCode, 400)
  } finally {
    await app.close()
    const actual = await realpath(dir)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^dyson-baseline-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 4 })
  }
})
