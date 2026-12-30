import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto'
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { buildServer } from './api.js'
import { hashPassword } from './auth.js'
import { demoConfig, Problem } from './config.js'
import { Control } from './control.js'
import { Distribution } from './distribution.js'
import type { CreatedInvite, LauncherChannel } from '../shared/launcher.js'
import { publicLauncherPath } from '../shared/portal.js'

const host = 'launcher.example.org'
const origin = 'https://' + host
const root = '/api/launcher'
const createUrl = root + '/invites'
const downloadUrl = root + '/download'
const channelUrl = root + '/channel'
const selectBeta = { channel: 'beta', expected: 'stable', confirmed: true }
const manifest = '/api/player/manifest'
const packages = '/api/player/packages/'
const update = '/api/player/launcher'
const zip = Buffer.from('fixture Windows launcher zip')
const content = Buffer.from('fixture package')
const hash = createHash('sha256').update(content).digest('hex')
const body = Buffer.from('{\n  "schema": 1,\n  "fixture": true\n}\n')
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const release = {
  origin,
  requiresEntry: false,
  publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  version: '1.2.3',
  size: zip.length,
  sha256: createHash('sha256').update(zip).digest('hex'),
  count: 14
}
const updateZip = update + '/' + release.sha256
const owner = { host, origin, 'x-dyson': 'console' }
const bearer = (token: string) => ({ host, authorization: 'Bearer ' + token })
const invalid = () => randomBytes(32).toString('base64url')

async function fixture(t: TestContext, demo = false) {
  const base = await realpath(tmpdir())
  const path = await mkdtemp(join(base, 'dyson-invites-'))
  const dir = join(path, 'launcher-access')
  const file = join(dir, 'invites.sqlite')
  const pass = randomUUID()
  const passwordHash = demo ? undefined : await hashPassword(pass)
  const status = t.mock.method(Distribution.prototype, 'status', async () => release)
  const launcher = t.mock.method(Distribution.prototype, 'launcher', async () => zip)
  const read = t.mock.method(Distribution.prototype, 'manifest', async () => body)
  const pack = t.mock.method(Distribution.prototype, 'package', async (name: string) => {
    if (name !== hash) throw new Problem(404, 'PACKAGE', '未找到此文件。')
    return content
  })
  let running: Awaited<ReturnType<typeof buildServer>> | undefined
  t.after(async () => {
    await running?.close()
    const actual = await realpath(path)
    assert.equal(dirname(actual), base)
    assert.match(basename(actual), /^dyson-invites-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 4 })
  })
  async function open() {
    await running?.close()
    const config = demoConfig(path)
    // Only the session layer uses Windows mode. The host, game and all data remain fixtures.
    const control = await Control.open(config, undefined, false)
    if (!demo) {
      config.mode = 'windows'
      config.publicOrigin = origin
      config.passwordHash = passwordHash
    }
    const app = (running = await buildServer(control))
    const local = '127.0.0.1:' + config.port
    const headers = demo ? { host: local, origin: 'http://' + local, 'x-dyson': 'console' } : owner
    const login = await app.inject({
      method: 'POST',
      url: '/api/session',
      headers,
      payload: { username: 'admin', password: pass }
    })
    assert.equal(login.statusCode, 200)
    const sid = login.cookies[0]!
    const admin = {
      ...headers,
      cookie: sid.name + '=' + sid.value,
      'x-csrf': login.json().data.csrf as string
    }
    const view = (url = root) => app.inject({ url, headers: admin })
    const post = (label: string) =>
      app.inject({ method: 'POST', url: createUrl, headers: admin, payload: { label } })
    const issue = async (label: string) => {
      const result = await post(label)
      assert.equal(result.statusCode, 201)
      assert.match(String(result.headers['cache-control']), /no-store/)
      const { code, invite } = result.json().data as CreatedInvite
      const parts = code.split('.')
      assert.equal(parts.length, 4)
      assert.equal(parts[0], 'ZG1')
      assert.equal(Buffer.from(parts[1], 'base64url').toString(), origin)
      assert.equal(parts[2], release.publicKey)
      assert.match(parts[3], /^[\w-]{43}$/)
      return { invite, code, secret: parts[3] }
    }
    const revoke = (id: string, confirmed = true) =>
      app.inject({
        method: 'DELETE',
        url: createUrl + '/' + id,
        headers: admin,
        payload: { confirmed }
      })
    const get = (secret: string, url = manifest) =>
      app.inject({
        url,
        headers: { ...bearer(secret), host: headers.host }
      })
    return { app, admin, view, post, issue, revoke, get, config, control }
  }
  return { ...(await open()), dir, file, open, status, launcher, read, pack }
}

