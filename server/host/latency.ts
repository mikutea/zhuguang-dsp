import { z } from 'zod'
import type { HostOptions, HostSample, PlayerLatency } from '../../shared/host.js'
import { check } from './io.js'
import { bridgeKey, fresh, integer, signed } from './protocol.js'
import { decode, roster, sessionPlayerId } from './snapshot.js'

const lifetime = 15_000
const measurements = z
  .array(
    z.strictObject({
      sessionPlayerId,
      latencyMs: z.number().int().min(0).max(20_000),
      measuredAtUnixMs: z.number().int().positive()
    })
  )
  .max(64)

/** Use the monitor's verified process and connections. A UI poll must never trigger a Windows probe. */
export async function playerLatency(options: HostOptions, host: HostSample): Promise<PlayerLatency> {
  const { pid, players } = host
  const sampled = Date.parse(host.sampledAt)
  const hostAge = Date.now() - sampled
  if (
    options.mode !== 'windows' ||
    host.source !== 'windows' ||
    host.state !== 'running' ||
    !host.bridgeReady ||
    !pid ||
    !players?.length ||
    players.length !== host.playerCount ||
    !(hostAge >= 0 && hostAge <= 45_000)
  )
    return { samples: [] }

  try {
    const dir = options.bridgeDirectory
    const key = await bridgeKey(options)
    const frame = await signed(dir, 'player-latency', key)
    const written = integer(frame.writtenAtUnixMs)
    const frameAge = Date.now() - written
    check(integer(frame.processId) === pid && frameAge >= 0 && frameAge < lifetime)
    const rows = measurements.parse(decode(frame.samplesJsonB64))
    if (!rows.length) return { samples: [] }

    // A roster has no PID. Bind it to the PID-bearing latency frame and a fresh ready heartbeat.
    const [beat, current] = await Promise.all([signed(dir, 'heartbeat', key), signed(dir, 'players', key)])
    const started = integer(beat.startedAtUnixMs)
    const proc = { pid, started }
    fresh(beat, proc)
    check(beat.state === 'ready' && started > 0)
    // The Windows monitor records uptime in whole seconds, rounded down.
    check(Math.floor((sampled - started) / 1000) === host.uptimeSeconds)
    check(frame.sessionId === current.sessionId && written >= started)
    const online = new Map(roster(current, proc).map(p => [p.id, p.connectedAt]))
    const known = new Map(players.map(p => [p.id, p.connectedAt]))
    const now = Date.now()
    check(written <= now && now - sampled <= 45_000)
    const samples: PlayerLatency['samples'] = []
    for (const [i, row] of rows.entries()) {
      check(!i || rows[i - 1]!.sessionPlayerId < row.sessionPlayerId)
      check(row.measuredAtUnixMs <= written)
      const id = frame.sessionId + ':' + row.sessionPlayerId
      const joined = online.get(id)
      const ageMs = now - row.measuredAtUnixMs
      if (!joined || joined !== known.get(id)) continue
      if (row.measuredAtUnixMs < Date.parse(joined) || ageMs >= lifetime) continue
      samples.push({ id, latencyMs: row.latencyMs, ageMs })
    }
    return { samples }
  } catch {
    // Optional telemetry never changes the trusted snapshot or discloses Bridge errors.
    return { samples: [] }
  }
}
