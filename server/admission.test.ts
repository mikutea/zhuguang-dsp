import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import type { ApplicationContact, Applications } from '../shared/admission.js'
import { admissionRoutes as routes } from './admission.js'
import { buildServer } from './api.js'
import { hashPassword } from './auth.js'
import { demoConfig } from './config.js'
import { Control } from './control.js'
import { Distribution } from './distribution.js'
import { digest } from './invites.js'
import { sha } from './addons/files.js'
import { setup } from './setup.js'

const host = 'portal.example.org'
const origin = 'https://' + host
const adminPath = '/api/launcher/applications'
const headings = { host, origin, 'x-dyson': 'console' }
const fields = { nickname: '  ＤＳＰ  ', reason: '  一起造球  ' }
const contact: ApplicationContact = { channel: 'email', value: 'orbital+fixture@example.invalid' }
const contactPath = (id: string) => adminPath + '/' + id + '/contact'
const reveal = { action: 'reveal' }
const clear = { action: 'clear', confirmed: true }
const release = { origin, publicKey: 'fixture', version: '1.2.3', size: 10, sha256: 'a'.repeat(64), count: 2 }
const pass = randomUUID()
const passwordHash = hashPassword(pass)
const unknown = () => 'ZGA1.' + randomBytes(32).toString('base64url')
const day = 86400_000

async function fixture(t: TestContext, demo = false, legacy = false) {
  const base = await realpath(tmpdir())
  const root = await mkdtemp(join(base, 'dyson-admission-'))
  const home = join(root, 'private')
  const dataDir = legacy ? join(home, 'Data') : root
  const file = join(dataDir, 'launcher-access', 'invites.sqlite')
  const keyFile = join(dataDir, 'application-contact.key')
  const configuredKey = legacy ? undefined : randomBytes(32).toString('base64url')
  const status = t.mock.method(Distribution.prototype, 'admissionIssuer', async () => release)
  const inventory = t.mock.method(Distribution.prototype, 'status', async () => release)
  const config = demoConfig(root)
  let app: Awaited<ReturnType<typeof buildServer>> | undefined
  t.after(async () => {
    await app?.close()
    const actual = await realpath(root)
    assert.equal(dirname(actual), base)
    assert.match(basename(actual), /^dyson-admission-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 4 })
  })
  if (legacy) {
    // Start with the same private permissions a service account needs, even
    // on Windows hosts where the system temporary folder has a shared DACL.
    const game = join(root, 'game'), saves = join(root, 'saves')
    await mkdir(game)
    await mkdir(saves)
    await setup(['--home', home, '--game', game, '--saves', saves,
      '--name', 'Fixture', '--address', host, '--apply'], randomUUID())
  }
  const local = '127.0.0.1:' + config.port
  const headers = demo ? { host: local, origin: 'http://' + local, 'x-dyson': 'console' } : headings
  async function open(authenticatorKey = configuredKey) {
    await app?.close()
    const settings = demoConfig(dataDir)
    const control = await Control.open(settings, undefined, false)
    if (!demo) {
      settings.mode = 'windows'
      settings.publicOrigin = origin
      settings.passwordHash = await passwordHash
      settings.authenticatorKey = authenticatorKey
    }
    app = await buildServer(control)
    const login = await app.inject({
      method: 'POST',
      url: '/api/session',
      headers,
      payload: { username: 'admin', password: pass }
    })
    assert.equal(login.statusCode, 200)
    const sid = login.cookies[0]!
    const owner = {
      ...headers,
      cookie: sid.name + '=' + sid.value,
      'x-csrf': login.json().data.csrf as string
    }
    const post = (url: string, payload: object, h: Record<string, string> = headers) =>
      app!.inject({ method: 'POST', url, headers: h, payload })
    const get = (url: string) => app!.inject({ url, headers: owner })
    const list = async (): Promise<Applications> => (await get(adminPath)).json().data
    const decide = (id: string, decision = 'approve') =>
      post(adminPath + '/' + id, { decision, confirmed: true }, owner)
    const apply = async (nickname = fields.nickname, contact?: ApplicationContact) => {
      const result = await post(routes.apply, { ...fields, nickname, contact })
      assert.equal(result.statusCode, 201)
      assert.match(String(result.headers['cache-control']), /no-store/)
      assert.equal(result.headers['set-cookie'], undefined)
      const { ticket, expiresAt, verification } = result.json().data
      assert.deepEqual(result.json(), { data: { ticket, expiresAt, verification } })
      assert.match(ticket, /^ZGA1\.[\w-]{43}$/)
      const { id } = (await list()).applications[0]
      assert.equal(verification, id.slice(0, 8).toUpperCase())
      return { ticket: ticket as string, expiresAt, id, verification }
    }
    const check = (ticket: string) => post(routes.status, { ticket })
    const claim = (ticket: string) => post(routes.claim, { ticket })
    return { app, owner, post, get, list, apply, check, decide, claim, settings, control }
  }
  return { ...(await open()), open, file, keyFile, status, inventory }
}

