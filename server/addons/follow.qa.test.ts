import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { unzip, zip } from './archive.js'
import { BepInEx, type PackageRecord } from './catalog.js'
import { sha, treeHash } from './files.js'
import { History } from './history.js'
import { Addons, type AddonOptions } from './index.js'

const id = 'Fixture-Compass'
const dep = 'Fixture-Atlas'
const install = (version: string, name = id) => ({ type: 'install', id: name, version }) as const
const first = install('1.0.0')
const next = install('1.1.0')
const labels = (name: string, limit: number) => 'title=' + name + '\r\nmode=auto\r\nlimit=' + limit + '\r\n'

async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'dyson-follow-'))
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.match(path.basename(root), /^dyson-follow-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const opts: AddonOptions = {
    gameDir: path.join(root, 'game'),
    dataDir: path.join(root, 'data'),
    packagesDir: path.join(root, 'repo'),
    lockFile: path.join(root, 'lock.json'),
    demo: true
  }
  const api = new Addons(opts)
  await api.init()
  const plugins = path.join(opts.gameDir, 'BepInEx', 'plugins')
  const live = (file: string, name = id) => path.join(plugins, name, file)
  const catalog = path.join(opts.packagesDir, 'catalog.json')
  const doc = JSON.parse(await readFile(catalog, 'utf8')) as { packages: PackageRecord[] }
  const save = () => writeFile(catalog, JSON.stringify(doc))
  const publish = async (
    action: ReturnType<typeof install>,
    extra: Record<string, string | Buffer> = {},
    dependencies: string[] = []
  ) => {
    const { id, version } = action
    const name = id.split('-')[1]!
    const file = id + '-' + version + '.zip'
    const bytes = await zip({
      'manifest.json': JSON.stringify({ name, version_number: version, dependencies }),
      [name + '.dll']: 'inert ' + version,
      ...extra
    })
    await writeFile(path.join(opts.packagesDir, file), bytes)
    const pkg = { id, name, version, dependencies, file, sha256: sha(bytes) }
    doc.packages.push(pkg)
    await save()
    return pkg
  }
  const offer = async (action = next) =>
    (await api.snapshot()).offers.find(o => o.id === action.id && o.version === action.version)!
  return { api, root, opts, plugins, live, publish, offer, doc, save }
}

test('two updates reapply local edits to each new original, then restore the exact previous tree', async t => {
  const { api, live, publish, offer, opts, plugins } = await setup(t)
  await publish(first, { 'labels.txt': labels('Compass', 10) })
  await publish(next, { 'labels.txt': labels('Compass', 20) })
  const last = install('1.2.0')
  await publish(last, { 'labels.txt': labels('Compass', 30) })
  await api.run(first)
  const config = path.join(opts.gameDir, 'BepInEx', 'config', 'nebula.cfg')
  const originalConfig = await readFile(config)
  const local = '\uFEFF[Local]\r\nbar=local-only-sample\r\n'
  await writeFile(live('local.cfg'), local)
  await writeFile(live('labels.txt'), labels('罗盘', 10))
  const before = await treeHash(plugins)
  const preview = await offer()
  assert.equal(preview.installable, true, preview.reason ?? '')
  assert.deepEqual(preview.sync, { retained: 1, merged: 1, conflicts: 0 })
  await api.validate(next)
  assert.equal(await treeHash(plugins), before)
  await api.run(next)
  assert.equal(await readFile(live('labels.txt'), 'utf8'), labels('罗盘', 20))
  assert.equal(await readFile(live('Compass.dll'), 'utf8'), 'inert 1.1.0')
  await assert.rejects(api.run(next), /已经安装/)
  const middle = await treeHash(plugins)
  const restarted = new Addons(opts)
  await restarted.init()
  await restarted.run(last)
  assert.equal(await readFile(live('labels.txt'), 'utf8'), labels('罗盘', 30))
  assert.equal(await readFile(live('local.cfg'), 'utf8'), local)
  assert.deepEqual(await readFile(config), originalConfig)
  const snap = await restarted.snapshot()
  assert.doesNotMatch(JSON.stringify(snap), /local-only-sample|罗盘/)
  const change = snap.changes[0]!
  assert.equal(change.restorable, true)
  await restarted.run({ type: 'restore', id: change.id })
  assert.equal(await treeHash(plugins), middle)
  await restarted.validate(last)
})

