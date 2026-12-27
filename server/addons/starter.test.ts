import assert from 'node:assert/strict'
import { constants, writeFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { maintenance } from '../../shared/contracts.js'
import { demoConfig } from '../config.js'
import { checkBootstrapVolumes, verifiedBootstrapMods } from './bootstrap.js'
import { Api, BepInEx, Nebula, sourceUrl } from './catalog.js'
import { PackageError, safe, sha, treeHash } from './files.js'
import { Addons, addonActionSchema } from './index.js'
import { localPackagePath } from './stage.js'
import { prepareStarter } from './starter.js'

const expected = 'a6159f5922dd5dc5da2bf1315a6621fa03346fe29484d1f8d7a7d630c8a7754a'

async function fixture(t: TestContext) {
  const base = await realpath(tmpdir())
  const home = await mkdtemp(join(base, 'dyson-starter-'))
  t.after(async () => {
    const actual = await realpath(home)
    assert.equal(dirname(actual), base)
    assert.match(basename(actual), /^dyson-starter-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 4 })
  })
  const repo = join(home, 'Packages'), data = join(home, 'Data')
  await mkdir(repo)
  await mkdir(data)
  const config = demoConfig(data)
  config.mode = 'windows'
  config.packagesDir = repo
  config.lockFile = join(home, 'mod-lock.json')
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected connection'))
  return { home, repo, data, config, network }
}

test('starter previews the fixed public dependency closure, defaulting to no writes and no connections', async t => {
  const f = await fixture(t)
  const result = await prepareStarter(f.config)
  assert.equal(result.applied, false)
  assert.equal(result.lockSha256, expected)
  assert.equal(result.missing, 8)
  assert.equal(result.downloaded, 0)
  assert.equal(JSON.stringify(result).includes(basename(f.home)), false)
  assert.equal(JSON.stringify(result).includes(f.config.defaults.address), false)
  assert.deepEqual(result.packages.map(p => p.id), [
    'CommonAPI-DSPModSave', 'PhantomGamers-IlLine', Nebula, Api, 'starfi5h-BulletTime',
    'starfi5h-ErrorAnalyzer', 'starfi5h-NebulaCompatibilityAssist', BepInEx
  ])
  for (const p of result.packages) {
    assert.equal(p.status, 'missing')
    assert.equal(p.file, p.id + '-' + p.version + '.zip')
    assert.match(p.sha256, /^[a-f0-9]{64}$/)
    assert.ok(p.dependencies.every(dep => result.packages.some(item => item.id === dep.slice(0, dep.lastIndexOf('-')))))
  }
  assert.ok(result.packages[6].dependencies.includes(Nebula + '-0.9.20'))
  assert.equal(result.packages[2].version, '0.9.27')
  result.packages[0].dependencies.length = 0
  assert.equal((await prepareStarter(f.config, { offline: false })).lockSha256, expected)
  await assert.rejects(prepareStarter(f.config, { apply: true }), /本机缺少.*未联网[\s\S]+BepInEx-5\.4\.17\.zip/)
  assert.equal(f.network.mock.callCount(), 0)
  assert.deepEqual(await readdir(f.repo), [])
  assert.deepEqual(await readdir(f.data), [])
  assert.deepEqual((await readdir(f.home)).sort(), ['Data', 'Packages'])
})