test('anonymous admission requires an exact, same-origin, credential-free JSON POST', async t => {
  const f = await fixture(t)
  const { app, post, owner } = f
  for (const path of Object.values(routes)) {
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE'] as const)
      assert.ok((await app.inject({ method, url: path, headers: headings })).statusCode >= 400)
    const body = path === routes.apply ? fields : { ticket: unknown() }
    for (const url of [path + '?q=x', path + '/', path.replace('admission', '%61dmission')])
      assert.ok((await post(url, body)).statusCode >= 400)
    for (const patch of [
      { origin: '' },
      { origin: 'https://foreign.example.org' },
      { host: 'foreign.example.org' },
      { 'x-dyson': '' },
      { authorization: 'Bearer fixture' },
      { cookie: owner.cookie }
    ] as Record<string, string>[])
      assert.ok((await post(path, body, { ...headings, ...patch })).statusCode >= 400)
    assert.equal((await post(path, body, { ...headings, 'content-type': 'text/plain' })).statusCode, 415)
    assert.equal((await post(path, { ...body, extra: true })).statusCode, 400)
  }
  for (const nickname of ['', ' \t', '\u202e名字', 'abc\n', 'a'.repeat(25), '\u0000'])
    assert.equal((await post(routes.apply, { ...fields, nickname })).statusCode, 400)
  for (const reason of ['', '\n测试', 'x'.repeat(161), '\u200b', 'A\u2028B'])
    assert.equal((await post(routes.apply, { ...fields, reason })).statusCode, 400)
  await assert.rejects(stat(f.file), { code: 'ENOENT' })
  const { ticket, id } = await f.apply()
  const command = { decision: 'approve', confirmed: true }
  const url = adminPath + '/' + id
  assert.equal((await app.inject({ url: adminPath, headers: headings })).statusCode, 401)
  assert.equal((await post(url, command)).statusCode, 401)
  assert.equal((await post(url, command, { ...owner, 'x-csrf': '' })).statusCode, 403)
  assert.equal((await post(url, { decision: 'approve' }, owner)).statusCode, 400)
  assert.equal((await post('/api/launcher/invites', { label: ticket })).statusCode, 401)
  assert.equal((await post('/api/actions', { ticket })).statusCode, 401)
  assert.equal((await f.claim(ticket)).statusCode, 409)
  assert.equal(f.status.mock.callCount(), 0)
})

test('optional contact accepts blank input, rejects malformed accounts and never echoes them', async t => {
  const f = await fixture(t)
  for (const invalid of [
    null, {}, { channel: 'sms', value: contact.value }, { ...contact, extra: true },
    { channel: 'qq', value: '012345' }, { channel: 'qq', value: 123456 },
    { channel: 'wechat', value: 'wx/<tag>' }, { channel: 'wechat', value: 'wx\u202e_test' },
    ...['\n', 'not-email', 'abc@x', 'a..b@example.invalid', 'x'.repeat(129), contact.value + '\n',
      '\u200b' + contact.value, 'https://example.invalid', 'a@b.example?test', 'a@b.example@c.example'
    ].map(value => ({ channel: 'email', value }))
  ]) {
    const result = await f.post(routes.apply, { ...fields, contact: invalid })
    assert.equal(result.statusCode, 400)
    assert.ok(!result.body.includes(contact.value))
  }
  for (const other of [{ reason: contact.value.toUpperCase() }, { nickname: 'wx_example', contact: { channel: 'wechat', value: 'wx_example' } }])
    assert.equal((await f.post(routes.apply, { ...fields, contact, ...other })).statusCode, 400)
  await assert.rejects(stat(f.file), { code: 'ENOENT' })
  const empty = await f.apply('空白', { channel: 'email', value: '  ' })
  assert.equal((await f.list()).applications[0].hasContact, undefined)
  assert.equal((await f.post(contactPath(empty.id), reveal, f.owner)).statusCode, 404)
  for (const account of [
    { channel: 'qq', value: '123456789012' },
    { channel: 'wechat', value: 'wx_test-only' },
    contact
  ] as ApplicationContact[]) {
    const item = await f.apply('同一昵称', { ...account, value: ' ' + account.value + ' ' })
    assert.deepEqual((await f.post(contactPath(item.id), reveal, f.owner)).json(), { data: account })
  }
})

