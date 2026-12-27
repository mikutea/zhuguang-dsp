export interface Save {
  name: string
  current: boolean
  bytes: number
  modifiedAt: string | null
  members: string[]
  status: 'complete' | 'incomplete' | 'invalid'
  issue: string | null
}

export type SnapshotReason = 'manual' | 'scheduled' | 'protection'
export type BackupReason = SnapshotReason | 'imported' | 'legacy' | 'unknown'

export interface BackupMember {
  fileName: string
  bytes: number
  sha256: string
}

export interface Rehearsal {
  at: string
  elapsedMs: number
  passed: boolean
  files: number
  bytes: number
  matches: boolean
  issue: string | null
}
export interface Backup {
  rehearsal?: Rehearsal
  id: string
  saveName: string
  createdAt: string | null
  reason: BackupReason
  bytes: number
  members: BackupMember[]
  status: 'unchecked' | 'verified' | 'invalid'
  issue: string | null
}

export interface RestoreResult {
  backup: Backup
  protection: Backup | null
  saveName: string
}
