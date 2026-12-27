import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { lanAddress } from '../shared/lan.js'
import { unzip, zip } from './addons/archive.js'
import { Api, BepInEx, Nebula } from './addons/catalog.js'
import { sha, treeHash } from './addons/files.js'
import { fixture, header, support } from './addons/fixtures/bootstrap.js'
import { Addons } from './addons/index.js'
import { demoConfig, Problem } from './config.js'
import { Control } from './control.js'
import { buildServer } from './api.js'
import { hashPassword } from './auth.js'
import type { Packet } from './distribution.js'
import { buildLanPack } from './lan.js'

const ip = (...octets: number[]) => octets.join('.')
const address = ip(10, 0, 0, 1)
const sample = 'PRIVATE-SYNTHETIC-ONLY'

async function room(t: TestContext) {
  const f = await fixture(t)
  const gameDir = join(f.root, 'game'), dataDir = join(f.root, 'data')
  await mkdir(gameDir)
  await mkdir(dataDir)
  await writeFile(join(gameDir, 'DSPGAME.exe'), 'inert fixture')
  const packages = f.form.candidates.map(pkg => ({
    ...pkg, name: pkg.id.split('-')[1], file: pkg.id + '-' + pkg.version + '.zip'
  }))
  await writeFile(f.lock, JSON.stringify({ packages }))
  const config = demoConfig(dataDir)
  config.mode = 'windows'
  config.web = { consolePath: '/', playerPath: null }
  config.gameDir = gameDir
  config.packagesDir = f.repo
  config.lockFile = f.lock
  config.authenticatorKey = randomBytes(32).toString('base64url')
  const addons = new Addons({ gameDir, dataDir, packagesDir: f.repo, lockFile: f.lock,
    demo: false, isStopped: async () => true })
  await addons.init()
  t.after(() => addons.close())
  for (const id of [BepInEx, Nebula]) {
    const record = packages.find(p => p.id === id)!
    await addons.run({ type: 'install', id, version: record.version, sha256: record.sha256 })
  }
  await addons.run({ type: 'side', id: support, side: 'both' })
  const db = { settings: { id: 1, value: { ...config.defaults, address, name: '联机测试' } }, policy: { locked: false } }
  const queue = { healthy: true, busy: false }
  const control = { config, db, queue, addons } as unknown as Control
  const build = (confirmed = true) => buildLanPack(control, confirmed)
  const plugins = join(gameDir, 'BepInEx', 'plugins')
  async function install(id: string, files: Record<string, Buffer | string>, side: 'both' | 'server') {
    const version = '1.0.0', name = id.split('-')[1], file = id + '-' + version + '.zip'
    const dependencies = [BepInEx + '-5.4.17']
    const data = await zip({
      'manifest.json': JSON.stringify({ name, version_number: version, dependencies }), ...files
    })
    const sha256 = sha(data)
    await writeFile(join(f.repo, file), data)
    packages.push({ id, version, name, file, dependencies, sha256 })
    await writeFile(f.lock, JSON.stringify({ packages }))
    await addons.run({ type: 'install', id, version, sha256 })
    await addons.run({ type: 'side', id, side })
  }
  return { ...f, dataDir, gameDir, plugins, config, addons, db, queue, build, install }
}

test('local export requires owner, CSRF and a current preview and closes public downloads', async t => {
  const f = await room(t)
  const config = f.config
  const pass = randomBytes(32).toString('hex')
  config.passwordHash = await hashPassword(pass)
  config.defaults.address = address
  config.authorChecks = false
  await f.addons.close()
  await mkdir(config.backupDir)
  await mkdir(config.host.saveDirectory)
  assert.equal(config.host.mode, 'demo')
  const control = await Control.open(config)
  const app = await buildServer(control)
  try {
    assert.equal(control.addons.followStatus().automatic, false)
    const host = '127.0.0.1:' + config.port
    const headers = { host, origin: 'http://' + host, 'x-dyson': 'console' }
    const url = '/api/clients/lan'
    const method = 'POST' as const
    assert.equal((await app.inject({url,method,headers,payload:{}})).statusCode,401)
    const login = await app.inject({ method, url: '/api/session', headers, payload: { username: 'admin',password:pass } })
    assert.equal(login.statusCode,200)
    const sid=login.cookies[0]!
    const admin={...headers, cookie:sid.name+'='+sid.value,'x-csrf':String(login.json().data.csrf)}
    const state = await app.inject({url:'/api/launcher',headers:admin})
    const {base,address:current,revision} = state.json().data.local
    assert.equal(current, address+':8469')
    const payload={base,revision,confirmed:true}
    const send=(changes={},suffix='')=>app.inject({url:url+suffix,method,headers:admin,payload:{...payload,...changes}})
    assert.equal((await app.inject({url,method,headers:{...admin,'x-csrf':'invalid'},payload})).statusCode,403)
    assert.equal((await send({confirmed:false})).statusCode,400)
    assert.equal((await send({secret:true})).statusCode,400)
    assert.equal((await send({},'?other')).statusCode,403)
    assert.equal((await send({base:base+1})).statusCode,409)
    assert.equal((await send({revision:revision+1})).statusCode,409)
    const ok=await send()
    assert.equal(ok.statusCode,200,ok.statusCode===200?undefined:ok.body)
    assert.equal(ok.headers['x-content-sha256'],sha(ok.rawPayload))
    assert.equal(Number(ok.headers['content-length']),ok.rawPayload.length)
    assert.match(String(ok.headers['content-disposition']),/world\.zglan/)
    assert.match(String(ok.headers['cache-control']),/no-store/)
    assert.ok(Number(ok.headers['x-mod-count'])>=3)
    assert.ok(!(await app.inject({url:'/api/public/launcher',headers})).json().data)
    assert.ok((await app.inject({url:'/api/admission/apply',method,headers,payload:{}})).statusCode>=400)
  } finally { await app.close() }
})

