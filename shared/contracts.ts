import type { DiskStatus, Retention } from './storage.js'
import type { AlertStatus } from './alerts.js'
import type { HostSample, HostMetrics, HostPlayerEvent } from './host.js'
import type { AddonAction } from './addons.js'
import type { SteamAction } from './steam.js'
import type { Save, Backup } from './vault.js'

export * from './host.js'
export * from './storage.js'
export * from './addons.js'
export * from './steam.js'
export * from './vault.js'
export * from './alerts.js'
export * from './performance.js'

export const version = '1.6.4-beta.1'
export const pages = {
  overview: '总览',
  players: '玩家',
  saves: '存档',
  mods: '模组',
  versions: '版本',
  clients: '客户端',
  server: '服务器',
  activity: '活动记录',
  settings: '设置'
} as const
export type Page = keyof typeof pages
export type Session = {
  mode: 'demo' | 'windows'
  authenticated: boolean
  csrf: string | null
  challenge?: { token: string; expiresAt: string }
}
export type SecurityStatus = {
  username: string
  enabled: boolean
  remaining: number
  enabledAt: string | null
  available: boolean
}
export type SecuritySetup = { id: string; secret: string; uri: string; expiresAt: string }
export type SecurityChange = { session: Session; status: SecurityStatus; recoveryCodes?: string[] }
export interface Settings {
  name: string
  address: string
  seed: string
  backupMinutes: number
  keep: number
  lowDiskGB: number
  lowUps: number
  restart: boolean
}
export interface Revision {
  id: number
  at: string
  value: Settings
}
export type Action =
  | { type: 'start' | 'save' | 'restart' | 'stop' }
  | { type: 'backup'; name?: string }
  | { type: 'verify' | 'restore' | 'rehearse'; id: string }
  | { type: 'kick'; id: string }
  | { type: 'settings'; base: number; value: Settings }
  | { type: 'rollback'; base: number; revision: number }
  | { type: 'addon'; change: AddonAction }
  | { type: 'steam'; change: SteamAction }
  | { type: 'check-steam' }
export type GameExpectation = {
  state: 'running' | 'stopped'
  pid: number | null
  playerCount: number | null
  connections: string[] | null
}
export type Command = (Action | { type: 'import'; upload: string }) & { expected?: GameExpectation }
export type Origin = 'admin' | 'timer' | 'recovery'
export interface Job {
  id: string
  label: string
  action: Command['type']
  backupSkipped?: true
  origin: Origin
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted'
  createdAt: string
  finishedAt: string | null
  steps: { at: string; text: string }[]
  message: string
}
export interface RecordPoint extends HostMetrics {
  time: number
  playerCount: number | null
  state: HostSample['state']
}
export type RosterEntry =
  | HostPlayerEvent
  | { type: 'gap'; occurredAt: string; count: number; sequence: number; sessionId: string }
export type Notice = { code: string; title: string; text: string; page: Page }
export interface FeedItem {
  id: string
  at: string
  label: string
  kind: 'join' | 'leave' | 'firstObserved' | 'gap' | Job['action']
  job?: Job
}
export interface Snapshot {
  pendingApplications?: number
  pendingApplicationKeys?: string[]
  volumes?: DiskStatus[]
  alerts: AlertStatus
  settings: Revision
  host: Omit<HostSample, 'events'>
  notices: Notice[]
  nextBackup: string | null
  lastBackup: string | null
  lastBackupSkippedAt?: string | null
  recovery: { wanted: boolean; attempts: number; locked: boolean }
  pending: Job[]
  lastCompletedId: string | null
  feed: FeedItem[]
}
export type StorageInfo = { saves: Save[]; backups: Backup[]; retention?: Retention }
export type Activity = { jobs: Job[]; players: RosterEntry[] }
export type TimeSpan = '1h' | '6h' | '24h' | '7d'
export type Reply<T> = { data: T } | { error: { code: string; message: string } }
export const addonNames: Record<AddonAction['type'], string> = {
  enable: '启用模组',
  disable: '停用模组',
  remove: '移除模组',
  install: '安装模组',
  follow: '审核并更新模组',
  side: '调整适用端',
  pin: '调整版本锁',
  restore: '回退模组变更',
  config: '修改模组配置',
  profile: '生成客户端档案'
}
export function actionTitle(action: Command) {
  if (action.type === 'addon') return addonNames[action.change.type]
  if (action.type === 'steam')
    return {
      pin: '调整游戏版本锁',
      install: '更新游戏',
      rollback: '回退游戏版本',
      recover: '修复中断的更新'
    }[action.change.type]
  if (action.type === 'check-steam') return '检查游戏版本'
  return {
    start: '启动服务器',
    save: '保存游戏',
    stop: '停止服务器',
    restart: '重启服务器',
    backup: '备份存档',
    restore: '恢复备份',
    verify: '校验备份',
    rehearse: '恢复演练',
    kick: '断开玩家连接',
    settings: '保存设置',
    rollback: '恢复设置',
    import: '导入备份'
  }[action.type]
}
export function maintenance(action: Command) {
  return (
    action.type === 'restore' ||
    (action.type === 'addon' && !['side', 'pin', 'profile'].includes(action.change.type)) ||
    (action.type === 'steam' && action.change.type !== 'pin')
  )
}
export function needsConfirmation(action: Command) {
  return maintenance(action) || ['stop', 'restart', 'kick', 'rollback'].includes(action.type)
}
export function needsGameCheck(action: Command) {
  return maintenance(action) || action.type === 'stop' || action.type === 'restart'
}
export function expectedGame(action: Command, host: Snapshot['host']): GameExpectation | undefined {
  if (!needsGameCheck(action) || host.state === 'unknown') return
  const { state, pid, playerCount } = host
  return { state, pid, playerCount, connections: host.players?.map(p => p.id) ?? null }
}