test('missing, corrupt, replaced or lock-only originals cannot authorize an upgrade', async t => {
  const { api, opts, live, plugins, publish, offer, doc, save, root } = await setup(t)
  const old = await publish(first)
  await publish(next)
  await api.run(first)
  await api.run({ type: 'side', id, side: 'both' })
  assert.equal((await api.clientSources()).selected.find(p => p.id === id)?.sha256, old.sha256)
  let before = await treeHash(plugins)
  const archive = path.join(opts.packagesDir, old.file)
  const blocked = async () => {
    assert.equal((await offer()).installable, false)
    await assert.rejects(api.run(next))
    assert.equal(await treeHash(plugins), before)
  }
  await rename(archive, path.join(root, 'original.zip'))
  await blocked()
  await writeFile(archive, 'corrupt')
  await blocked()
  await writeFile(live('Compass.dll'), 'inert locally patched')
  before = await treeHash(plugins)
  doc.packages = doc.packages.filter(p => p !== old)
  const replacement = await publish(first, { 'Compass.dll': 'inert locally patched' })
  await blocked()
  const restarted = new Addons(opts)
  await restarted.init()
  await assert.rejects(restarted.clientSources())
  await writeFile(opts.lockFile, JSON.stringify({ packages: [replacement] }))
  doc.packages = doc.packages.filter(p => p !== replacement)
  await save()
  const existing = new Addons({ ...opts, demo: false, dataDir: path.join(root, 'adopted') })
  await existing.init()
  await assert.rejects(existing.validate(next))
  await assert.rejects(existing.run(next))
  assert.equal(await treeHash(plugins), before)
})

test('overlapping edits, a removed translation and a late DLL change never overwrite local files', async t => {
  const { api, live, plugins, publish, offer, root } = await setup(t)
  await publish(first, { 'labels.txt': labels('Compass', 10) })
  await publish(next, { 'labels.txt': labels('Navigation', 10) })
  const removed = install('1.2.0')
  await publish(removed)
  await api.run(first)
  await writeFile(live('labels.txt'), labels('local-only-sample', 10))
  for (const change of [next, removed]) {
    const before = await treeHash(plugins)
    const preview = await offer(change)
    assert.equal(preview.installable, false)
    assert.ok(preview.sync && preview.sync.conflicts > 0)
    assert.doesNotMatch(JSON.stringify(preview), /local-only-sample/)
    assert.ok(!preview.reason?.includes(root))
    await assert.rejects(api.validate(change))
    await assert.rejects(api.run(change))
    assert.equal(await treeHash(plugins), before)
  }
  await writeFile(live('labels.txt'), labels('Compass', 10))
  await api.validate(next)
  await writeFile(live('Compass.dll'), 'patched after validation')
  const before = await treeHash(plugins)
  await assert.rejects(api.run(next))
  assert.equal(await treeHash(plugins), before)
})

test('dependency conflicts and a late write failure preserve both plugins and their edits', async t => {
  const { api, opts, plugins, live, publish, offer } = await setup(t)
  const oldDep = install('1.0.0', dep)
  const newDep = install('2.0.0', dep)
  await publish(oldDep, { 'locale.json': '{"title":"Map","count":1}' })
  await publish(newDep, { 'locale.json': '{"title":"Map","count":2}' })
  await publish(first, {}, [dep + '-1.0.0'])
  await publish(next, {}, [dep + '-2.0.0'])
  await api.run(first)
  await writeFile(live('locale.json', dep), '{"title":"地图","count":1}')
  await writeFile(live('Atlas.dll', dep), 'inert patched dependency')
  const patched = await treeHash(plugins)
  assert.equal((await offer()).installable, false)
  await assert.rejects(api.run(next))
  assert.equal(await treeHash(plugins), patched)
  await writeFile(live('Atlas.dll', dep), 'inert 1.0.0')
  const before = await treeHash(plugins)
  assert.equal((await offer()).sync?.merged, 1)
  const original = History.prototype.file
  let injected = false
  const fault = t.mock.method(
    History.prototype,
    'file',
    async function (this: History, ...args: Parameters<History['file']>) {
      if (!injected && args[1] === dep && (await readFile(live('Compass.dll'), 'utf8')) === 'inert 1.1.0') {
        injected = true
        throw Error('injected after root replacement')
      }
      return original.apply(this, args)
    }
  )
  await assert.rejects(api.run(next))
  fault.mock.restore()
  assert.equal(injected, true)
  assert.equal((await new History(opts).state()).pending, null)
  assert.equal(await treeHash(plugins), before)
  await api.run(next)
  assert.deepEqual(JSON.parse(await readFile(live('locale.json', dep), 'utf8')), { title: '地图', count: 2 })
  await api.run({ type: 'restore', id: (await api.snapshot()).changes[0]!.id })
  assert.equal(await treeHash(plugins), before)
})

