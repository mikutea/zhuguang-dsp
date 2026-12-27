import { useEffect, useRef, useState } from 'react'
import { alertLabels, type AlertEvent } from '../../shared/contracts.js'
import type { PageProps } from './ui.js'
import { time } from './format.js'

const preference = 'dyson.browser-notices.v1'
const lastKey = 'dyson.delivered-notices.v1'

// Hidden tabs suspend periodic overview checks. A server change still triggers
// an authenticated read, including after a disconnected stream reconnects.
export function watchConsoleUpdates(load: () => void) {
  const stream = new EventSource('/api/events')
  let wait: ReturnType<typeof setTimeout>
  let interrupted = false
  const refresh = () => {
    clearTimeout(wait)
    wait = setTimeout(load, 120)
  }
  stream.onmessage = refresh
  stream.onerror = () => {
    interrupted = true
  }
  stream.onopen = () => {
    if (interrupted) refresh()
    interrupted = false
  }
  return () => {
    stream.close()
    clearTimeout(wait)
  }
}

export function browserCapable() {
  return (
    window.isSecureContext &&
    typeof Notification !== 'undefined' &&
    typeof Notification.requestPermission === 'function'
  )
}
export function browserEnabled() {
  try {
    return (
      browserCapable() && Notification.permission === 'granted' && localStorage.getItem(preference) === 'on'
    )
  } catch {
    return false
  }
}
export async function setBrowserNotices(on: boolean) {
  if (!on) {
    localStorage.removeItem(preference)
    return false
  }
  if (!browserCapable()) return false
  const allowed =
    Notification.permission === 'granted' || (await Notification.requestPermission()) === 'granted'
  if (!allowed) return false
  openTest('本机已开启异常、恢复和入服申请提醒。')
  localStorage.setItem(preference, 'on')
  return true
}
export function testBrowserNotice() {
  if (!browserEnabled()) throw new Error('未开启本机通知')
  openTest('本机测试提醒 · 仅此浏览器可见。')
}
function openTest(body: string) {
  const test = new Notification('逐光控制台', {
    body,
    tag: 'dyson-notice-test'
  })
  test.onclick = () => {
    window.focus()
    test.close()
  }
}

function deliver(event: AlertEvent, text: string) {
  if (!browserEnabled()) return
  try {
    const seen = JSON.parse(localStorage.getItem(lastKey) ?? '[]') as string[]
    if (seen.includes(event.id)) return
    const tip = new Notification('逐光控制台', {
      body: text + ' · ' + time(event.at, true),
      tag: 'dyson-' + event.id
    })
    localStorage.setItem(lastKey, JSON.stringify([event.id, ...seen].slice(0, 60)))
    tip.onclick = () => {
      window.focus()
      location.hash = '/settings/alerts'
      tip.close()
    }
  } catch {
    try {
      localStorage.removeItem(preference)
    } catch {
      /* Storage may be disabled. */
    }
  }
}
export function useAlerts(events: AlertEvent[] | undefined, notify: PageProps['notify']) {
  const previous = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!events) return
    const since = previous.current
    previous.current = events[0]?.id ?? null
    if (since === undefined || !events.length || since === previous.current) return
    const boundary = events.findIndex(e => e.id === since)
    const fresh = events.slice(0, boundary < 0 ? events.length : boundary)
    for (const event of fresh.reverse()) {
      const text = (event.resolved ? '提醒解除 · ' : '异常提醒 · ') + alertLabels[event.kind]
      notify(text, !event.resolved)
      if (!browserEnabled()) continue
      // Coalesce notifications when the administrator has more than one tab.
      if (navigator.locks)
        void navigator.locks.request('dyson-browser-notices', () => deliver(event, text)).catch(() => {})
      else deliver(event, text)
    }
  }, [events, notify])
}

const reviewsKey = 'dyson.pending-notices.v1'
type Seen = Record<string, number>
type OpenReviews = (key?: string) => void

// Only anonymous fingerprints are retained, for at most the pending lifetime.
// Keep recently removed ones too so a delayed response from another tab cannot replay a notice.
export function observeReviews(keys: string[], memory?: Seen, now = Date.now()) {
  let previous = memory
  let stored: string | null = null
  try {
    stored = localStorage.getItem(reviewsKey)
    const saved = stored && JSON.parse(stored)
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) previous = { ...memory, ...saved }
  } catch {
    // Storage may be unavailable. Keep deduplication for the current tab.
  }
  const seen: Seen = {}
  for (const [key, at] of Object.entries(previous ?? {})) {
    if (/^[0-9a-f]{24}$/.test(key) && Number.isFinite(at) && now - at < 72 * 3600_000) seen[key] = at
  }
  // First successful login establishes a silent baseline. An existing browser
  // can instead surface still-pending applications received while it was away.
  const fresh = previous ? keys.filter(key => !Object.hasOwn(seen, key)) : []
  for (const key of keys) seen[key] ??= now
  try {
    const value = JSON.stringify(seen)
    if (value !== stored) localStorage.setItem(reviewsKey, value)
  } catch {
    // The in-memory result remains usable.
  }
  return { fresh, seen }
}

export function reviewNotification(keys: string[], open: OpenReviews) {
  if (!keys.length || !browserEnabled()) return
  try {
    const tip = new Notification('逐光控制台', {
      body: '新增 ' + keys.length + ' 份入服申请，点击查看。',
      tag: 'dyson-pending-applications'
    })
    tip.onclick = () => {
      window.focus()
      open(keys.length === 1 ? keys[0] : undefined)
      tip.close()
    }
    return tip
  } catch {
    // A browser that rejects desktop notifications still has the in-app inbox.
  }
}

export function groupArrivals(previous: string[], fresh: string[], pending: string[]) {
  return [...new Set([...fresh, ...previous])].filter(key => pending.includes(key))
}

export function useReviewAlerts(keys: string[] | undefined, open: OpenReviews) {
  const seen = useRef<Seen | undefined>(undefined)
  const tip = useRef<Notification | undefined>(undefined)
  const [recent, setRecent] = useState<string[]>([])
  useEffect(() => () => tip.current?.close(), [])
  useEffect(() => {
    // Leave delivery to a visible tab when browser alerts are disabled.
    if (!keys || (document.visibilityState === 'hidden' && !browserEnabled())) return
    let active = true
    const check = () => {
      if (!active) return
      const result = observeReviews(keys, seen.current)
      seen.current = result.seen
      if (!result.fresh.length) return
      setRecent(previous => groupArrivals(previous, result.fresh, keys))
    }
    if (navigator.locks) void navigator.locks.request('dyson-review-notices', check).catch(check)
    else check()
    return () => {
      active = false
    }
  }, [keys])
  useEffect(() => {
    if (!recent.length) return
    // The same browser tag replaces an outstanding alert without re-alerting.
    // Desktop and in-app clicks share the same grouping window.
    const next = reviewNotification(recent, key => {
      setRecent([])
      open(key)
    })
    if (!next) tip.current?.close()
    tip.current = next
    const timer = setTimeout(() => setRecent([]), 12_000)
    return () => clearTimeout(timer)
  }, [recent, open])
  return {
    recent: recent.filter(key => keys?.includes(key)),
    dismiss: () => setRecent([])
  }
}