test('demo leaves existing client downloads available without creating invitations or reading releases', async t => {
  const f = await fixture(t, true)
  const view = (await f.view()).json().data
  assert.equal(view.release, null)
  assert.ok(!('channels' in view))
  const change = await f.app.inject({ method: 'POST', url: channelUrl, headers: f.admin, payload: selectBeta })
  assert.equal(change.statusCode, 403)
  assert.match(view.issue, /演示环境/)
  assert.deepEqual(view.invites, [])
  assert.equal((await f.view(downloadUrl)).statusCode, 403)
  assert.equal((await f.post('demo')).statusCode, 403)
  assert.equal((await f.revoke(randomUUID())).statusCode, 403)
  assert.equal((await f.get(invalid())).statusCode, 403)
  assert.equal((await f.get(invalid(), packages + hash)).statusCode, 403)
  assert.equal((await f.get(invalid(), update)).statusCode, 403)
  assert.equal((await f.get(invalid(), updateZip)).statusCode, 403)
  assert.equal((await f.view('/api/clients/profile')).statusCode, 200)
  assert.equal((await f.view('/api/addons')).statusCode, 200)
  for (const fn of [f.status, f.launcher, f.read, f.pack]) assert.equal(fn.mock.callCount(), 0)
  await assert.rejects(stat(f.dir), { code: 'ENOENT' })
})

async function publishLauncher(dataDir: string) {
  const dir = join(dataDir, 'launcher-release')
  await mkdir(dir, { mode: 0o700 })
  const { version, size, sha256 } = release
  await writeFile(join(dir, 'signing.key'), keys.privateKey.export({ type: 'pkcs8', format: 'der' }))
  await writeFile(join(dir, 'launcher.zip'), zip)
  await writeFile(join(dir, 'release.json'), JSON.stringify({ version, size, sha256, catalog: hash }))
  return dir
}

