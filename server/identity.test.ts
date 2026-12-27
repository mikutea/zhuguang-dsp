import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { LightMyRequestResponse as Response } from 'fastify'
import type { SecurityChange, SecuritySetup, SecurityStatus, Session } from '../shared/contracts.js'
import { buildServer } from './api.js'
import { hashPassword } from './auth.js'
import { demoConfig } from './config.js'
import { Control } from './control.js'

const username = 'test-operator'
const password = randomUUID()
const passwordHash = await hashPassword(password)
const step = 30_000
type Ticket = { cookie: string; 'x-csrf': string }

// A separate authenticator for the test account, using the same Base32 secret a phone would receive.
function totp(secret: string, offset = 0) {
  assert.match(secret, /^[A-Z2-7]+=*$/)
  const bits = [...secret.replace(/=+$/, '')]
    .map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / step) + offset))
  const digest = createHmac('sha1', key).update(counter).digest()
  const value = digest.readUInt32BE(digest[19] & 15) & 0x7fffffff
  return String(value % 1_000_000).padStart(6, '0')
}

function wrongCode(secret: string) {
  const accepted = [-1, 0, 1].map(offset => totp(secret, offset))
  return ['111111', '222222', '333333', '444444'].find(code => !accepted.includes(code))!
}

function data<T>(response: Response) {
  assert.equal(response.statusCode, 200)
  assert.match(String(response.headers['cache-control']), /no-store/)
  return response.json<{ data: T }>().data
}

function rejected(response: Response, status: number, code?: string) {
  assert.equal(response.statusCode, status)
  const body = response.json()
  assert.ok(body.error.code)
  if (code) assert.equal(body.error.code, code)
  assert.equal(body.data, undefined)
  assert.ok(!response.cookies.some(cookie => cookie.value))
}

function ticket(response: Response, session = data<Session>(response)): Ticket {
  assert.ok(session.authenticated && session.csrf)
  assert.equal(session.challenge, undefined)
  const key = response.cookies[0]
  assert.ok(key?.httpOnly && key.value)
  return { cookie: key.name + '=' + key.value, 'x-csrf': session.csrf }
}

function recoverySet(codes: string[] | undefined) {
  assert.ok(codes)
  assert.equal(codes.length, 10)
  assert.equal(new Set(codes).size, 10)
  for (const code of codes) assert.match(code, /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){3}$/)
  return codes
}

async function panel(t: TestContext, mode: 'named' | 'default' | 'demo' = 'named') {
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(join(parent, 'dyson-identity-'))
  let app: Awaited<ReturnType<typeof buildServer>>
  async function reopen(configKey?: string) {
    await app?.close()
    const config = demoConfig(root)
    // Construct only a demo host. Switch the authentication layer after the host is open.
    const control = await Control.open(config, undefined, false)
    if (mode !== 'demo') {
      config.mode = 'windows'
      config.passwordHash = passwordHash
      if (configKey) config.authenticatorKey = configKey
      if (mode === 'named') config.adminUsername = username
    }
    try {
      app = await buildServer(control)
    } catch (error) {
      await control.close()
      throw error
    }
  }
  t.after(async () => {
    await app?.close()
    const actual = await realpath(root)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^dyson-identity-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 4 })
  })
  await reopen()
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })

  const host = '127.0.0.1:13026'
  const headers = { host, origin: 'http://' + host, 'x-dyson': 'console' }
  const get = (auth?: Ticket) => app.inject({ url: '/api/security', headers: { ...headers, ...auth } })
  const status = async (auth: Ticket) => data<SecurityStatus>(await get(auth))
  const post = (action: string, payload: Record<string, string>, auth: Partial<Ticket>) =>
    app.inject({ method: 'POST', url: '/api/security/' + action, headers: { ...headers, ...auth }, payload })
  const login = (payload: Record<string, string> = { username, password }) =>
    app.inject({ method: 'POST', url: '/api/session', headers, payload })
  const logout = (auth: Ticket) =>
    app.inject({ method: 'DELETE', url: '/api/session', headers: { ...headers, ...auth } })
  const enter = async () => ticket(await login())
  const setup = async (auth: Ticket) => data<SecuritySetup>(await post('setup', { password }, auth))

  async function challenge() {
    const response = await login()
    const session = data<Session>(response)
    assert.equal(session.authenticated, false)
    assert.equal(session.csrf, null)
    assert.ok(session.challenge?.token && Date.parse(session.challenge.expiresAt) > Date.now())
    assert.ok(!response.cookies.some(cookie => cookie.value))
    return session.challenge
  }
  async function verify(code: string, token?: string) {
    return login({ challenge: token ?? (await challenge()).token, code })
  }
  async function changed(response: Response, before: Ticket) {
    const result = data<SecurityChange>(response)
    const current = ticket(response, result.session)
    assert.notEqual(current.cookie, before.cookie)
    assert.notEqual(current['x-csrf'], before['x-csrf'])
    rejected(await get(before), 401)
    assert.deepEqual(await status(current), result.status)
    return { current, ...result }
  }
  async function enroll() {
    const auth = await enter()
    const { id, secret } = await setup(auth)
    // Keep the skew and replay scenarios unambiguous even if adjacent counters share a six-digit value.
    const offsets = [-1, 0, 1, 2, 3, 4]
    while (new Set(offsets.map(i => totp(secret, i))).size !== offsets.length) t.mock.timers.tick(step)
    const confirm = { id, code: totp(secret) }
    rejected(await post('confirm', confirm, { cookie: auth.cookie }), 403)
    const result = await changed(await post('confirm', confirm, auth), auth)
    assert.ok(result.status.enabled && result.status.enabledAt)
    assert.equal(result.status.remaining, 10)
    return { secret, current: result.current, codes: recoverySet(result.recoveryCodes) }
  }
  return { root, reopen, get, status, post, login, logout, enter, setup, challenge, verify, changed, enroll }
}

