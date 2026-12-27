import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { setImmediate as pause } from 'node:timers/promises'
import type { AuthorUpdate } from '../../shared/addons.js'
import { zip, unzip } from './archive.js'
import { approvedCatalog, BepInEx, catalog, sourceUrl, type PackageRecord } from './catalog.js'
import { sha, stat, treeHash } from './files.js'
import { Addons, addonActionSchema, type AddonOptions } from './index.js'

const community = 'https://thunderstore.io/c/dyson-sphere-program/api/v1/package/'
const id = 'Fixture-Clock'
const current = '1.0.0'
const target = '1.2.0'
const note = (title: string, count: number) => 'title=' + title + '\nmode=auto\ncount=' + count + '\n'
const actionFor = (update: AuthorUpdate) => ({
  type: 'follow' as const,
  id: update.id,
  version: update.version,
  sha256: update.sha256!,
  side: update.side === 'both' ? ('both' as const) : ('server' as const),
  approved: true as const,
  review: update.review!
})
// Header-only placeholders for the static DLL architecture check. No executable code.
function inert(version: string) {
  const data = Buffer.alloc(512)
  data.write('MZ')
  data.writeUInt32LE(0x80, 0x3c)
  data.write('PE', 0x80)
  data.writeUInt16LE(0x14c, 0x84)
  data.writeUInt16LE(0x2000, 0x80 + 22)
  data.writeUInt16LE(0x10b, 0x80 + 24)
  data.writeUInt32LE(1, 0x80 + 24 + 96 + 14 * 8)
  data.write(version, 400)
  return data
}
async function release(
  version: string,
  extras: Record<string, string> = {},
  dependencies: string[] = [],
  owner = 'Fixture',
  name = 'Clock'
) {
  const full = owner + '-' + name
  const bytes = await zip({
    'manifest.json': JSON.stringify({ name, version_number: version, dependencies }),
    [name + '.dll']: inert(version),
    'labels.txt': note('Clock', version === current ? 1 : 2),
    ...extras
  })
  const record = {
    id: full,
    name,
    file: full + '-' + version + '.zip',
    version,
    dependencies,
    sha256: sha(bytes)
  }
  const listing = {
    name,
    owner,
    full_name: full,
    is_deprecated: false,
    has_nsfw_content: false,
    versions: [
      {
        name,
        full_name: full + '-' + version,
        version_number: version,
        dependencies,
        is_active: true,
        download_url: sourceUrl(record),
        file_size: bytes.length,
        uuid4: randomUUID()
      }
    ]
  }
  return { bytes, record, listing }
}
async function fixture(t: TestContext, side: 'both' | 'server' = 'server') {
  const root = await mkdtemp(path.join(tmpdir(), 'dyson-author-'))
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.match(path.basename(root), /^dyson-author-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const gameDir = path.join(root, 'game')
  const dataDir = path.join(root, 'data')
  const packagesDir = path.join(root, 'repo')
  const lockFile = path.join(root, 'lock.json')
  const options = { gameDir, dataDir, packagesDir, lockFile }
  const seed = new Addons({ ...options, demo: true })
  await seed.init()
  const repo = (name: string) => path.join(packagesDir, name)
  const plugins = path.join(gameDir, 'BepInEx', 'plugins')
  const live = (name: string) => path.join(plugins, id, name)
  const add = async (pkg: Awaited<ReturnType<typeof release>>) => {
    const original = await catalog(repo('catalog.json'))
    await writeFile(repo(pkg.record.file), pkg.bytes)
    await writeFile(repo('catalog.json'), JSON.stringify({ packages: [...original, pkg.record] }))
    await mkdir(path.join(plugins, pkg.record.id))
    for (const [name, data] of await unzip(pkg.bytes))
      await writeFile(path.join(plugins, pkg.record.id, name), data)
  }
  const old = await release(current)
  await add(old)
  await seed.run({ type: 'side', id, side })
  const directZip = path.join(root, 'direct.zip')
  const direct = await zip({
    'Dyson-Zhuguang.r2z': (await seed.download('profile')).bytes,
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': 'inert'
  })
  await writeFile(directZip, direct)
  const flags = { stopped: false, offline: false, client: true }
  const reviewed: PackageRecord[] = []
  const opts: AddonOptions = {
    ...options,
    demo: false,
    directZip,
    directSha256: sha(direct),
    isStopped: async () => flags.stopped,
    reviewClient: async (pkg, dir, selected, bytes) => {
      if (!flags.client) throw Error('private adapter diagnostic')
      assert.ok(selected.some(p => p.id === pkg.id && p.sha256 === pkg.sha256))
      assert.equal(sha(await readFile(path.join(dir, pkg.file))), pkg.sha256)
      const profile = await unzip((await unzip(bytes)).get('Dyson-Zhuguang.r2z')!)
      const doc = JSON.parse(profile.get('export.r2x')!.toString('utf8'))
      assert.ok(
        doc.mods.some(
          (p: { name: string; version: { minor: number } }) => p.name === pkg.id && p.version.minor === 2
        )
      )
      reviewed.push(pkg)
    }
  }
  const open = async () => {
    const api = new Addons(opts)
    await api.init()
    t.after(() => api.close())
    return api
  }
  const api = await open()
  const upstream = await release(target)
  const servers = { index: [upstream.listing], bytes: upstream.bytes, badRedirect: false }
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    urls.push(url)
    if (flags.offline) throw Error('private network details')
    assert.equal(init?.credentials, 'omit')
    if (url === community) return Response.json(servers.index)
    assert.equal(init?.redirect, 'manual')
    if (servers.badRedirect)
      return new Response(null, { status: 302, headers: { location: 'https://invalid.example/' } })
    return new Response(new Uint8Array(servers.bytes))
  })
  const name = upstream.record.file
  const staged = path.join(dataDir, 'addons', 'follow', name)
  return {
    api,
    opts,
    old,
    upstream,
    root,
    repo,
    live,
    plugins,
    flags,
    reviewed,
    open,
    servers,
    urls,
    staged,
    add
  }
}
async function complete(api: Addons, start = true) {
  if (start) assert.equal(api.checkFollowing().running, true)
  const deadline = performance.now() + 12_000
  while (api.followStatus().running && performance.now() < deadline) await pause()
  const result = api.followStatus()
  assert.equal(result.running, false)
  return result
}

