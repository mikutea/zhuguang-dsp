import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance, InjectOptions, LightMyRequestResponse as Response } from 'fastify'
import { ZipFile } from 'yazl'
import type {
  Action,
  Activity,
  AddonOffer,
  AddonSnapshot,
  Job,
  RecordPoint,
  Reply,
  Revision,
  Session,
  Snapshot,
  SteamSnapshot,
  StorageInfo
} from '../shared/contracts.js'
import { Alerts, conditions } from './alerts.js'
import type { AlertEvent } from '../shared/contracts.js'
import { buildServer } from './api.js'
import { demoConfig } from './config.js'
import { Control } from './control.js'
import { stageUpload } from './uploads.js'
import { expectedGame } from '../shared/contracts.js'

const minute = 60_000
const archivePath = (id: string) => '/api/backups/' + id + '/download'
const members = ['_lastexit_.dsv', '_lastexit_.server', '_lastexit_.moddsv']

async function checkedRoot(path: string) {
  const root = await realpath(path)
  assert.equal(dirname(root), await realpath(tmpdir()))
  assert.match(basename(root), /^dyson-control-test-[a-z0-9]{6}$/i)
  return root
}

// Exit only this disposable child, after the running job and a second, waiting
// operation have reached SQLite. No shutdown handlers can drain the queue.
if (process.argv[2] === '--interrupt-demo-queue') {
  const root = await checkedRoot(process.argv[3]!)
  const ctrl = await Control.open(demoConfig(root), undefined, false)
  const uploads = []
  for (let i = 0; i < 3; i++) {
    const payload = Buffer.from('unfinished-' + i)
    uploads.push(await stageUpload(ctrl.db, root, Readable.from([payload]), payload.length))
  }
  ctrl.host.save = async () => process.exit(73)
  ctrl.queue.submit(process.argv[4]!, { type: 'save' })
  ctrl.queue.submit(process.argv[5]!, { type: 'stop' })
  for (const upload of uploads) {
    ctrl.queue.submit(randomUUID(), { type: 'import', upload: upload.file }, 'admin', upload.digest)
  }
  await ctrl.queue.idle()
  throw new Error('Child did not reach the save operation')
}

function data<T>(response: Response, status = 200): T {
  assert.equal(response.statusCode, status, response.payload.slice(0, 500))
  const body = response.json<Reply<T>>()
  assert.ok('data' in body)
  return body.data
}

function refused(response: Response, status: number, code: string) {
  assert.equal(response.statusCode, status, response.payload.slice(0, 500))
  const body = response.json<Reply<unknown>>()
  assert.ok('error' in body)
  assert.equal(body.error.code, code)
}

async function connect(server: FastifyInstance, control: Control) {
  const host = '127.0.0.1:' + control.config.port
  const origin = 'http://' + host
  const browser = { host, origin, 'x-dyson': 'console' }
  const signIn = await server.inject({
    method: 'POST',
    url: '/api/session',
    headers: browser,
    payload: { password: '' }
  })
  const session = data<Session>(signIn)
  assert.equal(session.mode, 'demo')
  assert.ok(session.authenticated && session.csrf)
  const ticket = signIn.cookies[0]!
  assert.equal(ticket.httpOnly, true)
  assert.match(String(ticket.sameSite), /^strict$/i)
  const headers = { ...browser, cookie: ticket.name + '=' + ticket.value, 'x-csrf': session.csrf }
  const request = (options: InjectOptions) =>
    server.inject({ ...options, headers: { ...headers, ...options.headers } })
  const get = async <T>(url: string) => data<T>(await request({ url }))
  const overview = () => get<Snapshot>('/api/overview')
  const storage = () => get<StorageInfo>('/api/storage')
  const activity = () => get<Activity>('/api/activity')
  const submit = (action: Action, id: string = randomUUID(), confirmed = true) =>
    request({
      method: 'POST',
      url: '/api/actions',
      payload: { action, id, confirmed, expected: expectedGame(action, control.snapshot().host) }
    })
  const upload = (payload: Buffer, id: string = randomUUID()) =>
    request({
      method: 'POST',
      url: '/api/import',
      payload,
      headers: {
        'x-request-id': id,
        'content-type': 'application/zip',
        'content-length': String(payload.length)
      }
    })
  async function settle(response: Response, state: Job['state'] = 'succeeded') {
    const initial = data<Job>(response, 202)
    await control.queue.idle()
    const result = await get<Job>('/api/jobs/' + initial.id)
    assert.equal(result.state, state, result.message)
    assert.ok(result.finishedAt)
    return result
  }
  const run = async (action: Action, state?: Job['state']) => settle(await submit(action), state)
  return {
    server,
    control,
    headers,
    browser,
    request,
    get,
    overview,
    storage,
    activity,
    submit,
    upload,
    settle,
    run
  }
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dyson-control-test-'))
  const config = demoConfig(root)
  let server: FastifyInstance | undefined
  async function close() {
    if (!server) return
    await server.close()
    server = undefined
  }
  t.after(async () => {
    await close()
    await rm(await checkedRoot(root), { recursive: true, force: true, maxRetries: 4 })
  })
  async function open() {
    await close()
    const control = await Control.open(config, undefined, false)
    try {
      server = await buildServer(control)
      return await connect(server, control)
    } catch (error) {
      if (server) await close()
      else await control.close()
      throw error
    }
  }
  const file = (name: string) => join(config.host.saveDirectory, name)
  const fingerprints = () =>
    Promise.all(
      members.map(async name =>
        createHash('sha256')
          .update(await readFile(file(name)))
          .digest('hex')
      )
    )
  return { root, config, open, close, file, fingerprints }
}

async function pack(files: string[], path: (name: string) => string) {
  const zip = new ZipFile()
  const bytes = buffer(zip.outputStream as Readable)
  for (const name of files) zip.addBuffer(await readFile(path(name)), name)
  zip.end()
  return bytes
}

test('player latency stays private, uncached, and empty in demo without refreshing the host', async t => {
  const f = await fixture(t)
  const { server, control, request, browser } = await f.open()
  const url = '/api/player-latency'
  const probe = t.mock.method(control.host, 'sample')
  refused(await server.inject({ url, headers: browser }), 401, 'LOGIN')
  refused(await server.inject({ url, headers: { ...browser, authorization: 'Bearer demo' } }), 401, 'LOGIN')
  refused(await request({ url, headers: { origin: 'https://other.invalid' } }), 403, 'ORIGIN')
  const response = await request({ url })
  assert.equal(response.headers['cache-control'], 'private, no-store')
  assert.deepEqual(data(response), { samples: [] })
  assert.equal(probe.mock.callCount(), 0)
})

