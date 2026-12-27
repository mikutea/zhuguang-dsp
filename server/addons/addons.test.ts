import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Addons, addonActionSchema, type AddonOptions } from './index.js'
import { unzip, zip } from './archive.js'
import { Api, BepInEx, Nebula } from './catalog.js'
import { sha, stat, treeHash } from './files.js'
import { History } from './history.js'

const extra = 'Demo-OrbitNotes',
  optional = 'starfi5h-DeliverySlotsTweaks'
const release = { type: 'install', id: extra, version: '1.0.0' } as const
const r2z = 'Dyson-Zhuguang.r2z'
const directDll = 'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll'

async function example(t: TestContext) {
  const base = await mkdtemp(path.join(tmpdir(), 'dyson-addons-'))
  t.after(async () => {
    assert.equal(path.resolve(path.dirname(base)), path.resolve(tmpdir()))
    assert.match(path.basename(base), /^dyson-addons-[a-z0-9]+$/i)
    await rm(base, { recursive: true, force: true, maxRetries: 4 })
  })
  const opts: AddonOptions = {
    gameDir: path.join(base, 'game'),
    dataDir: path.join(base, 'private'),
    lockFile: path.join(base, 'catalog.json'),
    packagesDir: path.join(base, 'repo'),
    demo: true
  }
  const addons = new Addons(opts)
  await addons.init()
  const plugins = path.join(opts.gameDir, 'BepInEx', 'plugins')
  const config = path.join(opts.gameDir, 'BepInEx', 'config', 'nebula.cfg')
  const ledger = path.join(opts.dataDir, 'addons', 'history.json')
  return { addons, opts, base, plugins, config, ledger }
}

async function directTemplate(
  opts: AddonOptions,
  inner: Buffer,
  extras: Record<string, string | Buffer> = {}
) {
  const directZip = path.join(opts.dataDir, 'direct.zip')
  const bytes = await zip({
    [directDll]: 'illustrative',
    [r2z]: inner,
    '先读我.txt': 'Use the imported profile',
    ...extras
  })
  await writeFile(directZip, bytes)
  const api = new Addons({ ...opts, directZip, directSha256: sha(bytes) })
  return { api, bytes, directZip }
}

async function assertBlocked(api: Addons) {
  await assert.rejects(api.download('profile'), /不一致|中断/)
  await assert.rejects(api.download('direct'), /不一致|中断/)
  const snapshot = await api.snapshot()
  assert.equal(snapshot.profile, null)
  assert.equal(snapshot.direct, null)
}

test('demo has the ten locked package versions, resolves cyclic minimums and reads back the r2z', async t => {
  const { addons, opts, plugins, base } = await example(t)
  const first = await addons.snapshot()
  assert.equal(first.mods.length, 10)
  assert.equal(first.profile?.count, 10)
  assert.equal(first.direct, null)
  assert.equal(first.offers.filter(o => o.installable).length, 2)
  assert.deepEqual(first.issues, [])
  assert.equal(first.mods.find(m => m.id === BepInEx)?.version, '5.4.17')
  assert.equal(first.mods.find(m => m.id === Nebula)?.version, '0.9.27')
  await assert.rejects(addons.validate({ type: 'disable', id: 'starfi5h-BulletTime' }), /缺少依赖/)
  await assert.rejects(addons.run({ type: 'remove', id: Api }), /基础组件/)
  await Promise.all(
    [Nebula, Api, 'starfi5h-NebulaCompatibilityAssist'].map(n =>
      rename(path.join(plugins, n), path.join(base, n))
    )
  )
  const install = { type: 'install', id: Nebula, version: '0.9.27' } as const
  await addons.validate(install)
  assert.equal((await addons.snapshot()).mods.length, 7)
  await addons.run(install)
  assert.deepEqual((await addons.snapshot()).issues, [])
  await writeFile(path.join(plugins, 'DysonControlBridge.dll'), 'not executable')
  await addons.run({ type: 'profile' })
  const { bytes, name } = await addons.download('profile')
  assert.equal(name, 'Dyson-Zhuguang.r2z')
  const files = await unzip(bytes)
  assert.deepEqual([...files.keys()], ['export.r2x'])
  const doc = JSON.parse(files.get('export.r2x')!.toString())
  assert.equal(doc.mods.length, 10)
  assert.deepEqual(
    doc.mods.find((m: { name: string }) => m.name === Nebula),
    { name: Nebula, version: { major: 0, minor: 9, patch: 27 }, enabled: true }
  )
  assert.doesNotMatch(JSON.stringify(doc), /bridge|password|\.key|\.cfg/i)
  await addons.run({ type: 'profile' })
  assert.equal(sha((await addons.download('profile')).bytes), sha(bytes))
  const liveStyle = new Addons({ ...opts, dataDir: path.join(base, 'fresh'), demo: false })
  await liveStyle.init()
  const actual = await liveStyle.snapshot()
  assert.equal(actual.mods.find(m => m.id === optional)?.side, 'unknown')
  assert.equal(actual.mods.find(m => m.id === Nebula)?.locked, null)
  await assert.rejects(liveStyle.run({ type: 'profile' }), /待确认/)
})