test('automatic check only quarantines, approval binds both trees and digest, upgrade and rollback preserve server edits', async t => {
  const f = await fixture(t)
  const { api, flags, live, repo, urls, upstream, staged, opts, plugins } = f
  await writeFile(live('labels.txt'), note('本服汉化', 1))
  await writeFile(live('local.cfg'), 'Private=local-only')
  const before = await treeHash(plugins),
    originalCatalog = await readFile(repo('catalog.json'))
  const baseline = await treeHash(opts.packagesDir)
  api.checkFollowing()
  const result = await complete(api)
  assert.equal(result.error, null)
  const item = result.updates[0]!
  assert.equal(item.stage, 'staged')
  assert.equal(item.installable, false)
  assert.equal(item.reason, null)
  assert.deepEqual(item.sync, { retained: 1, merged: 1, conflicts: 0 })
  assert.equal(item.sha256, upstream.record.sha256)
  assert.equal(sha(await readFile(staged)), item.sha256)
  assert.match(item.review!, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(result), /本服汉化|local-only|dyson-author-/)
  assert.equal(await treeHash(opts.packagesDir), baseline)
  assert.equal(await treeHash(plugins), before)
  const action = actionFor(item)
  assert.deepEqual((await complete(api)).updates, result.updates)
  assert.deepEqual(urls, [community, sourceUrl(upstream.record)])
  assert.equal(addonActionSchema.safeParse({ ...action, approved: false }).success, false)
  await assert.rejects(api.run({ type: 'install', id, version: target }))
  await assert.rejects(api.validate({ ...action, sha256: 'a'.repeat(64) }), /审核/)
  await assert.rejects(api.validate({ ...action, review: 'b'.repeat(64) }), /审核/)
  await assert.rejects(api.validate({ ...action, side: 'both' }), /审核/)
  await api.validate(action)
  await assert.rejects(api.run(action), /停止/)
  assert.equal(await treeHash(opts.packagesDir), baseline)
  flags.stopped = true
  await writeFile(live('local.cfg'), 'changed after preview')
  await assert.rejects(api.run(action), /变化/)
  await writeFile(live('local.cfg'), 'Private=local-only')
  await writeFile(staged, 'damaged')
  await assert.rejects(api.run(action), /SHA-256/)
  await writeFile(staged, upstream.bytes)
  assert.equal(await treeHash(plugins), before)
  assert.equal(await treeHash(opts.packagesDir), baseline)
  await api.run(action)
  assert.equal(await readFile(live('labels.txt'), 'utf8'), note('本服汉化', 2))
  assert.equal(await readFile(live('local.cfg'), 'utf8'), 'Private=local-only')
  assert.deepEqual(await readFile(live('Clock.dll')), inert(target))
  assert.deepEqual(await readFile(repo('catalog.json')), originalCatalog)
  assert.deepEqual(await catalog(repo(approvedCatalog)), [upstream.record])
  assert.deepEqual(await readFile(repo(upstream.record.file)), upstream.bytes)
  const reopened = await f.open()
  const installed = await reopened.snapshot()
  assert.equal(installed.mods.find(m => m.id === id)?.side, 'server')
  assert.equal(
    (await reopened.clientSources()).selected.some(p => p.id === id),
    false
  )
  assert.equal((await complete(reopened)).updates.length, 0)
  assert.equal(await stat(staged), undefined)
  await reopened.run({ type: 'restore', id: installed.changes[0]!.id })
  assert.equal(await treeHash(plugins), before)
  await assert.rejects(reopened.validate({ type: 'install', id, version: target }), /作者更新/)
  const recheck = (await complete(reopened)).updates[0]!
  assert.equal(recheck.stage, 'approved')
  await reopened.run(actionFor(recheck))
  assert.equal((await catalog(repo(approvedCatalog))).length, 1)
  assert.deepEqual(urls, [community, sourceUrl(upstream.record), community])
})