test('session, same-origin protection, CSRF rotation, explicit confirmation and logout', async t => {
  const f = await fixture(t)
  const { server, request, headers, browser, submit, overview, activity } = await f.open()
  const guest = data<Session>(await server.inject({ url: '/api/session', headers: browser }))
  assert.equal(guest.authenticated, false)
  assert.equal(guest.csrf, null)
  refused(await server.inject({ url: '/api/overview', headers: browser }), 401, 'LOGIN')
  refused(await request({ url: '/api/overview', headers: { host: 'wrong.invalid' } }), 403, 'ORIGIN')
  const action = {
    method: 'POST',
    url: '/api/actions',
    payload: { id: randomUUID(), action: { type: 'save' } }
  } as const
  refused(await request({ ...action, headers: { origin: 'https://other.invalid' } }), 403, 'ORIGIN')
  refused(await request({ ...action, headers: { 'x-dyson': '' } }), 403, 'ORIGIN')
  refused(await request({ ...action, headers: { 'x-csrf': 'expired' } }), 403, 'CSRF')
  refused(
    await request({
      ...action,
      payload: { id: randomUUID(), action: { type: 'import', upload: 'user-path.zip' } }
    }),
    400,
    'INPUT'
  )
  const snapshot = await overview()
  const before = await activity()
  const actions: Action[] = [
    { type: 'stop' },
    { type: 'restart' },
    { type: 'kick', id: snapshot.host.players![0]!.id },
    { type: 'restore', id: 'backup' },
    { type: 'rollback', base: 1, revision: 1 }
  ]
  for (const cmd of actions) refused(await submit(cmd, randomUUID(), false), 409, 'CONFIRM')
  assert.deepEqual(await activity(), before)
  const renewal = await request({ method: 'POST', url: '/api/session', payload: { password: '' } })
  const current = data<Session>(renewal)
  assert.notEqual(current.csrf, headers['x-csrf'])
  refused(await request({ url: '/api/overview' }), 401, 'LOGIN')
  const ticket = renewal.cookies[0]!
  const cookie = ticket.name + '=' + ticket.value
  refused(await request({ ...action, headers: { cookie } }), 403, 'CSRF')
  const logout = await request({
    method: 'DELETE',
    url: '/api/session',
    headers: { cookie, 'x-csrf': current.csrf! }
  })
  assert.equal(data<Session>(logout).authenticated, false)
  refused(await request({ url: '/api/overview', headers: { cookie } }), 401, 'LOGIN')
})

test('one durable operation per id, conflicts rejected and queued saves never overlap', async t => {
  const f = await fixture(t)
  const panel = await f.open()
  const host = panel.control.host
  const save = host.save.bind(host)
  let release!: () => void
  const block = new Promise<void>(resolve => {
    release = resolve
  })
  let calls = 0
  let active = 0
  let maximum = 0
  host.save = async signal => {
    calls++
    maximum = Math.max(maximum, ++active)
    try {
      if (calls === 1) await block
      return await save(signal)
    } finally {
      active--
    }
  }
  const first = randomUUID()
  const second = randomUUID()
  try {
    const accepted = data<Job>(await panel.submit({ type: 'save' }, first), 202)
    assert.equal(accepted.id, first)
    assert.equal(data<Job>(await panel.submit({ type: 'save' }, first), 202).id, first)
    refused(await panel.submit({ type: 'backup' }, first), 409, 'CONFLICT')
    assert.equal(data<Job>(await panel.submit({ type: 'backup' }, second), 202).state, 'queued')
    const pending = (await panel.overview()).pending
    assert.deepEqual(
      pending.map(j => [j.id, j.state]),
      [
        [first, 'running'],
        [second, 'queued']
      ]
    )
    assert.equal(calls, 1)
  } finally {
    release()
  }
  await panel.control.queue.idle()
  assert.equal(maximum, 1)
  assert.equal(calls, 2)
  const done = await panel.get<Job>('/api/jobs/' + first)
  assert.equal(done.state, 'succeeded')
  assert.equal((await panel.get<Job>('/api/jobs/' + second)).state, 'succeeded')
  await assert.rejects(Control.open(f.config, undefined, false), /另一个面板/)
  const disk = await f.fingerprints()
  const restarted = await f.open()
  assert.deepEqual(data<Job>(await restarted.submit({ type: 'save' }, first), 202), done)
  refused(await restarted.submit({ type: 'stop' }, first), 409, 'CONFLICT')
  await restarted.control.queue.idle()
  assert.deepEqual(await f.fingerprints(), disk)
  assert.equal((await restarted.activity()).jobs.filter(job => job.id === first).length, 1)
})

test('interrupted running and queued operations stay terminal after process loss and lock automatic recovery', async t => {
  const f = await fixture(t)
  const active = randomUUID()
  const waiting = randomUUID()
  const child = spawnSync(
    process.execPath,
    ['--import', 'tsx', fileURLToPath(import.meta.url), '--interrupt-demo-queue', f.root, active, waiting],
    { encoding: 'utf8', windowsHide: true, timeout: 60_000 }
  )
  assert.ifError(child.error)
  assert.equal(child.status, 73, child.stderr)
  const staging = join(f.root, 'uploads')
  const staged = await readdir(staging)
  assert.equal(staged.length, 3)
  const original = join(staging, staged[0]!)
  const changed = join(staging, staged[1]!)
  const swapped = join(staging, staged[2]!)
  const unrelated = join(staging, randomUUID() + '.zip')
  const previous = await readFile(swapped)
  await rename(swapped, join(f.root, 'preserved.zip'))
  await writeFile(swapped, previous, { flag: 'wx' })
  await writeFile(changed, 'changed-data')
  await writeFile(unrelated, 'unrelated', { flag: 'wx' })
  const { control, overview, submit, activity } = await f.open()
  await assert.rejects(readFile(original), { code: 'ENOENT' })
  assert.deepEqual(await readFile(swapped), previous)
  assert.equal(await readFile(changed, 'utf8'), 'changed-data')
  assert.equal(await readFile(unrelated, 'utf8'), 'unrelated')
  const state = await overview()
  assert.equal(state.host.state, 'running')
  assert.deepEqual(state.pending, [])
  assert.equal(state.recovery.locked, true)
  assert.ok(state.notices.some(n => n.code === 'blocked'))
  const records = (await activity()).jobs.filter(job => job.id === active || job.id === waiting)
  assert.equal(records.length, 2)
  assert.ok(records.every(job => job.state === 'interrupted' && !!job.finishedAt))
  assert.equal(
    (await activity()).jobs.filter(job => job.action === 'import' && job.state === 'interrupted').length,
    3
  )
  assert.equal(data<Job>(await submit({ type: 'stop' }, waiting), 202).state, 'interrupted')
  await control.queue.idle()
  assert.equal((await overview()).host.state, 'running')
})

test('a queued upload replaced by an equal-size file is neither imported nor removed', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const payload = await pack(members, f.file)
  let resume!: () => void
  const gate = new Promise<void>(resolve => {
    resume = resolve
  })
  const save = p.control.host.save.bind(p.control.host)
  p.control.host.save = async signal => {
    await gate
    return save(signal)
  }
  let received: Response
  let file: string
  try {
    data<Job>(await p.submit({ type: 'save' }), 202)
    received = await p.upload(payload)
    assert.equal(data<Job>(received, 202).state, 'queued')
    const dir = join(f.root, 'uploads')
    const files = await readdir(dir)
    assert.equal(files.length, 1)
    file = join(dir, files[0]!)
    await rename(file, join(f.root, 'original-upload.zip'))
    await writeFile(file, payload, { flag: 'wx' })
  } finally {
    resume()
  }
  await p.settle(received, 'failed')
  assert.deepEqual(await readFile(file), payload)
  assert.equal((await p.storage()).backups.filter(item => item.reason === 'imported').length, 0)
  await f.open()
  assert.deepEqual(await readFile(file), payload)
})

test('truncated and oversized uploads are rejected before admission to the queue', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const payload = Buffer.from('truncated')
  const invalid = (length: number) =>
    p.request({
      url: '/api/import',
      method: 'POST',
      payload,
      headers: {
        'content-type': 'application/zip',
        'content-length': String(length),
        'x-request-id': randomUUID()
      }
    })
  refused(await invalid(17 * 1024 ** 3 + 1), 400, 'SIZE')
  refused(await invalid(payload.length + 1), 422, 'SIZE')
  assert.equal((await p.activity()).jobs.filter(job => job.action === 'import').length, 0)
  assert.deepEqual(await readdir(join(f.root, 'uploads')), [])
})

test('a corrupt upload receipt cannot authorize deletion or disable the rest of the console', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const bytes = await pack(members, f.file)
  const upload = await stageUpload(p.control.db, f.root, Readable.from([bytes]), bytes.length)
  const key = 'upload-receipts-v1'
  const [row] = p.control.db.get<Record<string, unknown>[]>(key)!
  assert.ok(row)
  p.control.db.put(key, [{ ...row, digest: '0'.repeat(64) }])
  const reopened = await f.open()
  assert.deepEqual(await readFile(upload.file), bytes)
  reopened.control.db.put(key, [{ ...row, id: '../untrusted' }])
  const recovered = await f.open()
  assert.equal((await recovered.overview()).host.state, 'running')
  refused(await recovered.upload(bytes), 409, 'UPLOAD')
  assert.deepEqual(await readFile(upload.file), bytes)
  assert.deepEqual(await readdir(join(f.root, 'uploads')), [basename(upload.file)])
})