test('install, confirm side per version, pin, upgrade, downgrade by restore, remove with backup and recover after restart', async t => {
  const { addons, opts, plugins } = await example(t)
  await addons.run(release)
  const file = path.join(plugins, extra, 'OrbitNotes.dll')
  const initial = await readFile(file)
  await assert.rejects(addons.run({ type: 'profile' }), /待确认/)
  await addons.run({ type: 'side', id: extra, side: 'server' })
  await addons.run({ type: 'profile' })
  assert.equal((await addons.snapshot()).profile?.count, 10)
  await addons.run({ type: 'pin', id: extra, locked: true })
  const fresh = new Addons(opts)
  await fresh.init()
  const upgrade = { ...release, version: '1.1.0' }
  await assert.rejects(fresh.validate(upgrade), /锁定|版本锁/)
  await assert.rejects(fresh.run({ type: 'remove', id: extra }), /锁定/)
  assert.equal((await fresh.snapshot()).mods.find(m => m.id === extra)?.locked, '1.0.0')
  await fresh.run({ type: 'pin', id: extra, locked: false })
  await fresh.run(upgrade)
  const changed = await fresh.snapshot()
  assert.equal(changed.mods.find(m => m.id === extra)?.side, 'unknown')
  assert.equal(changed.profile, null)
  await assert.rejects(fresh.download('profile'), /不一致/)
  const back = changed.changes[0]!
  assert.equal(back.restorable, true)
  await fresh.run({ type: 'restore', id: back.id })
  assert.deepEqual(await readFile(file), initial)
  assert.equal((await fresh.snapshot()).mods.find(m => m.id === extra)?.side, 'server')
  await fresh.run({ type: 'remove', id: extra })
  assert.equal(await stat(file), undefined)
  const again = new Addons(opts)
  await again.init()
  const history = (await again.snapshot()).changes
  assert.equal(history.find(c => c.id === back.id)?.restorable, false)
  await again.run({ type: 'restore', id: history[0]!.id })
  assert.deepEqual(await readFile(file), initial)
})

test('the reviewed archive digest remains bound to both maintenance checks', async t => {
  const { addons, plugins } = await example(t)
  const before = await treeHash(plugins)
  const offer = (await addons.snapshot()).offers.find(o => o.id === extra && o.version === release.version)!
  const stale = { ...release, sha256: '0'.repeat(64) }
  assert.equal(addonActionSchema.safeParse({ ...release, sha256: 'not-a-hash' }).success, false)
  await assert.rejects(addons.validate(stale), /摘要已变化/)
  await assert.rejects(addons.run(stale), /摘要已变化/)
  assert.equal(await treeHash(plugins), before)
  const approved = { ...release, sha256: offer.sha256! }
  await addons.validate(approved)
  await addons.run(approved)
  assert.notEqual(await treeHash(plugins), before)
})

