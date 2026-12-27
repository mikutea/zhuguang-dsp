// node scripts/check-portal-lifecycle.mjs [dist/web] — no browser, network or persistent storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as settle } from 'node:timers/promises'
import test from 'node:test'
import { protectInvitation, watchPortalBuild } from '../web/src/portalLifecycle.ts'

const html = process.argv[2]
  ? readFileSync(join(process.argv[2], 'index.html'), 'utf8')
  : '<script type="module" crossorigin src="/assets/index-fixture.js"></script>'
const loaded = html.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1]
assert.ok(loaded, 'Missing hashed Vite entry')
const next = '/assets/index-new_2.js'
const revision = html.replace(loaded, next)

function fixture(t) {
  const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    querySelector: () => ({ getAttribute: () => loaded })
  })
  Object.assign(globalThis, { window: win, document: doc })
  const requests = []
  const updates = []
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const request = Promise.withResolvers()
    requests.push({ url, init, ...request })
    return request.promise
  })
  const stop = watchPortalBuild(update => updates.push(update))
  t.after(() => {
    stop()
    delete globalThis.window
    delete globalThis.document
  })
  async function answer(body, status = 200, type = 'text/html; charset=utf-8') {
    requests.at(-1).resolve(new Response(body, { status, headers: { 'content-type': type } }))
    await settle()
  }
  return { win, doc, requests, updates, stop, answer }
}

test('foreground checks only request the public entry and coalesce concurrent lifecycle events', async t => {
  const { win, doc, requests, updates, answer } = fixture(t)
  win.dispatchEvent(new Event('pageshow'))
  win.dispatchEvent(new Event('focus'))
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(requests.length, 1)
  const { url, init } = requests[0]
  assert.equal(url, '/')
  assert.equal(init.cache, 'no-store')
  assert.equal(init.mode, 'same-origin')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.redirect, 'error')
  assert.equal(init.referrerPolicy, 'no-referrer')
  assert.equal(init.body, undefined)
  await answer(html)
  assert.deepEqual(updates, [''])
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  win.dispatchEvent(new Event('focus'))
  assert.equal(requests.length, 1)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await answer(revision)
  win.dispatchEvent(new Event('focus'))
  await answer(revision)
  win.dispatchEvent(new Event('pageshow'))
  await answer(html)
  assert.equal(requests.length, 4)
  assert.deepEqual(updates, ['', next, next, ''])
})

test('offline, invalid or off-origin responses cannot invent updates or erase a real notice', async t => {
  const { win, requests, updates, answer } = fixture(t)
  await answer(revision)
  win.dispatchEvent(new Event('focus'))
  requests.at(-1).reject(new Error('offline'))
  await settle()
  for (const item of [
    [html, 503], [html, 200, 'text/plain'], ['<html>Try again</html>'],
    [html.replace(loaded, 'https://example.invalid' + loaded)],
    [html.replace(loaded, loaded + '?extra=1')]
  ]) {
    win.dispatchEvent(new Event('focus'))
    await answer(...item)
  }
  assert.deepEqual(updates, [next])
  win.dispatchEvent(new Event('focus'))
  await answer(html)
  assert.deepEqual(updates, [next, ''])
})

test('unmount aborts a pending check and ignores late results and subsequent events', async t => {
  const { win, doc, requests, updates, stop, answer } = fixture(t)
  stop()
  assert.equal(requests[0].init.signal.aborted, true)
  await answer(revision)
  win.dispatchEvent(new Event('focus'))
  win.dispatchEvent(new Event('pageshow'))
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(requests.length, 1)
  assert.deepEqual(updates, [])
})

test('the unload warning is scoped to the protected invitation window', t => {
  const win = new EventTarget()
  globalThis.window = win
  t.after(() => { delete globalThis.window })
  function wouldLeave() {
    const event = new Event('beforeunload', { cancelable: true })
    Object.defineProperty(event, 'returnValue', { writable: true, value: false })
    return win.dispatchEvent(event)
  }
  assert.equal(wouldLeave(), true)
  const release = protectInvitation()
  assert.equal(wouldLeave(), false)
  release()
  assert.equal(wouldLeave(), true)
})