test('demo keeps its password-only sign-in and does not offer enrollment', async t => {
  const api = await panel(t, 'demo')
  rejected(await api.get(), 401)
  const auth = ticket(await api.login({ password: '' }))
  const status = await api.status(auth)
  assert.equal(status.available, false)
  assert.equal(status.enabled, false)
  rejected(await api.post('setup', { password }, auth), 403)
  assert.deepEqual(await api.status(auth), status)
})

test('a Windows panel without an explicit account still requires the default username', async t => {
  const api = await panel(t, 'default')
  rejected(await api.login({ password }), 401, 'DENIED')
  rejected(await api.login({ username, password }), 401)
  const auth = ticket(await api.login({ username: 'admin', password }))
  assert.equal((await api.status(auth)).username, 'admin')
})

test('creating, failing, cancelling or expiring a setup never enables a second factor', async t => {
  const api = await panel(t)
  rejected(await api.login({ password }), 401, 'DENIED')
  rejected(await api.login({ username: 'admin', password }), 401)
  rejected(await api.login({ username, password: randomUUID() }), 401)
  const auth = await api.enter()
  const off = { username, available: true, enabled: false, remaining: 0, enabledAt: null }
  assert.deepEqual(await api.status(auth), off)
  rejected(await api.post('setup', { password }, { cookie: auth.cookie }), 403)
  rejected(await api.post('setup', { password: randomUUID() }, auth), 401)

  const { id, uri, secret, expiresAt } = await api.setup(auth)
  assert.ok(id && Date.parse(expiresAt) > Date.now())
  const url = new URL(uri)
  assert.equal(url.protocol, 'otpauth:')
  assert.equal(url.host, 'totp')
  assert.equal(url.searchParams.get('secret'), secret)
  assert.equal(url.searchParams.get('algorithm') ?? 'SHA1', 'SHA1')
  assert.equal(url.searchParams.get('digits') ?? '6', '6')
  assert.equal(url.searchParams.get('period') ?? '30', '30')
  assert.deepEqual(await api.status(await api.enter()), off)
  rejected(await api.post('confirm', { id, code: wrongCode(secret) }, auth), 401)
  assert.deepEqual(await api.status(await api.enter()), off)
  rejected(await api.post('cancel', { id }, { cookie: auth.cookie }), 403)
  assert.deepEqual(data(await api.post('cancel', { id }, auth)), { cancelled: true })
  rejected(await api.post('confirm', { id, code: totp(secret) }, auth), 410)
  assert.deepEqual(await api.status(await api.enter()), off)

  const pending = await api.setup(auth)
  t.mock.timers.setTime(Date.parse(pending.expiresAt) + 1)
  rejected(await api.post('confirm', { id: pending.id, code: totp(pending.secret) }, auth), 410)
  assert.deepEqual(await api.status(await api.enter()), off)

  await api.setup(auth)
  await api.reopen()
  rejected(await api.get(auth), 401)
  assert.deepEqual(await api.status(await api.enter()), off)
})

