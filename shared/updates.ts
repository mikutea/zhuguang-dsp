/** Administrators only. No local paths, distribution keys or private site data. */
export type UpdatePolicy = {
  mode: 'manual' | 'notify' | 'idle'
  locked: boolean
  syncSite: boolean
}
export type UpdateAction =
  | { action: 'policy'; policy: UpdatePolicy }
  | { action: 'check' | 'discard' }
  | { action: 'install' | 'rollback' | 'publish'; version: string }
export type UpdatesView = {
  current: string
  channel: 'portable' | 'managed' | 'source' | 'demo'
  policy: UpdatePolicy
  latest: string | null
  previous: string | null
  siteConfigured: boolean
  offlineKind: 'host' | 'site' | null
  siteVersion: string | null
  checkedAt: string | null
  source: 'github' | 'offline' | null
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'restarting' | 'failed'
  message: string
  blocked: string | null
  installable: boolean
  rollbackable: boolean
  publishable: boolean
  history: { at: string; message: string }[]
}
