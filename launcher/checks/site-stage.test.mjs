import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { buildProfile, unzip, zip } from '../../server/addons/archive.ts'
import { fixture, header } from '../../server/addons/fixtures/bootstrap.ts'
import { sha } from '../../server/addons/files.ts'
import { genericSiteArchive } from '../../server/fixtures/siteArchive.ts'
import { assetName, legacySerialFor, spki } from '../../server/upgrades/stable.ts'

const repo = resolve(import.meta.dirname, '../..')
const cli = join(repo, 'scripts/build-launcher.mjs')
const run = (program, ...args) => spawnSync(process.execPath, ['--import', 'tsx', program, ...args], {
  encoding: 'utf8', windowsHide: true, timeout: 30000
})

// A throwaway copy pins a test-only author. The production verifier has no
// environment variable, command line option or caller-supplied trust override.
async function isolatedCli(root, publicKey) {
  const dir = join(root, 'source')
  const write = async (name, body) => {
    const path = join(dir, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body, { flag: 'wx' })
  }
  await write('package.json', '{"type":"module"}')
  await mkdir(join(dir, 'scripts'))
  const program = join(dir, 'scripts/build-launcher.mjs')
  await copyFile(cli, program)
  for (const path of ['server/addons/archive.ts', 'server/addons/files.ts', 'server/siteArchive.ts', 'launcher/catalog/prepare.mjs'])
    await write(path, 'export * from ' + JSON.stringify(pathToFileURL(join(repo, path)).href))
  const source = await readFile(join(repo, 'server/upgrades/stable.ts'), 'utf8')
  assert.equal(source.split(spki).length, 2)
  const fixed = source.replace(spki, publicKey)
  assert.notEqual(fixed, source)
  await write('server/upgrades/stable.ts', fixed)
  await write('node_modules/zod/package.json', '{"type":"module","exports":"./index.js"}')
  await write('node_modules/zod/index.js', 'export * from ' + JSON.stringify(import.meta.resolve('zod')))
  return program
}