test('a substituted upload directory junction cannot redirect writes', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const elsewhere = join(f.root, 'other')
  const link = join(f.root, 'uploads')
  await mkdir(elsewhere)
  try {
    await symlink(elsewhere, link, 'junction')
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      return t.skip('Windows sandbox cannot create junctions')
    }
    throw error
  }
  try {
    const rejected = await p.upload(await pack(members, f.file))
    assert.ok(rejected.statusCode >= 400 && rejected.statusCode < 500)
    assert.ok(!rejected.payload.includes(f.root))
    assert.deepEqual(await readdir(elsewhere), [])
    assert.equal((await p.activity()).jobs.filter(job => job.action === 'import').length, 0)
  } finally {
    await unlink(link)
  }
})

test('save errors, mismatched receipts and lost companions must prevent any stop request', async t => {
  const f = await fixture(t)
  const { control, run, storage, overview } = await f.open()
  const host = control.host
  const save = host.save.bind(host)
  let stops = 0
  host.stop = async () => {
    stops++
  }
  host.save = async () => {
    throw new Error('模拟保存失败 ' + f.root)
  }
  const failed = await run({ type: 'stop' }, 'failed')
  assert.ok(!failed.message.includes(f.root))
  assert.equal(stops, 0)
  host.save = async signal => ({ ...(await save(signal)), saveName: 'different' })
  await run({ type: 'restart' }, 'failed')
  assert.equal(stops, 0)
  assert.equal((await storage()).backups.filter(b => b.reason === 'protection').length, 0)
  host.save = async signal => {
    const receipt = await save(signal)
    await unlink(f.file('_lastexit_.moddsv'))
    return receipt
  }
  await run({ type: 'stop' }, 'failed')
  assert.equal(stops, 0, 'the game confirmed three files, but the protection backup lost the mod sidecar')
  assert.equal((await overview()).host.state, 'running')
  await run({ type: 'backup', name: '_LASTEXIT_' }, 'failed')
  assert.equal((await storage()).backups.length, 1)
  assert.ok((await overview()).notices.some(n => n.code === 'backup'))
})

test('approval is scoped to the observed instance and current connections, including the backup interval', async t => {
  const f = await fixture(t)
  const panel = await f.open()
  const { control, request, overview } = panel
  const { host } = await overview()
  const action = { type: 'restart' } as const
  const expected = expectedGame(action, host)!
  const url = '/api/actions'
  const submit = (basis?: typeof expected) =>
    request({ method: 'POST', url, payload: { id: randomUUID(), action, confirmed: true, expected: basis } })
  refused(await submit(), 409, 'GAME_STATE')
  const initial = await f.fingerprints()
  const mismatch = await panel.settle(await submit({ ...expected, pid: host.pid! + 1 }), 'failed')
  assert.match(mismatch.message, /进程/)
  const beforeCancel = (await overview()).recovery
  const staleStop = await panel.settle(
    await request({
      method: 'POST',
      url,
      payload: {
        id: randomUUID(),
        action: { type: 'stop' },
        confirmed: true,
        expected: { ...expected, pid: host.pid! + 1 }
      }
    }),
    'failed'
  )
  assert.match(staleStop.message, /进程/)
  assert.deepEqual((await overview()).recovery, beforeCancel)
  assert.deepEqual(await f.fingerprints(), initial)
  const stopped = await panel.settle(
    await submit({ state: 'stopped', pid: null, playerCount: 0, connections: [] }),
    'failed'
  )
  assert.match(stopped.message, /运行状态/)
  const sample = control.host.sample.bind(control.host)
  const save = control.host.save.bind(control.host)
  let changed = false,
    stops = 0
  control.host.save = async signal => {
    const receipt = await save(signal)
    changed = true
    return receipt
  }
  control.host.sample = async signal => {
    const reading = await sample(signal)
    if (changed && reading.players?.length) reading.players[0]!.id = 'new-session:player-999999'
    return reading
  }
  control.host.stop = async () => {
    stops++
  }
  const conflict = await panel.settle(await submit(expected), 'failed')
  assert.match(conflict.message, /新的玩家连接/)
  assert.equal(stops, 0)
  assert.equal((await overview()).host.state, 'running')
  assert.equal((await control.vault.listBackups()).filter(c => c.reason === 'protection').length, 1)
  assert.ok(!JSON.stringify(control.db.activity.jobs).includes('new-session:player-999999'))
})

test('intentional stop is protected before exit and persists across restart, only an unexpected stop auto-recovers', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const panel = await f.open()
  const { settings } = await panel.overview()
  await panel.run({ type: 'settings', base: settings.id, value: { ...settings.value, restart: true } })
  const host = panel.control.host
  const stop = host.stop.bind(host)
  let protectedAtExit = false
  host.stop = async signal => {
    const before = await panel.control.vault.listBackups()
    const protection = before.find(b => b.reason === 'protection')
    assert.ok(protection)
    assert.equal(protection.status, 'verified')
    assert.deepEqual(
      protection.members.map(m => m.sha256),
      await f.fingerprints()
    )
    protectedAtExit = true
    await stop(signal)
  }
  await panel.run({ type: 'stop' })
  assert.ok(protectedAtExit)
  const stopped = await panel.overview()
  assert.equal(stopped.host.state, 'stopped')
  assert.equal(stopped.recovery.wanted, false)
  const restarted = await f.open()
  t.mock.timers.tick(2 * minute)
  await restarted.control.refresh()
  restarted.control.tick()
  await restarted.control.queue.idle()
  assert.equal((await restarted.overview()).host.state, 'stopped')
  assert.ok(!(await restarted.activity()).jobs.some(job => job.origin === 'recovery'))
  await restarted.run({ type: 'start' })
  assert.ok((await restarted.overview()).recovery.wanted)
  await restarted.control.host.stop()
  await restarted.control.refresh()
  restarted.control.tick()
  assert.equal(restarted.control.queue.busy, false, 'do not restart immediately on a single stopped sample')
  t.mock.timers.tick(31_000)
  await restarted.control.refresh()
  restarted.control.tick()
  restarted.control.tick()
  await restarted.control.queue.idle()
  const recovered = await restarted.overview()
  assert.equal(recovered.host.state, 'running')
  assert.equal(recovered.recovery.attempts, 1)
  assert.deepEqual(
    (await restarted.activity()).jobs.filter(job => job.origin === 'recovery').map(job => job.state),
    ['succeeded']
  )
})