test('disabled files leave the plugin search tree, export changes, and externally edited files are never overwritten on rollback', async t => {
  const { addons, opts, plugins } = await example(t)
  const initial = (await addons.download('profile')).bytes
  const { api } = await directTemplate(opts, initial)
  await addons.run({ type: 'disable', id: optional })
  assert.equal(await stat(path.join(plugins, optional)), undefined)
  assert.ok(await stat(path.join(opts.gameDir, '.dyson-addons', 'inactive', optional)))
  await addons.run({ type: 'profile' })
  const disabled = await addons.snapshot()
  assert.equal(disabled.profile?.count, 9)
  assert.notEqual(disabled.profile?.sha256, sha(initial))
  await addons.run({ type: 'enable', id: optional })
  const snapshot = await api.snapshot()
  assert.equal(snapshot.profile?.stale, false)
  assert.equal(snapshot.profile?.sha256, sha(initial))
  assert.equal(snapshot.direct?.count, 10)
  assert.deepEqual((await api.download('profile')).bytes, initial)
  await writeFile(path.join(plugins, optional, 'external.txt'), 'external')
  await assert.rejects(addons.run({ type: 'restore', id: snapshot.changes[0]!.id }), /已被其他操作修改/)
  await addons.run({ type: 'side', id: 'starfi5h-BulletTime', side: 'server' })
  await assert.rejects(addons.run({ type: 'profile' }), /客户端缺少依赖/)
  await assertBlocked(api)
})

test('configuration exposes typed fields only, retains BOM and secrets locally, enforces bounds and revision, and restores the previous file', async t => {
  const { addons, config, ledger } = await example(t)
  const sample =
    '\uFEFF' +
    (await readFile(config, 'utf8')).replace('ServerPassword = ', 'ServerPassword = private-value') +
    '\r\n[Credentials]\r\nAuthCode = 12345\r\n[UI]\r\nContent = private-value\r\n# Acceptable values: Quiet, Loud\r\nMode = Quiet\r\n'
  await writeFile(config, sample)
  const view = await addons.config('nebula.cfg')
  assert.notEqual(view.revision, sha(sample))
  assert.doesNotMatch(JSON.stringify(view), /private-value|Password|AuthCode|12345|Content/)
  assert.equal(view.fields.find(f => f.key === 'MaxMessages')?.max, 200)
  const action = {
    type: 'config',
    file: 'nebula.cfg',
    revision: view.revision,
    changes: [{ section: 'Chat', key: 'MaxMessages', value: '100' }]
  } as const
  const good = { ...action, changes: [...action.changes] }
  await assert.rejects(
    addons.validate({ ...good, changes: [{ section: 'Server', key: 'ServerPassword', value: 'bad' }] }),
    /不允许/
  )
  await assert.rejects(
    addons.validate({ ...good, changes: [{ section: 'Chat', key: 'MaxMessages', value: '300' }] }),
    /范围/
  )
  await assert.rejects(
    addons.validate({ ...good, changes: [{ section: 'UI', key: 'Mode', value: 'Other' }] }),
    /可选/
  )
  assert.equal(
    addonActionSchema.safeParse({ ...good, changes: [{ section: 'Chat', key: 'Mode', value: 'a\nb' }] })
      .success,
    false
  )
  await addons.validate(good)
  await addons.run(good)
  await assert.rejects(addons.run(good), /已更改/)
  assert.equal(await readFile(config, 'utf8'), sample.replace('Messages = 80', 'Messages = 100'))
  const snap = await addons.snapshot()
  assert.doesNotMatch(
    JSON.stringify(snap) + (await readFile(ledger, 'utf8')),
    /private-value|AuthCode|ServerPassword/
  )
  await addons.run({ type: 'restore', id: snap.changes[0]!.id })
  assert.equal(await readFile(config, 'utf8'), sample)
  await assert.rejects(addons.config('../nebula.cfg'))
})

