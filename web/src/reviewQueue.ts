import type { Application } from '../../shared/admission.js'

export const queues = { pending: '待审核', approved: '待领取', finished: '已处理' }
export type Queue = keyof typeof queues
export type ReviewOrder = 'deadline' | 'newest' | 'oldest'
export const verification = (item: Application) => item.id.slice(0, 8).toUpperCase()
export const queue = (item: Application): Queue =>
  item.state === 'pending' || item.state === 'approved' ? item.state : 'finished'

const minute = 60_000
const hour = 60 * minute

export function deadline(item: Application, now: number) {
  const left = Date.parse(item.expiresAt) - now
  if (!(left > 0)) return { expired: true, soon: false, text: '已到期，请刷新' }
  const minutes = Math.ceil(left / minute)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  const duration = [hours && hours + ' 小时', rest && rest + ' 分钟'].filter(Boolean).join(' ')
  return {
    expired: false,
    soon: left <= 6 * hour,
    text: left < minute ? '剩余不足 1 分钟' : '剩余 ' + duration
  }
}

export function reviewQueues(items: Application[], search: string, order: ReviewOrder, urgentAt?: number) {
  const query = search.normalize('NFKC').trim().toUpperCase()
  const groups: Record<Queue, Application[]> = { pending: [], approved: [], finished: [] }
  for (const item of items) {
    if (query && !item.nickname.toUpperCase().includes(query) && verification(item) !== query) continue
    const state = queue(item)
    if (state !== 'finished' && urgentAt !== undefined && !deadline(item, urgentAt).soon) continue
    groups[state].push(item)
  }
  const byCreation = (a: Application, b: Application) =>
    (Date.parse(a.createdAt) - Date.parse(b.createdAt)) * (order === 'oldest' ? 1 : -1)
  const byDeadline = (a: Application, b: Application) =>
    Date.parse(a.expiresAt) - Date.parse(b.expiresAt) || byCreation(a, b)
  groups.pending.sort(order === 'deadline' ? byDeadline : byCreation)
  groups.approved.sort(order === 'deadline' ? byDeadline : byCreation)
  groups.finished.sort(byCreation)
  return groups
}

export function stillCurrent(item: Application, items: Application[], now: number) {
  return (
    queue(item) !== 'finished' &&
    !deadline(item, now).expired &&
    items.some(
      other =>
        other.id === item.id &&
        other.state === item.state &&
        other.expiresAt === item.expiresAt &&
        other.createdAt === item.createdAt &&
        other.nickname === item.nickname &&
        other.reason === item.reason
    )
  )
}

// Resolve against the freshly authenticated list, never a nickname, list position
// or public verification number. A stale notice must not fall through to another player.
export async function locatePending(items: Application[], key: string, now: number) {
  const pending = items.filter(item => item.state === 'pending' && !deadline(item, now).expired)
  const matches = await Promise.all(
    pending.map(async item => {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(item.id))
      const fingerprint = Array.from(new Uint8Array(hash, 0, 12), b => b.toString(16).padStart(2, '0')).join(
        ''
      )
      return fingerprint === key ? item : undefined
    })
  )
  const found = matches.filter(item => !!item)
  return found.length === 1 ? found[0] : undefined
}