test('an exported set can be uploaded idempotently and restored through the API, with rollback copies', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const before = await f.fingerprints()
  const original = (await p.storage()).backups.find(b => b.reason === 'scheduled')!
  const response = await p.request({ url: archivePath(original.id) })
  assert.equal(response.statusCode, 200)
  assert.match(String(response.headers['content-type']), /^application\/zip/)
  assert.match(String(response.headers['content-disposition']), /attachment.*\.zip/)
  assert.equal(Number(response.headers['content-length']), response.rawPayload.length)
  assert.equal(response.rawPayload.readUInt32LE(), 0x04034b50)
  const id = randomUUID()
  const imported = await p.settle(await p.upload(response.rawPayload, id))
  assert.equal(imported.action, 'import')
  assert.deepEqual(data<Job>(await p.upload(response.rawPayload, id), 202), imported)
  refused(await p.upload(Buffer.concat([response.rawPayload, Buffer.from('changed')]), id), 409, 'CONFLICT')
  const copies = (await p.storage()).backups.filter(b => b.reason === 'imported')
  assert.equal(copies.length, 1)
  assert.deepEqual(
    copies[0]!.members.map(m => m.sha256),
    before
  )
  assert.deepEqual(await f.fingerprints(), before)
  assert.deepEqual(await readdir(join(f.root, 'uploads')), [])
  await p.run({ type: 'verify', id: copies[0]!.id })
  await p.run({ type: 'save' })
  assert.notDeepEqual(await f.fingerprints(), before)
  await p.run({ type: 'restore', id: copies[0]!.id })
  const after = await p.storage()
  assert.equal((await p.overview()).host.state, 'running')
  assert.deepEqual(await f.fingerprints(), before)
  const protectedSets = after.backups.filter(b => b.reason === 'protection')
  assert.ok(protectedSets.length >= 1)
  assert.ok(protectedSets.every(b => b.members.length === 3 && b.status === 'verified'))
  assert.ok(protectedSets.some(b => b.members[0]!.sha256 !== before[0]))
  assert.ok(!JSON.stringify(await p.activity()).includes(f.root))
})

test('an incomplete upload never publishes, and a restore missing mod data fails before saving or stopping players', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const original = await f.fingerprints()
  const session = (await p.overview()).host.players![0]!.id
  await p.settle(await p.upload(await pack(members.slice(0, 1), f.file)), 'failed')
  assert.equal((await p.storage()).backups.length, 1)
  await p.settle(await p.upload(await pack(members.slice(0, 2), f.file)))
  const pair = (await p.storage()).backups.find(b => b.reason === 'imported')!
  const rejected = await p.run({ type: 'restore', id: pair.id }, 'failed')
  assert.match(rejected.message, /moddsv/i)
  assert.equal((await p.overview()).host.players![0]!.id, session)
  assert.deepEqual(await f.fingerprints(), original)
  assert.equal((await p.storage()).backups.filter(b => b.reason === 'protection').length, 0)
  assert.deepEqual(await readdir(join(f.root, 'uploads')), [])
})

test('an interrupted restore is recovered before validating the demo world or allowing a start', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const backup = (await p.storage()).backups[0]!
  await p.run({ type: 'stop' })
  const original = await f.fingerprints()
  const host = p.control.host
  const sample = host.sample.bind(host)
  const work = join(f.root, 'vault')
  host.sample = async () => {
    const result = await sample()
    if ((await readdir(work)).includes('vault-restore.json')) result.state = 'unknown'
    return result
  }
  await p.run({ type: 'restore', id: backup.id }, 'failed')
  assert.equal((await p.overview()).recovery.locked, true)
  assert.ok((await readdir(work)).includes('vault-restore.json'))
  await f.close()
  // Model a process that exited after the old player data was moved out
  // but before the new one was moved in. The fixture cannot load this set.
  const directory = f.config.host.saveDirectory
  const stage = (await readdir(directory)).find(name => /^\.vault-restore-[a-f0-9-]+$/.test(name))
  assert.ok(stage)
  await rename(f.file('_lastexit_.server'), join(directory, stage, 'new.server'))
  const restarted = await f.open()
  assert.deepEqual(await f.fingerprints(), original)
  assert.ok(!(await readdir(work)).includes('vault-restore.json'))
  const stopped = await restarted.overview()
  assert.equal(stopped.host.state, 'stopped')
  assert.equal(stopped.recovery.locked, true)
  await restarted.run({ type: 'start' })
  assert.equal((await restarted.overview()).recovery.locked, false)
  assert.equal((await restarted.overview()).host.state, 'running')
})

test('repeated failed starts respect the recovery budget and backoff window', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const p = await f.open()
  const { settings } = await p.overview()
  await p.run({ type: 'settings', base: settings.id, value: { ...settings.value, restart: true } })
  const { control } = p
  await control.host.stop()
  await control.refresh()
  let attempts = 0
  control.host.start = async () => {
    attempts++
    throw new Error('模拟启动失败')
  }
  async function advance(by: number, expected: number) {
    t.mock.timers.tick(by)
    await control.refresh()
    control.tick()
    await control.queue.idle()
    assert.equal(attempts, expected)
  }
  await advance(61_000, 1)
  await advance(59_000, 1)
  await advance(1_000, 2)
  await advance(119_000, 2)
  await advance(1_000, 3)
  await advance(4 * minute, 3)
  const blocked = await p.overview()
  assert.equal(blocked.recovery.attempts, 3)
  assert.ok(blocked.notices.some(n => n.code === 'stopped'))
  assert.equal(
    (await p.activity()).jobs.filter(job => job.origin === 'recovery' && job.state === 'failed').length,
    3
  )
})

test('settings history prevents stale writes, reschedules backups and restores a prior revision', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const p = await f.open()
  const initial = (await p.overview()).settings
  assert.equal(initial.value.seed, '12345678')
  const value = { ...initial.value, name: '隔离测试', backupMinutes: 5, keep: 1 }
  await p.run({ type: 'settings', base: initial.id, value })
  const changed = await p.overview()
  assert.deepEqual(changed.settings.value, value)
  assert.equal(Date.parse(changed.nextBackup!), Date.now() + 5 * minute)
  await p.run({ type: 'settings', base: initial.id, value: initial.value }, 'failed')
  assert.deepEqual((await p.overview()).settings, changed.settings)
  t.mock.timers.tick(5 * minute)
  p.control.tick()
  assert.equal(p.control.queue.busy, false, 'stale process data cannot trigger a scheduled save')
  await p.control.refresh()
  p.control.tick()
  p.control.tick()
  await p.control.queue.idle()
  const timed = (await p.activity()).jobs.filter(j => j.origin === 'timer')
  assert.equal(timed.length, 2, 'the seeded backup and precisely one new automatic backup')
  assert.ok(timed.every(j => j.state === 'succeeded'))
  const remaining = (await p.storage()).backups.filter(b => b.reason === 'scheduled')
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0]!.createdAt, (await p.overview()).lastBackup)
  await p.run({ type: 'rollback', base: changed.settings.id, revision: initial.id })
  const restarted = await f.open()
  const history = await restarted.get<Revision[]>('/api/settings/history')
  assert.deepEqual(
    history.map(row => row.value.name),
    [initial.value.name, value.name, initial.value.name]
  )
  assert.ok(history[0]!.id > history[1]!.id)
  assert.deepEqual((await restarted.overview()).settings, history[0])
  await restarted.run({
    type: 'settings',
    base: history[0]!.id,
    value: { ...initial.value, backupMinutes: 0 }
  })
  assert.equal((await restarted.overview()).nextBackup, null)
})

test('roster events are deduplicated, stale player actions fail and old samples become unknown', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const p = await f.open()
  const snapshot = await p.overview()
  const before = await p.activity()
  const online = snapshot.host.players!
  assert.ok(online.length >= 1)
  assert.ok(!('events' in snapshot.host))
  await p.request({ method: 'POST', url: '/api/refresh' })
  await p.request({ method: 'POST', url: '/api/refresh' })
  assert.deepEqual((await p.activity()).players, before.players)
  const id = online[0]!.id
  await p.run({ type: 'kick', id })
  await p.run({ type: 'kick', id }, 'failed')
  const after = await p.activity()
  assert.equal(after.players.length, before.players.length + 1)
  assert.ok(after.players.some(event => event.type === 'leave' && event.playerId === id))
  assert.equal((await p.overview()).host.playerCount, online.length - 1)
  t.mock.timers.tick(46_000)
  const stale = await p.overview()
  assert.equal(stale.host.state, 'unknown')
  assert.equal(stale.host.playerCount, null)
  assert.equal(stale.host.metrics.ups, null)
  assert.equal(stale.host.players, null)
  const fresh = data<Snapshot>(await p.request({ method: 'POST', url: '/api/refresh' }))
  assert.equal(fresh.host.state, 'running')
  const series = await p.get<RecordPoint[]>('/api/series?span=1h')
  assert.ok(series.length > 1)
  assert.ok(series.every((item, index) => index === 0 || item.time > series[index - 1]!.time))
  assert.equal(series.at(-1)!.playerCount, online.length - 1)
  refused(await p.request({ url: '/api/series?span=5y' }), 400, 'INPUT')
})