test('LAN addresses use canonical RFC 1918 IPv4 and decimal game ports only', () => {
  for (const host of [address, ip(172, 16, 1, 2), ip(172, 31, 254, 253), ip(192, 168, 0, 7)]) {
    assert.equal(lanAddress(host), host + ':8469')
    for (const port of [1, 8469, 65535]) assert.equal(lanAddress(host + ':' + port), host + ':' + port)
  }
  for (const other of [
    ip(127, 0, 0, 1), ip(169, 254, 1, 2), ip(172, 15, 0, 1), ip(172, 32, 1, 2), ip(192, 169, 1, 1),
    ip(203, 0, 113, 1), ip(100, 64, 0, 1), ip(10, 256, 0, 0), 'localhost', 'game.example.invalid',
    '[::1]', '::ffff:' + address, ' ' + address, address + '\n', 'ws://' + address, address + '/socket',
    '0' + address, address + ':0', address + ':01', address + ':65536', address + ':', address + ':1:2'
  ]) assert.equal(lanAddress(other), null)
})

test('offline pack contains only reviewed active client packets and has a stable, deployment-specific identity', async t => {
  const f = await room(t)
  await f.install('Fixture-HostOnly', { 'HostOnly.dll': header(), 'private.txt': sample }, 'server')
  const bridge = join(f.plugins, 'dyson-control')
  await mkdir(bridge)
  await writeFile(join(bridge, 'DysonControlBridge.dll'), sample)
  await mkdir(join(f.gameDir, 'BepInEx', 'config'))
  await writeFile(join(f.gameDir, 'BepInEx', 'config', 'nebula.cfg'), sample)
  await writeFile(join(f.dataDir, 'application-contact.key'), sample)
  await writeFile(join(f.dataDir, 'fixture.dsv'), sample)
  const before = await treeHash(f.root)
  const pack = await f.build()
  assert.equal(pack.name, 'world.zglan')
  assert.equal(pack.sha256, sha(pack.bytes))
  assert.equal(pack.count, 4)
  assert.equal((await f.build()).sha256, pack.sha256)
  assert.equal(await treeHash(f.root), before)
  const members = await unzip(pack.bytes)
  const manifest = JSON.parse(members.get('manifest.json')!.toString('utf8'))
  assert.deepEqual(Object.keys(manifest).sort(), ['address', 'kind', 'name', 'packages', 'schema', 'worldId'])
  assert.equal(manifest.schema, 1)
  assert.equal(manifest.kind, 'zhuguang-lan')
  assert.equal(manifest.name, f.db.settings.value.name)
  assert.equal(manifest.address, address + ':8469')
  assert.match(manifest.worldId, /^[a-f0-9]{32}$/)
  assert.equal(members.size, pack.count + 1)
  assert.ok(!members.get('manifest.json')!.includes(f.config.authenticatorKey!))
  const packets = manifest.packages as Packet[]
  assert.deepEqual(packets.map(p => p.id).sort(), [BepInEx, Api, Nebula, support].sort())
  for (const pkg of packets) {
    const bytes = members.get('packages/' + pkg.sha256 + '.zip')!
    assert.equal(pkg.size, bytes.length)
    assert.equal(pkg.sha256, sha(bytes))
    assert.notEqual(pkg.sha256, f.form.candidates.find(c => c.id === pkg.id)!.sha256)
    const files = await unzip(bytes)
    assert.equal(files.size, pkg.files.length)
    for (const file of pkg.files) {
      assert.ok(file.path.startsWith(pkg.id === BepInEx ? 'BepInEx/core/' : 'BepInEx/plugins/' + pkg.id + '/'))
      assert.doesNotMatch(file.path, /direct|entry|bridge|access|config|winhttp|doorstop|hostonly|\.cfg$|\.key$|\.dsv$/i)
      assert.deepEqual(file.previous, [])
      assert.deepEqual(file.alternatives, [])
      const data = files.get(file.path)!
      assert.equal(data.length, file.size)
      assert.equal(sha(data), file.sha256)
      assert.ok(!data.includes(sample))
    }
  }
  const world = async () => JSON.parse((await unzip((await f.build()).bytes)).get('manifest.json')!.toString()).worldId
  f.db.settings.value.address = ip(172, 16, 0, 2) + ':1234'
  assert.equal(await world(), manifest.worldId)
  f.db.settings.value.address = address
  f.config.authenticatorKey = randomBytes(32).toString('base64url')
  assert.notEqual(await world(), manifest.worldId)
})

