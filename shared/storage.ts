import type { BackupReason } from './vault.js'

export type DiskRole = 'system' | 'save' | 'backup'
export type DiskReading = {
  roles: DiskRole[]
  freeBytes: number | null
  totalBytes: number | null
}
export type DiskStatus = DiskReading & {
  /** Free space, in four-hour steps, oldest first. Null is a gap, never zero. */
  week: (number | null)[]
  change24h: number | null
  change7d: number | null
  daysLeft: number | null
  measuredDays: number
}

export type Retention = {
  limit: number
  managed: number
  candidates: string[]
  groups: { reason: BackupReason; count: number; bytes: number }[]
  bytes: number
  unreadable: number
}

export const roleTitle: Record<DiskRole, string> = { system: '系统', save: '存档', backup: '备份' }
export function diskTitle(roles: DiskRole[]) {
  return roles.length === 3 ? '系统、存档与备份盘' : roles.map(role => roleTitle[role]).join('与') + '盘'
}

export const diskAlerts = { system: 'systemDisk', save: 'disk', backup: 'backupDisk' } as const
