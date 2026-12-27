export type AddonSide = 'both' | 'client' | 'server'
export type PackageKind = 'profile' | 'direct'
export interface Addon {
  /** Thunderstore Owner-Name or an opaque identifier for unmanaged files. */
  id: string
  name: string
  version: string | null
  /** Missing local manifest or loader version record, identified by exact trusted archive contents. */
  verifiedFrom?: 'archive'
  locked: string | null
  side: AddonSide | 'unknown'
  enabled: boolean
  managed: boolean
  protected: boolean
  dependencies: string[]
  issues: string[]
}
/** Counts across the complete local installation, including upgraded dependencies. */
export interface AddonSync {
  retained: number
  merged: number
  conflicts: number
}
export interface AddonOffer {
  id: string
  name: string
  version: string
  dependencies: string[]
  sha256: string | null
  source: 'local' | 'thunderstore'
  /** Only locally staged, checksum-verified plugins or BepInExPack archives are installable. */
  installable: boolean
  reason: string | null
  sync?: AddonSync
}
/** A staged archive is never a local install offer. Approval binds this
 * specific file, installation and side to a single maintenance request. */
export interface AuthorUpdate extends AddonOffer {
  currentVersion: string
  side: AddonSide | 'unknown'
  stage: 'blocked' | 'failed' | 'staged' | 'approved'
  review: string | null
  size: number | null
}
export interface AuthorStatus {
  automatic: boolean
  running: boolean
  attemptedAt: string | null
  checkedAt: string | null
  nextAt: string | null
  checked: number
  matched: number
  error: string | null
  updates: AuthorUpdate[]
}
export interface AddonChange {
  id: string
  at: string
  target: string
  summary: string
  restorable: boolean
}
export interface ClientArchive {
  name: string
  size: number
  sha256: string
  /** Downloads are derived on demand and have no persistent file timestamp. */
  createdAt: string | null
  count: number
  stale: boolean
}
export interface StarterTarget {
  id: string
  version: string
}
export interface AddonSnapshot {
  mods: Addon[]
  /** Still unassigned members of the verified Starter installation, in review order. */
  starterSides?: StarterTarget[]
  offers: AddonOffer[]
  changes: AddonChange[]
  configs: string[]
  profile: ClientArchive | null
  direct: ClientArchive | null
  directIssue: string | null
  /** Blocking issues for client export, not a game compatibility guarantee. */
  issues: string[]
}
export interface ConfigField {
  section: string
  key: string
  value: string
  type: 'boolean' | 'integer' | 'number' | 'string'
  options: string[]
  min: number | null
  max: number | null
}
export interface ConfigView {
  file: string
  revision: string
  fields: ConfigField[]
  hidden: number
}
export type AddonAction =
  | { type: 'enable' | 'disable' | 'remove'; id: string }
  | { type: 'install'; id: string; version: string; sha256?: string }
  | {
      type: 'follow'
      id: string
      version: string
      sha256: string
      review: string
      side: 'server' | 'both'
      approved: true
    }
  | { type: 'side'; id: string; side: AddonSide }
  | { type: 'side'; starter: StarterTarget[]; side: 'both' }
  | { type: 'pin'; id: string; locked: boolean }
  | { type: 'restore'; id: string }
  | {
      type: 'config'
      file: string
      revision: string
      changes: { section: string; key: string; value: string }[]
    }
  | { type: 'profile' }