test('an upgraded client package needs side confirmation and cannot export local files', async t => {
  const { api, opts, publish, live, root } = await setup(t)
  await publish(first)
  const upstream = await publish(next)
  await api.run(first)
  await api.run({ type: 'side', id, side: 'both' })
  const oldProfile = (await api.download('profile')).bytes
  const directZip = path.join(root, 'direct.zip')
  const template = await zip({
    'Dyson-Zhuguang.r2z': oldProfile,
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': 'inert'
  })
  await writeFile(directZip, template)
  const current = new Addons({ ...opts, directZip, directSha256: sha(template) })
  await current.init()
  await writeFile(live('local.cfg'), 'local-only-sample')
  await current.run(next)
  await assert.rejects(current.download('profile'))
  await assert.rejects(current.download('direct'))
  await assert.rejects(current.clientSources())
  await current.run({ type: 'side', id, side: 'both' })
  const selected = (await current.clientSources()).selected.find(p => p.id === id)!
  assert.equal(selected.sha256, upstream.sha256)
  const approved = await unzip(await readFile(path.join(opts.packagesDir, selected.file)))
  assert.equal(approved.has('local.cfg'), false)
  const direct = await unzip((await current.download('direct')).bytes)
  const profile = (await current.download('profile')).bytes
  assert.deepEqual(direct.get('Dyson-Zhuguang.r2z'), profile)
  const inner = await unzip(profile)
  assert.deepEqual([...inner.keys()], ['export.r2x'])
  const doc = JSON.parse(inner.get('export.r2x')!.toString())
  assert.deepEqual(doc.mods.find((m: { name: string }) => m.name === id).version, {
    major: 1, minor: 1, patch: 0
  })
  assert.deepEqual(await readFile(directZip), template)
  assert.equal(await readFile(live('local.cfg'), 'utf8'), 'local-only-sample')
})

test('upstream checks use exact identities and active numeric releases without granting install trust', async t => {
  const { api, root, publish } = await setup(t)
  await publish(first)
  await api.run(first)
  const disabled = 'starfi5h-DeliverySlotsTweaks'
  await api.run({ type: 'disable', id: disabled })
  const item = (full_name: string, version_number = '9.0.0') => ({
    full_name,
    versions: [{ name: full_name.split('-')[1], version_number, is_active: true, dependencies: [] }]
  })
  const request = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://thunderstore.io/c/dyson-sphere-program/api/v1/package/')
    return Response.json([
      ...Array.from({ length: 51 }, (_, n) => item('Other' + n + '-Compass')),
      item(BepInEx), item(disabled), item('starfi5h-BulletTime', '1.6.0'),
      { ...item(id), is_deprecated: true },
      { ...item(id), owner: 'Wrong' },
      { ...item(id), versions: [{ ...item(id).versions[0], is_active: false }] },
      item(id, '1.2.0'), item(id, '1.10.0'), item(id, '1.9.0'), item(id, '2.0.0-beta')
    ])
  })
  const before = await treeHash(root)
  const results = await api.updates()
  assert.deepEqual(results.map(o => [o.id, o.version, o.installable, o.sha256]), [[id, '1.10.0', false, null]])
  await assert.rejects(api.run(install('1.10.0')))
  assert.deepEqual(await api.updates(), results)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(await treeHash(root), before)
})

test('matching INI keys inserted at different lines still conflict', async t => {
  const { api, plugins, live, publish, offer } = await setup(t)
  await publish(first, { 'prefs.ini': '[Main]\na=1\nb=2\n' })
  await publish(next, { 'prefs.ini': '[Main]\na=1\nb=2\nx=author\n' })
  await api.run(first)
  await writeFile(live('prefs.ini'), '[Main]\nx=local\na=1\nb=2\n')
  const before = await treeHash(plugins)
  assert.equal((await offer()).installable, false)
  await assert.rejects(api.run(next))
  assert.equal(await treeHash(plugins), before)
})

test('plugins with a separate preloader never switch versions via a normal plugin transaction', async t => {
  const { api, plugins, live, publish, opts, offer } = await setup(t)
  for (const name of ['Jhosef-Essentials', 'CommonAPI-CommonAPI']) {
    const original = await publish(install('1.0.0', name))
    const planned = install('1.1.0', name)
    await publish(planned)
    const contents = await unzip(await readFile(path.join(opts.packagesDir, original.file)))
    await mkdir(path.join(plugins, name))
    for (const [file, bytes] of contents) await writeFile(live(file, name), bytes)
    const before = await treeHash(plugins)
    assert.equal((await offer(planned)).installable, false)
    await assert.rejects(api.run(planned))
    assert.equal(await treeHash(plugins), before)
  }
})