test('only the owner can reveal one live contact, never the receipt, status, lists, alerts or exports', async t => {
  const f = await fixture(t)
  const events: unknown[][] = []
  f.control.updates.on('changed', (...args) => events.push(args))
  const { id, ticket, verification, expiresAt } = await f.apply('行星', contact)
  const path = contactPath(id)
  const [row] = (await f.list()).applications
  assert.deepEqual(row, {
    id, nickname: '行星', reason: '一起造球', createdAt: row.createdAt, expiresAt, state: 'pending', hasContact: true
  })
  assert.deepEqual((await f.check(ticket)).json(), { data: { state: 'pending', verification, expiresAt } })
  for (const action of [reveal, clear]) {
    assert.equal((await f.post(path, action)).statusCode, 401)
    assert.equal((await f.post(path, action, { ...f.owner, 'x-csrf': '' })).statusCode, 403)
    assert.equal((await f.post(path, action, { ...f.owner, origin: 'https://foreign.example.org' })).statusCode, 403)
    assert.equal((await f.post(path + '?test=1', action, f.owner)).statusCode, 400)
    assert.equal((await f.post(path, { ...action, ticket }, f.owner)).statusCode, 400)
  }
  assert.equal((await f.post(path, { action: 'clear' }, f.owner)).statusCode, 400)
  assert.equal((await f.post(routes.status, { ticket, action: 'reveal' })).statusCode, 400)
  assert.ok((await f.get(path)).statusCode >= 400)
  const data = await f.post(path, reveal, f.owner)
  assert.match(String(data.headers['cache-control']), /private, no-store/)
  assert.deepEqual(data.json(), { data: contact })
  assert.deepEqual(events, [[]])
  for (const url of [adminPath, '/api/overview', '/api/launcher', '/api/activity', '/api/logs', '/api/logs/download']) {
    const result = await f.get(url)
    assert.equal(result.statusCode, 200)
    assert.ok(!result.body.includes(contact.value))
  }
  await f.app.inject({ method: 'DELETE', url: '/api/session', headers: f.owner })
  assert.equal((await f.post(path, reveal, f.owner)).statusCode, 401)
})

test('only opaque, randomized contact envelopes reach SQLite, bound to a single application', async t => {
  const f = await fixture(t)
  const first = await f.apply('同名', contact)
  const second = await f.apply('同名', contact)
  const wx: ApplicationContact = { channel: 'wechat', value: 'wx_fixture-account' }
  const other = await f.apply('丙', wx)
  await assert.rejects(stat(f.keyFile), { code: 'ENOENT' })
  const persisted = await readFile(f.file)
  for (const token of [contact.value, wx.value, contact.channel, wx.channel, f.settings.authenticatorKey!])
    assert.ok(!persisted.includes(token))
  const db = new DatabaseSync(f.file)
  try {
    assert.deepEqual(db.prepare('PRAGMA table_info(application_contacts)').all().map(row => row.name),
      ['applicationId', 'envelope'])
    const read = (id: string) => Buffer.from(db.prepare(
      'SELECT envelope FROM application_contacts WHERE applicationId=?').get(id)!.envelope as Uint8Array)
    const a = read(first.id), b = read(second.id)
    assert.equal(a.length, read(other.id).length)
    assert.notDeepEqual(a, b)
    assert.notDeepEqual(a.subarray(1, 13), b.subarray(1, 13))
    const corrupt = Buffer.from(a)
    corrupt[corrupt.length - 1] ^= 1
    for (const envelope of [b, corrupt, a.subarray(0, 12), Buffer.from(JSON.stringify(contact))]) {
      db.prepare('UPDATE application_contacts SET envelope=? WHERE applicationId=?').run(envelope, first.id)
      const failed = await f.post(contactPath(first.id), reveal, f.owner)
      assert.equal(failed.statusCode, 503)
      assert.equal(failed.json().error.code, 'CONTACT_UNREADABLE')
      assert.doesNotMatch(failed.body, /orbital|email|decrypt|authenticate|application-contact|sqlite/i)
      assert.deepEqual((await f.post(contactPath(second.id), reveal, f.owner)).json(), { data: contact })
    }
    assert.equal((await f.decide(first.id, 'reject')).statusCode, 200)
    assert.equal((await f.post(contactPath(first.id), reveal, f.owner)).statusCode, 404)
  } finally {
    db.close()
  }
  const changed = await f.open(randomBytes(32).toString('base64url'))
  assert.equal((await changed.post(contactPath(other.id), reveal, changed.owner)).statusCode, 503)
  await assert.rejects(stat(f.keyFile), { code: 'ENOENT' })
  const original = await f.open()
  assert.deepEqual((await original.post(contactPath(other.id), reveal, original.owner)).json(), { data: wx })
})

test('legacy contact key is lazy and private, survives restart and is never recreated over live records', async t => {
  const f = await fixture(t, false, true)
  await f.apply('未留')
  await f.apply('留空', { ...contact, value: ' ' })
  assert.equal((await f.post(routes.apply, { ...fields, contact: { ...contact, value: 'invalid' } })).statusCode, 400)
  await assert.rejects(stat(f.keyFile), { code: 'ENOENT' })
  const a = await f.apply('甲', contact)
  const b = await f.apply('乙', contact)
  const key = await readFile(f.keyFile)
  assert.equal(key.length, 32)
  if (process.platform !== 'win32') assert.equal((await stat(f.keyFile)).mode & 0o777, 0o600)
  assert.ok(!(await readFile(f.file)).includes(key))
  const next = await f.open()
  assert.deepEqual((await next.post(contactPath(a.id), reveal, next.owner)).json(), { data: contact })
  const held = f.keyFile + '.saved'
  await rename(f.keyFile, held)
  const missing = await f.open()
  const before = await missing.list()
  const denied = await missing.post(contactPath(a.id), reveal, missing.owner)
  assert.equal(denied.json().error.code, 'CONTACT_UNREADABLE')
  assert.equal((await missing.post(contactPath(a.id), clear)).statusCode, 401)
  assert.equal((await missing.post(contactPath(a.id), { action: 'clear' }, missing.owner)).statusCode, 400)
  for (const error of [
    denied,
    await missing.post(routes.apply, { ...fields, contact })
  ]) {
    assert.equal(error.statusCode, 503)
    assert.doesNotMatch(error.body, /orbital|application-contact|sqlite|ENOENT/i)
  }
  assert.deepEqual(await missing.list(), before)
  await missing.apply('未留仍可申请')
  assert.equal((await missing.decide(a.id)).statusCode, 200)
  assert.equal((await missing.post(contactPath(a.id), clear, missing.owner)).statusCode, 200)
  assert.equal((await missing.claim(a.ticket)).statusCode, 200)
  assert.equal((await missing.post(routes.forgetContact, { ticket: b.ticket })).statusCode, 200)
  await assert.rejects(stat(f.keyFile), { code: 'ENOENT' })
  assert.deepEqual(await readFile(held), key)
})

