import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { unzip, zip } from './addons/archive.js'
import { PackageError, sha } from './addons/files.js'
import { genericSiteArchive } from './fixtures/siteArchive.js'
import { bindSiteArchive, bindSiteProgram, inspectSiteArchive, siteTemplate } from './siteArchive.js'

const version = '1.6.3'
const key = (namedCurve = 'prime256v1') =>
  generateKeyPairSync('ec', { namedCurve }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
const identity = { origin: 'https://room.example.invalid:9443', publicKey: key() }
const canonical = (fields: object) => Buffer.from(JSON.stringify(fields) + '\n')

test('a single authenticated template produces distinct site packages with identical executable and notices', async () => {
  const template = await genericSiteArchive(version)
  const original = await inspectSiteArchive(template, version)
  assert.deepEqual(original.get('site-template.json'), canonical({
    schema: 1, kind: 'zhuguang-site-win-x64', version, sha256: sha(original.get('Zhuguang.exe')!)
  }))
  assert.equal(original.has('site.json'), false)
  const issuer = { ...identity, requiresEntry: true, extra: 'fixture-only' }
  const first = await bindSiteArchive(template, issuer, version)
  assert.deepEqual(await bindSiteProgram(template, issuer, version), { archive: first, buildVersion: version })
  assert.deepEqual(first, await bindSiteArchive(template, identity, version))
  for (const site of [identity, { origin: 'https://room.example.invalid', publicKey: key() }]) {
    const result = await bindSiteArchive(template, site, version)
    const files = await unzip(result)
    assert.deepEqual(files.get('site.json'), canonical({ schema: 1, version, ...site }))
    files.delete('site.json')
    assert.deepEqual(files, original)
    if (site !== identity) assert.notDeepEqual(result, first)
    await assert.rejects(bindSiteArchive(result, site, version))
  }
  assert.deepEqual(await unzip(template), original)
})

test('split templates match the public label exactly and bind only the numeric build for existing clients', async () => {
  for (const [label, buildVersion] of [
    [version, '0.0.1'], [version, '0.0.2'], [version, version],
    ['1.6.4-beta.2', '2.0.0'], ['65534.65534.65534-beta.65534', '65534.65534.65534']
  ]) {
    const template = await genericSiteArchive(label, buildVersion)
    const original = await inspectSiteArchive(template, label)
    assert.deepEqual(original.get('site-template.json'), canonical({
      schema: 2, kind: 'zhuguang-site-win-x64', version: label, buildVersion, sha256: sha(original.get('Zhuguang.exe')!)
    }))
    const program = await bindSiteProgram(template, identity, label)
    assert.equal(program.buildVersion, buildVersion)
    assert.deepEqual(await bindSiteArchive(template, identity, label), program.archive)
    const files = await unzip(program.archive)
    assert.deepEqual(files.get('site.json'), canonical({ schema: 1, version: buildVersion, ...identity }))
    files.delete('site.json')
    assert.deepEqual(files, original)
    if (buildVersion !== label) await assert.rejects(bindSiteProgram(template, identity, buildVersion), PackageError)
    await assert.rejects(inspectSiteArchive(template, '1.6.4-beta.1'), PackageError)
  }
})

test('rejects invalid labels, nonnumeric builds and noncanonical or mismatched split markers', async () => {
  const template = await genericSiteArchive(version, '0.0.1')
  const files = Object.fromEntries(await unzip(template))
  const image = files['Zhuguang.exe']
  const marker = files['site-template.json']
  const fields = JSON.parse(marker.toString())
  const reject = async (bytes: Buffer) => {
    const archive = await zip({ ...files, 'site-template.json': bytes })
    await assert.rejects(bindSiteProgram(archive, identity, version), PackageError)
  }
  for (const label of ['1.6', '1.06.3', '65535.0.1', '1.6.3-beta.0', '1.6.3-beta.65535', '1.6.3\n'])
    assert.throws(() => siteTemplate(image, label, '0.0.1'), PackageError)
  for (const buildVersion of ['', '0.0', '0.0.01', '0.0.1.0', '1.6.3-beta.1', '1.65535.0', '0.0.1\n']) {
    assert.throws(() => siteTemplate(image, version, buildVersion), PackageError)
    await reject(canonical({ ...fields, buildVersion }))
  }
  for (const change of [
    { schema: 1 }, { schema: 3 }, { buildVersion: undefined }, { buildVersion: null }, { buildVersion: 1 },
    { kind: 'other' }, { extra: true }, { sha256: '0'.repeat(64) }
  ]) await reject(canonical({ ...fields, ...change }))
  await reject(Buffer.from(marker.toString().replace('{', '{"buildVersion":"2.0.0",')))
  await reject(marker.subarray(0, -1))
  await reject(Buffer.from('{'))
  await reject(Buffer.alloc(1024, 32))
})

test('rejects noncanonical HTTPS origins, ports and untrusted key encodings', async () => {
  const template = await genericSiteArchive(version)
  for (const origin of [
    'http://room.example.invalid', 'https://ROOM.example.invalid', 'https://room.example.invalid/',
    'https://room.example.invalid:443', 'https://room.example.invalid:0', 'https://room.example.invalid:65536',
    'https://room.example.invalid/path', 'https://room.example.invalid#x', 'https://room.example.invalid?x',
    'https://user@room.example.invalid', 'https://localhost', 'https://127.0.0.1', 'https://[::1]',
    'https://room_.example.invalid', 'https://room.example.invalid.', 'not a URL'
  ]) await assert.rejects(bindSiteArchive(template, { ...identity, origin }, version))
  for (const publicKey of ['', identity.publicKey + '=', identity.publicKey + 'AA', 'abc', key('secp384r1')])
    await assert.rejects(bindSiteArchive(template, { ...identity, publicKey }, version))
})

test('rejects wrong release, missing licenses, altered images and unexpected members before binding', async () => {
  const template = await genericSiteArchive(version)
  const files = await unzip(template)
  const check = (bytes: Buffer) => assert.rejects(bindSiteArchive(bytes, identity, version))
  await check(template.subarray(0, 30))
  await assert.rejects(bindSiteArchive(template, identity, '1.6.4'))
  for (const bad of ['1.6', '1.6.3.0', '1.06.3', '65535.0.1', '1.6.3-beta'])
    assert.throws(() => siteTemplate(files.get('Zhuguang.exe')!, bad))
  for (const name of ['site-template.json', '先读我.txt', 'LICENSE.txt', 'licenses/Earth.md', 'Zhuguang.exe']) {
    const copy = new Map(files)
    copy.delete(name)
    await check(await zip(Object.fromEntries(copy)))
  }
  for (const name of ['site.json', 'SITE.JSON', 'Zhuguang.exe', 'zhuguang.exe', 'site-template.json',
    'unexpected.dll', 'signing.key', 'licenses/extra.md'])
    await check(await zip({ ...Object.fromEntries(files), [name]: 'unexpected' }))
})
