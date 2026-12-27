/** Numeric Steam build identifiers. Do not use the in-game product version here. */
export type SteamAction =
  | { type: 'pin'; locked: boolean }
  | { type: 'install'; build: string }
  | { type: 'rollback' | 'recover'; id: string }

export interface SteamChange {
  id: string
  at: string
  type: 'install' | 'rollback'
  state: 'pending' | 'installed' | 'rolled-back' | 'reverted' | 'failed'
  from: string
  to: string
  count: number
  digest: string
  restorable: boolean
}

export interface SteamSnapshot {
  installed: string | null
  latest: string | null
  locked: string | null
  checkedAt: string | null
  /** Channel configured. A check must still verify authorization. */
  available: boolean
  issue: string | null
  changes: SteamChange[]
}
