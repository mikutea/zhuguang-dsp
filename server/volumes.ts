import { createHash } from 'node:crypto'
import { stat, statfs } from 'node:fs/promises'
import { parse } from 'node:path'
import type { DiskRole, DiskStatus, DiskReading } from '../shared/contracts.js'
import type { Journal } from './journal.js'
import type { Config } from './config.js'

const hour = 3_600_000
const gib = 1024 ** 3
const roles: DiskRole[] = ['system', 'save', 'backup']
const historyKey = 'volume-hours-v1'

export type ProbeResult = { id: string; totalBytes: number; freeBytes: number }
type Reading = DiskReading & { id?: string }
type Window = { hour: number; values: { id: string; bytes: number }[] }
export type VolumeProbe = (path: string) => Promise<ProbeResult | undefined>

/** Only an opaque, local series identifier is persisted. Never return mount paths or IDs. */
export const probeVolume: VolumeProbe = async path => {
  const [attr, disk] = await Promise.all([stat(path, { bigint: true }), statfs(path)])
  const totalBytes = disk.bsize * disk.blocks
  const freeBytes = disk.bsize * disk.bavail
  if (
    !attr.isDirectory() ||
    !Number.isSafeInteger(totalBytes) ||
    totalBytes <= 0 ||
    !Number.isSafeInteger(freeBytes) ||
    freeBytes < 0 ||
    freeBytes > totalBytes
  )
    return
  // A Windows drive letter alone does not distinguish mounted volumes.
  const root = parse(path).root.toUpperCase()
  const identity = attr.dev === 0n || root.startsWith('\\\\') ? root : 'local'
  const id = createHash('sha256')
    .update([attr.dev, identity, totalBytes].join('|'))
    .digest('hex')
    .slice(0, 24)
  return { id, totalBytes, freeBytes }
}

export function groupVolumes(input: Partial<Record<DiskRole, ProbeResult>>): Reading[] {
  const out: Reading[] = []
  for (const role of roles) {
    const value = input[role]
    if (!value) {
      out.push({ roles: [role], freeBytes: null, totalBytes: null })
      continue
    }
    const same = out.find(row => row.id === value.id)
    if (!same) out.push({ ...value, roles: [role] })
    else {
      same.roles.push(role)
      // Quotas may differ between directories. Use the most conservative valid reading.
      same.freeBytes = Math.min(same.freeBytes!, value.freeBytes)
    }
  }
  return out
}

function describe(row: Reading, history: Window[], slot: number): DiskStatus {
  const { id, roles: uses, freeBytes, totalBytes } = row
  const points = new Map<number, number>()
  if (id) {
    for (const sample of history) {
      const v = sample.values.find(s => s.id === id)
      if (v) points.set(slot - sample.hour, v.bytes)
    }
  }
  if (freeBytes !== null) points.set(0, freeBytes)
  const prior = (h: number) => points.get(h) ?? null
  const change = (h: number) => (freeBytes === null || !points.has(h) ? null : freeBytes - points.get(h)!)
  const days: number[] = []
  // Require consecutive, day-spaced observations. Do not extrapolate a single large install.
  for (let h = 24; h <= 168; h += 24) {
    if (!points.has(h) || !points.has(h - 24)) break
    days.push(points.get(h)! - points.get(h - 24)!)
  }
  let daysLeft: number | null = null
  if (freeBytes === 0) daysLeft = 0
  else if (
    freeBytes !== null &&
    days.length >= 3 &&
    days.at(0)! > 0 &&
    days.filter(n => n > 0).length * 3 >= days.length * 2 &&
    days.reduce((a, b) => a + b, 0) > 0
  ) {
    const sorted = [...days].sort((a, b) => a - b)
    const median = (sorted[Math.floor((days.length - 1) / 2)]! + sorted[Math.floor(days.length / 2)]!) / 2
    if (median >= 1024 ** 2) daysLeft = Math.ceil(freeBytes / median)
  }
  return {
    roles: uses,
    totalBytes,
    freeBytes,
    daysLeft,
    measuredDays: days.length,
    change24h: change(24),
    change7d: change(168),
    week: Array.from({ length: 43 }, (_, i) => prior(168 - i * 4))
  }
}

