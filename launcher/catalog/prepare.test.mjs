import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { main as buildLauncher } from '../../scripts/build-launcher.mjs'
import { legacyBuildVersion } from '../../server/upgrades/stable.ts'
import { Api, BepInEx, Nebula } from '../../server/addons/catalog.ts'
import { buildProfile, unzip, zip } from '../../server/addons/archive.ts'
import { sha } from '../../server/addons/files.ts'
import { checkedOrigin, checkRoutePair, prepare, previewDistribution, releaseFiles, verifyFeed, writeRelease } from './prepare.mjs'

const cli = resolve(import.meta.dirname, '../../scripts/build-launcher.mjs')
const cliCall = (...args) => spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
  encoding: 'utf8', windowsHide: true, timeout: 360000
})

// Inert PE-shaped buffers exercise the server's header checks. No loadable
// assembly, player data, key store, game executable or network is involved.
function inert(label, native = false) {
  const bytes = Buffer.alloc(512)
  bytes.write('MZ')
  bytes.writeUInt32LE(64, 0x3c)
  bytes.write('PE', 64)
  bytes.writeUInt16LE(native ? 0x8664 : 0x14c, 68)
  bytes.writeUInt16LE(0x2000, 86)
  bytes.writeUInt16LE(native ? 0x20b : 0x10b, 88)
  if (!native) bytes.writeUInt32LE(1, 88 + 96 + 14 * 8)
  bytes.write(label, 360)
  return bytes
}

function entryFixture(origin, legacy = false) {
  const slot = sha(Buffer.from(origin)).slice(0, 24)
  const layout = legacy ? [] : ['sites', slot]
  return Buffer.concat([
    inert('entry'),
    Buffer.from('\x01\x00\x12net.zhuguang.entry\x0eZhuguang Entry\x051.2.3\x00\x00'),
    Buffer.from(['ZhuguangLauncher', ...layout, 'entry.ref', origin].join('\0'), 'utf16le')
  ])
}