test('a restart or directory outage preserves an untrusted summary, not install rights, and refresh reuses verified bytes', async t => {
  const { api, open, flags, urls, upstream, staged } = await fixture(t)
  const first = (await complete(api)).updates[0]!
  const restarted = await open()
  assert.equal(restarted.followStatus().updates[0]?.review, null)
  await assert.rejects(restarted.validate(actionFor(first)))
  flags.offline = true
  const offline = await complete(restarted)
  assert.match(offline.error!, /Thunderstore/)
  assert.equal(offline.updates[0]?.sha256, first.sha256)
  assert.doesNotMatch(JSON.stringify(offline), /private/)
  assert.equal(sha(await readFile(staged)), first.sha256)
  flags.offline = false
  const refreshed = (await complete(restarted)).updates[0]!
  assert.ok(refreshed.review)
  assert.deepEqual(urls, [community, sourceUrl(upstream.record), community, community])
  await writeFile(staged, 'other bytes')
  assert.match((await complete(restarted)).updates[0]!.reason!, /摘要/)
  await assert.rejects(restarted.validate(actionFor(refreshed)))
})

test('scheduled checks coalesce, retry after failure, report no updates and stop on close', async t => {
  const { api, urls, flags, old, servers } = await fixture(t)
  servers.index = [old.listing]
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  api.startFollowing()
  api.startFollowing()
  assert.equal(api.followStatus().automatic, true)
  t.mock.timers.tick(3000)
  assert.equal(api.followStatus().running, true)
  const report = await complete(api)
  assert.equal(report.error, null)
  assert.equal(report.matched, 1)
  assert.deepEqual(report.updates, [])
  assert.equal(Date.parse(report.nextAt!) - Date.now(), 6 * 3600_000)
  assert.deepEqual(urls, [community])
  flags.offline = true
  t.mock.timers.tick(6 * 3600_000)
  const offline = await complete(api, false)
  assert.match(offline.error!, /Thunderstore/)
  assert.equal(offline.checkedAt, report.checkedAt)
  assert.equal(Date.parse(offline.nextAt!) - Date.now(), 30 * 60_000)
  flags.offline = false
  t.mock.timers.tick(30 * 60_000)
  assert.equal((await complete(api, false)).error, null)
  await api.close()
  t.mock.timers.tick(7 * 3600_000)
  assert.equal(urls.length, 3)
})

