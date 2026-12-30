export interface Invite {
  id: string
  label: string
  createdAt: string
  revokedAt: string | null
  device?: { boundAt: string; lastEntryAt: string | null }
}
export type LauncherChannel = 'stable' | 'beta'
export type LauncherState = {
  release: { host: string; version: string; count: number; size: number; sha256: string } | null
  channels?: { defaultChannel: LauncherChannel; stable: string; beta: string | null }
  local?: { base: number; revision: number; address: string | null }
  issue: string | null
  invites: Invite[]
  entry?: 'ready' | 'waiting' | 'unavailable' | 'absent'
}
export type CreatedInvite = { invite: Invite; code: string }