function demoVolumes(now: number, saveFree: number | null): Reading[] {
  const day = (now / (24 * hour)) % 180
  const system = {
    id: 'demo-system',
    totalBytes: 96 * gib,
    freeBytes: Math.round((59 - day * 0.18 + Math.sin(now / (5 * hour)) * 0.09) * gib)
  }
  const save = saveFree === null ? undefined : { id: 'demo-data', totalBytes: 256 * gib, freeBytes: saveFree }
  return groupVolumes({ system, save, backup: save })
}

/** One bounded seven-day series, in the existing journal. Missing or stalled probes must never
 * block the game adapter indefinitely. At most one filesystem request per role is in flight. */
export class VolumeMonitor {
  private history: Window[] = []
  private active = new Map<DiskRole, Promise<ProbeResult | undefined>>()
  private current: DiskStatus[] = []
  private readonly locations: Record<DiskRole, string>
  private readonly demo: boolean
  constructor(
    cfg: Pick<Config, 'mode' | 'host' | 'backupDir'>,
    private readonly db: Pick<Journal, 'get' | 'put'>,
    private readonly probe: VolumeProbe = probeVolume,
    private readonly timeout = 1500
  ) {
    this.demo = cfg.mode === 'demo'
    this.locations = {
      system: process.env.SystemRoot || (process.env.SystemDrive && process.env.SystemDrive + '\\') || '',
      save: cfg.host.saveDirectory,
      backup: cfg.backupDir
    }
    if (this.demo) return
    try {
      const entries = db.get<Window[]>(historyKey)
      if (Array.isArray(entries))
        this.history = entries
          .slice(-169)
          .filter(
            item =>
              Number.isSafeInteger(item?.hour) &&
              Array.isArray(item.values) &&
              item.values.length <= 3 &&
              item.values.every(
                entry =>
                  typeof entry?.id === 'string' && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0
              )
          )
    } catch {
      /* Capacity display must also work without the trend data. */
    }
  }

  private async read(role: DiskRole) {
    const path = this.locations[role]
    if (!path || this.active.has(role)) return
    const task = Promise.resolve()
      .then(() => this.probe(path))
      .catch(() => undefined)
      .finally(() => this.active.delete(role))
    this.active.set(role, task)
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        task,
        new Promise<undefined>(resolve => {
          timer = setTimeout(() => resolve(undefined), this.timeout)
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async poll() {
    if (this.demo) return []
    const [system, save, backup] = await Promise.all(roles.map(role => this.read(role)))
    return groupVolumes({ system, save, backup })
  }

  observe(rows: Reading[], saveFree: number | null, now: number): DiskStatus[] {
    const slot = Math.floor(now / hour)
    if (this.demo) {
      rows = demoVolumes(now, saveFree)
      if (!this.history.length) {
        for (let age = 168; age > 0; age--) {
          const at = (slot - age) * hour
          const sample = demoVolumes(at, Math.round((168.6 + age * 0.017 + Math.sin(age / 8) * 0.24) * gib))
          this.history.push({
            hour: slot - age,
            values: sample.map(v => ({ id: v.id!, bytes: v.freeBytes! }))
          })
        }
      }
    }
    const recent = this.history.filter(r => r.hour >= slot - 168 && r.hour <= slot)
    const current = recent.find(r => r.hour === slot)
    const values = current ? [...current.values] : []
    for (const row of rows) {
      if (row.id && row.freeBytes !== null && !values.some(s => s.id === row.id) && values.length < 3)
        values.push({ id: row.id, bytes: row.freeBytes })
    }
    if (!current || values.length !== current.values.length || recent.length !== this.history.length) {
      this.history = [...recent.filter(r => r.hour !== slot), { hour: slot, values }]
      if (!this.demo) {
        try {
          this.db.put(historyKey, this.history)
        } catch {
          /* A full disk must not stall the scheduler. */
        }
      }
    }
    this.current = rows.map(row => describe(row, this.history, slot))
    return this.current
  }

  status(stale: boolean): DiskStatus[] {
    return stale
      ? this.current.map(r => ({
          ...r,
          freeBytes: null,
          totalBytes: null,
          change24h: null,
          change7d: null,
          daysLeft: null,
          week: []
        }))
      : this.current
  }
}