test('starter refuses existing locks, other layouts, extra files, protected paths and non-file members', async t => {
  const f = await fixture(t)
  const apply = { apply: true, offline: false }
  for (const patch of [
    { mode: 'demo' as const }, { dataDir: join(f.home, 'other') }, { lockFile: join(f.home, 'other.json') },
    { packagesDir: join(f.data, 'Packages') }, { packagesDir: 'Packages' }, { dataDir: '//invalid.example/data' }
  ]) await assert.rejects(prepareStarter({ ...f.config, ...patch }, apply), /向导/)
  const file = join(f.repo, 'unexpected-fixture')
  await writeFile(file, 'not part of the preset')
  await assert.rejects(prepareStarter(f.config, apply), /预设以外/)
  const keep = join(f.home, 'kept')
  await rename(file, keep)
  const name = BepInEx + '-5.4.17.zip'
  await mkdir(join(f.repo, name))
  await assert.rejects(prepareStarter(f.config, apply), /普通文件/)
  await rename(join(f.repo, name), join(f.home, 'kept-folder'))
  await writeFile(f.config.lockFile, 'keep')
  await assert.rejects(prepareStarter(f.config, apply), /已.*未覆盖/)
  assert.equal(await readFile(f.config.lockFile, 'utf8'), 'keep')
  await writeFile(join(f.home, 'DSPGAME.exe'), 'inert')
  await assert.rejects(prepareStarter(f.config, apply), /游戏目录/)
  assert.equal(await readFile(keep, 'utf8'), 'not part of the preset')
  assert.equal(f.network.mock.callCount(), 0)
})

test('a lock that appears after preview stops preparation before fetching or publishing any files', async t => {
  const f = await fixture(t)
  const progress: string[] = []
  await assert.rejects(prepareStarter(f.config, {
    apply: true, offline: false,
    onProgress(message) {
      progress.push(message)
      writeFileSync(f.config.lockFile, 'inserted by a different operation', { flag: 'wx' })
    }
  }), /未覆盖/)
  assert.equal(progress.length, 1)
  assert.ok(!progress[0].includes(f.home) && !progress[0].includes(f.config.defaults.address))
  assert.equal(f.network.mock.callCount(), 0)
  assert.equal(await readFile(f.config.lockFile, 'utf8'), 'inserted by a different operation')
  assert.deepEqual(await readdir(f.repo), [])
})

test('all existing archives are checked before requesting even the first missing item', async t => {
  const f = await fixture(t)
  const name = BepInEx + '-5.4.17.zip'
  const path = join(f.repo, name)
  await writeFile(path, 'synthetic sensitive fixture')
  for (const options of [{}, { apply: true, offline: false }]) {
    await assert.rejects(prepareStarter(f.config, options), (e: unknown) =>
      e instanceof PackageError && e.message.includes(name) && e.message.includes('SHA-256') &&
      !e.message.includes(f.home) && !e.message.includes('sensitive'))
  }
  assert.equal(f.network.mock.callCount(), 0)
  assert.equal(await readFile(path, 'utf8'), 'synthetic sensitive fixture')
  await assert.rejects(stat(f.config.lockFile), { code: 'ENOENT' })
})

test('an explicit download only requests fixed sources, refuses invalid bytes and never publishes on cancellation', async t => {
  const f = await fixture(t)
  const options = { apply: true, offline: false }
  const stop = new AbortController()
  stop.abort()
  await assert.rejects(prepareStarter(f.config, { ...options, signal: stop.signal }), /已取消/)
  assert.equal(f.network.mock.callCount(), 0)
  const urls: string[] = []
  f.network.mock.restore()
  const request = t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    urls.push(String(url))
    return new Response('not the verified upstream archive')
  })
  await assert.rejects(prepareStarter(f.config, options), /CommonAPI-DSPModSave-1\.2\.2\.zip.*SHA-256/)
  assert.deepEqual(urls, [sourceUrl({ id: 'CommonAPI-DSPModSave', name: 'DSPModSave', version: '1.2.2' })])
  request.mock.mockImplementation(async () => { throw Error('untrusted response details') })
  await assert.rejects(prepareStarter(f.config, options), (e: unknown) =>
    e instanceof PackageError && e.message.includes('下载中断') && !e.message.includes('untrusted'))
  assert.deepEqual(await readdir(f.repo), [])
  await assert.rejects(stat(f.config.lockFile), { code: 'ENOENT' })
})

