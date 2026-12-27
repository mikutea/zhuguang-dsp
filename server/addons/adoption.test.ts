import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { Addons, type AddonOptions } from './index.js'
import { BepInEx, Nebula, type PackageRecord } from './catalog.js'
import { unzip, zip } from './archive.js'
import { sha, stat } from './files.js'

const optional = 'starfi5h-DeliverySlotsTweaks'
async function legacy(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'dyson-adopt-'))
  t.after(async () => {
    assert.equal(path.resolve(path.dirname(root)), path.resolve(tmpdir()))
    assert.match(path.basename(root), /^dyson-adopt-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const gameDir = path.join(root, 'game'),
    packagesDir = path.join(root, 'local')
  const opts: AddonOptions = {
    demo: true,
    gameDir,
    packagesDir,
    dataDir: path.join(root, 'data'),
    lockFile: path.join(root, 'lock.json')
  }
  const api = new Addons(opts)
  await api.init()
  const plugin = (...names: string[]) => path.join(gameDir, 'BepInEx', 'plugins', ...names)
  const withoutManifest = (id: string) => rename(plugin(id, 'manifest.json'), path.join(root, id + '.json'))
  await mkdir(plugin('dyson-control'))
  await writeFile(plugin('dyson-control', 'DysonControlBridge.dll'), 'DEMO ONLY server component')
  return { api, root, gameDir, opts, packagesDir, plugin, withoutManifest }
}

test('historical dyson-control folder is a protected server-only component, while mixed directories remain unowned', async t => {
  const { api, plugin, opts, root } = await legacy(t)
  const initial = await api.snapshot()
  const bridge = initial.mods.find(m => m.id === 'dyson-control')
  assert.equal(initial.mods.length, 11)
  assert.equal(bridge?.managed, false)
  assert.equal(bridge?.side, 'server')
  assert.equal(bridge?.protected, true)
  assert.deepEqual(initial.issues, [])
  await assert.rejects(api.run({ type: 'remove', id: 'dyson-control' }))
  const imported = new Addons({ ...opts, demo: false, dataDir: path.join(root, 'private') })
  await imported.init()
  for (const m of (await imported.snapshot()).mods.filter(m => m.side === 'unknown')) {
    await imported.run({ type: 'side', id: m.id, side: 'both' })
  }
  await imported.run({ type: 'profile' })
  const manifest = (await unzip((await imported.download('profile')).bytes)).get('export.r2x')!.toString()
  assert.equal(JSON.parse(manifest).mods.length, 10)
  assert.doesNotMatch(manifest, /dyson-control|bridge/i)
  await writeFile(plugin('dyson-control', 'unidentified.dll'), 'preserve')
  assert.equal((await imported.snapshot()).mods.find(m => m.id === 'dyson-control')?.side, 'unknown')
  await assert.rejects(imported.download('profile'), /不一致/)
  assert.equal(await readFile(plugin('dyson-control', 'unidentified.dll'), 'utf8'), 'preserve')
})

test('losing all nine manifests and the loader record requires a matching archive for every package, without writing into the installation', async t => {
  const { api, opts, plugin, root, gameDir, withoutManifest } = await legacy(t)
  const initial = (await api.snapshot()).mods.filter(m => m.managed)
  for (const m of initial) {
    if (m.id === BepInEx)
      await rename(path.join(gameDir, 'dsp-mod-lock.json'), path.join(root, 'original-lock.json'))
    else await withoutManifest(m.id)
  }
  const snapshot = await api.snapshot()
  assert.equal(snapshot.mods.filter(m => m.verifiedFrom === 'archive').length, 10)
  assert.deepEqual(snapshot.issues, [])
  assert.deepEqual(
    snapshot.mods.filter(m => m.managed).map(m => m.version),
    initial.map(m => m.version)
  )
  await api.run({ type: 'pin', id: Nebula, locked: true })
  await api.run({ type: 'profile' })
  const initialProfile = (await api.download('profile')).bytes
  const directZip = path.join(root, 'direct.zip')
  const template = await zip({
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': 'illustrative',
    'Dyson-Zhuguang.r2z': initialProfile
  })
  await writeFile(directZip, template)
  const restarted = new Addons({ ...opts, directZip, directSha256: sha(template) })
  await restarted.init()
  const current = await restarted.snapshot()
  assert.equal(current.mods.find(m => m.id === Nebula)?.locked, '0.9.27')
  assert.equal(current.profile?.count, 10)
  assert.equal(current.profile?.stale, false)
  await restarted.run({ type: 'disable', id: optional })
  const disabled = (await restarted.download('profile')).bytes
  const direct = (await restarted.download('direct')).bytes
  const files = await unzip(disabled)
  assert.deepEqual(await unzip((await unzip(direct)).get('Dyson-Zhuguang.r2z')!), files)
  const exported = JSON.parse(files.get('export.r2x')!.toString())
  assert.equal(exported.mods.length, 9)
  assert.ok(!exported.mods.some((m: { name: string }) => m.name === optional))
  await restarted.run({ type: 'enable', id: optional })
  assert.deepEqual((await restarted.download('profile')).bytes, initialProfile)
  await restarted.run({ type: 'remove', id: optional })
  assert.deepEqual((await restarted.download('profile')).bytes, disabled)
  assert.deepEqual((await restarted.download('direct')).bytes, direct)
  const changed = (await restarted.snapshot()).changes[0]!
  await restarted.run({ type: 'restore', id: changed.id })
  assert.equal((await restarted.snapshot()).mods.find(m => m.id === optional)?.verifiedFrom, 'archive')
  assert.deepEqual((await restarted.download('profile')).bytes, initialProfile)
  assert.deepEqual((await restarted.download('direct')).bytes, template)
  assert.equal(await stat(path.join(gameDir, 'dsp-mod-lock.json')), undefined)
  for (const id of await readdir(plugin())) assert.equal(await stat(plugin(id, 'manifest.json')), undefined)
  await writeFile(path.join(gameDir, 'winhttp.dll'), 'unknown file')
  await assert.rejects(restarted.download('profile'), /不一致/)
  await assert.rejects(restarted.download('direct'), /不一致/)
  const unverified = await restarted.snapshot()
  assert.equal(unverified.mods.find(m => m.id === BepInEx)?.version, null)
  assert.equal(unverified.profile, null)
  assert.equal(unverified.direct, null)
})

test('a modified DLL, non-package file, malformed manifest or corrupted archive never transfers ownership', async t => {
  const { api, plugin, packagesDir, withoutManifest, root } = await legacy(t)
  await withoutManifest(optional)
  const dll = plugin(optional, 'DeliverySlotsTweaks.dll')
  const original = await readFile(dll)
  await api.run({ type: 'profile' })
  const untrusted = async () => {
    const snapshot = await api.snapshot()
    assert.equal(snapshot.profile, null)
    const m = snapshot.mods.find(m => m.id === optional)!
    assert.equal(m.managed, false)
    assert.equal(m.version, null)
    await assert.rejects(api.download('profile'), /不一致/)
    await assert.rejects(api.validate({ type: 'pin', id: optional, locked: true }), /核实/)
    await assert.rejects(api.run({ type: 'remove', id: optional }), /核实/)
  }
  await writeFile(dll, Buffer.alloc(original.length, 0x50))
  await untrusted()
  await writeFile(dll, original)
  const extra = plugin(optional, 'local.dat')
  await writeFile(extra, 'retain this file')
  await untrusted()
  await rename(extra, path.join(root, 'other.dat'))
  const manifest = plugin(optional, 'manifest.json')
  await writeFile(manifest, 'broken')
  await untrusted()
  await rename(manifest, path.join(root, 'invalid.json'))
  await api.download('profile')
  await writeFile(path.join(packagesDir, optional + '-1.5.20.zip'), 'unexpected change')
  await untrusted()
  assert.deepEqual(await readFile(dll), original)
})

test('identical contents from different trusted releases cannot establish an absent version', async t => {
  const { api, packagesDir, withoutManifest } = await legacy(t)
  await withoutManifest(optional)
  const catalog = path.join(packagesDir, 'catalog.json')
  const doc = JSON.parse(await readFile(catalog, 'utf8')) as { packages: PackageRecord[] }
  const original = doc.packages.find(p => p.id === optional)!
  const members = await unzip(await readFile(path.join(packagesDir, original.file)))
  const other = { ...original, file: optional + '-1.5.21.zip', version: '1.5.21' }
  members.set(
    'manifest.json',
    Buffer.from(
      JSON.stringify({
        name: other.name,
        version_number: other.version,
        dependencies: other.dependencies
      })
    )
  )
  const data = await zip(Object.fromEntries(members))
  other.sha256 = sha(data)
  await writeFile(path.join(packagesDir, other.file), data)
  doc.packages.push(other)
  await writeFile(catalog, JSON.stringify(doc))
  const m = (await api.snapshot()).mods.find(m => m.id === optional)!
  assert.equal(m.version, null)
  assert.equal(m.managed, false)
  await assert.rejects(api.run({ type: 'profile' }), /待确认/)
})