test('only the console can confirm an available site channel against its previous default', async t => {
  const f = await fixture(t)
  const { app, admin } = f
  const { secret } = await f.issue('通道测试')
  const dir = await publishLauncher(f.config.dataDir)
  const state = { defaultChannel: 'stable', stable: release.version, beta: null }
  const channels = t.mock.method(Distribution.prototype, 'channels')
  const write = t.mock.method(Distribution.prototype, 'setDefaultChannel')
  const changes: unknown[][] = []
  f.control.updates.on('changed', (...args) => changes.push(args))
  f.control.updates.once('changed', () => {
    throw new Error('fixture stream unavailable')
  })
  const change = (payload: object, headers: Record<string, string> = admin, url = channelUrl) =>
    app.inject({ method: 'POST', url, headers, payload })
  const read = await f.view()
  assert.deepEqual(read.json().data.channels, state)
  assert.ok(!read.body.includes(secret))
  assert.match(String(read.headers['cache-control']), /no-store/)
  assert.equal((await change(selectBeta, owner)).statusCode, 401)
  assert.equal((await change(selectBeta, { ...owner, ...bearer(secret) })).statusCode, 401)
  for (const bad of [{ 'x-csrf': '' }, { 'x-dyson': '' }, { origin: 'https://other.example.org' }])
    assert.equal((await change(selectBeta, { ...admin, ...bad })).statusCode, 403)
  for (const url of [channelUrl + '?channel=stable', channelUrl + '/', root + '/%63hannel'])
    assert.ok((await change(selectBeta, admin, url)).statusCode >= 400)
  for (const payload of [
    { channel: 'beta', confirmed: true },
    { channel: 'beta', expected: 'stable' },
    { ...selectBeta, confirmed: false },
    { ...selectBeta, confirmed: 'true' },
    { ...selectBeta, channel: 'nightly' },
    { ...selectBeta, expected: 'beta' },
    { ...selectBeta, expected: 'nightly' },
    { ...selectBeta, secret }
  ]) {
    const result = await change(payload)
    assert.equal(result.statusCode, 400)
    assert.ok(!result.body.includes(secret))
  }
  assert.equal(write.mock.callCount(), 0)
  assert.equal((await change(selectBeta)).statusCode, 409)
  assert.deepEqual(changes, [])
  const beta = '1.2.4-beta.1'
  const payload = Buffer.from(JSON.stringify({
    kind: 'zhuguang-local-program-v1',
    origin,
    version: '1.2.4',
    displayVersion: beta,
    size: content.length,
    sha256: hash
  }))
  const signature = sign('sha256', payload, { key: keys.privateKey, dsaEncoding: 'ieee-p1363' })
  await writeFile(join(dir, 'program-' + hash + '.zip'), content)
  await writeFile(join(dir, 'beta-program.json'), JSON.stringify({
    payload: payload.toString('base64url'), signature: signature.toString('base64url')
  }))
  assert.deepEqual((await f.view()).json().data.channels, { ...state, beta })
  const result = await change(selectBeta)
  assert.equal(result.statusCode, 200)
  assert.deepEqual(result.json(), { data: { defaultChannel: 'beta' } })
  assert.deepEqual((await f.view()).json().data.channels, { ...state, defaultChannel: 'beta', beta })
  const publicInfo = async () => (await app.inject({ url: publicLauncherPath, headers: { host } })).json().data
  assert.deepEqual(await publicInfo(), { version: beta, size: content.length, sha256: hash })
  assert.equal((await change(selectBeta)).statusCode, 409)
  assert.deepEqual(changes, [[]])
  assert.equal((await change({ channel: 'stable', expected: 'beta', confirmed: true })).statusCode, 200)
  assert.deepEqual((await f.view()).json().data.channels, { ...state, beta })
  assert.deepEqual(await publicInfo(), { version: release.version, size: zip.length, sha256: release.sha256 })
  assert.deepEqual(changes, [[], []])
  channels.mock.mockImplementationOnce(async () => { throw new Error(secret) })
  const degraded = await f.view()
  assert.ok(!degraded.body.includes(secret))
  assert.ok(!('channels' in degraded.json().data))
  assert.equal(degraded.json().data.invites.length, 1)
  assert.match(degraded.json().data.issue, /更新通道/)
})

test('logout during a channel read or before committing a switch invalidates the console request', async t => {
  const f = await fixture(t)
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let count = 0
  let committed = false
  async function waitForLogout() {
    if (++count === 2) entered.resolve()
    await resume.promise
  }
  t.mock.method(Distribution.prototype, 'channels', async () => {
    await waitForLogout()
    return { defaultChannel: 'stable' as const, stable: release.version, beta: '1.2.4-beta.1' }
  })
  t.mock.method(Distribution.prototype, 'setDefaultChannel',
    async (_next: LauncherChannel, _expected: LauncherChannel, guard: () => void) => {
      await waitForLogout()
      guard()
      committed = true
    })
  const pending = Promise.all([
    f.view(),
    f.app.inject({ method: 'POST', url: channelUrl, headers: f.admin, payload: selectBeta })
  ])
  await entered.promise
  try {
    assert.equal((await f.app.inject({ method: 'DELETE', url: '/api/session', headers: f.admin })).statusCode, 200)
  } finally {
    resume.resolve()
  }
  assert.deepEqual((await pending).map(result => result.statusCode), [401, 401])
  assert.equal(committed, false)
})