test('both sides require a verified matching release and refuse drifting local overlays or launcher failures', async t => {
  const { api, reviewed, live, flags, repo, upstream } = await fixture(t, 'both')
  await writeFile(live('labels.txt'), note('本服汉化', 1))
  const conflict = (await complete(api)).updates[0]!
  assert.equal(conflict.review, null)
  assert.match(conflict.reason!, /双端/)
  await writeFile(live('labels.txt'), note('Clock', 1))
  const ready = (await complete(api)).updates[0]!
  assert.equal(ready.reason, null)
  assert.equal(reviewed.length, 1)
  const action = actionFor(ready)
  await api.validate(action)
  flags.stopped = true
  flags.client = false
  await assert.rejects(api.run(action), /双端分发/)
  assert.equal(await stat(repo(approvedCatalog)), undefined)
  assert.equal(await stat(repo(upstream.record.file)), undefined)
  flags.client = true
  await api.run(action)
  assert.equal(reviewed.length, 3)
  const selected = (await api.clientSources()).selected.find(p => p.id === id)
  assert.equal(selected?.sha256, upstream.record.sha256)
  assert.equal((await api.snapshot()).mods.find(p => p.id === id)?.side, 'both')
})

test('tampered DLL, lock, overlapping translation, absent baseline and an incompatible dependency block independent approvals', async t => {
  const { api, open, live, old, repo, servers, opts, urls } = await fixture(t)
  await api.run({ type: 'pin', id, locked: true })
  assert.match((await complete(api)).updates[0]!.reason!, /锁定/)
  assert.deepEqual(urls, [community])
  await api.run({ type: 'pin', id, locked: false })
  await writeFile(live('Clock.dll'), 'local patch')
  const patched = (await complete(api)).updates[0]!
  assert.equal(patched.review, null)
  assert.match(patched.reason!, /DLL/)
  await writeFile(live('Clock.dll'), inert(current))
  await writeFile(live('labels.txt'), note('Clock', 9))
  assert.match((await complete(api)).updates[0]!.reason!, /冲突/)
  await writeFile(live('labels.txt'), note('Clock', 1))
  await rename(repo('catalog.json'), opts.lockFile)
  assert.match((await complete(api)).updates[0]!.reason!, /基线/)
  await rename(opts.lockFile, repo('catalog.json'))
  const bad = await release('1.5.0', {}, [BepInEx + '-99.0.0'])
  servers.index = [old.listing, bad.listing]
  servers.bytes = bad.bytes
  const missing = (await complete(await open())).updates[0]!
  assert.equal(missing.review, null)
  assert.match(missing.reason!, /依赖/)
})