test('Starter confirmation is a bounded side action only and cannot target a demo installation', async t => {
  const f = await fixture(t)
  const target = { id: 'CommonAPI-DSPModSave', version: '1.2.2' }
  const action = addonActionSchema.parse({ type: 'side', side: 'both', starter: [target] })
  assert.equal(maintenance({ type: 'addon', change: action }), false)
  for (const patch of [
    { id: target.id }, { side: 'server' }, { side: 'client' }, { starter: [] },
    { starter: Array(6).fill(target) }, { starter: [{ ...target, file: 'other' }] },
    { starter: [{ id: '../escape', version: target.version }] }, { starter: [{ id: target.id }] }
  ]) assert.equal(addonActionSchema.safeParse({ ...action, ...patch }).success, false)
  const api = new Addons({ ...f.config, gameDir: join(f.home, 'demo'), demo: true })
  await api.init()
  t.after(() => api.close())
  assert.equal((await api.snapshot()).starterSides, undefined)
  await assert.rejects(api.run(action), /未修改任何项目/)
  assert.equal(f.network.mock.callCount(), 0)
})

// Optional integration fixture. Never download or embed third-party binaries.
// The operator explicitly supplies a reviewed, local eight-archive directory.
const approved = process.env.DYSON_TEST_STARTER_DIR
if (approved) test('Starter confirms exactly the reviewed sides in one write, leaving Bridge and custom assignments alone', async t => {
  const f = await fixture(t)
  checkBootstrapVolumes([approved])
  const source = await localPackagePath(approved, 'repo')
  const { packages } = await prepareStarter(f.config)
  for (const pkg of packages)
    await copyFile(await safe(source, pkg.file), join(f.repo, pkg.file), constants.COPYFILE_EXCL)
  await prepareStarter(f.config, { apply: true })
  const gameDir = join(f.home, 'synthetic game')
  await mkdir(gameDir)
  await writeFile(join(gameDir, 'DSPGAME.exe'), 'fixture only')
  const api = new Addons({ ...f.config, gameDir, demo: false, isStopped: async () => true })
  await api.init()
  t.after(() => api.close())
  const install = async (id: string) => {
    const { version } = packages.find(pkg => pkg.id === id)!
    await api.run({ type: 'install', id, version })
  }
  await install(BepInEx)
  assert.equal((await api.snapshot()).starterSides, undefined)
  await install(Nebula)
  const plugins = join(gameDir, 'BepInEx', 'plugins')
  await writeFile(join(plugins, 'DysonControlBridge.dll'), 'fixture only')
  const expectedTargets = packages.filter(p => ![BepInEx, Nebula, Api].includes(p.id))
    .map(({ id, version }) => ({ id, version }))
  const initial = await api.snapshot()
  assert.equal(initial.mods.length, 9)
  assert.deepEqual(initial.starterSides, expectedTargets)
  const action = { type: 'side' as const, side: 'both' as const, starter: expectedTargets }
  const history = join(f.data, 'addons', 'history.json')
  const before = await readFile(history)
  await api.validate(action)
  for (const starter of [
    expectedTargets.slice(1), [...expectedTargets].reverse(),
    [{ ...expectedTargets[0], version: '3.0.0' }, ...expectedTargets.slice(1)],
    [{ id: 'Other-Plugin', version: '1.0.0' }, ...expectedTargets.slice(1)]
  ]) await assert.rejects(api.run({ ...action, starter }), /未修改任何项目/)
  const first = expectedTargets[0]
  const noSource = JSON.parse(before.toString())
  for (const entry of noSource.changes) {
    for (const file of entry.files) if (file.target === first.id) delete file.after.upstream
  }
  await writeFile(history, JSON.stringify(noSource))
  assert.equal((await api.snapshot()).starterSides, undefined)
  await assert.rejects(api.run(action), /未修改任何项目/)
  await writeFile(history, before)
  const manifest = join(plugins, first.id, 'manifest.json')
  const manifestBytes = await readFile(manifest)
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(manifestBytes.toString()), version_number: '1.2.3' }))
  assert.equal((await api.snapshot()).starterSides, undefined)
  await assert.rejects(api.run(action), /未修改任何项目/)
  await writeFile(manifest, manifestBytes)
  const dll = join(plugins, first.id, (await readdir(join(plugins, first.id))).find(n => n.endsWith('.dll'))!)
  for (const file of [dll, join(gameDir, 'winhttp.dll'), join(f.repo, packages[0].file)]) {
    const original = await readFile(file)
    await writeFile(file, Buffer.alloc(original.length, 1))
    assert.equal((await api.snapshot()).starterSides, undefined)
    await assert.rejects(api.run(action), /未修改任何项目/)
    await writeFile(file, original)
  }
  assert.deepEqual(await readFile(history), before)
  const originalTree = await treeHash(gameDir)
  await api.run(action)
  const complete = await api.snapshot()
  assert.equal(complete.mods.filter(m => m.side === 'both').length, 8)
  assert.equal(complete.mods.find(m => m.id === 'DysonControlBridge.dll')?.side, 'server')
  assert.equal(complete.profile?.count, 8)
  assert.equal(complete.starterSides, undefined)
  assert.equal(complete.changes.length, initial.changes.length + 1)
  // Replay the same temporary installation with two prior manual choices.
  await writeFile(history, before)
  await api.run({ type: 'side', id: first.id, side: 'server' })
  await api.run({ type: 'side', id: expectedTargets[1].id, side: 'client' })
  const updated = await api.snapshot()
  assert.deepEqual(updated.starterSides, expectedTargets.slice(2))
  await assert.rejects(api.run(action), /未修改任何项目/)
  const remaining = { ...action, starter: updated.starterSides! }
  await api.run(remaining)
  const after = await api.snapshot()
  assert.equal(after.starterSides, undefined)
  assert.equal(after.changes.length, updated.changes.length + 1)
  for (const mod of after.mods) {
    const previous = updated.mods.find(m => m.id === mod.id)!
    assert.equal(mod.side, previous.side === 'unknown' ? 'both' : previous.side)
  }
  await assert.rejects(api.run(remaining), /未修改任何项目/)
  assert.equal(await treeHash(gameDir), originalTree)
  assert.equal(f.network.mock.callCount(), 0)
})

