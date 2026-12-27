import { Readable } from 'node:stream'
import type { RecordPoint, PerformanceReport, Workload, WorkloadSummary } from '../shared/contracts.js'

export const intervalMs = 15_000
export function cutoff(now = Date.now()) {
  return Math.floor(now / intervalMs) * intervalMs
}
function workload(sample: RecordPoint): Workload | undefined {
  if (sample.state !== 'running' || sample.playerCount === null) return
  return sample.playerCount === 0 ? 'idle' : sample.playerCount === 1 ? 'solo' : 'multi'
}
function finite(n: number | null): n is number {
  return n !== null && Number.isFinite(n) && n >= 0
}
function values(points: RecordPoint[], field: 'ups' | 'cpuPercent' | 'memoryBytes' | 'playerCount') {
  return points
    .map(p => p[field])
    .filter(finite)
    .sort((a, b) => a - b)
}
function quantile(sorted: number[], p: number) {
  return sorted[Math.ceil(sorted.length * p) - 1] ?? null
}
export function summarize(rows: RecordPoint[], from: number, until: number): PerformanceReport {
  const groups: Workload[] = ['idle', 'solo', 'multi']
  const stopped = rows.filter(p => p.state === 'stopped').length
  const unknown = rows.filter(
    p => p.state === 'unknown' || (p.state === 'running' && p.playerCount === null)
  ).length
  return {
    from,
    until,
    intervalSeconds: intervalMs / 1000,
    expected: (until - from) / intervalMs,
    received: rows.length,
    stopped,
    unknown,
    peakPlayers:
      values(
        rows.filter(r => r.state === 'running'),
        'playerCount'
      ).at(-1) ?? null,
    groups: groups.map((kind): WorkloadSummary => {
      const samples = rows.filter(p => workload(p) === kind)
      const ups = values(samples, 'ups')
      return {
        kind,
        observations: samples.length,
        measured: ups.length,
        achieved: ups.filter(n => n >= 60).length,
        lowUps: quantile(ups, 0.05),
        medianUps: quantile(ups, 0.5),
        highCpu: quantile(values(samples, 'cpuPercent'), 0.95),
        peakMemory: values(samples, 'memoryBytes').at(-1) ?? null
      }
    })
  }
}

// Explicit columns. Never export player or game identity, settings or paths.
export function performanceCsv(rows: RecordPoint[], mode: 'demo' | 'windows') {
  function* make() {
    yield Buffer.from(
      '\uFEFFsource,time_utc,state,player_count,ups,tps,cpu_pct,memory_bytes,disk_free_bytes,rx_bytes_per_second,tx_bytes_per_second\r\n'
    )
    const fields: (keyof RecordPoint)[] = [
      'playerCount',
      'ups',
      'tps',
      'cpuPercent',
      'memoryBytes',
      'diskFreeBytes',
      'networkReceiveBytesPerSecond',
      'networkSendBytesPerSecond'
    ]
    for (let i = 0; i < rows.length; i += 200) {
      const lines = rows.slice(i, i + 200).map(p =>
        [
          mode,
          new Date(p.time).toISOString(),
          p.state === 'running' || p.state === 'stopped' ? p.state : 'unknown',
          ...fields.map(key => {
            const n = p[key]
            return typeof n === 'number' && finite(n) ? n : ''
          })
        ].join(',')
      )
      yield Buffer.from(lines.join('\r\n') + '\r\n')
    }
  }
  return Readable.from(make(), { objectMode: false })
}
