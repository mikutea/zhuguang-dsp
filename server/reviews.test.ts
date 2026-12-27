import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { Application } from '../shared/admission.js'
import {
  groupArrivals,
  observeReviews,
  reviewNotification,
  watchConsoleUpdates
} from '../web/src/browserAlerts.js'
import { deadline, locatePending, reviewQueues, stillCurrent, verification } from '../web/src/reviewQueue.js'
import { digest } from './invites.js'

const now = Date.parse('2026-12-10T00:00:00Z')
const hour = 3600_000
const iso = (hours: number) => new Date(now + hours * hour).toISOString()
const first: Application = {
  id: '0a1bcdef-1010-4021-8a02-000000000001',
  state: 'pending',
  createdAt: iso(-69),
  expiresAt: iso(3),
  nickname: '逐光 DSP',
  reason: '从旧星团回来'
}
const second: Application = {
  ...first,
  id: '0a1bcdef-2222-4021-8a02-000000000002',
  createdAt: iso(0),
  expiresAt: iso(72)
}
const approved: Application = {
  ...first,
  id: 'aabbccdd-1010-4021-8a02-000000000003',
  nickname: '星港',
  state: 'approved',
  createdAt: iso(-70),
  expiresAt: iso(24)
}
const unclaimed: Application = {
  ...approved,
  id: 'dddddddd-4444-4021-8a02-000000000004',
  createdAt: iso(-30),
  expiresAt: iso(4)
}
const done: Application = { ...second, id: 'dddddddd-5555-4021-8a02-000000000005', state: 'claimed' }
const a = digest(first.id).slice(0, 24)
const b = digest(second.id).slice(0, 24)
const c = digest(approved.id).slice(0, 24)

test('review search is local to nickname and exact public verification, with independent queues', () => {
  const list = [done, second, first, approved, unclaimed]
  const byNickname = reviewQueues(list, '  ＤsＰ ', 'deadline')
  assert.deepEqual(byNickname, { pending: [first, second], approved: [], finished: [done] })
  assert.deepEqual(reviewQueues(list, '星港', 'deadline').approved, [unclaimed, approved])
  assert.deepEqual(reviewQueues(list, ' aabBccDD ', 'deadline').approved, [approved])
  assert.deepEqual(reviewQueues(list, '旧星团', 'deadline').pending, [])
  const withContact = { ...first, hasContact: true as const }
  assert.deepEqual(reviewQueues([withContact], 'hasContact', 'deadline').pending, [])
  assert.deepEqual(reviewQueues([withContact], 'true', 'deadline').pending, [])
  assert.deepEqual(reviewQueues(list, first.id, 'deadline').pending, [])
  assert.deepEqual(reviewQueues(list, '0a1bc', 'deadline').pending, [])
  assert.equal(verification(first), '0A1BCDEF')
  assert.deepEqual(reviewQueues(list, '0a1bcdef', 'newest').pending, [second, first])
  assert.deepEqual(reviewQueues(list, '', 'oldest').approved, [approved, unclaimed])
  assert.deepEqual(reviewQueues(list, '', 'deadline', now), {
    pending: [first],
    approved: [unclaimed],
    finished: [done]
  })
  assert.deepEqual(list, [done, second, first, approved, unclaimed])
})

test('countdown uses server deadlines, including the six-hour boundary and the final minute', () => {
  assert.equal(deadline(second, now).text, '剩余 72 小时')
  assert.equal(deadline(approved, now).text, '剩余 24 小时')
  assert.equal(deadline(approved, now + 18 * hour - 1).soon, false)
  assert.equal(deadline(approved, now + 18 * hour).soon, true)
  assert.equal(deadline(first, now + 2.25 * hour).text, '剩余 45 分钟')
  assert.equal(deadline(first, now + 3 * hour - 1).text, '剩余不足 1 分钟')
  assert.deepEqual(deadline(first, now + 3 * hour), { expired: true, soon: false, text: '已到期，请刷新' })
  assert.equal(deadline({ ...first, expiresAt: '' }, now).expired, true)
})

test('a targeted notice never selects another application, even with a matching nickname and short ID', async () => {
  assert.equal(await locatePending([second, first], a, now), first)
  assert.equal(await locatePending([second], a, now), undefined)
  assert.equal(await locatePending([second, first], a, now + 3 * hour), undefined)
  assert.equal(await locatePending([{ ...first, state: 'approved' }], a, now), undefined)
  assert.equal(await locatePending([first, first], a, now), undefined)
  assert.equal(stillCurrent(first, [{ ...first }], now), true)
  assert.equal(stillCurrent(approved, [approved], now), true)
  assert.equal(stillCurrent(first, [first], now + 3 * hour), false)
  assert.equal(stillCurrent(first, [], now), false)
  for (const patch of [
    { reason: '变更' },
    { nickname: '变更' },
    { expiresAt: iso(1) },
    { state: 'approved' as const }
  ])
    assert.equal(stillCurrent(first, [{ ...first, ...patch }], now), false)
  assert.equal(stillCurrent(done, [done], now), false)
})

