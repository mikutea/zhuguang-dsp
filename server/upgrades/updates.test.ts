import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { version } from '../../shared/contracts.js'
import { buildServer } from '../api.js'
import { demoConfig } from '../config.js'
import { Control } from '../control.js'
import { redirect } from './github.js'
import { actionSchema, SystemUpdates } from './service.js'
import {
  assetName,
  compareVersions,
  decode,
  maxZip,
  parseRelease,
  spki,
  verifyAsset,
  verifyStable
} from './stable.js'

const component = (name: 'host' | 'lan' | 'site') => ({
  name: assetName(name, version),
  size: 55,
  sha256: 'a'.repeat(64)
})
const payload = {
  schema: 1,
  kind: 'zhuguang-stable-win-x64',
  version,
  publishedAt: Math.floor(Date.now() / 1000),
  assets: { host: component('host'), lan: component('lan'), site: component('site') }
}
const json = (o: unknown) => Buffer.from(JSON.stringify(o))

test('release trust is pinned, compares numeric versions and rejects alternate assets, keys and encodings', async () => {
  const pin = JSON.parse(await readFile(new URL('../../shared/update-key.json', import.meta.url), 'utf8'))
  assert.equal(spki, pin.spki)
  assert.deepEqual(parseRelease(json(payload)), payload)
  assert(compareVersions('1.10.0', '1.9.11') > 0)
  for (const v of ['1.0.0-rc.1', '001.2.3', '4.65535.2', '1.2', '../', 'a'])
    assert.throws(() => compareVersions(v, version))
  for (const invalid of [
    { url: 'https://example.org' },
    { kind: 'x' },
    { publishedAt: payload.publishedAt + 3600 },
    { assets: { ...payload.assets, host: component('site') } },
    { assets: { ...payload.assets, site: { ...component('site'), size: maxZip + 1 } } }
  ])
    assert.throws(() => parseRelease(json({ ...payload, ...invalid })))
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const signature = sign('sha256', json(payload), { key: key.privateKey, dsaEncoding: 'ieee-p1363' })
  const signed = { payload: json(payload).toString('base64url'), signature: signature.toString('base64url') }
  for (const data of [json(signed), json(payload), json({ ...signed, extra: true }), Buffer.alloc(16385)])
    assert.throws(() => verifyStable(data))
  for (const field of ['', 'dA==', 'dA+', 'dB']) assert.throws(() => decode(field))
  assert.throws(() => verifyAsset(component('host'), Buffer.alloc(55)))
  assert.throws(() => actionSchema.parse({ action: 'install', version, path: 'custom.zip' }))
})

test('fixed GitHub release redirects cannot point at arbitrary hosts, tags or payloads', () => {
  const path = 'https://github.com/mikutea/zhuguang-dsp/releases/'
  const start = new URL(path + 'latest/download/zhuguang-stable.json')
  const exact = redirect(start, path + 'download/v1.6.3/zhuguang-stable.json')
  const asset = redirect(exact, 'https://release-assets.githubusercontent.com/asset?test=1')
  assert.throws(() => redirect(asset, start.href))
  for (const url of [
    'http://objects.githubusercontent.com/object',
    'https://objects.githubusercontent.com:1234/object',
    'https://release-assets.githubusercontent.com.example.org/',
    'https://example@objects.githubusercontent.com/',
    'https://example.org/',
    path + 'download/v1.6.3/other.zip',
    path + 'download/v1.6.3-rc/zhuguang-stable.json',
    exact.href + '?other=1'
  ])
    assert.throws(() => redirect(start, url))
})

test('only administrators see the updater, CSRF applies to binary requests and demo is read-only', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'zg-demo-'))
  const control = await Control.open(demoConfig(dir), undefined, false)
  const app = await buildServer(control)
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  const url = '/api/system/update'
  const host = '127.0.0.1:' + control.config.port
  const headers = { host, origin: 'http://' + host, 'x-dyson': 'console' }
  assert.equal((await app.inject({ url, headers })).statusCode, 401)
  const session = await app.inject({
    url: '/api/session',
    method: 'POST',
    headers,
    payload: { password: '' }
  })
  const ticket = session.cookies[0]!
  const user = { ...headers, cookie: ticket.name + '=' + ticket.value }
  const admin = { ...user, 'x-csrf': session.json().data.csrf }
  const data = (await app.inject({ url, headers: user })).json().data
  assert.equal(data.channel, 'demo')
  assert.equal(data.policy.mode, 'manual')
  assert.equal(data.installable, false)
  for (const h of [user, admin]) {
    const post = await app.inject({ url, method: 'POST', headers: h, payload: { action: 'check' } })
    assert.equal(post.statusCode, 403)
    const upload = await app.inject({
      url: url + '/import',
      method: 'POST',
      payload: Buffer.from('random'),
      headers: { ...h, 'x-zhuguang-release': 'e30', 'content-type': 'application/octet-stream' }
    })
    assert.equal(upload.statusCode, 403)
    assert.equal(upload.json().error.code, h === admin ? 'DEMO' : 'CSRF')
  }
})

test('operator must opt in, pending jobs exclude switching and stale samples never count as empty', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'zg-policy-'))
  const control = await Control.open(demoConfig(dir), undefined, false)
  let visits = 0
  const remote = {
    manifest: async () => {
      visits++
      return Buffer.from('invalid')
    },
    asset: async () => {
      throw new Error('unexpected')
    }
  }
  // The actual game adapter stays in its disposable demo directory.
  control.config.mode = 'windows'
  const updates = new SystemUpdates(control, undefined, () => false, remote)
  t.after(async () => {
    await updates.close()
    await control.close()
    await rm(dir, { recursive: true, force: true })
  })
  await updates.start()
  updates.tick()
  assert.equal(visits, 0)
  assert.equal(updates.view().channel, 'source')
  await assert.rejects(
    updates.command({ action: 'policy', policy: { mode: 'idle', syncSite: true, locked: false } })
  )
  const host = control.latestSample
  Object.assign(host, {
    state: 'running',
    bridgeReady: true,
    playerCount: 0,
    sampledAt: new Date().toISOString()
  })
  control.db.policy = { ...control.db.policy, nextBackup: null, locked: false }
  assert.equal(updates.view().blocked, null)
  const unlock = control.queue.reserveSwitch()
  assert(updates.view().blocked)
  assert.throws(() => control.queue.submit('updater-guard', { type: 'backup' }))
  unlock()
  for (const next of [
    { playerCount: 1 },
    { playerCount: null },
    { playerCount: 0, bridgeReady: false },
    { playerCount: 0, bridgeReady: true, sampledAt: 'unknown' },
    { sampledAt: new Date(1).toISOString() }
  ]) {
    Object.assign(host, next)
    assert(updates.view().blocked)
  }
  host.sampledAt = new Date().toISOString()
  control.db.policy = { ...control.db.policy, nextBackup: Date.now() + 30_000 }
  if (control.db.settings.value.backupMinutes) assert(updates.view().blocked)
  await updates.command({ action: 'policy', policy: { mode: 'notify', locked: true, syncSite: false } })
  updates.tick()
  await setImmediate()
  assert.equal(visits, 1)
  assert.equal(updates.view().status, 'failed')
  assert.equal(updates.view().latest, null)
  updates.tick()
  assert.equal(visits, 1)
})