test('preloaders and access control remain protected, never distributed or replaced by a followed package', async t => {
  const { api, plugins, urls, servers, add } = await fixture(t)
  const access = path.join(plugins, 'ZhuguangAccess')
  await mkdir(access)
  await writeFile(path.join(access, 'ZhuguangAccess.dll'), 'control fixture')
  for (const [owner, name] of [
    ['Jhosef', 'Essentials'],
    ['CommonAPI', 'CommonAPI']
  ]) {
    const pkg = await release(current, {}, [], owner, name)
    await add(pkg)
    await api.run({ type: 'side', id: pkg.record.id, side: 'both' })
    servers.index.push((await release(target, {}, [], owner, name)).listing)
  }
  const state = await api.snapshot()
  const component = state.mods.find(m => m.id === 'ZhuguangAccess')!
  assert.equal(component.protected, true)
  assert.equal(component.managed, false)
  assert.equal(component.side, 'server')
  assert.equal(state.issues.length, 0)
  assert.ok(!(await api.clientSources()).selected.some(p => p.id === component.id))
  await assert.rejects(api.run({ type: 'disable', id: component.id }))
  const result = await complete(api)
  assert.equal(result.updates.filter(item => item.reason?.includes('补丁')).length, 2)
  assert.equal(urls.length, 2)
  await writeFile(path.join(access, 'unexpected.dll'), 'extra')
  assert.ok((await api.snapshot()).issues.length)
})

test('untrusted archive locations, malformed content and failed downloads confer no trust or file ownership', async t => {
  const { api, open, servers, staged, repo, urls, upstream } = await fixture(t)
  servers.badRedirect = true
  const failed = (await complete(api)).updates[0]!
  assert.equal(failed.stage, 'failed')
  assert.equal(failed.review, null)
  assert.equal(await stat(staged), undefined)
  assert.deepEqual(urls, [community, sourceUrl(upstream.record)])
  servers.badRedirect = false
  servers.bytes = Buffer.alloc(upstream.bytes.length)
  assert.match((await complete(api)).updates[0]!.reason!, /文件头/)
  assert.equal(await stat(staged), undefined)
  const malformed = await release(target, { 'run.js': 'inert' })
  servers.index = [malformed.listing]
  servers.bytes = malformed.bytes
  assert.match((await complete(await open())).updates[0]!.reason!, /脚本/)
  assert.equal(await stat(staged), undefined)
  assert.equal(await stat(repo(approvedCatalog)), undefined)
  const prior = urls.length
  malformed.listing.versions[0]!.download_url = 'https://invalid.example/'
  assert.match((await complete(await open())).updates[0]!.reason!, /下载地址/)
  assert.equal(urls.length, prior + 1)
})
test('same-version metadata replacement stays blocked after another refresh and restart', async t => {
  const { api, servers, open, urls, staged, upstream } = await fixture(t)
  const first = (await complete(api)).updates[0]!
  assert.ok(first.review)
  servers.index[0]!.versions[0]!.uuid4 = randomUUID()
  const next = await open()
  const changed = (await complete(next)).updates[0]!
  assert.match(changed.reason!, /发布标识/)
  assert.equal(changed.review, null)
  assert.match((await complete(next)).updates[0]!.reason!, /发布标识/)
  const restarted = await open()
  assert.match((await complete(restarted)).updates[0]!.reason!, /发布标识/)
  assert.equal(urls.filter(u => u === sourceUrl(upstream.record)).length, 1)
  assert.equal(sha(await readFile(staged)), first.sha256)
})

test('conflicting or unwritable repository fails before touching live files or trusting a candidate', async t => {
  const { api, flags, repo, plugins, upstream } = await fixture(t)
  const action = actionFor((await complete(api)).updates[0]!)
  const before = await treeHash(plugins)
  flags.stopped = true
  await writeFile(repo(upstream.record.file), 'unrelated data')
  await assert.rejects(api.validate(action), /同名/)
  await assert.rejects(api.run(action), /同名/)
  assert.equal(await readFile(repo(upstream.record.file), 'utf8'), 'unrelated data')
  assert.equal(await stat(repo(approvedCatalog)), undefined)
  await rename(repo(upstream.record.file), repo('elsewhere'))
  await mkdir(repo(approvedCatalog))
  await assert.rejects(api.validate(action))
  await assert.rejects(api.run(action))
  assert.equal(await treeHash(plugins), before)
  assert.equal(await stat(repo(upstream.record.file)), undefined)
})

