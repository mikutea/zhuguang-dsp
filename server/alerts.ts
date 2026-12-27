import { randomUUID } from 'node:crypto'
import type { AlertStatus, AlertEvent, AlertKind, Settings, HostSample } from '../shared/contracts.js'
import { diskAlerts, type DiskReading } from '../shared/storage.js'
import type { Journal, Policy } from './journal.js'
const minute = 60_000
/** Only successful samples end a telemetry incident. Unknown probes and maintenance
 * must not turn a pending outage into a false "recovered" notification. */
export function conditions(
  previous: AlertKind[],
  host: HostSample,
  policy: Policy,
  cfg: Settings,
  queueHealthy: boolean,
  maintaining: boolean,
  signalLost: boolean,
  now: number,
  volumes?: DiskReading[]
) {
  const active = new Set<AlertKind>()
  const hold = (key: AlertKind) => {
    if (previous.includes(key)) active.add(key)
  }
  const usable =
    host.state === 'running' && host.bridgeReady && Math.abs(now - Date.parse(host.sampledAt)) <= 45_000
  if (!queueHealthy) active.add('queue')
  if (policy.locked) active.add('blocked')
  if (policy.backupError) active.add('backup')
  if (policy.cleanupError) active.add('cleanup')
  if (signalLost) active.add('signal')
  if (policy.wanted && !usable) {
    if (host.state === 'stopped' && !policy.locked && !maintaining) {
      active.add('stopped')
      if (cfg.restart && policy.attempts.length >= 3) active.add('exhausted')
    } else {
      hold('stopped')
      hold('exhausted')
    }
  }
  const limit = cfg.lowDiskGB * 1024 ** 3
  if (volumes?.length) {
    for (const role of ['system', 'save', 'backup'] as const) {
      const volume = volumes.find(v => v.roles.includes(role))
      if (!volume || volume.freeBytes === null) hold(diskAlerts[role])
      else if (volume.freeBytes < limit) {
        // A missing path may return after a shared disk already raised an alarm through
        // another role. Keep the original incident until the measured space recovers.
        const ongoing = volume.roles.filter(r => previous.includes(diskAlerts[r]))
        if (ongoing.length ? ongoing.includes(role) : volume.roles[0] === role) active.add(diskAlerts[role])
      }
    }
  } else {
    hold('systemDisk')
    hold('backupDisk')
    if (host.metrics.diskFreeBytes === null) hold('disk')
    else if (host.metrics.diskFreeBytes < limit) active.add('disk')
  }
  if (host.state !== 'stopped' && (!usable || host.metrics.ups === null || host.playerCount === null))
    hold('ups')
  if (
    usable &&
    host.playerCount !== null &&
    host.playerCount > 0 &&
    (previous.includes('ups') ||
      (policy.lowSince !== null && Date.parse(host.sampledAt) - policy.lowSince >= minute)) &&
    host.metrics.ups !== null &&
    host.metrics.ups < cfg.lowUps
  )
    active.add('ups')
  if (cfg.backupMinutes && policy.nextBackup && host.state !== 'stopped') {
    if (now - policy.nextBackup >= 5 * minute && !maintaining) active.add('overdue')
    else if (maintaining) hold('overdue')
  }
  return Array.from(active)
}

export class Alerts {
  private state: AlertStatus
  private receivingSince?: number
  private dirty = false
  constructor(
    private readonly db: Journal,
    private readonly changed: () => void
  ) {
    const saved = db.get<AlertStatus>('notify-state')
    // Explicitly project the local timeline. Never carry unrelated legacy fields over the API.
    this.state = {
      active: saved?.active ?? [],
      history: (saved?.history ?? [])
        .slice(0, 40)
        .map(({ id, kind, at, resolved }) => ({ id, kind, at, resolved }))
    }
  }
  status(): AlertStatus {
    return this.state
  }
  get active() {
    return this.state.active
  }
  get unhealthy() {
    return this.dirty
  }
  observe(
    sample: HostSample,
    p: Policy,
    cfg: Settings,
    healthy: boolean,
    maintaining: boolean,
    volumes?: DiskReading[]
  ) {
    const now = Date.now()
    const lost =
      sample.state === 'unknown' ||
      (sample.state === 'running' && !sample.bridgeReady) ||
      Math.abs(now - Date.parse(sample.sampledAt)) > 45_000
    if (lost && !maintaining) this.receivingSince ??= now
    else this.receivingSince = undefined
    const signalLost =
      lost &&
      (this.active.includes('signal') ||
        (this.receivingSince !== undefined && now - this.receivingSince >= 45_000))
    const next = conditions(this.active, sample, p, cfg, healthy, maintaining, signalLost, now, volumes)
    const events: AlertEvent[] = []
    for (const kind of new Set([...next, ...this.active])) {
      if (next.includes(kind) === this.active.includes(kind)) continue
      events.push({ id: randomUUID(), kind, at: new Date(now).toISOString(), resolved: !next.includes(kind) })
    }
    if (!events.length && !this.dirty) return
    if (events.length) this.state = { active: next, history: [...events, ...this.state.history].slice(0, 40) }
    const wasDirty = this.dirty
    try {
      this.db.put('notify-state', this.state)
      this.dirty = false
    } catch {
      this.dirty = true
    }
    if (events.length || this.dirty !== wasDirty) this.changed()
  }
}