test('addon update discovery is private and read-only, conflicts fail before any restart or backup', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const id = 'Demo-OrbitNotes'
  const url = '/api/addons/updates'
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json([
      {
        full_name: id,
        versions: [{ name: 'OrbitNotes', version_number: '1.1.0', is_active: true, dependencies: [] }]
      }
    ])
  )
  refused(await p.server.inject({ url, headers: p.browser }), 401, 'LOGIN')
  assert.equal(upstream.mock.callCount(), 0)
  await p.run({ type: 'addon', change: { type: 'install', id, version: '1.0.0' } })
  const snapshot = () => p.get<AddonSnapshot>('/api/addons')
  const candidate = (await snapshot()).offers.find(o => o.id === id && o.version === '1.1.0')!
  const action: Action = {
    type: 'addon',
    change: { type: 'install', id, version: candidate.version, sha256: candidate.sha256! }
  }
  const before = await p.activity()
  const backups = (await p.storage()).backups.length
  const stop = t.mock.method(p.control.host, 'stop')
  assert.equal(upstream.mock.callCount(), 0)
  const results = await p.get<AddonOffer[]>(url)
  assert.deepEqual(
    results.map(item => [item.id, item.installable]),
    [[id, false]]
  )
  refused(await p.submit(action, randomUUID(), false), 409, 'CONFIRM')
  assert.deepEqual(await p.activity(), before)
  const plugin = join(f.config.gameDir, 'BepInEx', 'plugins', id)
  const file = join(plugin, 'OrbitNotes.dll')
  const original = await readFile(file)
  await writeFile(file, 'modified demo DLL')
  const blocked = await p.run(action, 'failed')
  assert.match(blocked.message, /DLL/)
  assert.equal(stop.mock.callCount(), 0)
  assert.equal((await p.storage()).backups.length, backups)
  assert.equal(await readFile(file, 'utf8'), 'modified demo DLL')
  await writeFile(file, original)
  const settings = join(plugin, 'local.cfg')
  await writeFile(settings, 'Language=zh-CN')
  await p.run(action)
  assert.equal(stop.mock.callCount(), 1)
  assert.equal((await p.overview()).host.state, 'running')
  assert.equal(await readFile(settings, 'utf8'), 'Language=zh-CN')
  assert.equal((await snapshot()).mods.find(m => m.id === id)?.version, '1.1.0')
  assert.equal((await p.storage()).backups.length, backups + 1)
})

test('Steam demo checks a build, rejects a locked change without disruption, then updates and rolls back with protection', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const steam = () => p.get<SteamSnapshot>('/api/steam')
  const initial = await steam()
  await p.run({ type: 'check-steam' })
  const available = await steam()
  assert.ok(available.latest && available.latest !== initial.installed)
  const update: Action = { type: 'steam', change: { type: 'install', build: available.latest } }
  refused(await p.submit(update, randomUUID(), false), 409, 'CONFIRM')
  await p.run({ type: 'steam', change: { type: 'pin', locked: true } })
  await p.run(update, 'failed')
  assert.equal((await steam()).installed, initial.installed)
  assert.equal((await p.storage()).backups.filter(b => b.reason === 'protection').length, 0)
  await p.run({ type: 'steam', change: { type: 'pin', locked: false } })
  await p.run(update)
  const installed = await steam()
  assert.equal(installed.installed, available.latest)
  assert.equal((await p.overview()).host.state, 'running')
  const change = installed.changes.find(item => item.restorable)
  assert.ok(change)
  await p.run({ type: 'steam', change: { type: 'rollback', id: change.id } })
  assert.equal((await steam()).installed, initial.installed)
  assert.equal((await p.overview()).host.state, 'running')
  assert.ok((await p.storage()).backups.filter(b => b.reason === 'protection').length >= 2)
})

test('audit: restoration during a recovery window stays stopped, even across panel restart', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const p = await f.open()
  const { settings } = await p.overview()
  await p.run({ type: 'settings', base: settings.id, value: { ...settings.value, restart: true } })
  const backup = (await p.storage()).backups[0]!
  await p.control.host.stop()
  await p.control.refresh()
  assert.ok((await p.overview()).recovery.wanted)
  const job = await p.run({ type: 'restore', id: backup.id })
  assert.match(job.message, /保持停止/)
  const rollback = (await p.storage()).backups.find(b => b.reason === 'protection')!
  assert.equal(rollback.status, 'verified')
  assert.ok(job.steps.some(step => step.text.includes(rollback.id)))
  for (const panel of [p, null]) {
    const active = panel ?? (await f.open())
    t.mock.timers.tick(2 * minute)
    await active.control.refresh()
    active.control.tick()
    await active.control.queue.idle()
    const result = await active.overview()
    assert.equal(result.host.state, 'stopped')
    assert.equal(result.recovery.wanted, false)
    assert.equal(result.recovery.locked, false)
    assert.ok(!(await active.activity()).jobs.some(j => j.origin === 'recovery'))
  }
  const snapshot = await f.open()
  await snapshot.run({ type: 'start' })
  assert.ok((await snapshot.overview()).recovery.wanted)
})

for (const duringSave of [false, true]) {
  test(
    'audit: an unknown roster becomes occupied ' + (duringSave ? 'during protection' : 'before save'),
    async t => {
      const p = await (await fixture(t)).open()
      const { control } = p
      const sample = control.host.sample.bind(control.host)
      const save = control.host.save.bind(control.host)
      let known = false,
        stops = 0
      control.host.sample = async signal => {
        const s = await sample(signal)
        return known ? s : { ...s, playerCount: null, players: null }
      }
      await control.refresh()
      control.host.save = async signal => {
        const receipt = await save(signal)
        known = true
        return receipt
      }
      control.host.stop = async () => {
        stops++
      }
      const action = { type: 'stop' } as const
      const expected = expectedGame(action, (await p.overview()).host)!
      assert.equal(expected.playerCount, null)
      assert.ok((await sample()).playerCount! > 0)
      known = !duringSave
      const job = await p.settle(
        await p.request({
          method: 'POST',
          url: '/api/actions',
          payload: { action, confirmed: true, id: randomUUID(), expected }
        }),
        'failed'
      )
      assert.equal(stops, 0)
      assert.match(job.message, /玩家|在线人数/)
      assert.equal(
        (await p.storage()).backups.filter(b => b.reason === 'protection').length,
        duringSave ? 1 : 0
      )
      assert.equal((await p.overview()).host.state, 'running')
      assert.ok(!(await p.overview()).recovery.locked)
    }
  )
}

test('audit: a low UPS warning needs a full minute of observations, with a confirmed player', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const p = await (await fixture(t)).open()
  const host = p.control.host
  const sample = host.sample.bind(host)
  let players: number | null = null,
    rate = 1,
    pid = 579
  host.sample = async signal => {
    const s = await sample(signal)
    return {
      ...s,
      pid,
      playerCount: players,
      players: players === null ? null : s.players!.slice(0, players),
      metrics: { ...s.metrics, ups: rate }
    }
  }
  async function observe(delta: number, expected: boolean, reason: string) {
    t.mock.timers.tick(delta)
    await p.control.refresh()
    assert.equal(
      (await p.overview()).notices.some(n => n.code === 'ups'),
      expected,
      reason
    )
  }
  for (let i = 0; i < 5; i++) await observe(15_000, false, 'unknown roster')
  players = 0
  for (let i = 0; i < 5; i++) await observe(15_000, false, 'empty game')
  players = 1
  await observe(15_000, false, 'first low sample')
  await observe(2 * minute, false, 'missing samples')
  for (let i = 0; i < 3; i++) await observe(15_000, false, 'under one minute')
  pid++
  await observe(15_000, false, 'different process')
  for (let i = 0; i < 3; i++) await observe(15_000, false, 'new session under one minute')
  t.mock.timers.tick(15_000)
  assert.equal(
    (await p.overview()).notices.some(n => n.code === 'ups'),
    false,
    'no new reading yet'
  )
  await observe(0, true, 'one full minute on the new process')
  rate = 100
  await observe(15_000, false, 'healthy again')
})