test('legacy key refuses invalid files and broad permissions without changing them', async t => {
  const f = await fixture(t, false, true)
  const denied = async () => {
    const error = await f.post(routes.apply, { ...fields, contact })
    assert.equal(error.statusCode, 503)
    assert.doesNotMatch(error.body, /orbital|application-contact|sqlite/i)
    assert.equal((await f.list()).applications.length, 0)
  }
  await writeFile(f.keyFile, 'too short', { flag: 'wx', mode: 0o600 })
  await denied()
  assert.equal(await readFile(f.keyFile, 'utf8'), 'too short')
  await rename(f.keyFile, f.keyFile + '.invalid')
  if (process.platform !== 'win32') {
    await writeFile(f.keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 })
    await chmod(f.keyFile, 0o644)
    await denied()
    assert.equal((await stat(f.keyFile)).mode & 0o777, 0o644)
    await rename(f.keyFile, f.keyFile + '.public')
  } else {
    // Only a synthetic blank file. Reuse the test runner's inherited DACL
    // when it includes other principals, without granting anyone new rights.
    const blank = join(dirname(dirname(f.settings.dataDir)), 'blank-fixture')
    await writeFile(blank, Buffer.alloc(32), { flag: 'wx' })
    await rename(blank, f.keyFile)
    const system = process.env.SystemRoot!
    const broad = execFileSync(join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command',
        "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; " +
        "[IO.File]::GetAccessControl($env:DSP_TEST_BLANK).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | " +
        "Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin @($me,'S-1-5-18','S-1-5-32-544') } | " +
        "ForEach-Object { [Console]::Write('x') }"],
      { windowsHide: true, timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        env: { SystemRoot: system, WINDIR: system, DSP_TEST_BLANK: f.keyFile } })
    if (broad) await denied()
    else t.diagnostic('The runner already restricts temporary files to the service account, system and administrators.')
    await rename(f.keyFile, blank)
  }
  const folder = join(f.settings.dataDir, 'other')
  await mkdir(folder)
  try {
    await symlink(folder, f.keyFile, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    t.diagnostic('Junctions unavailable in this sandbox. Simulate the link flag on this fixture only.')
    await writeFile(f.keyFile, Buffer.alloc(32), { flag: 'wx', mode: 0o600 })
    const target = lstatSync(f.keyFile, { bigint: true })
    const original = target.isSymbolicLink
    t.mock.method(Object.getPrototypeOf(target), 'isSymbolicLink', function (this: typeof target) {
      return (this.dev === target.dev && this.ino === target.ino) || original.call(this)
    })
  }
  await denied()
  await unlink(f.keyFile)
  await mkdir(f.keyFile)
  await denied()
  assert.ok((await stat(f.keyFile)).isDirectory())
  await f.apply('独立申请')
})

test('ticket and owner erasure are idempotent, isolated by application and independent of approval', async t => {
  const f = await fixture(t)
  const first = await f.apply('同名', contact)
  const next = await f.apply('同名', { channel: 'wechat', value: 'wx_test-only' })
  const absent = await f.apply('同名')
  const erased = { data: { cleared: true } }
  assert.equal((await f.post(routes.forgetContact, { ticket: unknown() })).statusCode, 404)
  assert.equal((await f.post(routes.forgetContact, { ticket: first.ticket, id: next.id })).statusCode, 400)
  assert.equal((await f.decide(first.id)).statusCode, 200)
  assert.deepEqual((await f.post(contactPath(first.id), reveal, f.owner)).json(), { data: contact })
  for (const { ticket } of [absent, first, first])
    assert.deepEqual((await f.post(routes.forgetContact, { ticket })).json(), erased)
  assert.equal((await f.post(contactPath(first.id), reveal, f.owner)).statusCode, 404)
  assert.equal((await f.post(contactPath(next.id), reveal, f.owner)).statusCode, 200)
  assert.equal((await f.claim(first.ticket)).statusCode, 200)
  for (let n = 0; n < 2; n++)
    assert.deepEqual((await f.post(contactPath(next.id), clear, f.owner)).json(), erased)
  assert.equal((await f.post(contactPath(next.id), reveal, f.owner)).statusCode, 404)
  assert.ok((await f.list()).applications.every(item => !item.hasContact))
  assert.equal((await f.check(next.ticket)).json().data.state, 'pending')
  const persisted = await readFile(f.file)
  assert.ok(!persisted.includes(contact.value) && !persisted.includes('wx_test-only'))
})