test('only the session that started setup can confirm it, and logout revokes that session', async t => {
  const api = await panel(t)
  const first = await api.enter()
  const second = await api.enter()
  const pending = await api.setup(first)
  const confirmation = { id: pending.id, code: totp(pending.secret) }
  rejected(await api.post('confirm', confirmation, second), 410, 'SETUP_EXPIRED')
  assert.equal((await api.status(first)).enabled, false)
  const loggedOut = data<Session>(await api.logout(first))
  assert.equal(loggedOut.authenticated, false)
  assert.equal(loggedOut.csrf, null)
  rejected(await api.get(first), 401)
  rejected(await api.post('confirm', confirmation, first), 401, 'LOGIN')
  const fresh = await api.enter()
  rejected(await api.post('confirm', confirmation, fresh), 410, 'SETUP_EXPIRED')
  assert.equal((await api.status(second)).enabled, false)
})

test('five code failures expire a setup or login and a sixth triggers the shared cooldown', async t => {
  const api = await panel(t)
  const auth = await api.enter()
  const pending = await api.setup(auth)
  const confirm = (code: string) => api.post('confirm', { id: pending.id, code }, auth)
  const bad = wrongCode(pending.secret)
  for (let i = 0; i < 4; i++) rejected(await confirm(bad), 401, 'DENIED')
  rejected(await confirm(bad), 410, 'SETUP_EXPIRED')
  rejected(await confirm(totp(pending.secret)), 410, 'SETUP_EXPIRED')
  assert.equal((await api.status(await api.enter())).enabled, false)

  const { id, secret } = await api.setup(auth)
  const retry = () => api.post('confirm', { id, code: totp(secret) }, auth)
  rejected(await retry(), 429, 'RATE')
  t.mock.timers.tick(300_001)
  const bound = await api.changed(await retry(), auth)
  const [recovery] = recoverySet(bound.recoveryCodes)

  const { token } = await api.challenge()
  const invalid = wrongCode(secret)
  for (let i = 0; i < 4; i++) rejected(await api.verify(invalid, token), 401, 'DENIED')
  rejected(await api.verify(invalid, token), 410, 'CHALLENGE_EXPIRED')
  rejected(await api.verify(recovery, token), 410, 'CHALLENGE_EXPIRED')
  rejected(await api.verify(invalid), 401, 'DENIED')
  rejected(await api.verify(recovery), 429, 'RATE')
  assert.equal((await api.status(bound.current)).remaining, 10)
  t.mock.timers.tick(300_001)
  const signedIn = ticket(await api.verify(recovery))
  assert.equal((await api.status(signedIn)).remaining, 9)
})

test('confirmation rotates sessions and persisted TOTP accepts a one-step skew only once', async t => {
  const api = await panel(t)
  const other = await api.enter()
  const { secret, current } = await api.enroll()
  rejected(await api.get(other), 401)
  rejected(await api.login({ username, password: randomUUID() }), 401)
  const first = await api.challenge()
  rejected(await api.verify(wrongCode(secret), first.token), 401)
  await api.reopen()
  rejected(await api.get(current), 401)
  rejected(await api.verify(totp(secret)), 401)

  t.mock.timers.tick(2 * step)
  rejected(await api.verify(totp(secret, 2)), 401)
  const past = totp(secret, -1)
  const proof = await api.challenge()
  const auth = ticket(await api.verify(past, proof.token))
  const status = await api.status(auth)
  assert.ok(status.enabledAt && Number.isFinite(Date.parse(status.enabledAt)))
  assert.deepEqual(status, {
    username,
    enabled: true,
    available: true,
    remaining: 10,
    enabledAt: status.enabledAt
  })
  rejected(await api.verify(totp(secret), proof.token), 410)
  await api.reopen()
  rejected(await api.verify(past), 401)
  const next = ticket(await api.verify(totp(secret, 1)))
  assert.deepEqual(await api.status(next), status)

  const expired = await api.challenge()
  t.mock.timers.setTime(Date.parse(expired.expiresAt) + 1)
  rejected(await api.verify(totp(secret), expired.token), 410)
  t.mock.timers.tick(2 * step)
  const later = ticket(await api.verify(totp(secret)))
  assert.deepEqual(await api.status(later), status)
})

