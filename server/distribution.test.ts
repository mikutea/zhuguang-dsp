import { strict as assert } from 'node:assert'
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { link, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Control } from './control.js'
import { clientFiles, Distribution } from './distribution.js'
import { sha } from './addons/files.js'
import { zip, unzip } from './addons/archive.js'

const pkg = {
  id: 'Demo-Client',
  version: '1.2.3',
  name: 'Client',
  file: 'Demo-Client-1.2.3.zip',
  dependencies: [],
  sha256: '1'.repeat(64)
}
test('player archives exclude bootstrap files, configuration, arbitrary files and game or server components', () => {
  for (const name of [
    'Secret.dsv',
    'config/person.cfg',
    'player.key',
    '../extra.dll',
    'script.ps1',
    'log.log',
    'DysonControlBridge.dll',
    'winhttp.dll',
    'app.exe',
    'profile.server',
    'index.html',
    'core/../test.txt',
    'a.dll.old'
  ]) {
    assert.throws(() =>
      clientFiles(
        pkg,
        new Map([
          ['valid.dll', Buffer.from('fake')],
          [name, Buffer.from('test')]
        ])
      )
    )
  }
})
test('signed player feed serves the exact active packages, invalidates changed downloads, and refuses broken trust', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dyson-distribution-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'launcher-release')
  await mkdir(dir)
  const write = (name: string, data: Buffer | string) => writeFile(join(dir, name), data)
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  await write('signing.key', keys.privateKey.export({ format: 'der', type: 'pkcs8' }))
  const dll = Buffer.from('inert direct')
  const bytes = await zip({
    'manifest.json': JSON.stringify({ name: 'Client', version_number: pkg.version, dependencies: [] }),
    'demo.dll': 'inert'
  })
  await writeFile(join(root, pkg.file), bytes)
  const pack = { ...pkg, sha256: sha(bytes) }
  const direct = await zip({
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': dll,
    'skip.txt': 'not a mod'
  })
  const catalog = JSON.stringify({ direct: sha(dll), entries: [] })
  await write('catalog.json', catalog)
  await write('launcher.zip', 'file')
  await write(
    'release.json',
    JSON.stringify({ version: '1.0.0', size: 4, sha256: sha('file'), catalog: sha(catalog) })
  )
  let generation = 0
  let blocked = false
  const mock = {
    config: { dataDir: root, mode: 'windows', publicOrigin: 'https://example.org', packagesDir: root },
    addons: {
      clientSources: async () => {
        if (blocked) throw Error('not ready')
        return { generation, selected: [pack] }
      },
      distributionRevision: () => generation,
      download: async () => ({ bytes: direct })
    },
    snapshot: () => ({ host: { versions: { game: '1.0.0' } } })
  } as unknown as Control
  const service = new Distribution(mock)
  const { publicKey, count } = await service.status()
  assert.equal(count, 1)
  assert.equal(publicKey, keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'))
  const { payload, signature } = JSON.parse((await service.manifest()).toString())
  const content = Buffer.from(payload, 'base64url')
  assert.ok(
    verify(
      'sha256',
      content,
      { key: keys.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    )
  )
  const data = JSON.parse(content.toString())
  assert.deepEqual(Object.keys(data).sort(), ['expiresAt', 'game', 'issuedAt', 'packages', 'schema'])
  assert.equal(data.expiresAt - data.issuedAt, 300)
  assert.equal(data.packages.length, 2)
  assert.equal(data.packages.find((p: { id: string }) => p.id === 'Zhuguang-Direct').version, '1.0.0')
  for (const item of data.packages) {
    const b = await service.package(item.sha256)
    assert.equal(b.length, item.size)
    assert.equal(sha(b), item.sha256)
    const files = await unzip(b)
    for (const file of item.files) {
      assert.ok(file.path.startsWith('BepInEx/plugins/'))
      assert.equal(sha(files.get(file.path)!), file.sha256)
      assert.ok(!file.path.includes('skip.txt'))
    }
  }
  assert.equal((await service.launcher()).toString(), 'file')
  await write('launcher.zip', 'fail')
  await assert.rejects(service.launcher())
  generation++
  await assert.rejects(service.package(data.packages[0].sha256))
  blocked = true
  await assert.rejects(service.manifest())
  blocked = false
  await writeFile(join(root, pkg.file), 'corrupt')
  await assert.rejects(service.manifest())
  await write('catalog.json', '{}')
  await assert.rejects(service.status())
})

