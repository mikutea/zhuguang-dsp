import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { unzip, zip } from './addons/archive.js'
import { genericSiteArchive } from './fixtures/siteArchive.js'
import { bindSiteArchive, inspectSiteArchive, siteTemplate } from './siteArchive.js'

const version = '1.6.3'
const key = (namedCurve = 'prime256v1') =>
  generateKeyPairSync('ec', { namedCurve }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
const identity = { origin: 'https://room.example.invalid:9443', publicKey: key() }

test('a single authenticated template produces distinct site packages with identical executable and notices', async () => {
  const template = await genericSiteArchive(version)
  const original = await inspectSiteArchive(template, version)
  assert.equal(original.has('site.json'), false)
  const issuer = { ...identity, requiresEntry: true, extra: 'fixture-only' }
  const first = await bindSiteArchive(template, issuer, version)
  assert.deepEqual(first, await bindSiteArchive(template, identity, version))
  for (const site of [identity, { origin: 'https://room.example.invalid', publicKey: key() }]) {
    const result = await bindSiteArchive(template, site, version)
    const files = await unzip(result)
    assert.deepEqual(JSON.parse(files.get('site.json')!.toString()), { schema: 1, version, ...site })
    files.delete('site.json')
    assert.deepEqual(files, original)
    if (site !== identity) assert.notDeepEqual(result, first)
    await assert.rejects(bindSiteArchive(result, site, version))
  }
  assert.deepEqual(await unzip(template), original)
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