test('logging out during release verification cancels in-flight admin downloads and issuance', async t => {
  const f = await fixture(t)
  const prepared = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  let count = 0
  async function waitForLogout() {
    if (++count === 3) entered.resolve()
    await prepared.promise
  }
  f.status.mock.mockImplementation(async () => {
    await waitForLogout()
    return release
  })
  f.launcher.mock.mockImplementation(async () => {
    await waitForLogout()
    return zip
  })
  const pending = Promise.all([f.view(), f.view(downloadUrl), f.post('临时邀请')])
  await entered.promise
  try {
    const logout = await f.app.inject({ method: 'DELETE', url: '/api/session', headers: f.admin })
    assert.equal(logout.statusCode, 200)
  } finally {
    prepared.resolve()
  }
  assert.deepEqual(
    (await pending).map(v => v.statusCode),
    [401, 401, 401]
  )
  await assert.rejects(stat(f.file), { code: 'ENOENT' })
})

test('only an authenticated console creates or revokes invites; player credentials cannot administer', async t => {
  const f = await fixture(t)
  const { app, admin } = f
  assert.equal((await app.inject({ url: root, headers: { host } })).statusCode, 401)
  const create = (headers: Record<string, string>, payload: Record<string, unknown> = { label: '测试' }) =>
    app.inject({ method: 'POST', url: createUrl, headers, payload })
  assert.equal((await create(owner)).statusCode, 401)
  for (const bad of [
    { origin: 'https://foreign.example.org' },
    { host: 'foreign.example.org' },
    { 'x-csrf': '' },
    { 'x-dyson': '' },
    { origin: '' }
  ])
    assert.equal((await create({ ...admin, ...bad })).statusCode, 403)
  for (const bad of ['', '  ', 'a'.repeat(37), 'a\nb', 'a\u202eb'])
    assert.equal((await f.post(bad)).statusCode, 400)
  assert.equal((await create(admin, { label: '测试', admin: true })).statusCode, 400)
  assert.equal(f.status.mock.callCount(), 0)
  const { secret, code, invite } = await f.issue('  北斗  ')
  assert.equal(invite.label, '北斗')
  assert.equal(invite.revokedAt, null)
  assert.equal((await f.post('北斗')).statusCode, 409)
  const info = await f.view()
  assert.deepEqual(info.json().data.invites, [invite])
  assert.equal(info.json().data.release.version, release.version)
  assert.equal(info.json().data.release.host, new URL(release.origin).hostname)
  const bytes = await readFile(f.file)
  assert.ok(bytes.includes(createHash('sha256').update(secret).digest('hex')))
  assert.ok(!bytes.includes(secret) && !bytes.includes(code))
  for (const url of [root, '/api/activity', '/api/logs', '/api/overview', '/api/addons']) {
    const text = (await f.view(url)).body
    assert.ok(!text.includes(secret) && !text.includes('ZG1.') && !text.includes('digest'))
  }
  const payload = await f.view(downloadUrl)
  assert.equal(payload.statusCode, 200)
  assert.deepEqual(payload.rawPayload, zip)
  assert.match(String(payload.headers['content-disposition']), /Zhuguang-Launcher-Windows-x64\.zip/)
  assert.match(String(payload.headers['cache-control']), /no-store/)
  for (const url of [
    root,
    downloadUrl,
    '/api/overview',
    '/api/storage',
    '/api/logs',
    '/api/clients/profile',
    '/api/clients/direct',
    '/api/security',
    '/api/activity',
    '/api/steam',
    '/api/events',
    '/api/addons'
  ])
    assert.equal((await f.get(secret, url)).statusCode, 401)
  assert.equal(f.launcher.mock.callCount(), 1)
  assert.equal((await create({ ...owner, ...bearer(secret) })).statusCode, 401)
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/actions',
        headers: { ...owner, ...bearer(secret) },
        payload: { id: randomUUID(), action: { type: 'stop' } }
      })
    ).statusCode,
    401
  )
  assert.equal(
    (
      await app.inject({
        method: 'DELETE',
        url: createUrl + '/' + invite.id,
        headers: { ...admin, 'x-csrf': 'bad' },
        payload: { confirmed: true }
      })
    ).statusCode,
    403
  )
  assert.equal((await f.revoke(invite.id, false)).statusCode, 400)
  assert.equal((await f.revoke(randomUUID())).statusCode, 404)
  assert.ok((await f.revoke('..%2fx')).statusCode >= 400)
  assert.equal((await f.get(secret)).statusCode, 200)
})

