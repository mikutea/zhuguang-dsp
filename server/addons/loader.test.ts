import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { Addons, type AddonOptions } from './index.js'
import { exampleLoader } from './demo.js'
import { Api, BepInEx, Nebula } from './catalog.js'
import { installedPackages, sha, stat } from './files.js'
import { unzip, zip } from './archive.js'

const synthetic = '5.4.18' // Only the private test repository contains this fixture version.
const upgrade = { type: 'install', id: BepInEx, version: synthetic } as const
const core = 'BepInEx/core/BepInEx.dll',
  preloader = 'BepInEx/core/BepInEx.Preloader.dll'
const ini = 'doorstop_config.ini'
const loader = [core, preloader, 'BepInEx/core/Mono.Cecil.dll', 'BepInEx/core/0Harmony.dll', 'winhttp.dll']
async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'dyson-loader-'))
  t.after(async () => {
    assert.equal(path.resolve(path.dirname(root)), path.resolve(tmpdir()))
    assert.match(path.basename(root), /^dyson-loader-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const gameDir = path.join(root, 'game'),
    packagesDir = path.join(root, 'packages')
  const opts: AddonOptions = {
    gameDir,
    dataDir: path.join(root, 'data'),
    packagesDir,
    lockFile: path.join(root, 'source.json'),
    demo: true
  }
  const api = new Addons(opts)
  await api.init()
  const game = (name: string) => path.join(gameDir, name)
  const bytes = (names: string[]) => Promise.all(names.map(n => readFile(game(n))))
  async function offer(modify?: (files: Record<string, string>) => void, v = synthetic) {
    const payload = exampleLoader(v)
    modify?.(payload)
    const data = await zip(payload)
    const file = BepInEx + '-' + v + '.zip'
    await writeFile(path.join(packagesDir, file), data)
    const catalog = path.join(packagesDir, 'catalog.json')
    const metadata = JSON.parse(await readFile(catalog, 'utf8'))
    metadata.packages = metadata.packages.filter((p: { file: string }) => p.file !== file)
    metadata.packages.push({
      id: BepInEx,
      name: 'BepInEx',
      file,
      version: v,
      sha256: sha(data),
      dependencies: []
    })
    await writeFile(catalog, JSON.stringify(metadata))
  }
  await offer()
  return { root, opts, api, game, bytes, offer }
}

test('BepInExPack upgrade and rollback preserve plugin, patcher, config, unknown core file and original inventory bytes', async t => {
  const { api, opts, game, bytes, offer } = await fixture(t)
  const demoArchive = await unzip(await readFile(path.join(opts.packagesDir, BepInEx + '-5.4.17.zip')))
  assert.ok(demoArchive.has('BepInExPack/' + preloader))
  assert.ok(demoArchive.has('BepInExPack/winhttp.dll'))
  assert.ok(demoArchive.has('BepInExPack/doorstop_config.ini'))
  const inventory = Buffer.from(
    JSON.stringify({
      schema: 1,
      packages: [{ package: 'other-Plugin', version: '1.2.3', sha256: 'c'.repeat(64) }]
    })
  )
  await writeFile(game(installedPackages), inventory)
  await mkdir(game('BepInEx/patchers'))
  await writeFile(game('BepInEx/patchers/local.dll'), 'local')
  await writeFile(game('BepInEx/core/local.xml'), 'never replace me')
  await writeFile(game('BepInEx/config/BepInEx.cfg'), 'custom config')
  await writeFile(
    game(ini),
    (await readFile(game(ini), 'utf8')).replace('redirectOutputLog=false', 'redirectOutputLog=true')
  )
  const untouched = [
    ini,
    'BepInEx/config/BepInEx.cfg',
    'BepInEx/config/nebula.cfg',
    'BepInEx/patchers/local.dll',
    'BepInEx/core/local.xml',
    'BepInEx/plugins/' + Nebula + '/NebulaPatcher.dll',
    'BepInEx/plugins/' + Api + '/NebulaAPI.dll',
    'dsp-mod-lock.json'
  ]
  const old = await bytes(loader),
    preserve = await bytes(untouched)
  await api.run({ type: 'profile' })
  const prior = (await api.download('profile')).bytes
  const directZip = path.join(opts.dataDir, 'direct.zip')
  const template = await zip({
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': 'illustrative',
    'Dyson-Zhuguang.r2z': prior
  })
  await writeFile(directZip, template)
  await offer(file => {
    file['BepInExPack/BepInEx/config/BepInEx.cfg'] = 'unused default'
    file['BepInExPack/BepInEx/core/MonoMod.Utils.dll'] = 'DEMO ONLY new library'
  })
  const candidates = (await api.snapshot()).offers
  assert.equal(candidates.find(o => o.id === BepInEx && o.version === '5.4.17')?.installable, false)
  assert.equal(candidates.find(o => o.id === BepInEx && o.version === synthetic)?.installable, true)
  await api.validate(upgrade)
  assert.deepEqual(await bytes(loader), old)
  await api.run(upgrade)
  const fresh = new Addons({ ...opts, directZip, directSha256: sha(template) })
  await fresh.init()
  await fresh.assertReady()
  const updated = await fresh.snapshot()
  assert.equal(updated.mods.find(m => m.id === BepInEx)?.version, synthetic)
  assert.equal(updated.profile?.stale, false)
  assert.equal(updated.direct?.stale, false)
  const profile = (await fresh.download('profile')).bytes
  const direct = (await fresh.download('direct')).bytes
  assert.equal(updated.profile?.sha256, sha(profile))
  assert.equal(updated.direct?.sha256, sha(direct))
  assert.notEqual(sha(profile), sha(prior))
  assert.notEqual(sha(direct), sha(template))
  const plain = await unzip(profile)
  const nested = await unzip((await unzip(direct)).get('Dyson-Zhuguang.r2z')!)
  assert.deepEqual(nested, plain)
  const manifest = JSON.parse(plain.get('export.r2x')!.toString())
  assert.deepEqual(manifest.mods.find((m: { name: string }) => m.name === BepInEx)?.version, {
    major: 5,
    minor: 4,
    patch: 18
  })
  assert.equal(updated.changes[0]?.restorable, true)
  assert.deepEqual(await bytes(untouched), preserve)
  assert.notDeepEqual(await bytes(loader), old)
  const doc = JSON.parse(await readFile(game(installedPackages), 'utf8'))
  assert.equal(doc.packages[0].package, 'other-Plugin')
  assert.equal(doc.packages[1].version, synthetic)
  assert.ok(await stat(game('BepInEx/core/MonoMod.Utils.dll')))
  const revert = { type: 'restore', id: updated.changes[0]!.id } as const
  await fresh.run({ type: 'pin', id: BepInEx, locked: true })
  await assert.rejects(fresh.validate(revert), /锁/)
  await fresh.run({ type: 'pin', id: BepInEx, locked: false })
  await fresh.run(revert)
  await fresh.assertReady()
  assert.deepEqual(await readFile(game(installedPackages)), inventory)
  assert.deepEqual(await bytes(loader), old)
  assert.deepEqual(await bytes(untouched), preserve)
  assert.equal(await stat(game('BepInEx/core/MonoMod.Utils.dll')), undefined)
  assert.equal((await fresh.snapshot()).profile?.stale, false)
  assert.deepEqual((await fresh.download('profile')).bytes, prior)
  assert.deepEqual((await fresh.download('direct')).bytes, template)
  assert.deepEqual(await readFile(directZip), template)
})

test('a bad bootstrap, plugin injection, unsupported core name, missing preloader, lock, or missing shutdown confirmation blocks the loader', async t => {
  const { api, opts, game, bytes, offer } = await fixture(t)
  const old = await bytes(loader)
  await api.run({ type: 'pin', id: BepInEx, locked: true })
  await assert.rejects(api.validate(upgrade), /锁/)
  await api.run({ type: 'pin', id: BepInEx, locked: false })
  await offer(undefined, '5.4.11')
  await assert.rejects(api.validate({ ...upgrade, version: '5.4.11' }), /需要至少/)
  await assert.rejects(new Addons({ ...opts, isStopped: async () => false }).run(upgrade), /停服/)
  const bad = [
    'BepInExPack/BepInEx/plugins/Injected.dll',
    'BepInExPack/BepInEx/patchers/Other.dll',
    'BepInExPack/BepInEx/core/Unknown.dll',
    'BepInExPack/Startup.cmd',
    'BepInExPack/BepInEx/.dyson-control-packages.json'
  ]
  for (const name of bad) {
    await offer(files => {
      files[name] = 'DEMO ONLY blocked'
    })
    await assert.rejects(api.validate(upgrade), /非核心/)
  }
  await offer(files => {
    delete files['BepInExPack/' + preloader]
  })
  await assert.rejects(api.validate(upgrade), /预加载器/)
  await offer(files => {
    files['BepInExPack/' + ini] = 'enabled=true\ntargetAssembly=../Outside.dll'
  })
  await assert.rejects(api.validate(upgrade), /Doorstop/)
  await offer()
  await writeFile(game(ini), '[UnityDoorstop]\nenabled=true\ntargetAssembly=C:\\Other\\Loader.dll')
  await assert.rejects(api.run(upgrade), /Doorstop/)
  assert.deepEqual(await bytes(loader), old)
  assert.equal(await stat(game(installedPackages)), undefined)
})

test('a launch check failure after replacing loader files automatically returns to the original verified set', async t => {
  const { opts, game, bytes } = await fixture(t)
  const old = await bytes(loader)
  let checked = 0
  const service = new Addons({
    ...opts,
    isStopped: async () => {
      if (++checked === 1) await writeFile(game('version.dll'), 'unexpected external loader')
      return true
    }
  })
  await assert.rejects(service.run(upgrade), /引导组件/)
  assert.equal(checked, 2)
  assert.deepEqual(await bytes(loader), old)
  assert.equal(await stat(game(installedPackages)), undefined)
  assert.equal(await readFile(game('version.dll'), 'utf8'), 'unexpected external loader')
  assert.equal((await service.snapshot()).mods.find(m => m.id === BepInEx)?.version, '5.4.17')
  await assert.rejects(service.assertReady(), /引导组件/)
})

test('first installation can be undone and production mode refuses synthetic DLLs', async t => {
  const { root, opts, api, game } = await fixture(t)
  for (const name of ['BepInEx', 'winhttp.dll', ini])
    await rename(game(name), path.join(root, 'initial-' + name))
  await writeFile(game('DSPGAME.exe'), 'non-executable')
  const actual = new Addons({ ...opts, demo: false, isStopped: async () => true })
  await assert.rejects(actual.validate(upgrade), /架构/)
  await api.run(upgrade)
  const installed = await api.snapshot()
  assert.equal(installed.mods.find(m => m.id === BepInEx)?.version, synthetic)
  await api.run({ type: 'restore', id: installed.changes[0]!.id })
  for (const n of [core, ini, installedPackages, 'winhttp.dll']) assert.equal(await stat(game(n)), undefined)
  await assert.rejects(api.assertReady(), /未安装/)
})