test('contact survives approval and restart, then disappears atomically on claim, rejection or cancellation', async t => {
  const f = await fixture(t)
  const a = await f.apply('甲', contact)
  const b = await f.apply('乙', contact)
  const c = await f.apply('丙', contact)
  assert.deepEqual((await f.decide(a.id)).json(), { data: { state: 'approved' } })
  const next = await f.open()
  assert.deepEqual((await next.post(contactPath(a.id), reveal, next.owner)).json(), { data: contact })
  const claim = await next.claim(a.ticket)
  assert.equal(claim.statusCode, 200)
  assert.deepEqual(claim.json(), { data: { code: claim.json().data.code } })
  assert.equal((await next.decide(b.id, 'reject')).statusCode, 200)
  assert.equal((await next.decide(c.id)).statusCode, 200)
  assert.equal((await next.decide(c.id, 'cancel')).statusCode, 200)
  for (const item of [a, b, c]) {
    const result = await next.post(contactPath(item.id), reveal, next.owner)
    assert.equal(result.statusCode, 404)
    assert.ok(!result.body.includes(contact.value))
  }
  assert.ok((await next.list()).applications.every(item => !item.hasContact))
  const launcher = await next.get('/api/launcher')
  assert.equal(launcher.json().data.invites[0].label, '甲')
  assert.ok(!launcher.body.includes(contact.value))
  assert.ok(!(await readFile(f.file)).includes(contact.value))
})

test('contact expiry denies stale tickets and cleans the private row when idle and after downtime', async t => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  const next = await f.open()
  const pending = await next.apply('待审', contact)
  const approved = await next.apply('通过', contact)
  const db = new DatabaseSync(f.file)
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM application_contacts').get()!.n
  try {
    // Approve just before the original 72-hour deadline.
    t.mock.timers.setTime(Date.parse(pending.expiresAt) - 1)
    const fresh = await f.open()
    assert.equal((await fresh.decide(approved.id)).statusCode, 200)
    t.mock.timers.tick(1)
    const expired = await fresh.post(routes.forgetContact, { ticket: pending.ticket })
    assert.equal(expired.statusCode, 404)
    assert.deepEqual(expired.json(), (await fresh.check(unknown())).json())
    assert.equal(count(), 2)
    t.mock.timers.tick(15 * 60_000)
    assert.equal(count(), 1)
    assert.equal((await fresh.post(contactPath(pending.id), reveal, fresh.owner)).statusCode, 404)
    assert.deepEqual((await fresh.post(contactPath(approved.id), reveal, fresh.owner)).json(), { data: contact })
    await fresh.app.close()
    t.mock.timers.setTime(Date.parse(pending.expiresAt) + day)
    assert.equal(count(), 1)
    const restarted = await f.open()
    assert.equal(count(), 0)
    assert.equal((await restarted.post(contactPath(approved.id), reveal, restarted.owner)).statusCode, 404)
    assert.equal((await restarted.check(approved.ticket)).statusCode, 404)
  } finally {
    db.close()
  }
})

test('legacy applications keep their old shape and failed contact writes leave no partial application', async t => {
  const f = await fixture(t)
  const legacy = await f.apply('旧申请')
  const before = await f.list()
  const db = new DatabaseSync(f.file)
  try {
    db.exec('DROP TRIGGER forget_finished_contact; DROP TABLE application_contacts')
    const next = await f.open()
    assert.deepEqual(await next.list(), before)
    assert.equal((await next.check(legacy.ticket)).json().data.state, 'pending')
    db.exec(
      'CREATE TRIGGER fixture_interrupted BEFORE INSERT ON application_contacts ' +
        "BEGIN SELECT RAISE(ABORT, 'private fixture'); END"
    )
    const failed = await next.post(routes.apply, { ...fields, contact })
    assert.equal(failed.statusCode, 503)
    assert.doesNotMatch(failed.body, /private fixture|orbital/)
    assert.deepEqual(await next.list(), before)
    db.exec('DROP TRIGGER fixture_interrupted')
    const current = await next.apply('新申请', contact)
    assert.deepEqual((await next.post(contactPath(current.id), reveal, next.owner)).json(), { data: contact })
  } finally {
    db.close()
  }
})