test('a newly running game aborts the final file switch even after archive approval', async t => {
  const { api, flags, opts, repo, plugins } = await fixture(t)
  const action = actionFor((await complete(api)).updates[0]!)
  const before = await treeHash(plugins)
  let observations = 0
  opts.isStopped = async () => ++observations === 1
  flags.stopped = false
  await assert.rejects(api.run(action), /停止/)
  assert.equal((await catalog(repo(approvedCatalog))).length, 1)
  assert.equal(await treeHash(plugins), before)
  assert.equal(
    (await api.snapshot()).changes.some(c => c.summary.includes('已核准并更新')),
    false
  )
})

test('reserved client components, native or malformed DLLs cannot be installed via author review', async t => {
  const { api, servers, open, repo } = await fixture(t)
  for (const name of ['ZhuguangAccess.dll', 'Zhuguang-Entry.dll', 'ZhuguangEntry.dll', 'Clock.dll']) {
    const changed = await release(target, { [name]: 'not a DLL' })
    servers.index = [changed.listing]
    servers.bytes = changed.bytes
    const result = (await complete(name === 'ZhuguangAccess.dll' ? api : await open())).updates[0]!
    assert.equal(result.review, null)
    assert.match(result.reason!, /保护|不兼容/)
  }
  assert.equal(await stat(repo(approvedCatalog)), undefined)
})
test('eleven installed versions do not reopen ZIP baselines during idle checks or status reads', async t => {
  const { api, opts, old, urls, servers, root, live, repo } = await fixture(t)
  servers.index = [old.listing]
  const paths: string[] = []
  const read = fs.readFile
  const hook = t.mock.method(fs, 'readFile', async (...args: Parameters<typeof read>) => {
    const file = String(args[0])
    if (path.dirname(file) === opts.packagesDir) paths.push(file)
    return read(...args)
  })
  syncBuiltinESMExports()
  try {
    const report = await complete(api)
    assert.equal(report.checked, 10) // The loader is maintained separately.
    assert.deepEqual(report.updates, [])
    for (let n = 0; n < 10; n++) api.followStatus()
    assert.deepEqual(paths, [])
    const snapshot = await api.snapshot()
    assert.equal(snapshot.mods.length, 11)
    const installed = new Set(snapshot.mods.map(m => repo(m.id + '-' + m.version + '.zip')))
    assert.deepEqual(
      paths.filter(file => installed.has(file)),
      []
    )
    assert.equal(paths.filter(file => file === repo('catalog.json')).length, 1)
    assert.equal(snapshot.offers.find(o => o.id === BepInEx)?.installable, false)
    // Missing local manifests still require live re-verification of each ZIP.
    await rename(live('manifest.json'), path.join(root, 'clock-manifest.json'))
    await rename(
      path.join(opts.gameDir, 'BepInEx', 'plugins', 'starfi5h-BulletTime', 'manifest.json'),
      path.join(root, 'bullet-manifest.json')
    )
    paths.length = 0
    assert.equal((await complete(api)).checked, 10)
    assert.equal(paths.filter(file => file === repo('catalog.json')).length, 1)
    assert.equal(paths.filter(file => installed.has(file)).length, 2)
    assert.deepEqual(urls, [community])
  } finally {
    hook.mock.restore()
    syncBuiltinESMExports()
  }
})

test('closing a monitor cancels an in-flight public download without publishing or touching the game', async t => {
  const { api, servers, staged, repo, plugins } = await fixture(t)
  const initial = await treeHash(plugins)
  const { promise, resolve } = Promise.withResolvers<void>()
  const request = t.mock.method(globalThis, 'fetch', async (location: string, init: RequestInit) => {
    if (location === community) return Response.json(servers.index)
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      resolve()
    })
  })
  api.startFollowing()
  api.checkFollowing()
  await promise
  await api.close()
  assert.equal(request.mock.callCount(), 2)
  assert.equal(api.followStatus().running, false)
  assert.equal(api.followStatus().nextAt, null)
  assert.equal(await stat(staged), undefined)
  assert.equal(await stat(repo(approvedCatalog)), undefined)
  assert.equal(await treeHash(plugins), initial)
})