test('audit: a gap in UPS samples cannot be counted as continuous low UPS', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const p = await (await fixture(t)).open()
  const sample = p.control.host.sample.bind(p.control.host)
  p.control.host.sample = async signal => {
    const s = await sample(signal)
    return { ...s, metrics: { ...s.metrics, ups: 1 } }
  }
  await p.control.refresh()
  t.mock.timers.tick(2 * minute)
  await p.control.refresh()
  assert.ok(!(await p.overview()).notices.some(n => n.code === 'ups'))
})

test('audit: scheduled backup success is distinct from an unsuccessful retention pass', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const p = await f.open()
  const { settings } = await p.overview()
  await p.run({
    type: 'settings',
    base: settings.id,
    value: { ...settings.value, backupMinutes: 5, keep: 2 }
  })
  const vault = p.control.vault
  const prune = vault.prune.bind(vault)
  vault.prune = async () => {
    throw new Error('simulated failure in private directory X:/temp/no-publish')
  }
  async function due() {
    t.mock.timers.tick(5 * minute)
    await p.control.refresh()
    p.control.tick()
    await p.control.queue.idle()
  }
  await due()
  const first = await p.overview()
  const backup = (await p.storage()).backups.find(b => b.createdAt === first.lastBackup)!
  assert.equal(backup.status, 'verified')
  const failed = (await p.activity()).jobs.find(j => j.origin === 'timer' && j.state === 'failed')!
  assert.ok(failed)
  assert.ok(!first.notices.some(n => n.code === 'backup'))
  assert.ok(first.notices.some(n => n.code === 'cleanup'))
  assert.ok(failed.steps.some(s => s.text.includes(backup.id)))
  assert.match(failed.message, /清理/)
  assert.doesNotMatch(JSON.stringify([failed, first.notices]), /no-publish/)
  await p.run({ type: 'backup' })
  assert.ok((await p.overview()).notices.some(n => n.code === 'cleanup'))
  vault.prune = prune
  await due()
  assert.ok(!(await p.overview()).notices.some(n => n.code === 'cleanup'))
})

test('audit: stopping and starting the panel loses the verification cache, not the backup', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const original = (await p.storage()).backups[0]!
  assert.equal(original.status, 'verified')
  const next = await f.open()
  const after = (await next.storage()).backups.find(b => b.id === original.id)!
  assert.equal(after.status, 'unchecked')
  assert.deepEqual(after.members, original.members)
  await next.run({ type: 'verify', id: original.id })
  assert.equal((await next.storage()).backups.find(b => b.id === original.id)?.status, 'verified')
})

test('a streamed rehearsal preserves the active host, save set, source copies and schedule; evidence survives restart', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const c = p.control
  const before = await f.fingerprints()
  const source = await c.vault.listBackups()
  const id = source[0]!.id
  const policy = c.db.policy
  const world = (await p.overview()).host
  assert.equal(world.state, 'running')
  const entries = await readdir(f.config.backupDir)
  const mutations: string[] = []
  for (const command of ['start', 'stop', 'save'] as const) {
    c.host[command] = async () => {
      mutations.push(command)
      throw new Error('world write attempted')
    }
  }
  const job = await p.run({ type: 'rehearse', id })
  assert.match(job.message, /文件级恢复演练通过/)
  const proof = (await p.storage()).backups[0]!.rehearsal!
  assert.ok(proof.passed && proof.matches && proof.elapsedMs >= 1)
  assert.equal(proof.files, 3)
  assert.equal(proof.bytes, source[0]!.bytes)
  const modified = structuredClone(source[0]!)
  modified.members[0]!.sha256 = 'f'.repeat(64)
  assert.equal(c.drills.annotate([modified])[0]!.rehearsal?.matches, false)
  await p.run({ type: 'rehearse', id: 'missing-archive' }, 'failed')
  assert.deepEqual(mutations, [])
  assert.deepEqual(await f.fingerprints(), before)
  assert.deepEqual(await c.vault.listBackups(), source)
  assert.deepEqual(await readdir(f.config.backupDir), entries)
  assert.deepEqual(c.db.policy, policy)
  const current = (await p.overview()).host
  assert.equal(current.pid, world.pid)
  assert.equal(current.playerCount, world.playerCount)
  assert.equal(current.state, 'running')
  assert.equal(c.db.pending().length, 0)
  const reopened = await f.open()
  assert.deepEqual((await reopened.storage()).backups[0]!.rehearsal, proof)
  assert.deepEqual(await f.fingerprints(), before)
})

test('only the local incident state is exposed, without an external notification endpoint', async t => {
  const p = await (await fixture(t)).open()
  const res = await p.request({ url: '/api/notifications', method: 'POST', payload: { type: 'test' } })
  refused(res, 404, 'NOT_FOUND')
  assert.deepEqual((await p.overview()).alerts, { active: [], history: [] })
  assert.deepEqual(p.control.db.pending(), [])
})

test('local incidents survive reopening, are deduplicated until resolved, and do not contain host data', async t => {
  const f = await fixture(t)
  const { control: c } = await f.open()
  const sample = await c.refresh(),
    cfg = c.db.settings.value
  c.db.policy = { ...c.db.policy, backupError: 'private-save-name' }
  await c.refresh()
  await c.refresh()
  const first = c.alerts.status()
  assert.equal(first.history.length, 1)
  assert.equal(first.history[0]!.resolved, false)
  assert.deepEqual(first.active, ['backup'])
  assert.doesNotMatch(JSON.stringify(first), /private-save-name/)
  const saved = c.db.get<{ history: AlertEvent[] }>('notify-state')!
  c.db.put('notify-state', {
    ...saved,
    extra: 'omitted',
    history: saved.history.map(e => ({ ...e, hidden: 'omitted' }))
  })
  const other = await f.open()
  const reopened = other.control
  assert.deepEqual((await other.overview()).alerts, first)
  const db = reopened.db
  db.policy = { ...db.policy, backupError: null }
  await reopened.refresh()
  await reopened.refresh()
  assert.deepEqual(
    reopened.alerts.status().history.map(e => [e.kind, e.resolved]),
    [
      ['backup', true],
      ['backup', false]
    ]
  )
  assert.deepEqual(reopened.alerts.active, [])
  for (let i = 0; i < 52; i++)
    reopened.alerts.observe(
      sample,
      { ...db.policy, cleanupError: i % 2 === 0 ? 'internal' : null },
      cfg,
      true,
      false
    )
  const entries = reopened.alerts.status().history
  assert.equal(entries.length, 40)
  assert.equal(new Set(entries.map(e => e.id)).size, 40)
  assert.ok(entries.every(e => e.kind === 'cleanup'))
  assert.doesNotMatch(JSON.stringify(entries), /internal|omitted/)
})

test('a failed timeline write is retried once without a second incident or a queued game command', async t => {
  const { control: c } = await (await fixture(t)).open()
  const sample = await c.refresh(),
    p = { ...c.db.policy, locked: true },
    cfg = c.db.settings.value
  const put = c.db.put.bind(c.db)
  let calls = 0,
    changes = 0
  const alerts = new Alerts(c.db, () => {
    changes++
  })
  c.db.put = (key, value) => {
    if (key === 'notify-state' && calls++ === 0) throw Error('simulated disk error')
    put(key, value)
  }
  alerts.observe(sample, p, cfg, true, false)
  assert.ok(alerts.unhealthy)
  assert.equal(alerts.status().history.length, 1)
  alerts.observe(sample, p, cfg, true, false)
  alerts.observe(sample, p, cfg, true, false)
  assert.equal(alerts.unhealthy, false)
  assert.equal(changes, 2)
  assert.equal(calls, 2)
  assert.equal(c.db.pending().length, 0)
  assert.deepEqual(new Alerts(c.db, () => {}).status(), alerts.status())
})