test('overview and refresh fingerprint only live pending rows without initializing storage', async t => {
  const f = await fixture(t)
  const overview = async () => (await f.get('/api/overview')).json().data
  const empty = await overview()
  assert.ok(!('pendingApplications' in empty))
  assert.deepEqual(empty.pendingApplicationKeys, [])
  await assert.rejects(stat(f.file), { code: 'ENOENT' })
  assert.equal((await f.post('/api/launcher/invites', { label: '旧邀请' }, f.owner)).statusCode, 201)
  assert.ok(!('pendingApplications' in (await overview())))
  const a = await f.apply('旧邀请')
  assert.equal((await f.decide(a.id)).statusCode, 409)
  const b = await f.apply('新申请')
  const both = await overview()
  assert.equal(both.pendingApplications, 2)
  assert.deepEqual(both.pendingApplicationKeys, [digest(b.id).slice(0, 24), digest(a.id).slice(0, 24)])
  for (const item of [a, b]) {
    for (const value of [item.id, item.ticket, item.verification, digest(item.ticket)]) {
      assert.ok(!JSON.stringify(both).includes(value))
    }
  }
  assert.equal((await f.decide(a.id, 'reject')).statusCode, 200)
  const refreshed = await f.post('/api/refresh', {}, f.owner)
  assert.equal(refreshed.statusCode, 200)
  assert.equal(refreshed.json().data.pendingApplications, 1)
  const summary = await overview()
  assert.equal(summary.pendingApplications, 1)
  assert.deepEqual(summary.pendingApplicationKeys, [both.pendingApplicationKeys[0]])
  assert.deepEqual(refreshed.json().data.pendingApplicationKeys, summary.pendingApplicationKeys)
  assert.doesNotMatch(JSON.stringify(summary), /新申请|旧邀请|一起造球/)
  assert.equal((await f.decide(b.id, 'reject')).statusCode, 200)
  const replacement = await f.apply('同时提交')
  const swapped = await overview()
  assert.equal(swapped.pendingApplications, summary.pendingApplications)
  assert.deepEqual(swapped.pendingApplicationKeys, [digest(replacement.id).slice(0, 24)])
  const db = new DatabaseSync(f.file)
  try {
    db.prepare("UPDATE applications SET expiresAt='2000' WHERE id=?").run(replacement.id)
    const expired = await overview()
    assert.equal(expired.pendingApplications, 0)
    assert.deepEqual(expired.pendingApplicationKeys, [])
    db.exec('ALTER TABLE applications RENAME COLUMN expiresAt TO fixture_only')
    const unavailable = await overview()
    assert.ok(!('pendingApplications' in unavailable))
    assert.ok(!('pendingApplicationKeys' in unavailable))
  } finally {
    db.close()
  }
})

test('only committed changes wake the console and a broken stream cannot lose a receipt or invite', async t => {
  const f = await fixture(t)
  const changes: unknown[][] = []
  const brokenStream = (...args: unknown[]) => {
    changes.push(args)
    throw new Error('fixture stream unavailable')
  }
  f.control.updates.on('changed', brokenStream)
  try {
    assert.equal((await f.post(routes.apply, {})).statusCode, 400)
    assert.deepEqual(changes, [])
    const { ticket, id } = await f.apply()
    assert.equal((await f.check(ticket)).json().data.state, 'pending')
    assert.equal((await f.claim(ticket)).statusCode, 409)
    assert.deepEqual(changes, [[]])
    assert.equal((await f.decide(id)).json().data.state, 'approved')
    assert.equal((await f.decide(id)).statusCode, 409)
    assert.deepEqual(changes, [[], []])
    const claim = await f.claim(ticket)
    assert.equal(claim.statusCode, 200)
    assert.match(claim.json().data.code, /^ZG1\./)
    assert.equal((await f.claim(ticket)).statusCode, 409)
    assert.deepEqual(changes, [[], [], []])
  } finally {
    f.control.updates.off('changed', brokenStream)
  }
})

test('approval and one atomic claim survive restart and concurrent replay without leaking secrets', async t => {
  const f = await fixture(t)
  const { ticket, id, expiresAt, verification } = await f.apply()
  assert.ok(Math.abs(Date.parse(expiresAt) - Date.now() - 3 * day) < 60_000)
  const view = await f.list()
  assert.deepEqual(Object.keys(view), ['applications'])
  const { createdAt } = view.applications[0]
  assert.deepEqual(view.applications, [
    { id, nickname: 'DSP', reason: '一起造球', state: 'pending', createdAt, expiresAt }
  ])
  assert.deepEqual((await f.check(ticket)).json().data, { state: 'pending', expiresAt, verification })
  assert.deepEqual((await f.decide(id)).json(), { data: { state: 'approved' } })
  assert.equal((await f.post('/api/launcher/invites', { label: 'dsp' }, f.owner)).statusCode, 409)
  assert.equal((await f.decide(id)).statusCode, 409)
  assert.deepEqual((await f.get('/api/launcher')).json().data.invites, [])
  const next = await f.open()
  const approved = (await next.check(ticket)).json().data
  assert.equal(approved.state, 'approved')
  assert.equal(approved.verification, verification)
  assert.ok(Math.abs(Date.parse(approved.expiresAt) - Date.now() - day) < 60_000)
  const claims = await Promise.all([next.claim(ticket), next.claim(ticket), next.claim(ticket)])
  assert.deepEqual(claims.map(c => c.statusCode).sort(), [200, 409, 409])
  const successful = claims.find(c => c.statusCode === 200)!
  assert.match(String(successful.headers['cache-control']), /no-store/)
  const { code } = successful.json().data
  assert.deepEqual(successful.json(), { data: { code } })
  assert.match(code, /^ZG1\.[\w-]+\.fixture\.[\w-]{43}$/)
  const secret = code.split('.')[3]
  assert.equal((await next.claim(ticket)).statusCode, 409)
  assert.equal((await next.check(ticket)).json().data.state, 'claimed')
  assert.equal((await next.decide(id, 'cancel')).statusCode, 409)
  const invites = (await next.get('/api/launcher')).json().data.invites
  assert.equal(invites.length, 1)
  assert.equal(invites[0].label, 'DSP')
  const persisted = await readFile(f.file)
  assert.ok(persisted.includes(digest(ticket)) && persisted.includes(digest(secret)))
  for (const value of [ticket, secret, code]) {
    assert.ok(!persisted.includes(value))
    for (const url of [adminPath, '/api/launcher', '/api/activity', '/api/logs'])
      assert.ok(!(await next.get(url)).body.includes(value))
  }
  assert.equal((await next.post('/api/launcher/invites', { label: 'dsp' }, next.owner)).statusCode, 409)
  assert.equal((await next.post('/api/launcher/invites', { label: '人工' }, next.owner)).statusCode, 201)
})