test('confirmation, offline-only mode, private address and recovery checks precede all package reads', async t => {
  const f = await room(t)
  const reads = t.mock.method(f.addons, 'clientSources')
  await assert.rejects(f.build(false), { status: 400, code: 'LAN' })
  const original = { ...f.config }
  for (const change of [
    { mode: 'demo' }, { publicOrigin: 'https://game.example.invalid' }, { web: undefined },
    { web: { consolePath: '/', playerPath: '/join' } }, { directZip: 'not-read.zip' },
    { directSha256: 'b'.repeat(64) }, { authenticatorKey: undefined }, { authenticatorKey: 'invalid' }
  ]) {
    Object.assign(f.config, change)
    await assert.rejects(f.build(), { code: 'LAN' })
    for (const key of Object.keys(change)) Reflect.deleteProperty(f.config, key)
    Object.assign(f.config, original)
  }
  f.db.settings.value.address = 'game.example.invalid'
  await assert.rejects(f.build(), /局域网 IPv4/)
  f.db.settings.value.address = address
  f.queue.busy = true
  await assert.rejects(f.build(), /维护/)
  f.queue.busy = false
  f.db.policy.locked = true
  await assert.rejects(f.build(), /维护/)
  assert.equal(reads.mock.callCount(), 0)
})

test('reject gate remnants, preloader rules, missing or altered DLLs, and untrusted archives', async t => {
  const f = await room(t)
  for (const path of [
    join(f.dataDir, 'game-entry'), join(f.dataDir, 'launcher-release'), join(f.plugins, 'ZhuguangAccess'),
    join(f.plugins, 'Zhuguang-Entry'), join(f.plugins, 'ZhuguangDirect'), join(f.gameDir, 'BepInEx', 'patchers', 'local.dll')
  ]) {
    await mkdir(path, { recursive: true })
    await assert.rejects(f.build(), /个人验证|预加载/)
    await rename(path, join(f.root, randomBytes(6).toString('hex')))
  }
  await f.addons.run({ type: 'side', id: support, side: 'server' })
  await assert.rejects(f.build(), /双端适用性/)
  await f.addons.run({ type: 'side', id: support, side: 'both' })
  const core = join(f.gameDir, 'BepInEx', 'core', 'BepInEx.Preloader.dll')
  const original = await readFile(core)
  await rename(core, join(f.root, 'saved.dll'))
  await assert.rejects(f.build(), { code: 'LAN' })
  await writeFile(core, sample)
  await assert.rejects(f.build(), /不一致/)
  await writeFile(core, original)
  await f.alter(support, { 'README.md': sample })
  await assert.rejects(f.build(), (e: unknown) =>
    e instanceof Problem && e.code === 'LAN' && !e.message.includes(f.root) && !e.message.includes(sample))
})

test('LAN does not silently omit unreviewed patchers, duplicate DLLs or configuration', async t => {
  const f = await room(t)
  for (const [id, file, message] of [
    ['CommonAPI-CommonAPI', 'Feature.dll', /预加载/],
    ['Extra-Conflict', 'NebulaAPI.dll', /重复/],
    ['Extra-Direct', 'ZhuguangDirect.dll', /受保护/],
    ['Extra-Config', 'settings.json', /配置/]
  ] as const) {
    await f.install(id, { 'Extra.dll': header(), [file]: header() }, 'both')
    await assert.rejects(f.build(), message)
    await f.addons.run({ type: 'side', id, side: 'server' })
  }
})

test('overlapping exports and edits during a snapshot are rejected without poisoning later exports', async t => {
  const f = await room(t)
  const sources = f.addons.clientSources.bind(f.addons)
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const mock = t.mock.method(f.addons, 'clientSources', async () => {
    const result = await sources()
    entered.resolve()
    await gate.promise
    return result
  })
  const first = f.build()
  await entered.promise
  await assert.rejects(f.build(), /正在生成/)
  f.db.settings.id++
  gate.resolve()
  await assert.rejects(first, /已变化/)
  mock.mock.restore()
  const update = t.mock.method(f.addons, 'clientSources', async () => {
    const result = await sources()
    await f.addons.run({ type: 'pin', id: support, locked: true })
    return result
  })
  await assert.rejects(f.build(), /已变化/)
  update.mock.restore()
  const huge = t.mock.method(f.addons, 'clientSources', async () => {
    const result = await sources()
    return { ...result, selected: Array(513).fill(result.selected[0]) }
  })
  await assert.rejects(f.build(), /过大/)
  huge.mock.restore()
  assert.equal((await f.build()).count, 4)
})