async function signedStage(t, version, buildVersion) {
  const { root, paths, form, lock, repo: packagesDir } = await fixture(t)
  const packages = form.candidates.map(row => ({
    ...row, name: row.id.split('-')[1], file: basename(paths.get(row.id))
  }))
  await writeFile(lock, JSON.stringify({ packages }))
  const mods = packages.map(p => ({ ...p, enabled: true, managed: true, side: 'both', locked: null }))
  const direct = await zip({
    'Dyson-Zhuguang.r2z': await buildProfile(mods),
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': header()
  })
  const directZip = join(root, 'direct.zip')
  const config = join(root, 'control.json')
  const publicOrigin = 'https://room.example.invalid:9443'
  const dataDir = join(root, 'data')
  await writeFile(directZip, direct)
  await writeFile(config, JSON.stringify({
    publicOrigin, dataDir, packagesDir, lockFile: lock, directZip, directSha256: sha(direct)
  }))
  const author = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const program = await isolatedCli(root, author.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'))
  const generic = await genericSiteArchive(version, buildVersion)
  const site = join(root, assetName('site', version))
  const manifest = join(root, 'zhuguang-stable.json')
  const assets = Object.fromEntries(['host', 'lan', 'site'].map(kind =>
    [kind, { name: assetName(kind, version), sha256: sha(generic), size: generic.length }]))
  const raw = Buffer.from(JSON.stringify({
    schema: 1, kind: 'zhuguang-stable-win-x64', version, publishedAt: Math.floor(Date.now() / 1000), assets
  }))
  const signature = sign('sha256', raw, { key: author.privateKey, dsaEncoding: 'ieee-p1363' })
  await writeFile(manifest, JSON.stringify({ payload: raw.toString('base64url'), signature: signature.toString('base64url') }))
  await writeFile(site, generic)
  const key = join(root, 'signing.key')
  const pin = run(cli, 'keygen', key)
  assert.equal(pin.status, 0, pin.stderr)
  const publicKey = run(cli, 'public-key', key).stdout.trim()
  assert.equal(sha(Buffer.from(publicKey, 'base64url')), pin.stdout.trim())
  const staged = join(root, 'stage')
  const args = ['--config', config, '--pin', pin.stdout.trim(), '--out', staged]
  const source = ['--manifest', manifest, '--site', site]
  const local = [...args, ...source, '--key-dir', root]
  const remote = [...args, ...source, '--public-key', publicKey]
  return { root, dataDir, program, site, generic, publicOrigin, publicKey, key, staged, args, source, local, remote }
}

test('stage a signed template without a compiler, re-verify and refuse replacement or a changed identity', async t => {
  const version = '1.6.3'
  const { root, dataDir, program, site, generic, publicOrigin, publicKey, key, staged, args, source, local, remote } =
    await signedStage(t, version)
  assert.notEqual(run(cli, 'stage', ...local).status, 0, 'production must reject a test author')
  assert.notEqual(run(program, 'stage', ...args, ...source, '--public-key', 'mismatch').status, 0)
  await writeFile(site, Buffer.concat([generic, Buffer.of(1)]))
  assert.notEqual(run(program, 'stage', ...local).status, 0)
  await assert.rejects(stat(staged), { code: 'ENOENT' })
  await writeFile(site, generic)
  const result = run(program, 'stage', ...local)
  assert.equal(result.status, 0, result.stderr)
  const release = join(staged, 'launcher-release')
  const archive = await readFile(join(release, 'launcher.zip'))
  const record = JSON.parse(await readFile(join(staged, 'build.json')))
  const meta = JSON.parse(await readFile(join(release, 'release.json')))
  assert.equal(record.version, version)
  assert.equal(record.buildVersion, undefined)
  assert.equal(meta.version, version)
  assert.equal(meta.displayVersion, undefined)
  const files = await unzip(archive)
  assert.deepEqual(JSON.parse(files.get('site.json')), { schema: 1, version, origin: publicOrigin, publicKey })
  assert.deepEqual((await readdir(release)).sort(), ['catalog.json', 'launcher.zip', 'release.json'])
  assert.equal(archive.includes(await readFile(key)), false)
  const verified = run(program, 'verify', ...remote)
  assert.equal(verified.status, 0, verified.stderr)
  assert.notEqual(run(program, 'verify', ...args).status, 0, 'missing signed source')
  assert.notEqual(run(program, 'stage', ...local).status, 0, 'existing stage')
  const fresh = join(root, 'another')
  const existing = () => run(program, 'stage', ...local.map(v => v === staged ? fresh : v))
  await mkdir(join(dataDir, 'launcher-access'), { recursive: true })
  await writeFile(join(dataDir, 'launcher-access', 'invites.sqlite'), 'fixture only')
  assert.match(existing().stderr, /已有发行目录/)
  await mkdir(join(dataDir, 'launcher-release'))
  assert.match(existing().stderr, /已有发行目录/)
  await assert.rejects(stat(fresh), { code: 'ENOENT' })
  assert.deepEqual(await readFile(join(release, 'launcher.zip')), archive)
  await writeFile(join(release, 'launcher.zip'), Buffer.from('tampered'))
  assert.notEqual(run(program, 'verify', ...local).status, 0)
})

test('stage and verify a signed stable label independently of its lower numeric build', async t => {
  const version = '2.0.0'
  const buildVersion = '1.6.5'
  const { program, publicOrigin, publicKey, staged, local, remote } = await signedStage(t, version, buildVersion)
  const result = run(program, 'stage', ...local)
  assert.equal(result.status, 0, result.stderr)
  const release = join(staged, 'launcher-release')
  const archive = await readFile(join(release, 'launcher.zip'))
  const files = await unzip(archive)
  assert.deepEqual(JSON.parse(files.get('site.json')), {
    schema: 1, version: buildVersion, origin: publicOrigin, publicKey
  })
  const buildFile = join(staged, 'build.json')
  const releaseFile = join(release, 'release.json')
  const originalBuild = await readFile(buildFile)
  const record = JSON.parse(originalBuild)
  const meta = JSON.parse(await readFile(releaseFile))
  assert.equal(record.version, version)
  assert.equal(record.buildVersion, undefined)
  assert.equal(record.legacySerial, legacySerialFor(buildVersion))
  assert.equal(meta.version, buildVersion)
  assert.equal(meta.displayVersion, version)
  assert.equal(meta.sha256, sha(archive))
  const verify = () => run(program, 'verify', ...remote)
  const verified = verify()
  assert.equal(verified.status, 0, verified.stderr)

  // Neither local record can override the pair authenticated by the author.
  for (const change of [{ version: '2.0.1' }, { legacySerial: undefined }, { buildVersion }, { legacySerial: record.legacySerial + 1 }]) {
    await writeFile(buildFile, JSON.stringify({ ...record, ...change }, null, 2) + '\n')
    assert.equal(verify().status, 1, 'changed build record')
  }
  await writeFile(buildFile, JSON.stringify({ ...record, legacySerial: undefined, buildVersion }))
  assert.equal(verify().status, 0, 'prior release records stay readable')
  await writeFile(buildFile, originalBuild)
  for (const change of [{ displayVersion: '2.0.1' }, { version: '1.6.6' }]) {
    await writeFile(releaseFile, JSON.stringify({ ...meta, ...change }, null, 2) + '\n')
    assert.equal(verify().status, 1, 'changed release metadata')
  }
})
