import assert from 'node:assert/strict'
import { readFile, readdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { buildProfile, unzip, zip } from './archive.js'
import { bootstrap, verifiedBootstrapMods, verifiedCatalogMods } from './bootstrap.js'
import { Api, approvedCatalog, BepInEx, catalog, Nebula, packageSources } from './catalog.js'
import { sha } from './files.js'
import { fixture, header, support } from './fixtures/bootstrap.js'
import { resolveInstall } from './inventory.js'

test('read-only inspection and blank template supply no usable trust record or automatic confirmation', async t => {
  const f = await fixture(t)
  const initial = await readdir(f.repo)
  const result = await bootstrap(f.check)
  assert.equal(result.candidates.length, 4)
  assert.equal(result.written, null)
  assert.equal(result.digest, undefined)
  assert.match(result.warnings.join(), /引导组件/)
  assert.deepEqual(await readdir(f.root), ['packages'])
  const create = [...f.check, '--template', f.template]
  assert.equal((await bootstrap(create)).written, 'template')
  const blank = JSON.parse(await readFile(f.template, 'utf8'))
  assert.equal(blank.status, 'unverified')
  assert.equal(blank.candidates.length, 4)
  assert.ok(blank.candidates.every((item: { sha256: string }) => item.sha256 === ''))
  await assert.rejects(catalog(f.template), /清单/)
  await assert.rejects(bootstrap([...f.check, '--review', f.template]), /核验记录/)
  await assert.rejects(bootstrap(create), /未覆盖/)
  assert.deepEqual(await readdir(f.repo), initial)
})

test('the confirmed single-version lock works with the installer and profile including a dependency cycle', async t => {
  const f = await fixture(t)
  await writeFile(f.review, JSON.stringify(f.form))
  const report = await bootstrap(f.verify)
  assert.match(report.digest!, /^[a-f0-9]{64}$/)
  await assert.rejects(catalog(f.review), /清单/)
  await assert.rejects(bootstrap(f.publish('a'.repeat(64))), /确认摘要/)
  await assert.rejects(readFile(f.lock), { code: 'ENOENT' })
  const results = await Promise.allSettled([bootstrap(f.publish(report.digest!)), bootstrap(f.publish(report.digest!))])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  const original = await readFile(f.lock)
  assert.equal(sha(original), report.digest)
  await assert.rejects(bootstrap(f.publish(report.digest!)), /未覆盖/)
  const { packages, originals } = await packageSources({
    gameDir: '', dataDir: '', demo: false, packagesDir: f.repo, lockFile: f.lock
  })
  assert.equal(packages.length, 4)
  assert.equal(originals.length, 0)
  const mods = await verifiedBootstrapMods(f.repo, f.lock)
  const plan = resolveInstall(packages.find(p => p.id === Nebula)!, packages,
    mods.filter(m => m.id === BepInEx), { pins: {}, sides: {}, changes: [], pending: null })
  assert.deepEqual(plan.map(pkg => pkg.id).sort(), [Nebula, Api, support].sort())
  const profile = await unzip(await buildProfile(mods))
  assert.deepEqual([...profile.keys()], ['export.r2x'])
  assert.equal(JSON.parse(profile.get('export.r2x')!.toString()).mods.length, 4)
  await f.alter(Api, { 'README.md': 'changed after review' })
  await assert.rejects(verifiedBootstrapMods(f.repo, f.lock), /SHA-256/)
  assert.deepEqual(await readFile(f.lock), original)
})

test('diagnostics check the locked baseline alongside staged and approved versions without promoting them', async t => {
  const f = await fixture(t)
  await writeFile(f.review, JSON.stringify(f.form))
  const { digest } = await bootstrap(f.verify)
  await bootstrap(f.publish(digest!))
  const baseline = await verifiedBootstrapMods(f.repo, f.lock)
  const check = () => verifiedCatalogMods(f.repo, f.lock)
  assert.deepEqual(await check(), baseline)
  const pinned = (await catalog(f.lock)).find(pkg => pkg.id === support)!
  const version = '1.2.0'
  const bytes = await zip({
    'manifest.json': JSON.stringify({ name: pinned.name, version_number: version, dependencies: pinned.dependencies }),
    'FixtureAssist.dll': header()
  })
  const update = { ...pinned, version, file: support + '-' + version + '.zip', sha256: sha(bytes) }
  await writeFile(path.join(f.repo, update.file), bytes)
  await writeFile(path.join(f.repo, approvedCatalog), JSON.stringify({ packages: [update] }))
  const extra = path.join(f.repo, 'catalog.json')
  await writeFile(extra, JSON.stringify({ packages: [pinned] }))
  await writeFile(path.join(f.repo, 'unregistered.zip'), 'not a trusted package')
  const files = await readdir(f.repo)
  assert.deepEqual(await check(), baseline)
  assert.deepEqual(await readdir(f.repo), files)
  await assert.rejects(verifiedBootstrapMods(f.repo, f.lock), /已有生效清单/)
  await assert.rejects(bootstrap(f.check), /已有生效清单/)
  await writeFile(extra, JSON.stringify({ packages: [{ ...pinned, sha256: 'b'.repeat(64) }] }))
  await assert.rejects(check(), /多个校验值/)
  await writeFile(extra, JSON.stringify({ packages: [{ ...update, dependencies: [] }] }))
  await assert.rejects(check(), /冲突/)
  await writeFile(extra, '{}')
  await assert.rejects(check(), /清单无效/)
  await writeFile(extra, JSON.stringify({ packages: [] }))
  await f.alter(support, { 'README.md': 'unreviewed change' })
  await assert.rejects(check(), /SHA-256/)
  await rename(f.paths.get(support)!, path.join(f.root, 'removed.zip'))
  await assert.rejects(check(), /ZIP 文件头/)
})

test('review must match every digest, exact publisher, version, dependency, scope and current ZIP', async t => {
  const f = await fixture(t)
  const [first, ...others] = f.form.candidates
  for (const patch of [
    { status: 'unverified' }, { scope: 'server' }, { community: 'other' }, { candidates: others },
    { candidates: [first, first, ...others.slice(1)] },
    ...[{ id: 'Other-BepInEx' }, { version: '5.4.16' }, { sha256: 'e'.repeat(64) },
      { dependencies: [Api + '-2.1.0'] }, { sha256: '' }]
      .map(value => ({ candidates: [{ ...first, ...value }, ...others] }))
  ]) {
    await writeFile(f.review, JSON.stringify({ ...f.form, ...patch }))
    await assert.rejects(bootstrap(f.verify))
  }
  await writeFile(f.review, JSON.stringify(f.form))
  const report = await bootstrap(f.verify)
  await f.alter(Api, { 'README.md': 'changed before lock' })
  await assert.rejects(bootstrap(f.publish(report.digest!)), /SHA-256/)
  await assert.rejects(readFile(f.lock), { code: 'ENOENT' })
})

test('bootstrap refuses incompatible or missing core components, scripts, duplicate DLLs and ambiguous versions', async t => {
  const f = await fixture(t)
  await f.alter(Api, { 'NebulaAPI.dll': 'not a managed assembly' })
  await assert.rejects(bootstrap(f.check), /架构/)
  await f.alter(Api, { 'NebulaAPI.dll': header(), 'nested/Launch.ps1': 'fixture' })
  await assert.rejects(bootstrap(f.check), /保护/)
  await f.alter(Api, { 'NebulaModel.dll': header() })
  await assert.rejects(bootstrap(f.check), /同名/)
  await f.alter(Api, {
    'manifest.json': JSON.stringify({ name: Api.split('-')[1], version_number: '2.1.0', dependencies: [BepInEx + '-5.5.0'] })
  })
  await assert.rejects(bootstrap(f.check), /至少 5\.5\.0/)
  await f.alter(Api, {})
  await f.alter(BepInEx, { 'BepInExPack/doorstop_config.ini': 'enabled=true\ntargetAssembly=redirect.dll' })
  await assert.rejects(bootstrap(f.check), /预加载器/)
  await f.alter(BepInEx, {})
  await rename(f.paths.get(Api)!, path.join(f.root, 'removed.zip'))
  await assert.rejects(bootstrap(f.check), /基础组件/)
  await writeFile(path.join(f.repo, support + '-9.0.0.zip'), 'conflicting version')
  await assert.rejects(bootstrap(f.check), /多个版本/)
})

test('local-only bootstrap rejects game paths, remote paths, existing catalog, and unknown flags', async t => {
  const f = await fixture(t)
  for (const args of [
    ['check', '--repo', '../relative'], ['check', '--repo', '//example.com/remote'],
    [...f.check, '--url', 'https://example.com'], [...f.check, '--repo', f.repo],
    [...f.check, '--template', path.join(f.repo, 'catalog.json')],
    [...f.check, '--template', path.join(f.repo, 'review.json')],
    [...f.check, '--template', path.join(f.root, 'dsp-mod-lock.json')],
    ['lock', '--repo', f.repo, '--out', f.lock]
  ]) await assert.rejects(bootstrap(args))
  const local = path.join(f.repo, 'catalog.json')
  await writeFile(local, '{}')
  await assert.rejects(bootstrap(f.check), /已有生效清单/)
  assert.equal(await readFile(local, 'utf8'), '{}')
  await writeFile(path.join(f.root, 'DSPGAME.exe'), 'fixture only')
  await assert.rejects(bootstrap(f.check), /游戏目录/)
})
