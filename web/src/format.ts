import type { BackupReason, HostSample, Job, RosterEntry, Snapshot } from '../../shared/contracts.js'

export const pad = (n: number) => String(n).padStart(2, '0')
export function time(value: string | number | null, seconds = false) {
  if (value === null) return '—'
  const d = new Date(value)
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + (seconds ? ':' + pad(d.getSeconds()) : '')
}
export function stamp(value: string | number | null, seconds = false) {
  if (value === null) return '—'
  const d = new Date(value)
  return d.getFullYear() + '-' + pad(1 + d.getMonth()) + '-' + pad(d.getDate()) + ' ' + time(value, seconds)
}
export function elapsed(s: number | null) {
  if (s === null) return '—'
  s = Math.max(0, Math.floor(s))
  return (
    (s >= 86400 ? Math.floor(s / 86400) + ' 天 ' : '') +
    pad(Math.floor(s / 3600) % 24) +
    ' 时 ' +
    pad(Math.floor(s / 60) % 60) +
    ' 分'
  )
}
export function bytes(b: number | null, digits = 1) {
  if (b === null) return '—'
  const power = Math.min(4, Math.floor(Math.log2(Math.max(1, b)) / 10))
  return (b / 1024 ** power).toFixed(power ? digits : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][power]
}
export const decimal = (n: number | null, unit = '') => (n === null ? '—' : n.toFixed(1) + unit)
export const jobState = {
  queued: '排队中',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  interrupted: '已中断'
}
export const reason: Record<BackupReason, string> = {
  manual: '手动备份',
  scheduled: '定时备份',
  protection: '自动保护',
  imported: '上传导入',
  legacy: '旧版备份',
  unknown: '未知来源'
}
export const sideName = { server: '仅服务端', client: '仅客户端', both: '双端', unknown: '待确认' }
export const isActive = (job: Job) => job.state === 'running' || job.state === 'queued'
export function stateText(host: Omit<HostSample, 'events'>, pending: Snapshot['pending'] = []) {
  const action = pending[0]?.action
  if (action === 'start') return '启动中'
  if (action === 'stop') return '停止中'
  if (action === 'restart') return '重启中'
  if (action === 'restore') return '恢复中'
  if (host.state === 'unknown') return '状态未知'
  if (host.state === 'stopped') return '已停止'
  if (!host.bridgeReady) return '等待就绪'
  return '运行中'
}
export function playerEvent(e: RosterEntry) {
  if (e.type === 'gap') return '中间缺少 ' + e.count + ' 条记录'
  return e.name + ' ' + { leave: '离开游戏', join: '加入游戏', firstObserved: '首次观测在线' }[e.type]
}
export function download(path: string) {
  return '/api/' + path
}
export async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    const field = document.createElement('textarea')
    field.value = value
    field.style.cssText = 'position:fixed;inset:0;opacity:0;pointer-events:none'
    document.body.append(field)
    field.focus()
    field.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } finally {
      field.remove()
    }
    return ok
  }
}