test('launcher channels keep the legacy signed offer, authenticate both labels and follow the next stable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dyson-channels-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'launcher-release')
  await mkdir(dir)
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const origin = 'https://example.invalid'
  const service = new Distribution({ config: { dataDir: root, mode: 'windows', publicOrigin: origin } } as unknown as Control)
  const write = (name: string, value: string | Buffer) => writeFile(join(dir, name), value)
  await write('signing.key', privateKey.export({ format: 'der', type: 'pkcs8' }))
  await write('launcher.zip', 'base')
  await write('release.json', JSON.stringify({ version: '1.6.3', sha256: sha('base'), size: 4, catalog: sha('') }))
  const signedProgram = async (name: string, version: string, displayVersion: string, zip: string) => {
    const payload = Buffer.from(JSON.stringify({
      kind: 'zhuguang-local-program-v1', origin, version, displayVersion, sha256: sha(zip), size: zip.length
    }))
    await write('program-' + sha(zip) + '.zip', zip)
    await write(name, JSON.stringify({ payload: payload.toString('base64url'),
      signature: sign('sha256', payload, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }))
  }
  const inspect = (envelope: { payload: string; signature: string }) => {
    const bytes = Buffer.from(envelope.payload, 'base64url')
    assert.ok(verify('sha256', bytes, { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(envelope.signature, 'base64url')))
    return JSON.parse(bytes.toString())
  }
  const read = async (channel?: 'follow' | 'stable' | 'beta') =>
    inspect(JSON.parse((await service.launcherUpdate(undefined, channel)).toString()))
  await signedProgram('beta-program.json', '1.6.5', '1.6.4-beta.1', 'preview')
  assert.equal((await read('follow')).displayVersion, '1.6.3')
  assert.equal((await read('beta')).displayVersion, '1.6.4-beta.1')
  await service.setDefaultChannel('beta', 'stable', () => {})
  const legacy = await read()
  assert.equal(legacy.version, '1.6.5')
  assert.deepEqual(Object.keys(legacy).sort(), ['expiresAt','issuedAt','kind','origin','schema','sha256','size','version'])
  const channel = await read('follow')
  assert.equal(channel.channel, 'follow')
  assert.equal(channel.defaultChannel, 'beta')
  assert.equal(channel.displayVersion, '1.6.4-beta.1')
  assert.equal(inspect(channel.offer).sha256, legacy.sha256)
  assert.equal((await read('stable')).displayVersion, '1.6.3')
  await assert.rejects(service.launcherUpdate(legacy.sha256, 'stable'), { status: 409 })
  assert.equal((await service.launcherUpdate(legacy.sha256)).toString(), 'preview')
  assert.equal((await service.launcherUpdate(sha('base'), 'stable')).toString(), 'base')
  await signedProgram('active-program.json', '1.6.6', '1.6.4', 'final')
  for (const name of ['stable','beta','follow'] as const) {
    const route = await read(name)
    assert.equal(route.displayVersion, '1.6.4')
    assert.equal(inspect(route.offer).version, '1.6.6')
  }
  await write('beta-program.json', '{}')
  await assert.rejects(read('beta'), { status: 503 })
  assert.equal((await read('stable')).displayVersion, '1.6.4')
})

test('launcher downloads share verified bytes and recheck changed releases, links and keys', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dyson-launcher-update-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'launcher-release')
  await mkdir(dir, { mode: 0o700 })
  const write = (name: string, value: string | Buffer) => writeFile(join(dir, name), value)
  const key = (namedCurve: string) =>
    generateKeyPairSync('ec', { namedCurve }).privateKey.export({ format: 'der', type: 'pkcs8' })
  await write('signing.key', key('prime256v1'))
  const config = { dataDir: root, mode: 'windows', publicOrigin: 'https://example.org' }
  const service = new Distribution({ config } as unknown as Control)
  const publish = async (version: string, file: string) => {
    const sha256 = sha(file)
    await write('launcher.zip', file)
    await write('release.json', JSON.stringify({ version, size: file.length, sha256, catalog: sha('') }))
    return sha256
  }
  const current = await publish('1.2.0', 'test')
  const [first, second] = await Promise.all([
    service.launcherUpdate(current),
    service.launcherUpdate(current)
  ])
  assert.equal(first.toString(), 'test')
  assert.strictEqual(first, second)
  assert.strictEqual(first, await service.launcherUpdate(current))
  assert.strictEqual(first, (await service.publicLauncher()).archive)
  assert.strictEqual(first, (await service.publicLauncher(current)).archive)
  const unavailable = { status: 503, code: 'UNAVAILABLE' }
  await write('launcher.zip', 'fail')
  await assert.rejects(service.launcherUpdate(), unavailable)
  await assert.rejects(service.launcherUpdate(current), unavailable)
  const next = await publish('1.2.1', 'next')
  await assert.rejects(service.launcherUpdate(current), { status: 409, code: 'REFRESH' })
  const signed = JSON.parse((await service.launcherUpdate()).toString())
  const metadata = JSON.parse(Buffer.from(signed.payload, 'base64url').toString())
  assert.equal(metadata.version, '1.2.1')
  assert.equal(metadata.sha256, next)
  assert.equal((await service.launcherUpdate(next)).toString(), 'next')
  for (const name of ['launcher.zip', 'signing.key', 'release.json']) {
    const alias = join(root, 'alias')
    await link(join(dir, name), alias)
    await assert.rejects(service.launcherUpdate(), unavailable)
    await assert.rejects(service.launcherUpdate(next), unavailable)
    await assert.rejects(service.publicLauncher(next), unavailable)
    await unlink(alias)
  }
  await write('launcher.zip', 'short or long')
  await assert.rejects(service.launcherUpdate(next), unavailable)
  await publish('1.2.1-beta', 'next')
  await assert.rejects(service.launcherUpdate(), unavailable)
  await publish('1.2.1', 'next')
  assert.equal((await service.launcherUpdate(next)).toString(), 'next')
  config.publicOrigin = 'https://example.org/path'
  await assert.rejects(service.launcherUpdate(), unavailable)
  config.publicOrigin = 'https://example.org'
  await write('signing.key', key('secp384r1'))
  await assert.rejects(service.launcherUpdate(), unavailable)
})