test('failed issue, rejection and cancellation disclose no credentials', async t => {
  const f = await fixture(t)
  const first = await f.apply()
  assert.equal((await f.decide(first.id)).statusCode, 200)
  f.status.mock.mockImplementationOnce(async () => {
    throw new Error('private fixture')
  })
  const failed = await f.claim(first.ticket)
  assert.equal(failed.statusCode, 503)
  assert.doesNotMatch(failed.body, /private fixture|ZG1\./)
  assert.equal((await f.check(first.ticket)).json().data.state, 'approved')
  assert.equal((await f.decide(first.id, 'cancel')).json().data.state, 'cancelled')
  assert.equal((await f.claim(first.ticket)).statusCode, 409)
  const rejected = await f.apply()
  assert.equal((await f.decide(rejected.id, 'reject')).json().data.state, 'rejected')
  assert.equal((await f.claim(rejected.ticket)).statusCode, 409)
  assert.deepEqual((await f.get('/api/launcher')).json().data.invites, [])
})

test('an approval reserves its invite slot without issuing ahead of claim', async t => {
  const f = await fixture(t)
  const a = await f.apply('甲')
  const b = await f.apply('乙')
  const db = new DatabaseSync(f.file)
  try {
    db.exec(
      'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<255) ' +
        'INSERT INTO invites(id,label,createdAt,digest) ' +
        "SELECT 'row-'||x,'label-'||x,'2020','fixture-'||x FROM n"
    )
    assert.equal((await f.decide(a.id)).statusCode, 200)
    assert.equal((await f.decide(b.id)).statusCode, 409)
    assert.equal((await f.post('/api/launcher/invites', { label: '手动' }, f.owner)).statusCode, 409)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invites').get()!.n, 255)
    assert.equal((await f.claim(a.ticket)).statusCode, 200)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invites').get()!.n, 256)
  } finally {
    db.close()
  }
})

test('an interrupted consume rolls back the inserted invite and permits a retry', async t => {
  const f = await fixture(t)
  const { id, ticket } = await f.apply(undefined, contact)
  assert.equal((await f.decide(id)).statusCode, 200)
  const db = new DatabaseSync(f.file)
  try {
    db.exec(
      "CREATE TRIGGER fixture_interrupted BEFORE UPDATE ON applications WHEN NEW.state='claimed' " +
        "BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END"
    )
    const result = await f.claim(ticket)
    assert.equal(result.statusCode, 503)
    assert.doesNotMatch(result.body, /fixture interruption|ZG1\./)
    assert.ok(!db.prepare('SELECT 1 FROM invites').get())
    assert.equal((await f.check(ticket)).json().data.state, 'approved')
    assert.deepEqual((await f.post(contactPath(id), reveal, f.owner)).json(), { data: contact })
    db.exec('DROP TRIGGER fixture_interrupted')
    assert.equal((await f.claim(ticket)).statusCode, 200)
  } finally {
    db.close()
  }
})

test('logout during approval and owner cancellation while preparing a claim take effect immediately', async t => {
  const f = await fixture(t)
  const { id, ticket } = await f.apply()
  function pause() {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    f.status.mock.mockImplementationOnce(async () => {
      entered.resolve()
      await resume.promise
      return release
    })
    return { entered: entered.promise, resume: resume.resolve }
  }
  const first = pause()
  const approval = f.decide(id).then(result => result)
  await first.entered
  try {
    await f.app.inject({ method: 'DELETE', url: '/api/session', headers: f.owner })
  } finally {
    first.resume()
  }
  assert.equal((await approval).statusCode, 401)
  const next = await f.open()
  assert.equal((await next.decide(id)).statusCode, 200)
  const second = pause()
  const claim = next.claim(ticket).then(result => result)
  await second.entered
  try {
    assert.equal((await next.decide(id, 'cancel')).statusCode, 200)
  } finally {
    second.resume()
  }
  assert.equal((await claim).statusCode, 409)
  assert.deepEqual((await next.get('/api/launcher')).json().data.invites, [])
})