test('refreshes the version table and count without changing DLL instructions or the template', async t => {
  const { addons, opts } = await example(t)
  const full = (await unzip((await addons.download('profile')).bytes)).get('export.r2x')!
  type Entry = { name: string; version: { major: number; minor: number; patch: number } }
  const doc = JSON.parse(full.toString()) as { mods: Entry[] }
  const prior = { ...doc, mods: doc.mods.slice(3) }
  const old = await zip({ 'export.r2x': JSON.stringify(prior) })
  const notes = (mods: Entry[]) =>
    [
      '\uFEFFGame 0.10.35.29659',
      '等待 ' + mods.length + ' 个模组和依赖安装完成。',
      '版本清单',
      'Zhuguang Direct   1.0.0   手动安装',
      ...mods.map(({ name, version: v }) => name + '   ' + [v.major, v.minor, v.patch].join('.')),
      '',
      'ZhuguangDirect.dll SHA-256',
      sha(Buffer.from('illustrative')),
      ''
    ].join('\r\n')
  const { api, bytes, directZip } = await directTemplate(opts, old, { '先读我.txt': notes(prior.mods) })
  const files = await unzip((await api.download('direct')).bytes)
  assert.equal(files.get('先读我.txt')!.toString(), notes(doc.mods))
  assert.deepEqual((await unzip(files.get(r2z)!)).get('export.r2x'), full)
  assert.deepEqual(await readFile(directZip), bytes)
  const damaged = await directTemplate(opts, old, {
    '先读我.txt': notes(prior.mods).replace(prior.mods[0]!.name, 'Other-Name')
  })
  await assert.rejects(damaged.api.download('direct'), /不一致/)
  assert.deepEqual((await damaged.api.download('profile')).bytes, (await addons.download('profile')).bytes)
})

test('a download overlapping a mod change never returns the previous client list', async t => {
  const { addons } = await example(t)
  const pending = assert.rejects(addons.download('profile'), /变更|不一致/)
  const change = addons.run({ type: 'disable', id: optional })
  await assert.rejects(addons.download('profile'), /正在变更/)
  await Promise.all([pending, change])
  assert.equal((await addons.snapshot()).profile?.count, 9)
})

test('first downloads and snapshots reflect client changes without writing files or history', async t => {
  const { addons, opts, base } = await example(t)
  const before = await treeHash(base)
  const initial = (await addons.download('profile')).bytes
  assert.equal(await treeHash(base), before)
  const manifest = (await unzip(initial)).get('export.r2x')!
  const doc = JSON.parse(manifest.toString()) as { mods: { name: string }[] }
  assert.equal(doc.mods.length, 10)
  const reduced = { ...doc, mods: doc.mods.filter(m => m.name !== optional) }
  assert.equal(reduced.mods.length, 9)

  // Different whitespace makes rebuilding an already matching template observable.
  const cfg = Buffer.from('[Server]\r\nServerPassword = \r\nLastIP = example.org\r\n')
  const inner = await zip({ 'export.r2x': JSON.stringify(doc), 'config/nebula.cfg': cfg })
  const {
    api,
    bytes: template,
    directZip
  } = await directTemplate(opts, inner, {
    [directDll]: Buffer.from([0, 255, 1, 127]),
    'ZhuguangDirect.cs': '// Example source\r\n'
  })
  const preserved = await unzip(template)
  preserved.delete(r2z)

  async function check(expected: typeof doc) {
    const unchanged = await treeHash(base)
    const direct = await api.download('direct')
    const profile = await api.download('profile')
    const view = await api.snapshot()
    for (const [info, download] of [
      [view.profile, profile],
      [view.direct, direct]
    ] as const) {
      assert.equal(info?.count, expected.mods.length)
      assert.equal(info?.stale, false)
      assert.equal(info?.size, download.bytes.length)
      assert.equal(info?.sha256, sha(download.bytes))
    }
    const outer = await unzip(direct.bytes)
    const nested = await unzip(outer.get(r2z)!)
    outer.delete(r2z)
    assert.deepEqual(outer, preserved)
    assert.deepEqual(nested.get('config/nebula.cfg'), cfg)
    assert.equal(nested.size, 2)
    const plain = await unzip(profile.bytes)
    assert.deepEqual([...plain.keys()], ['export.r2x'])
    for (const files of [plain, nested]) {
      assert.deepEqual(JSON.parse(files.get('export.r2x')!.toString()), expected)
    }
    assert.equal(await treeHash(base), unchanged)
    return direct.bytes
  }
  assert.deepEqual(await check(doc), template)
  await addons.run({ type: 'disable', id: optional })
  const updated = await check(reduced)
  assert.notEqual(sha(updated), sha(template))
  assert.deepEqual((await api.download('direct')).bytes, updated)
  await addons.run({ type: 'enable', id: optional })
  assert.deepEqual(await check(doc), template)
  await addons.run({ type: 'side', id: optional, side: 'server' })
  assert.deepEqual(await check(reduced), updated)
  await addons.run({ type: 'side', id: optional, side: 'client' })
  assert.deepEqual(await check(doc), template)
  assert.deepEqual(await readFile(directZip), template)
})