if (approved) test('local originals produce the reviewed lock and a failed transfer resumes with only missing files', async t => {
  checkBootstrapVolumes([approved])
  const source = await localPackagePath(approved, 'repo')
  const f = await fixture(t)
  const initial = await prepareStarter(f.config)
  const files = new Map<string, string>()
  for (const p of initial.packages) {
    files.set(sourceUrl({ ...p, name: p.id.split('-')[1] }), await safe(source, p.file))
  }
  const [first] = initial.packages
  const copy = join(f.repo, first.file)
  await copyFile(await safe(source, first.file), copy, constants.COPYFILE_EXCL)
  const stamp = (await stat(copy, { bigint: true })).mtimeNs
  assert.equal((await prepareStarter(f.config)).missing, 7)
  assert.equal(f.network.mock.callCount(), 0)
  f.network.mock.restore()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    const path = files.get(String(url))
    assert.ok(path)
    if (++calls === 2) return new Response('interrupted fixture')
    return new Response(await readFile(path))
  })
  const options = { apply: true, offline: false }
  await assert.rejects(prepareStarter(f.config, options), /SHA-256/)
  assert.equal((await readdir(f.repo)).length, 2)
  await assert.rejects(stat(f.config.lockFile), { code: 'ENOENT' })
  const result = await prepareStarter(f.config, options)
  assert.equal(calls, 8)
  assert.equal(result.downloaded, 6)
  assert.equal(result.missing, 0)
  assert.equal(result.applied, true)
  assert.equal(sha(await readFile(f.config.lockFile)), expected)
  assert.equal((await stat(copy, { bigint: true })).mtimeNs, stamp)
  assert.equal((await verifiedBootstrapMods(f.repo, f.config.lockFile)).length, 8)
  await assert.rejects(prepareStarter(f.config, options), /未覆盖/)
  assert.equal(calls, 8)
})