test('quotas isolate tickets behind a proxy, enforce capacity and purge expired records', async t => {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const a = await f.apply('甲')
  const b = await f.apply('乙')
  const c = await f.apply('丙')
  assert.equal((await f.decide(a.id)).statusCode, 200)
  for (let i = 0; i < 30; i++) {
    assert.equal((await f.check(unknown())).statusCode, 404)
    assert.equal((await f.check(b.ticket)).statusCode, 200)
  }
  assert.equal((await f.check(unknown())).statusCode, 429)
  assert.equal((await f.check(b.ticket)).statusCode, 429)
  assert.equal((await f.check(c.ticket)).statusCode, 200)
  for (let i = 3; i < 12; i++) assert.equal((await f.post(routes.apply, fields)).statusCode, 201)
  assert.equal((await f.post(routes.apply, fields)).statusCode, 429)
  const db = new DatabaseSync(f.file)
  try {
    db.exec(
      'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<116) ' +
        'INSERT INTO applications(id,digest,nickname,reason,state,createdAt,expiresAt) ' +
        "SELECT 'item-'||x,'fixture-'||x,'name','test','pending','2020','2099' FROM n"
    )
    t.mock.timers.tick(60_001)
    assert.equal((await f.post(routes.apply, fields)).json().error.code, 'CAPACITY')
    t.mock.timers.tick(day)
    assert.deepEqual((await f.claim(a.ticket)).json(), (await f.check(unknown())).json())
    assert.equal((await f.check(b.ticket)).statusCode, 200)
    t.mock.timers.tick(2 * day)
    assert.deepEqual((await f.check(b.ticket)).json(), (await f.check(unknown())).json())
    assert.equal((await f.post(routes.apply, fields)).statusCode, 201)
    assert.ok(!db.prepare('SELECT 1 FROM applications WHERE id IN (?,?)').get(a.id, b.id))
  } finally {
    db.close()
  }
})

test('real launcher verification and invitation never consult the game directory or mod inventory', async t => {
  const f = await fixture(t)
  f.status.mock.restore()
  f.inventory.mock.restore()
  const dir = join(f.settings.dataDir, 'launcher-release')
  await mkdir(dir, { mode: 0o700 })
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const archive = Buffer.from('fixture launcher')
  await writeFile(join(dir, 'launcher.zip'), archive)
  await writeFile(join(dir, 'signing.key'), keys.privateKey.export({ format: 'der', type: 'pkcs8' }))
  const catalog = JSON.stringify({ direct: sha('fake'), entries: [] })
  await writeFile(join(dir, 'catalog.json'), catalog)
  await writeFile(
    join(dir, 'release.json'),
    JSON.stringify({ version: '1.2.3', size: archive.length, sha256: sha(archive), catalog: sha(catalog) })
  )
  const inventory = t.mock.method(f.control.addons, 'clientSources', async () => {
    throw new Error('Unexpected live inventory')
  })
  const original = Object.getOwnPropertyDescriptor(f.settings, 'gameDir')!
  let reads = 0
  Object.defineProperty(f.settings, 'gameDir', {
    configurable: true,
    get() {
      reads++
      throw new Error('Unexpected game directory access')
    }
  })
  try {
    const { id, ticket } = await f.apply()
    assert.deepEqual(Object.keys(await f.list()), ['applications'])
    assert.equal((await f.decide(id)).statusCode, 200)
    assert.equal((await f.check(ticket)).json().data.state, 'approved')
    const claim = await f.claim(ticket)
    assert.equal(claim.statusCode, 200)
    const { code } = claim.json().data
    assert.deepEqual(claim.json(), { data: { code } })
    const [prefix, portal, key, secret] = code.split('.')
    assert.equal(prefix, 'ZG1')
    assert.equal(Buffer.from(portal, 'base64url').toString(), origin)
    assert.equal(key, keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'))
    assert.match(secret, /^[\w-]{43}$/)
    assert.equal((await f.claim(ticket)).statusCode, 409)
    assert.equal(inventory.mock.callCount(), 0)
    assert.equal(reads, 0)
  } finally {
    Object.defineProperty(f.settings, 'gameDir', original)
  }
})

test('demo refuses issuance without creating an access database', async t => {
  const f = await fixture(t, true)
  const summary = (await f.get('/api/overview')).json().data
  assert.ok(!('pendingApplications' in summary))
  assert.ok(!('pendingApplicationKeys' in summary))
  assert.deepEqual(await f.list(), { applications: [] })
  assert.equal((await f.post(routes.apply, fields)).statusCode, 403)
  assert.equal((await f.post(routes.forgetContact, { ticket: unknown() })).statusCode, 403)
  assert.equal((await f.post(contactPath(randomUUID()), reveal, f.owner)).statusCode, 403)
  assert.equal((await f.claim(unknown())).statusCode, 403)
  assert.equal((await f.decide(randomUUID())).statusCode, 403)
  await assert.rejects(stat(f.file), { code: 'ENOENT' })
  assert.equal(f.status.mock.callCount(), 0)
})