test('recovery codes are single-use across restarts and rotate with sessions', async t => {
  const api = await panel(t)
  const { secret, codes, current } = await api.enroll()
  const recovered = ticket(await api.verify(codes[0]))
  assert.equal((await api.status(recovered)).remaining, 9)
  await api.reopen()
  rejected(await api.get(current), 401)
  rejected(await api.verify(codes[0]), 401)
  const auth = ticket(await api.verify(codes[1]))
  const other = ticket(await api.verify(codes[2]))
  assert.equal((await api.status(auth)).remaining, 7)
  const reset = { password, code: codes[3] }
  rejected(await api.post('recovery', reset, { cookie: auth.cookie }), 403)
  rejected(await api.post('recovery', { ...reset, password: randomUUID() }, auth), 401)
  assert.equal((await api.status(auth)).remaining, 7)
  const pending = await api.challenge()
  const rotated = await api.changed(await api.post('recovery', reset, auth), auth)
  const replacement = recoverySet(rotated.recoveryCodes)
  assert.equal(rotated.status.remaining, 10)
  assert.ok(replacement.every(code => !codes.includes(code)))
  rejected(await api.get(other), 401)
  rejected(await api.verify(replacement[0], pending.token), 410, 'CHALLENGE_EXPIRED')

  await api.reopen()
  rejected(await api.verify(codes[4]), 401)
  const fresh = ticket(await api.verify(replacement[0]))
  const second = ticket(await api.verify(replacement[1]))
  const before = await api.status(fresh)
  assert.equal(before.remaining, 8)
  t.mock.timers.tick(step)
  const disable = { password, code: totp(secret) }
  rejected(await api.post('disable', disable, { cookie: fresh.cookie }), 403)
  rejected(await api.post('disable', { ...disable, code: wrongCode(secret) }, fresh), 401)
  rejected(await api.post('disable', { ...disable, password: randomUUID() }, fresh), 401)
  assert.deepEqual(await api.status(fresh), before)
  const disabled = await api.changed(await api.post('disable', disable, fresh), fresh)
  rejected(await api.get(second), 401)
  assert.equal(disabled.recoveryCodes, undefined)
  assert.deepEqual(disabled.status, {
    username,
    enabled: false,
    available: true,
    remaining: 0,
    enabledAt: null
  })
  await api.reopen()
  assert.deepEqual(await api.status(await api.enter()), disabled.status)
})

test('the configured key remains separate from the journal and is required after a restart', async t => {
  const api = await panel(t)
  const key = randomBytes(32).toString('base64url')
  await api.reopen(key)
  const { secret, codes } = await api.enroll()
  const atRest = await readdir(api.root)
  assert.ok(!atRest.includes('authenticator.key'))
  const dbFiles = atRest.filter(f => f === 'dyson.sqlite' || f === 'dyson.sqlite-wal')
  assert.ok(dbFiles.length > 0)
  for (const f of dbFiles) {
    const bytes = await readFile(join(api.root, f))
    for (const raw of [key, secret, password, ...codes, ...codes.map(c => c.replaceAll('-', ''))])
      assert.equal(bytes.includes(raw), false)
  }
  t.mock.timers.tick(2 * step)
  await api.reopen(randomBytes(32).toString('base64url'))
  rejected(await api.verify(totp(secret)), 503, 'FACTOR_STORE')
  await api.reopen(key)
  const current = ticket(await api.verify(totp(secret)))
  assert.equal((await api.status(current)).enabled, true)
})

test('a single recovery code cannot open two login sessions even with independent valid challenges', async t => {
  const api = await panel(t)
  const { codes } = await api.enroll()
  const a = await api.challenge()
  const b = await api.challenge()
  const attempts = await Promise.all([api.verify(codes[0], a.token), api.verify(codes[0], b.token)])
  assert.deepEqual(attempts.map(r => r.statusCode).sort(), [200, 401])
  const state = await api.status(ticket(attempts.find(r => r.statusCode === 200)!))
  assert.equal(state.remaining, 9)
})
