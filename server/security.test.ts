import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { hashPassword } from './auth.js'
import { assertLocalVolume, demoConfig } from './config.js'
import { Control } from './control.js'
import { buildServer } from './api.js'
import { Queue } from './queue.js'
import { Journal } from './journal.js'
import { adoptSettings } from './adopt.js'

async function isolated() {
  const dir = await realpath(tmpdir())
  const root = await mkdtemp(join(dir, 'dyson-qa-'))
  return {
    config: demoConfig(root),
    async clean() {
      const actual = await realpath(root)
      assert.equal(dirname(actual), dir)
      assert.match(basename(actual), /^dyson-qa-[a-z0-9]{6}$/i)
      await rm(actual, { recursive: true, maxRetries: 4 })
    }
  }
}

test('a named administrator session behind TLS requires the configured origin, rotates and expires', async t => {
  const { config, clean } = await isolated()
  const control = await Control.open(config, undefined, false)
  // Switch the session layer only. The already-created host and all data are fixtures.
  const pass = randomUUID(),
    origin = 'https://panel.example.org',
    host = 'panel.example.org'
  config.passwordHash = await hashPassword(pass)
  config.publicOrigin = origin
  config.mode = 'windows'
  const app = await buildServer(control)
  t.after(async () => {
    await app.close()
    await clean()
  })
  const headers = { origin, host, 'x-dyson': 'console' }
  const login = (password: string, cookie = '') =>
    app.inject({
      method: 'POST',
      url: '/api/session',
      headers: { ...headers, cookie },
      payload: { username: 'admin', password }
    })
  const view = (cookie: string, url = '/api/overview') => app.inject({ url, headers: { ...headers, cookie } })
  assert.equal((await app.inject({ url: '/healthz', headers: { host } })).statusCode, 200)
  assert.equal(
    (await app.inject({ url: '/api/session', headers: { host: 'localhost:13026' } })).statusCode,
    403
  )
  assert.equal((await view('', '/api/overview?x=1')).statusCode, 401)
  assert.equal((await app.inject({ method: 'HEAD', url: '/api/storage', headers })).statusCode, 401)
  assert.equal((await login('')).statusCode, 401)
  const result = await login(pass)
  assert.equal(result.statusCode, 200)
  const key = result.cookies[0]!
  assert.ok(key.httpOnly && key.secure && key.name.startsWith('__Host-') && key.path === '/')
  const cookie = key.name + '=' + key.value
  assert.equal((await view(cookie)).statusCode, 200)
  const current = await login(pass, cookie)
  assert.equal((await view(cookie)).statusCode, 401)
  const refreshed = key.name + '=' + current.cookies[0]!.value
  assert.equal((await view(refreshed)).statusCode, 200)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(12 * 3600_000 + 1)
  assert.equal((await view(refreshed)).statusCode, 401)
  for (let i = 0; i < 6; i++) assert.equal((await login('invalid test entry')).statusCode, 401)
  assert.equal((await login(pass)).statusCode, 429)
  t.mock.timers.tick(300_001)
  assert.equal((await login(pass)).statusCode, 200)
})

test('only a fixed volume can hold Windows SQLite, both UNC notations rejected before resolution', async () => {
  assert.throws(() => assertLocalVolume('//invalid.example/disk/dir'), /本地固定/)
  assert.throws(() => assertLocalVolume('\\\\invalid.example\\disk\\dir'), /本地固定/)
  assert.doesNotThrow(() => assertLocalVolume(tmpdir()))
})

test('adoption reads only host details and keeps the original credentials and schedule outside the new config', async () => {
  const { config, clean } = await isolated()
  const path = (part: string) => join(config.dataDir, part)
  const file = path('old.json'),
    out = path('new.json'),
    folder = path('fresh')
  try {
    await mkdir(folder)
    const before = JSON.stringify({
      mode: 'windows',
      port: 13026,
      adminPasswordHash: 'never-reuse',
      game: {
        root: path('server'),
        saveDirectory: path('Save'),
        backupDirectory: path('Backups'),
        logFile: path('Logs/game.log'),
        bridgeDirectory: path('Control'),
        bridgeSecretFile: path('Private/key'),
        startTaskName: 'Example-Start',
        address: 'g.example.org:8469',
        serverName: '测试星团',
        privateData: 'never-reuse'
      }
    })
    await writeFile(file, before)
    const next = adoptSettings(file, out, folder, 'new-hash')
    assert.equal(next.port, 13027)
    assert.equal(next.defaults.name, '测试星团')
    assert.equal(next.defaults.backupMinutes, 0)
    assert.equal(next.defaults.restart, false)
    assert.equal(next.passwordHash, 'new-hash')
    assert.equal(next.game.saveDirectory, path('Save'))
    assert.equal(next.packagesDir, path('packages'))
    assert.equal(next.lockFile, path('config/mod-lock.json'))
    assert.ok(!JSON.stringify(next).includes('never-reuse'))
    assert.equal(await readFile(file, 'utf8'), before)
    assert.throws(() => adoptSettings(file, path('Save/new.json'), folder, 'x'), /分开/)
    await writeFile(join(folder, 'existing'), 'fixture')
    assert.throws(() => adoptSettings(file, out, folder, 'x'), /空数据库/)
  } finally {
    await clean()
  }
})

test('timeout stops admissions and blocks the next operation until the actual writer has settled', async () => {
  const { config, clean } = await isolated()
  const journal = new Journal(config)
  const blocked = Promise.withResolvers<void>()
  const aborted = Promise.withResolvers<void>()
  let calls = 0
  const queue = new Queue(
    journal,
    async (_cmd, _origin, _step, signal) => {
      calls++
      signal.addEventListener('abort', () => aborted.resolve(), { once: true })
      await blocked.promise
      return 'late completion'
    },
    () => {},
    60
  )
  try {
    const first = queue.submit(randomUUID(), { type: 'backup' })
    const next = queue.submit(randomUUID(), { type: 'restart' })
    await aborted.promise
    assert.equal(queue.healthy, false)
    assert.equal(queue.busy, true)
    assert.equal(journal.job(first.id)?.state, 'running')
    assert.equal(journal.policy.locked, true)
    assert.throws(() => queue.submit(randomUUID(), { type: 'save' }), /暂停/)
    blocked.resolve()
    await queue.idle()
    assert.equal(calls, 1)
    assert.equal(journal.job(first.id)?.state, 'failed')
    assert.match(journal.job(first.id)!.message, /超时/)
    assert.equal(journal.job(next.id)?.state, 'interrupted')
  } finally {
    blocked.resolve()
    await queue.close()
    journal.close()
    await clean()
  }
})