async function fixture(t, realBepInEx) {
  // Windows TEMP can be an 8.3 alias. Give the CLI a physical private
  // directory without weakening its refusal of redirected key paths.
  const base = await realpath(tmpdir())
  const root = await mkdtemp(join(base, 'launcher-fixture-'))
  t.after(async () => {
    assert.equal(dirname(root), base)
    assert.match(basename(root), /^launcher-fixture-[a-z0-9]{6}$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const write = (name, bytes) => writeFile(join(root, name), bytes)
  const json = (name, obj) => write(name, JSON.stringify(obj))
  const packages = []
  await mkdir(join(root, 'packages'))
  for (const id of [BepInEx, Nebula, Api, 'Demo-Sample']) {
    const core = id === BepInEx
    const name = id.split('-')[1]
    const version = core ? '5.4.17' : '1.0.0'
    const dependencies = core ? [] : [BepInEx + '-5.4.17']
    const file = id + '-' + version + '.zip'
    const manifest = JSON.stringify({ name, version_number: version, dependencies })
    const bytes = core && realBepInEx ? await readFile(realBepInEx) : await zip({
      'manifest.json': manifest,
      ...core ? {
        'BepInExPack/BepInEx/core/BepInEx.dll': inert('core'),
        'BepInExPack/BepInEx/core/BepInEx.Preloader.dll': inert('preloader'),
        'BepInExPack/winhttp.dll': inert('loader', true),
        'BepInExPack/doorstop_config.ini': '[UnityDoorstop]\nenabled=true\ntargetAssembly=BepInEx/core/BepInEx.Preloader.dll\n'
      } : { [name + '.dll']: inert(name) }
    })
    await write('packages/' + file, bytes)
    packages.push({ id, name, version, dependencies, file, sha256: sha(bytes) })
  }
  await json('lock.json', { packages })
  const mods = packages.map(p => ({ ...p, enabled: true, side: 'both', managed: true }))
  const direct = await zip({
    'Dyson-Zhuguang.r2z': await buildProfile(mods),
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': inert('direct')
  })
  await write('direct.zip', direct)
  const config = {
    publicOrigin: 'https://room.example.invalid:9443', packagesDir: 'packages', lockFile: 'lock.json',
    directZip: 'direct.zip', directSha256: sha(direct), passwordHash: 'never-copy-this-test-value'
  }
  await json('config.json', config)
  const extra = packages.at(-1)
  const rules = {
    directVersion: '1.0.2',
    entry: { file: 'ZhuguangEntry.dll', sha256: sha(entryFixture(config.publicOrigin)), version: '1.2.3' },
    entries: [{
      id: extra.id, version: extra.version, archive: extra.sha256,
      patches: [{ file: 'SamplePreloader.dll', sha256: sha(inert('patch')) }],
      variants: [{
        path: 'BepInEx/plugins/Demo-Sample/Sample.dll', original: sha(inert('Sample')),
        hash: sha(inert('translation')), keep: true
      }]
    }]
  }
  await write('ZhuguangEntry.dll', entryFixture(config.publicOrigin))
  await write('SamplePreloader.dll', inert('patch'))
  await json('rules.json', rules)
  return {
    root, json, write, rules, config, packages,
    configFile: join(root, 'config.json'), rulesFile: join(root, 'rules.json')
  }
}

test('self-host accepts only a canonical HTTPS DNS origin', () => {
  for (const url of ['https://room.example.invalid', 'https://room.example.invalid:9443'])
    assert.equal(checkedOrigin(url), url)
  for (const bad of ['http://room.example.invalid', 'https://user@room.example.invalid', 'https://room.example.invalid/',
    'https://example.invalid:0', 'https://example.invalid:443', 'https://example.invalid/path',
    'https://127.0.0.1', 'https://localhost', 'https://[::1]', 'https://Room.example.invalid', 'https://-a.example.invalid',
    'https://room.example.invalid;Extra=bad', 'https://room.example.invalid?data=a'])
    assert.throws(() => checkedOrigin(bad))
})

test('operator key commands generate P-256 once and print only the SPKI fingerprint', async t => {
  const { root } = await fixture(t)
  const key = join(root, 'signing.key')
  const initial = cliCall('keygen', key)
  assert.equal(initial.status, 0, initial.stderr)
  const bytes = await readFile(key)
  const privateKey = createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' })
  assert.equal(privateKey.asymmetricKeyDetails.namedCurve, 'prime256v1')
  const pin = sha(createPublicKey(privateKey).export({ type: 'spki', format: 'der' }))
  assert.equal(initial.stdout.trim(), pin)
  assert.equal(cliCall('fingerprint', key).stdout.trim(), pin)
  assert.notEqual(cliCall('keygen', key).status, 0)
  assert.deepEqual(await readFile(key), bytes)

  const target = join(root, 'key-storage')
  const alias = join(root, 'alias')
  await mkdir(target)
  await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    const rejected = cliCall('keygen', join(alias, 'redirected.key'))
    assert.equal(rejected.status, 1)
    assert.match(rejected.stderr, /不使用目录链接/u)
    assert.deepEqual(await readdir(target), [])
  } finally {
    await unlink(alias)
  }
})

test('operator-selected packages, Direct, Entry and approved variants pass the actual distribution', async t => {
  const { root, configFile, rulesFile, packages, json } = await fixture(t)
  const basic = await prepare(configFile)
  assert.deepEqual([...basic.assets.keys()], ['catalog.json'])
  assert.equal(basic.selected.length, 4)
  assert.equal(JSON.parse(basic.assets.get('catalog.json')).direct, sha(inert('direct')))
  const inputs = await prepare(configFile, rulesFile)
  const files = releaseFiles(inputs, '1.2.3', Buffer.from('isolated archive'))
  assert.equal(files.size, 5)
  assert.ok(!files.has('signing.key'))
  assert.ok(!JSON.stringify([...files]).includes(root))
  const manifests = await verifyFeed(inputs, files, root)
  assert.equal(manifests.length, 6)
  const sample = manifests.find(p => p.id === 'Demo-Sample')
  assert.equal(sample.files.find(f => f.path.includes('/patchers/')).sha256, sha(inert('patch')))
  assert.deepEqual(sample.files.find(f => f.path.endsWith('/Sample.dll')).alternatives, [sha(inert('translation'))])
  assert.equal(manifests.find(p => p.id === 'Zhuguang-Entry').version, '1.2.3')
  assert.equal(manifests.find(p => p.id === 'Zhuguang-Direct').version, '1.0.2')
  assert.equal(manifests.find(p => p.id === 'Zhuguang-Direct').files[0].sha256, sha(inert('direct')))
  for (const version of ['1.2', '1.2.03', '65535.0.0', '1.2.3;Property=no'])
    assert.throws(() => releaseFiles(inputs, version, Buffer.from('content')))
  await assert.rejects(writeRelease(root, files))
  await json('rules.json', { packages: packages.slice(0, 3).map(p => p.file) })
  const selected = await prepare(configFile, rulesFile)
  assert.equal(selected.selected.length, 3)
  const stage = join(root, 'smaller')
  await mkdir(stage)
  assert.equal((await verifyFeed(selected, releaseFiles(selected, '1.0.0', Buffer.from('a')), stage)).length, 4)
  const check = cliCall('check', '--config', configFile, '--rules', rulesFile)
  assert.equal(check.status, 0, check.stderr)
})

test('a reviewed entry DLL must also match this origin, device folder and version', async t => {
  const { config, rules, configFile, rulesFile, json, write } = await fixture(t)
  const run = () => prepare(configFile, rulesFile)
  for (const data of [
    entryFixture(config.publicOrigin, true),
    entryFixture('https://other.example.invalid:9443'),
    entryFixture('https://room.example.invalid')
  ]) {
    await write(rules.entry.file, data)
    await json('rules.json', { ...rules, entry: { ...rules.entry, sha256: sha(data) } })
    await assert.rejects(run, /设备目录不匹配/)
  }
  await write(rules.entry.file, entryFixture(config.publicOrigin))
  await json('rules.json', { ...rules, entry: { ...rules.entry, version: '1.2.2' } })
  await assert.rejects(run, /版本与 ZhuguangEntry\.dll 不一致/)
  await json('rules.json', rules)
  await run()
})

test('an optional LAN pair is tied to one origin, route and pair of reviewed plug-ins', async t => {
  const { root, config, configFile, rulesFile, rules, json, write } = await fixture(t)
  const slot = sha(Buffer.from(config.publicOrigin)).slice(0, 24)
  const marker = value => Buffer.from('zhuguang-lan-v1:' + slot + ':' + value + '!', 'utf16le')
  const route = marker('a'.repeat(64))
  const attribute = (id, name, version = '1.1.0') => Buffer.from('\x01\x00' + String.fromCharCode(id.length) + id +
    String.fromCharCode(name.length) + name + '\x05' + version + '\x00\x00')
  const direct = Buffer.concat([inert('direct'), attribute('org.zhuguang.dsp.direct', 'Zhuguang Direct'), route])
  const entry = Buffer.concat([entryFixture(config.publicOrigin),
    attribute('net.zhuguang.entry', 'Zhuguang Entry'), route])
  const pair = (a, b, version, origin = config.publicOrigin) => checkRoutePair(a, b, origin, version)
  assert.equal(pair(direct, entry), '1.1.0')
  assert.equal(pair(direct, Buffer.concat([attribute('net.zhuguang.entry', 'Zhuguang Entry', '1.1.1'), route])), '1.1.0')
  assert.throws(() => pair(direct, Buffer.concat([attribute('net.zhuguang.entry', 'Zhuguang Entry', '1.1.9'), route])), /清单版本/)
  assert.throws(() => pair(direct, entry, '1.0.2'), /清单版本/)
  assert.throws(() => pair(direct, entry, undefined, 'https://room.example.invalid'), /不属于/)
  assert.throws(() => pair(direct, undefined), /一起编译/)
  assert.throws(() => pair(inert('old'), entry), /一起编译/)
  assert.throws(() => pair(direct, marker('b'.repeat(64))), /一起编译/)
  assert.throws(() => pair(direct, Buffer.concat([entry, marker('b'.repeat(64))])), /标识无效/)
  assert.throws(() => pair(direct, marker('short')), /标识无效/)
  assert.throws(() => pair(direct, route), /清单版本/)
  const items = await unzip(await readFile(join(root, 'direct.zip')), 12 * 1024 * 1024)
  items.set('BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll', direct)
  const archive = await zip(Object.fromEntries(items))
  await write('direct.zip', archive)
  await json('config.json', { ...config, directSha256: sha(archive) })
  await assert.rejects(() => prepare(configFile, rulesFile), /一起编译/)
  await write(rules.entry.file, entry)
  await json('rules.json', { ...rules, directVersion: undefined,
    entry: { ...rules.entry, version: '1.1.0', sha256: sha(entry) } })
  const { assets } = await prepare(configFile, rulesFile)
  const published = JSON.parse(assets.get('catalog.json'))
  assert.equal(published.directVersion, '1.1.0')
  assert.equal(published.entry.version, '1.1.0')
  assert.doesNotMatch(JSON.stringify(published), /zhuguang-lan-/)
})

test('mismatches, duplicate identities, unknown rules and untrusted bytes fail closed', async t => {
  const { root, config, configFile, rulesFile, rules, packages, json, write } = await fixture(t)
  const run = () => prepare(configFile, rulesFile)
  await json('config.json', { ...config, directSha256: '1'.repeat(64) })
  await assert.rejects(run)
  await json('config.json', config)
  await json('lock.json', { packages: packages.slice(1) })
  await assert.rejects(run)
  await json('lock.json', { packages: [...packages, packages[0]] })
  await assert.rejects(run)
  await json('lock.json', { packages })
  await json('rules.json', { ...rules, directVersion: '1.0.2-unverified' })
  await assert.rejects(run)
  await json('rules.json', { ...rules, unexpected: true })
  await assert.rejects(run)
  await json('rules.json', { entries: [{ ...rules.entries[0], archive: '2'.repeat(64) }] })
  await assert.rejects(run)
  await json('rules.json', rules)
  await write('ZhuguangEntry.dll', inert('edited'))
  await assert.rejects(run)
  const selected = await prepare(configFile)
  await write('packages/' + packages[1].file, 'corrupt')
  await assert.rejects(verifyFeed(selected, releaseFiles(selected, '2.1.0', Buffer.from('a')), root))
})

const source = process.env.ZHUGUANG_TEST_BEPINEX
test('offline Windows single-file build, stage, verify, tamper and refuse overwrite', { skip: !source }, async t => {
  const { root, configFile, rulesFile, config } = await fixture(t, resolve(source))
  const key = join(root, 'signing.key')
  const pin = cliCall('keygen', key)
  assert.equal(pin.status, 0, pin.stderr)
  const out = join(root, 'stage')
  const args = ['--config', configFile, '--rules', rulesFile, '--out', out, '--pin', pin.stdout.trim()]
  const sequence = join(root, 'test-sequence.json')
  await writeFile(sequence, JSON.stringify({schema: 1, version: '1.6.3-beta.1', buildVersion: '1.6.5'}))
  await buildLauncher(['build', ...args, '--version', '1.6.3', '--offline'], sequence)
  assert.deepEqual(JSON.parse(await readFile(sequence)), {schema: 2, version: '1.6.3', legacySerial: 4295229441})
  const record = JSON.parse(await readFile(join(out, 'build.json')))
  assert.equal(record.version, '1.6.3')
  assert.equal(record.buildVersion, undefined)
  assert.equal(legacyBuildVersion(record.legacySerial), '1.6.6')
  const dir = join(out, 'launcher-release')
  assert.ok(!(await readdir(dir)).includes('signing.key'))
  const members = await unzip(await readFile(join(dir, 'launcher.zip')), 272 * 1024 ** 2)
  const secret = await readFile(key)
  for (const [name, data] of members) {
    assert.ok(!name.endsWith('.dll') && !name.endsWith('.pdb') && !name.endsWith('.key'))
    assert.ok(!data.includes(secret) && !data.includes(config.passwordHash) && !data.includes(root))
  }
  const verify = cliCall('verify', ...args)
  assert.equal(verify.status, 0, verify.stderr)
  // Use the same test-only key whose public fingerprint the EXE was built with.
  // Neither the server nor the Windows host contacts the network or starts the game.
  const input = await prepare(configFile, rulesFile)
  const archive = await readFile(join(dir, 'launcher.zip'))
  await writeRelease(root, releaseFiles(input, record.version, archive, legacyBuildVersion(record.legacySerial)))
  await writeFile(join(root, 'launcher-release/signing.key'), secret, { flag: 'wx', mode: 0o600 })
  const preview = previewDistribution(input, root)
  const { publicKey } = await preview.status()
  const raw = await preview.manifest()
  const offer = await preview.launcherUpdate(undefined, 'follow')
  await writeFile(join(root, 'spki.der'), Buffer.from(publicKey, 'base64url'))
  await writeFile(join(root, 'manifest.json'), raw)
  await writeFile(join(root, 'offer.json'), offer)
  for (const pkg of JSON.parse(Buffer.from(JSON.parse(raw).payload, 'base64url')).packages)
    await writeFile(join(root, pkg.sha256 + '.zip'), await preview.package(pkg.sha256))
  const dotnet = parameters => {
    const check = spawnSync('dotnet', parameters, { windowsHide: true, encoding: 'utf8', timeout: 120000,
      env: { ...process.env, DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1' } })
    assert.equal(check.status, 0, check.stdout + check.stderr)
    return check.stdout
  }
  const artifacts = join(root, 'artifacts')
  dotnet(['build', resolve(import.meta.dirname, '../offline/Offline.csproj'), '--artifacts-path', artifacts,
    '-c', 'Release', '-p:Version=1.6.2', '-p:RestoreSources=' + root, '-p:NuGetAudit=false', '-p:UpdateKeySHA256=' + pin.stdout.trim()])
  assert.match(dotnet([join(artifacts, 'bin/Offline/release/Offline.dll'), '--feed', root]), /PASS native/)
  assert.notEqual(cliCall('build', ...args, '--version', '1.6.3', '--offline').status, 0)
  assert.notEqual(cliCall('verify', ...args.slice(0, -1), '0'.repeat(64)).status, 0)
  await writeFile(join(dir, 'catalog.json'), '{}')
  assert.notEqual(cliCall('verify', ...args).status, 0)
})