test('intentional maintenance, signal gaps, UPS thresholds, space and overdue backups have distinct alert states', async t => {
  const { control: c } = await (await fixture(t)).open()
  const sample = await c.refresh()
  const now = Date.parse(sample.sampledAt)
  const cfg = { ...c.db.settings.value, restart: true, backupMinutes: 60 }
  const policy = { ...c.db.policy, wanted: true, nextBackup: now - 5 * minute, lowSince: now - minute }
  const low = { ...sample, metrics: { ...sample.metrics, ups: 1, diskFreeBytes: 0 } }
  const missing = { ...sample, metrics: { ...sample.metrics, ups: null, diskFreeBytes: null } }
  const stopped = { ...sample, state: 'stopped' as const, bridgeReady: false }
  assert.deepEqual(conditions([], low, policy, cfg, true, false, false, now).sort(), [
    'disk',
    'overdue',
    'ups'
  ])
  assert.deepEqual(
    conditions(
      ['disk', 'ups'],
      missing,
      { ...policy, nextBackup: null, lowSince: null },
      cfg,
      true,
      false,
      false,
      now
    ).sort(),
    ['disk', 'ups']
  )
  assert.deepEqual(conditions([], stopped, policy, cfg, true, true, false, now), [])
  assert.deepEqual(conditions([], stopped, { ...policy, wanted: false }, cfg, true, false, false, now), [])
  assert.deepEqual(
    conditions([], stopped, { ...policy, attempts: [now, now, now] }, cfg, true, false, false, now),
    ['stopped', 'exhausted']
  )
  assert.deepEqual(conditions([], stopped, { ...policy, locked: true }, cfg, false, false, false, now), [
    'queue',
    'blocked'
  ])
  t.mock.timers.enable({ apis: ['Date'], now })
  const bad = () =>
    c.alerts.observe(
      { ...sample, state: 'unknown', bridgeReady: false, sampledAt: new Date().toISOString() },
      c.db.policy,
      cfg,
      true,
      false
    )
  bad()
  t.mock.timers.tick(44999)
  bad()
  assert.deepEqual(c.alerts.active, [])
  t.mock.timers.tick(1)
  bad()
  bad()
  assert.deepEqual(c.alerts.active, ['signal'])
  c.alerts.observe({ ...sample, sampledAt: new Date().toISOString() }, c.db.policy, cfg, true, false)
  assert.deepEqual(
    c.alerts.status().history.map(e => e.resolved),
    [true, false]
  )
  t.mock.timers.reset()
})

test('a replaced file expires a passing rehearsal, and missing sidecars have persistent, path-free diagnostics', async t => {
  const f = await fixture(t)
  const p = await f.open()
  const proof = async () => (await p.storage()).backups[0]!.rehearsal!
  const before = await f.fingerprints()
  const backup = (await p.storage()).backups[0]!
  const { id } = backup
  await p.run({ type: 'rehearse', id })
  assert.ok((await proof()).matches)
  const path = join(
    f.config.backupDir,
    id,
    backup.members.find(m => m.fileName.endsWith('.server'))!.fileName
  )
  const bytes = await readFile(path)
  const changed = Buffer.from(bytes)
  changed[0] ^= 1
  await rename(path, join(f.root, 'old-sidecar'))
  await writeFile(path, changed)
  assert.equal((await proof()).matches, false)
  await p.run({ type: 'rehearse', id }, 'failed')
  const fault = await proof()
  assert.equal(fault.passed, false)
  assert.match(fault.issue!, /\.server.*SHA-256/)
  assert.ok(!fault.issue?.includes(f.root))
  await unlink(path)
  const broken = (await p.storage()).backups[0]!
  assert.equal(broken.status, 'invalid')
  assert.match(broken.issue!, /缺少.*\.server/)
  await p.run({ type: 'rehearse', id }, 'failed')
  const restarted = await f.open()
  const last = (await restarted.storage()).backups[0]!.rehearsal!
  assert.equal(last.passed, false)
  assert.match(last.issue!, /缺少.*\.server/)
  assert.deepEqual(await f.fingerprints(), before)
})

// Use the actual timer, queue, journal, current save set and receipts. Only the
// in-game observation is synthetic, so a missed save or prune is observable.
async function emptyServer(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const p = await f.open()
  const c = p.control
  const sample = c.host.sample.bind(c.host)
  const save = c.host.save.bind(c.host)
  const prune = c.vault.prune.bind(c.vault)
  const calls = { saves: 0, prunes: 0, live: 0 }
  const mode = { players: 0 as number | null, advancing: false }
  c.host.sample = async signal => {
    const s = await sample(signal)
    if (s.state === 'running') {
      s.players = mode.players === null ? null : s.players!.slice(0, mode.players)
      s.playerCount = mode.players
      s.events = []
      if (!mode.advancing) s.metrics.ups = s.metrics.tps = null
    }
    return s
  }
  c.host.save = async signal => {
    calls.saves++
    return save(signal)
  }
  c.vault.prune = async (keep, signal) => {
    calls.prunes++
    return prune(keep, signal)
  }
  const settings = c.db.settings
  await p.run({ type: 'settings', base: settings.id, value: { ...settings.value, backupMinutes: 5 } })
  async function advance(steps = 20) {
    for (let i = 0; i < steps; i++) {
      t.mock.timers.tick(15_000)
      await c.refresh()
    }
  }
  async function due() {
    c.tick()
    c.tick()
    await c.queue.idle()
    const job = c.db.activity.jobs[0]!
    assert.equal(job.createdAt, new Date().toISOString())
    assert.equal(job.origin, 'timer')
    return job
  }
  await advance()
  const start = await due()
  assert.equal(start.state, 'succeeded', start.message)
  assert.deepEqual(calls, { saves: 1, prunes: 1, live: 0 })
  const pid = c.snapshot().host.pid!
  c.host.pauseEvidence = async (_, after) => {
    calls.live++
    const at = after === null ? Date.now() : after + 1
    return { fingerprint: '1'.repeat(64), pid, rosterAt: at, metricsAt: at }
  }
  return { f, p, c, calls, mode, advance, due, sample }
}

test('a verified empty world advances the check only; manual and stop protection still save', async t => {
  const { p, f, c, calls, advance, due } = await emptyServer(t)
  const original = await p.storage()
  const prior = c.snapshot().lastBackup
  const hashes = await f.fingerprints()
  const recent = c.snapshot().feed
  assert(recent.some(item => item.job?.origin === 'timer' && item.kind === 'backup'))
  for (let n = 1; n <= 2; n++) {
    await advance()
    const job = await due()
    assert.equal(job.state, 'succeeded')
    assert.equal(job.backupSkipped, true, job.message)
    assert.equal(job.label, '定时检查')
    assert.match(job.message, /未请求游戏保存/)
    assert.deepEqual(calls, { saves: 1, prunes: 1, live: 2 * n })
    const state = await p.overview()
    assert.equal(state.lastBackup, prior)
    assert.equal(state.lastBackupSkippedAt, new Date().toISOString())
    assert.equal(Date.parse(state.nextBackup!), Date.now() + 5 * minute)
    assert.equal(state.alerts.active.length, 0)
    assert(!JSON.stringify(state).includes('1'.repeat(64)))
    assert.equal((await p.activity()).jobs.filter(j => j.backupSkipped).length, n)
    assert.deepEqual(state.feed, recent)
    assert.equal(state.lastCompletedId, job.id)
    assert.equal((await p.get<Job>('/api/jobs/' + job.id)).backupSkipped, true)
    assert.deepEqual(await p.storage(), original)
    assert.deepEqual(await f.fingerprints(), hashes)
  }
  t.mock.timers.tick(1000)
  await p.run({ type: 'backup' })
  assert.equal(calls.saves, 2)
  assert.equal((await p.overview()).lastBackupSkippedAt, null)
  assert.equal((await p.storage()).backups.length, original.backups.length + 1)
  t.mock.timers.tick(1000)
  await p.run({ type: 'stop' })
  assert.equal(calls.saves, 3)
  assert.equal((await p.storage()).backups.filter(b => b.reason === 'protection').length, 1)
  assert.equal(calls.prunes, 1)
})