test('direct templates must pass hash, member, manifest and credential checks before refresh', async t => {
  const { addons, opts } = await example(t)
  await addons.run({ type: 'profile' })
  const profile = (await addons.download('profile')).bytes
  const manifest = (await unzip(profile)).get('export.r2x')!
  async function withArchive(config: string, extras: Record<string, string> = {}) {
    const inner = await zip({ 'export.r2x': manifest, 'config/nebula.cfg': config })
    return directTemplate(opts, inner, extras)
  }
  const { api: good, directZip } = await withArchive('[Server]\nServerPassword = \nLastIP = example.org\n')
  assert.equal((await good.snapshot()).direct?.count, 10)
  assert.equal((await good.download('direct')).name, 'Dyson-Zhuguang.zip')
  await assert.rejects(new Addons({ ...opts, directZip }).download('direct'), /SHA-256/)
  await addons.run({ type: 'disable', id: optional })
  await good.download('direct')
  const { api: secret } = await withArchive('[Server]\nServerPassword = private-value\n')
  await assert.rejects(secret.download('direct'), /凭据/)
  await assert.rejects(good.download('direct'), /校验值/)
  const blocked = await good.snapshot()
  assert.equal(blocked.direct, null)
  assert.equal(blocked.profile?.count, 9)
  const { api: bridged } = await withArchive('', { 'BepInEx/plugins/DysonControlBridge.dll': 'denied' })
  await assert.rejects(bridged.download('direct'), /成员/)
  const { api: leaked } = await withArchive('', { 'ZhuguangDirect.cs': 'password = "private-value"' })
  await assert.rejects(leaked.download('direct'), /受保护/)
  const hidden = await zip({ 'export.r2x': manifest, 'config/extra.cfg': 'blocked' })
  await assert.rejects((await directTemplate(opts, hidden)).api.download('direct'), /额外文件/)
  const invalid = await zip({ 'export.r2x': '{}' })
  await assert.rejects((await directTemplate(opts, invalid)).api.download('direct'))
  const forbidden = await zip({ 'export.r2x': manifest.toString().replace(optional, 'dyson-control') })
  await assert.rejects((await directTemplate(opts, forbidden)).api.download('direct'), /桥接/)
})