test('only canonical GETs with a player credential read signed bytes and listed package hashes', async t => {
  const f = await fixture(t)
  const { secret, code } = await f.issue('天枢')
  const launcherRead = t.mock.method(Distribution.prototype, 'launcherUpdate', async () => zip)
  for (const headers of [
    { host },
    f.admin,
    { ...bearer(secret), cookie: f.admin.cookie },
    { host, authorization: secret },
    bearer(code),
    bearer(invalid()),
    { host, authorization: 'Basic ' + secret },
    { host, authorization: 'Bearer ' + secret + ', Bearer ' + secret }
  ]) {
    for (const url of [manifest, update, updateZip]) {
      const result = await f.app.inject({ url, headers })
      assert.equal(result.statusCode, 401)
      assert.ok(!result.body.includes(secret))
    }
  }
  for (const bad of [{ host: 'other.example.org' }, { origin: 'https://other.example.org' }])
    for (const url of [manifest, update, updateZip])
      assert.equal((await f.app.inject({ url, headers: { ...bearer(secret), ...bad } })).statusCode, 403)
  for (const method of ['HEAD', 'POST', 'PUT', 'DELETE'] as const)
    for (const url of [manifest, packages + hash, update, updateZip])
      assert.ok(
        (await f.app.inject({ method, url, headers: { ...owner, ...bearer(secret) } })).statusCode >= 400
      )
  for (const url of [
    manifest + '?key=example',
    manifest + '/',
    '/api/player/%6danifest',
    update + '?version=1',
    update + '/',
    '/api/player/%6cauncher',
    updateZip + '?x=1',
    update + '/' + release.sha256.toUpperCase(),
    update + '/%2e%2e%2fsigning.key',
    update + '/launcher.zip',
    update + '/%30' + release.sha256.slice(1),
    ...[
      '..',
      '..%2fconfig.json',
      '%252e%252e',
      '..%5cfile',
      'file.zip',
      hash + '?x=1',
      hash + '.zip',
      hash + '/more',
      hash.toUpperCase(),
      hash.slice(1),
      '%30' + hash.slice(1)
    ].map(v => packages + v)
  ]) {
    assert.ok((await f.get(secret, url)).statusCode >= 400, url)
  }
  assert.equal(f.pack.mock.callCount(), 0)
  assert.equal(f.read.mock.callCount(), 0)
  assert.equal(launcherRead.mock.callCount(), 0)
  const signed = await f.get(secret)
  assert.equal(signed.statusCode, 200)
  assert.deepEqual(signed.rawPayload, body)
  assert.match(String(signed.headers['content-type']), /^application\/json/)
  assert.match(String(signed.headers['cache-control']), /no-store/)
  assert.equal(signed.headers['set-cookie'], undefined)
  const result = await f.get(secret, packages + hash)
  assert.equal(result.statusCode, 200)
  assert.equal(result.headers['content-type'], 'application/octet-stream')
  assert.deepEqual(result.rawPayload, content)
  assert.equal((await f.get(secret, packages + '0'.repeat(64))).statusCode, 404)
  assert.equal(f.pack.mock.callCount(), 2)
})

test('a release that expects an absent device broker blocks issuance but not launcher repair', async t => {
  const f = await fixture(t)
  f.status.mock.mockImplementation(async () => ({...release,requiresEntry:true}))
  const denied = await f.post('测试成员')
  assert.equal(denied.statusCode,503)
  assert.equal(denied.json().error.code,'ENTRY_MISMATCH')
  const info = (await f.view()).json().data
  assert.equal(info.release,null)
  assert.ok(!('channels' in info))
  const change = await f.app.inject({ method: 'POST', url: channelUrl, headers: f.admin, payload: selectBeta })
  assert.equal(change.statusCode, 503)
  assert.match(info.issue,/个人验证组件/)
  assert.deepEqual(info.invites,[])
  assert.equal((await f.view(downloadUrl)).statusCode,200)
})