function install(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous)
    else Reflect.deleteProperty(globalThis, key)
  })
}

function storage(t: TestContext) {
  const values = new Map<string, string>()
  install(t, 'localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value)
  })
  return values
}

test('background console refreshes on a burst and reconnect without an extra polling timer', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let stream: Stream
  class Stream {
    onmessage?: () => void
    onerror?: () => void
    onopen?: () => void
    closed = false
    constructor(url: string) {
      assert.equal(url, '/api/events')
      stream = this
    }
    close() {
      this.closed = true
    }
  }
  install(t, 'document', { visibilityState: 'hidden' })
  install(t, 'EventSource', Stream)
  let reads = 0
  const close = watchConsoleUpdates(() => {
    reads++
  })
  stream!.onopen!()
  t.mock.timers.tick(60_000)
  assert.equal(reads, 0)
  stream!.onmessage!()
  stream!.onmessage!()
  t.mock.timers.tick(120)
  assert.equal(reads, 1)
  stream!.onerror!()
  stream!.onopen!()
  t.mock.timers.tick(120)
  assert.equal(reads, 2)
  stream!.onmessage!()
  close()
  t.mock.timers.tick(120)
  assert.equal(reads, 2)
  assert.equal(stream!.closed, true)
})

test('alerts start silently, catch offline arrivals and swaps, and deduplicate stale or concurrent tabs', t => {
  const values = storage(t)
  const firstTab = observeReviews([a], undefined, now)
  assert.deepEqual(firstTab.fresh, [])
  const secondTab = observeReviews([a], undefined, now)
  assert.deepEqual(secondTab.fresh, [])
  const swap = observeReviews([b], firstTab.seen, now)
  assert.deepEqual(swap.fresh, [b])
  assert.deepEqual(observeReviews([a], secondTab.seen, now).fresh, [])
  assert.deepEqual(observeReviews([b], secondTab.seen, now).fresh, [])
  assert.deepEqual(observeReviews([c, b], undefined, now + hour).fresh, [c])
  assert.deepEqual(observeReviews([c], swap.seen, now + hour).fresh, [])
  assert.deepEqual(observeReviews([], undefined, now + 74 * hour).seen, {})
  assert.deepEqual([...values.values()], ['{}'])
  assert.deepEqual(observeReviews([b, c], undefined, now + 75 * hour).fresh, [b, c])
})

test('successive reminders merge, discarding processed applicants from the new batch', () => {
  assert.deepEqual(groupArrivals([a], [b], [a, b]), [b, a])
  assert.deepEqual(groupArrivals([a, b], [c], [a, c]), [c, a])
  assert.deepEqual(groupArrivals([a], [a, b], [a, b]), [a, b])
})

test('a blocked store does not suppress new in-app reminders or repeat the same queue', t => {
  install(t, 'localStorage', {
    getItem() {
      throw new Error('blocked')
    },
    setItem() {
      throw new Error('blocked')
    }
  })
  const initial = observeReviews([], undefined, now)
  const incoming = observeReviews([a], initial.seen, now)
  assert.deepEqual(incoming.fresh, [a])
  assert.deepEqual(observeReviews([a], incoming.seen, now).fresh, [])
})

test('browser notices require explicit opt-in, expose counts only and open the correct scope on click', t => {
  const values = storage(t)
  const opened: (string | undefined)[] = []
  const sent: object[] = []
  class Notice {
    static permission = 'granted'
    static requestPermission() {
      assert.fail('must not request permission during polling')
    }
    constructor(title: string, options: NotificationOptions) {
      sent.push({ title, options })
    }
    close() {}
  }
  install(t, 'window', { isSecureContext: true, focus() {} })
  install(t, 'Notification', Notice)
  const show = (keys: string[]) => reviewNotification(keys, key => opened.push(key))
  assert.equal(show([a]), undefined)
  values.set('dyson.browser-notices.v1', 'on')
  Notice.permission = 'denied'
  assert.equal(show([a]), undefined)
  Notice.permission = 'granted'
  const single = show([a])!
  const group = show([b, c])!
  assert.deepEqual(opened, [])
  assert.deepEqual(
    sent,
    [1, 2].map(n => ({
      title: '逐光控制台',
      options: { body: '新增 ' + n + ' 份入服申请，点击查看。', tag: 'dyson-pending-applications' }
    }))
  )
  single.onclick!(new Event('click'))
  group.onclick!(new Event('click'))
  assert.deepEqual(opened, [a, undefined])
})