test('a corrupt update, a blocked archive, a directory junction and untrusted paths cannot replace active files', async t => {
  const { addons, opts, plugins, base } = await example(t)
  await addons.run(release)
  const dll = path.join(plugins, extra, 'OrbitNotes.dll'),
    original = await readFile(dll)
  const archive = path.join(opts.packagesDir, extra + '-1.1.0.zip')
  await writeFile(archive, 'bogus')
  const upgrade = { ...release, version: '1.1.0' }
  await assert.rejects(addons.validate(upgrade), /校验/)
  await assert.rejects(addons.run(upgrade), /校验/)
  const blocked = await zip({
    'manifest.json': JSON.stringify({
      name: 'OrbitNotes',
      version_number: '1.1.0',
      dependencies: [BepInEx + '-5.4.17']
    }),
    'plugins/OrbitNotes.dll': 'inactive',
    'config/credentials.cfg': 'blocked'
  })
  await writeFile(archive, blocked)
  const catalog = path.join(opts.packagesDir, 'catalog.json')
  const doc = JSON.parse(await readFile(catalog, 'utf8'))
  doc.packages.at(-1).sha256 = sha(blocked)
  await writeFile(catalog, JSON.stringify(doc))
  await assert.rejects(addons.run(upgrade), /受保护/)
  assert.deepEqual(await readFile(dll), original)
  assert.equal(addonActionSchema.safeParse({ ...release, id: '../package' }).success, false)
  const other = path.join(base, 'other')
  await mkdir(other)
  const junction = path.join(plugins, 'Example-Linked')
  try {
    await symlink(other, junction, 'junction')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err
    t.diagnostic('This sandbox denies junction creation. Simulating the junction attribute only.')
    await mkdir(junction)
    const target = await lstat(junction)
    const proto = Object.getPrototypeOf(target)
    const originalCheck = target.isSymbolicLink
    t.mock.method(proto, 'isSymbolicLink', function (this: typeof target) {
      return (this.dev === target.dev && this.ino === target.ino) || originalCheck.call(this)
    })
  }
  await assert.rejects(addons.run({ type: 'profile' }), /链接/)
  assert.deepEqual(await readdir(other), [])
})

test('multi-package transaction rolls back an injected late write failure and recovers a persisted interruption explicitly', async t => {
  const { addons, opts, ledger, plugins } = await example(t)
  const history = new History(opts)
  const real = history.file.bind(history)
  let written = false
  const writeFailure = t.mock.method(history, 'file', async (...args: Parameters<History['file']>) => {
    if (!written && args[1] === 'appuns-DSPStarMapMemo' && !(await stat(path.join(plugins, optional)))) {
      written = true
      throw new Error('模拟中途写入失败')
    }
    return real(...args)
  })
  await assert.rejects(
    history.transact(await history.state(), optional, 'failure', [
      { target: optional, from: 'plugins', to: 'inactive' },
      { target: 'appuns-DSPStarMapMemo', from: 'plugins', to: 'inactive' }
    ]),
    /模拟中途写入失败/
  )
  writeFailure.mock.restore()
  assert.ok(written)
  assert.ok(await stat(path.join(plugins, optional)))
  assert.equal((await history.state()).pending, null)
  await addons.run({ type: 'disable', id: optional })
  const { api } = await directTemplate(opts, (await addons.download('profile')).bytes)
  await api.download('direct')
  const persisted = await history.state()
  persisted.pending = persisted.changes.shift()!
  await writeFile(ledger, JSON.stringify(persisted))
  await assertBlocked(api)
  const reboot = new Addons(opts)
  await reboot.init()
  assert.equal(await stat(path.join(plugins, optional)), undefined)
  await assert.rejects(reboot.assertReady(), /未完成/)
  await assert.rejects(reboot.run({ type: 'profile' }), /中断/)
  await reboot.run({ type: 'restore', id: persisted.pending.id })
  await reboot.assertReady()
  const recovered = await api.snapshot()
  assert.equal(recovered.profile?.count, 10)
  assert.equal(recovered.direct?.count, 10)
  assert.ok(await stat(path.join(plugins, optional)))
  assert.equal((await history.state()).pending, null)
})

test('discovery uses the fixed DSP community, never forwards the search term or enables untrusted installs', async t => {
  const { addons } = await example(t)
  const request = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://thunderstore.io/c/dyson-sphere-program/api/v1/package/')
    return Response.json([
      {
        full_name: 'Example-OrbitNotes',
        versions: [{ name: 'OrbitNotes', version_number: '1.2.0', dependencies: [BepInEx + '-5.4.17'] }]
      }
    ])
  })
  const result = await addons.discover('OrbitNotes')
  assert.equal(result[0]?.installable, false)
  assert.equal(result[0]?.version, '1.2.0')
  assert.equal((await addons.discover('not-present')).length, 0)
  assert.equal(request.mock.callCount(), 1)
  await assert.rejects(addons.run({ type: 'install', id: 'Example-OrbitNotes', version: '1.2.0' }), /清单/)
})
