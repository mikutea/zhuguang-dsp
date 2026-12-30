import { z } from 'zod'
import type { HostPlayer, HostPlayerEvent, HostSample } from '../../shared/host.js'
import { check, iso } from './io.js'
import {
  bridgeKey,
  bridgeSkewMs,
  fresh,
  integer,
  ready,
  signed,
  type BridgePaths,
  type Identity,
  type Row
} from './protocol.js'

export const sessionPlayerId = z.string().regex(/^player-[0-9]{6,12}$/u)
const session = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u)
const display = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/u)
const timestamp = z.number().int().positive()
const eventList = z
  .array(
    z.strictObject({
      sequence: timestamp,
      type: z.enum(['join', 'leave', 'firstObserved']),
      displayName: display,
      sessionPlayerId,
      observedAtUnixMs: timestamp
    })
  )
  .max(256)
const playerList = z
  .array(
    z.strictObject({
      sessionPlayerId,
      displayName: display,
      online: z.literal(true),
      joinedAtUnixMs: timestamp,
      location: z.string().regex(/^(deep-space|(?:planet|star):[1-9]\d{0,9})$/u)
    })
  )
  .max(64)

export function decode(text: string): unknown {
  const bytes = Buffer.from(text, 'base64url')
  check(bytes.toString('base64url') === text)
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

function history(row: Row<'player-events'>, process: Identity | null) {
  const written = integer(row.writtenAtUnixMs)
  if (process) fresh(row, process)
  else check(integer(row.processId) > 0 && written > 0 && written <= Date.now() + bridgeSkewMs)
  const sessionId = session.parse(row.sessionId)
  const records = eventList.parse(decode(row.eventsJsonB64))
  const first = integer(row.firstSequence)
  check(records.length === integer(row.eventCount) && (records[0]?.sequence ?? 0) === first)
  check((records.at(-1)?.sequence ?? 0) === integer(row.lastSequence))
  const events: HostPlayerEvent[] = records.map((entry, index) => {
    check(entry.sequence === first + index && entry.observedAtUnixMs <= written)
    return {
      sessionId,
      sequence: entry.sequence,
      type: entry.type,
      playerId: sessionId + ':' + entry.sessionPlayerId,
      name: entry.displayName,
      occurredAt: iso(entry.observedAtUnixMs)
    }
  })
  return { sessionId, events, written }
}

export function roster(row: Row<'players'>, proc: Identity): HostPlayer[] {
  fresh(row, proc)
  const sid = session.parse(row.sessionId)
  check(integer(row.sequence) > 0 && row.state === 'active' && row.truncated === 'false')
  const list = playerList.parse(decode(row.playersJsonB64))
  check(list.length === integer(row.playerCount))
  return list.map((player, index) => {
    check(!index || list[index - 1]!.sessionPlayerId < player.sessionPlayerId)
    check(
      player.joinedAtUnixMs <= integer(row.writtenAtUnixMs) + bridgeSkewMs &&
        player.joinedAtUnixMs >= proc.started
    )
    const place = player.location.split(':')
    return {
      name: player.displayName,
      id: sid + ':' + player.sessionPlayerId,
      connectedAt: iso(player.joinedAtUnixMs),
      planet: place[0] === 'deep-space' ? '深空' : (place[0] === 'planet' ? '行星 ' : '恒星 ') + place[1]
    }
  })
}

type Snapshot = Pick<HostSample, 'players' | 'events' | 'versions' | 'bridgeReady'> & {
  ups: number | null
  tps: number | null
  canKick: boolean
  // An unavailable metrics frame is necessary for Nebula 0.9.27.3 auto-pause,
  // but is never sufficient proof by itself.
  idleFrame?: { rosterSession: string; metricsSession: string; rosterAt: number; metricsAt: number }
}

export function unavailable(): Snapshot {
  return {
    bridgeReady: false,
    players: null,
    events: null,
    canKick: false,
    ups: null,
    tps: null,
    versions: { game: null, nebula: null, bepinex: null, bridge: null }
  }
}

export async function snapshot(paths: BridgePaths, proc: Identity | null): Promise<Snapshot> {
  const status = unavailable()
  const key = await bridgeKey(paths).catch(() => null)
  if (!key) return status
  const dir = paths.bridgeDirectory
  // Events are historical. A stopped game may still have a valid signed final event window.
  const batch = await signed(dir, 'player-events', key)
    .then(row => history(row, proc))
    .catch(() => null)
  status.events = batch?.events ?? null
  if (!proc) return status
  if (
    !(await ready(paths, proc, key).then(
      () => true,
      () => false
    ))
  )
    return status
  status.bridgeReady = true
  const [metrics, versions, actions, players] = await Promise.all([
    signed(dir, 'metrics', key)
      .then(row => {
        fresh(row, proc)
        // The metrics plugin has its own UUID, independent of multiplayer sessions.
        const metricsSession = session.parse(row.sessionId)
        if (row.state === 'unavailable' && row.ups === '-1' && row.tps === '-1' && row.gameTick === '-1')
          return { ups: null, tps: null, quiet: { metricsSession, metricsAt: integer(row.writtenAtUnixMs) } }
        check(row.state === 'active' && /^\d+$/u.test(row.gameTick))
        for (const value of [row.ups, row.tps])
          check(/^\d+(?:\.\d{1,3})?$/u.test(value) && Number.isFinite(Number(value)))
        return { ups: Number(row.ups), tps: Number(row.tps), quiet: null }
      })
      .catch(() => null),
    signed(dir, 'versions', key)
      .then(row => {
        fresh(row, proc)
        const { game, bridge, bepinex, nebula } = row
        check([game, bridge, bepinex, nebula].every(value => /^[!-~]{1,128}$/u.test(value)))
        return { game, bridge, bepinex, nebula }
      })
      .catch(() => null),
    signed(dir, 'player-actions', key)
      .then(row => {
        fresh(row, proc)
        check(row.state === 'available' || row.state === 'unavailable')
        return row
      })
      .catch(() => null),
    signed(dir, 'players', key)
      .then(row => ({ row, list: roster(row, proc) }))
      .catch(() => null)
  ])
  status.ups = metrics?.ups ?? null
  status.tps = metrics?.tps ?? null
  if (versions) status.versions = versions
  // The roster V1 frame carries no PID. Bind it using a current signed event/capability frame.
  if (players) {
    const sid = players.row.sessionId
    if ((actions && actions.sessionId !== sid) || (batch && batch.sessionId !== sid)) return status
    if (batch || actions) status.players = players.list
    if (
      batch &&
      !players.list.length &&
      batch.written === integer(players.row.writtenAtUnixMs) &&
      metrics?.quiet &&
      (versions?.bridge === '0.1.7' || versions?.bridge === '0.1.8') &&
      versions.nebula === '0.9.27.3'
    ) {
      status.idleFrame = { rosterSession: sid, rosterAt: batch.written, ...metrics.quiet }
    }
    status.canKick = actions?.state === 'available' && actions.writtenAtUnixMs === players.row.writtenAtUnixMs
  }
  return status
}