for (const reason of [
  'active',
  'joined and left',
  'unknown roster',
  'simulation advanced',
  'telemetry gap',
  'receipts unavailable',
  'stale second frame',
  'session changed',
  'new arrival during hashing',
  'backup lost',
  'previous backup failure',
  'cleanup pending',
  'manual baseline'
] as const) {
  test('scheduled backup is still required: ' + reason, async t => {
    const { p, c, calls, mode, advance, due, f, sample } = await emptyServer(t)
    const old = c.snapshot().lastBackup
    const evidence = c.host.pauseEvidence!
    if (reason === 'active') mode.players = 1
    if (reason === 'joined and left' || reason === 'unknown roster' || reason === 'simulation advanced') {
      if (reason === 'simulation advanced') mode.advancing = true
      else mode.players = reason === 'unknown roster' ? null : 1
      await advance(1)
      mode.players = 0
      mode.advancing = false
      await advance(19)
    } else if (reason === 'telemetry gap') {
      t.mock.timers.tick(285_000)
      await advance(1)
    } else if (reason === 'manual baseline') {
      await advance(5)
      await p.run({ type: 'backup' })
      await advance(15)
    } else await advance()
    if (reason === 'receipts unavailable')
      c.host.pauseEvidence = async () => {
        throw Error('unknown')
      }
    if (reason === 'backup lost') {
      const recent = (await p.storage()).backups.find(x => x.createdAt === old)!
      await unlink(join(f.config.backupDir, recent.id, members[1]!))
    }
    if (reason === 'previous backup failure') c.db.policy = { ...c.db.policy, backupError: 'previous' }
    if (reason === 'cleanup pending') c.db.policy = { ...c.db.policy, cleanupError: 'previous' }
    if (
      reason === 'stale second frame' ||
      reason === 'session changed' ||
      reason === 'new arrival during hashing'
    ) {
      c.host.pauseEvidence = async (since, after, signal) => {
        const frame = await evidence(since, after, signal)
        if (after === null || !frame) return frame
        if (reason === 'session changed') return { ...frame, fingerprint: '3'.repeat(64) }
        if (reason === 'stale second frame') return { ...frame, metricsAt: after }
        c.db.record(await sample())
        return frame
      }
    }
    const before = calls.saves
    const job = await due()
    assert.equal(job.backupSkipped, undefined)
    assert.equal(job.state, 'succeeded', job.message)
    assert.equal(calls.saves, before + 1)
    assert.equal(calls.prunes, 2)
    assert.notEqual(c.snapshot().lastBackup, old)
    assert.equal(c.snapshot().lastBackupSkippedAt, null)
    assert.equal(c.db.policy.backupError, null)
  })
}

test('overview keeps real backups, failures, interruptions and players ahead of repeated idle checks', async t => {
  const f = await fixture(t)
  const { control: c, overview, activity } = await f.open()
  let tick = Date.now()
  function record(fields: Partial<Job>) {
    const at = new Date(++tick).toISOString()
    const job: Job = {
      id: randomUUID(),
      action: 'backup',
      origin: 'timer',
      state: 'succeeded',
      label: '自动备份',
      createdAt: at,
      finishedAt: at,
      steps: [],
      message: '',
      ...fields
    }
    c.db.saveJob(job, randomUUID())
    return job.id
  }
  const backup = record({})
  const manual = record({ origin: 'admin', label: '手动备份' })
  const failed = record({ state: 'failed' })
  const interrupted = record({ state: 'interrupted' })
  c.db.record({
    ...(await c.host.sample()),
    events: [
      {
        type: 'leave',
        sessionId: 'recent-player',
        sequence: 1,
        playerId: 'fixture',
        name: 'fixture',
        occurredAt: new Date(++tick).toISOString()
      }
    ]
  })
  for (let i = 0; i < 14; i++) record({ backupSkipped: true, label: '定时检查' })
  const { feed } = await overview()
  assert.equal(feed[0].kind, 'leave')
  assert.deepEqual(
    feed.slice(1, 5).map(item => item.id),
    [interrupted, failed, manual, backup]
  )
  assert(!feed.some(item => item.job?.backupSkipped))
  assert.equal((await activity()).jobs.filter(job => job.backupSkipped).length, 14)
})

test('continuous idle checks do not force a daily duplicate or consume the retention budget', async t => {
  const { p, c, calls, due } = await emptyServer(t)
  const initial = (await p.storage()).backups
  const before = c.snapshot().lastBackup
  const host = await c.host.sample()
  const { id, value } = c.db.settings
  await p.run({ type: 'settings', base: id, value: { ...value, backupMinutes: 60, keep: 1 } })
  const visible = c.snapshot().feed
  assert(visible.some(item => item.job?.action === 'backup'))
  for (let hour = 1; hour <= 25; hour++) {
    c.db.transact(() => {
      for (let i = 0; i < 120; i++) {
        t.mock.timers.tick(30_000)
        c.db.record({ ...host, sampledAt: new Date().toISOString() })
      }
    })
    await c.refresh()
    const job = await due()
    assert.equal(job.backupSkipped, true, 'check ' + hour + ': ' + job.message)
    assert.equal(c.snapshot().lastBackup, before)
    assert.equal(Date.parse(c.snapshot().nextBackup!), Date.now() + 60 * minute)
  }
  assert.deepEqual(calls, { saves: 1, prunes: 1, live: 50 })
  // The scheduler remains independent of the browser session lifetime.
  refused(await p.request({ url: '/api/activity' }), 401, 'LOGIN')
  const reopened = await connect(p.server, c)
  assert.deepEqual((await reopened.storage()).backups, initial)
  assert.equal((await reopened.activity()).jobs.filter(j => j.backupSkipped).length, 25)
  assert.deepEqual((await reopened.overview()).feed, visible)
})

test('a signed leave event between empty samples forces a new scheduled checkpoint', async t => {
  const { c, calls, advance, due } = await emptyServer(t)
  const sample = c.host.sample.bind(c.host)
  c.host.sample = async signal => ({
    ...(await sample(signal)),
    events: [
      {
        type: 'leave',
        sessionId: 'local-session',
        sequence: 1,
        playerId: 'p',
        name: 'fixture',
        occurredAt: new Date(Date.now() - 500).toISOString()
      }
    ]
  })
  await advance()
  const job = await due()
  assert.equal(job.state, 'succeeded')
  assert(!job.backupSkipped)
  assert.equal(calls.saves, 2)
})

test('a changed game session after a previous skip requires a new real backup', async t => {
  const { c, calls, advance, due } = await emptyServer(t)
  await advance()
  assert.equal((await due()).backupSkipped, true)
  const proof = c.host.pauseEvidence!
  c.host.pauseEvidence = async (...args) => ({ ...(await proof(...args))!, fingerprint: 'f'.repeat(64) })
  await advance()
  const actual = await due()
  assert.equal(actual.state, 'succeeded')
  assert(!actual.backupSkipped)
  assert.equal(calls.saves, 2)
  assert.equal(c.snapshot().lastBackupSkippedAt, null)
})