test('launcher feed signs only the current Windows release and respects revocation during download', async t => {
  const f = await fixture(t)
  const { secret, invite } = await f.issue('逐光')
  // The launcher endpoint must work without any available catalog or mod packages.
  await publishLauncher(f.config.dataDir)
  const { version, size, sha256 } = release
  const before = Math.floor(Date.now() / 1000)
  const response = await f.get(secret, update)
  assert.equal(response.statusCode, 200)
  assert.match(String(response.headers['content-type']), /^application\/json/)
  const envelope = response.json()
  assert.deepEqual(Object.keys(envelope).sort(), ['payload', 'signature'])
  assert.match(envelope.payload, /^[\w-]+$/)
  assert.match(envelope.signature, /^[\w-]{86}$/)
  const bytes = Buffer.from(envelope.payload, 'base64url')
  assert.ok(
    verify(
      'sha256',
      bytes,
      { key: keys.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(envelope.signature, 'base64url')
    )
  )
  const data = JSON.parse(bytes.toString())
  const { issuedAt } = data
  assert.ok(Number.isInteger(issuedAt) && issuedAt >= before && issuedAt <= Math.floor(Date.now() / 1000))
  assert.deepEqual(data, {
    schema: 1,
    kind: 'zhuguang-launcher-win-x64',
    origin,
    version,
    sha256,
    size,
    issuedAt,
    expiresAt: issuedAt + 300
  })
  const result = await f.get(secret, updateZip)
  assert.equal(result.statusCode, 200)
  assert.deepEqual(result.rawPayload, zip)
  assert.equal(result.headers['content-type'], 'application/octet-stream')
  assert.equal(Number(result.headers['content-length']), size)
  for (const item of [response, result]) {
    assert.match(String(item.headers['cache-control']), /no-store/)
    assert.equal(item.headers['set-cookie'], undefined)
  }
  assert.equal((await f.get(secret, update + '/' + hash)).statusCode, 409)
  for (const fn of [f.launcher, f.read, f.pack]) assert.equal(fn.mock.callCount(), 0)
  const pending = Promise.withResolvers<Buffer>()
  const entered = Promise.withResolvers<void>()
  const transfer = t.mock.method(Distribution.prototype, 'launcherUpdate', async () => {
    entered.resolve()
    return pending.promise
  })
  const reading = f.get(secret, updateZip).then(value => value)
  await entered.promise
  try {
    assert.equal((await f.revoke(invite.id)).statusCode, 200)
  } finally {
    pending.resolve(zip)
  }
  assert.equal((await reading).statusCode, 401)
  for (const url of [update, updateZip]) assert.equal((await f.get(secret, url)).statusCode, 401)
  assert.equal(transfer.mock.callCount(), 1)
})

test('atomic issue, selective revocation and interrupted reads survive server restarts', async t => {
  const f = await fixture(t)
  const created = await Promise.all(Array.from({ length: 8 }, (_, i) => f.issue('邀请 ' + i)))
  assert.equal(new Set(created.map(v => v.secret)).size, created.length)
  const [a, b] = created
  const duplicate = await Promise.all([f.post('备用'), f.post('备用')])
  assert.deepEqual(duplicate.map(v => v.statusCode).sort(), [201, 409])
  const gate = Promise.withResolvers<Buffer>()
  const entered = Promise.withResolvers<void>()
  f.pack.mock.mockImplementationOnce(async () => {
    entered.resolve()
    return gate.promise
  })
  const reading = f.get(a.secret, packages + hash).then(result => result)
  await entered.promise
  try {
    const result = await f.revoke(a.invite.id)
    assert.equal(result.statusCode, 200)
    assert.ok(result.json().data.invite.revokedAt)
    assert.equal((await f.revoke(a.invite.id)).statusCode, 404)
  } finally {
    gate.resolve(content)
  }
  assert.equal((await reading).statusCode, 401)
  assert.equal((await f.get(a.secret)).statusCode, 401)
  assert.equal((await f.get(b.secret)).statusCode, 200)
  const second = await f.open()
  assert.equal((await second.view()).json().data.invites.length, 9)
  assert.equal((await second.get(a.secret, packages + hash)).statusCode, 401)
  assert.equal((await second.get(b.secret, packages + hash)).statusCode, 200)
  assert.equal((await second.post(a.invite.label)).statusCode, 201)
  f.status.mock.mockImplementation(async () => {
    throw new Problem(503, 'OFFLINE', '尚未配置启动器。')
  })
  const state = (await second.view()).json().data
  assert.equal(state.release, null)
  assert.match(state.issue, /尚未配置/)
  assert.equal((await second.post('未发行')).statusCode, 503)
  assert.equal((await second.revoke(b.invite.id)).statusCode, 200)
  assert.equal((await second.get(b.secret)).statusCode, 401)
  assert.equal((await second.view('/api/addons')).statusCode, 200)
})

test('rate limits and active transfers are independent for players sharing a proxy', async t => {
  const f = await fixture(t)
  const a = await f.issue('甲')
  const b = await f.issue('乙')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (let i = 0; i < 30; i++) assert.equal((await f.get(invalid())).statusCode, 401)
  const blocked = await f.get(invalid())
  assert.equal(blocked.statusCode, 429)
  assert.ok(Number(blocked.headers['retry-after']) > 0)
  const gate = Promise.withResolvers<Buffer>()
  const entered = Promise.withResolvers<void>()
  let count = 0
  f.pack.mock.mockImplementation(async () => {
    if (++count === 4) entered.resolve()
    return gate.promise
  })
  const inFlight = Promise.all(Array.from({ length: 4 }, () => f.get(a.secret, packages + hash)))
  await entered.promise
  try {
    assert.equal((await f.get(a.secret)).statusCode, 429)
    for (const url of [update, updateZip]) assert.equal((await f.get(a.secret, url)).statusCode, 429)
    assert.equal((await f.get(b.secret)).statusCode, 200)
  } finally {
    gate.resolve(content)
  }
  assert.ok((await inFlight).every(v => v.statusCode === 200))
  for (let i = 4; i < 360; i++) assert.equal((await f.get(a.secret)).statusCode, 200)
  assert.equal((await f.get(a.secret)).statusCode, 429)
  assert.equal((await f.get(a.secret, update)).statusCode, 429)
  assert.equal((await f.get(b.secret)).statusCode, 200)
  t.mock.timers.tick(60_001)
  assert.equal((await f.get(a.secret)).statusCode, 200)
  assert.equal((await f.get(invalid())).statusCode, 401)
})

test('a missing HTTPS origin, linked directory or linked store cannot receive credentials', async t => {
  const f = await fixture(t)
  f.config.publicOrigin = undefined
  assert.equal((await f.post('测试')).statusCode, 503)
  assert.equal((await f.view(downloadUrl)).statusCode, 503)
  assert.equal((await f.get(invalid())).statusCode, 503)
  assert.equal(f.status.mock.callCount(), 0)
  f.config.publicOrigin = origin
  const target = join(f.config.dataDir, 'fixture-target')
  await mkdir(target)
  await symlink(target, f.dir, 'junction')
  assert.equal((await f.post('测试')).statusCode, 503)
  assert.deepEqual(await readdir(target), [])
  await rm(f.dir)
  await mkdir(f.dir, { mode: 0o700 })
  const path = join(target, 'fixture')
  await writeFile(path, 'fixture')
  await link(path, f.file)
  assert.equal((await f.post('测试')).statusCode, 503)
  assert.equal(await readFile(path, 'utf8'), 'fixture')
})
