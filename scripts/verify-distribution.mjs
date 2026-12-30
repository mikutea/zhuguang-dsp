// Run outside the signing process. Also suitable for a fresh download of all assets.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join, resolve, basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { version } from '../shared/contracts.ts'
import { unzip } from '../server/addons/archive.ts'
import { read, safe, sha } from '../server/addons/files.ts'
import { inspectSiteArchive } from '../server/siteArchive.ts'
import { inspectSlot, stageSlot } from '../server/upgrades/slots.ts'
import { maxEnvelope, verifyAsset, verifyStable } from '../server/upgrades/stable.ts'
import { legacyBuildVersion, parseLauncherLedger } from './launcher-build.mjs'

assert.equal(process.argv.length, 3, 'Pass a fresh directory containing exactly the five release assets')
const source = resolve(process.argv[2])
const proof = await read(await safe(source, 'zhuguang-stable.json'), maxEnvelope)
const info = verifyStable(proof)
assert.equal(info.version, version)
const expected = Object.values(info.assets).map(asset => asset.name)
expected.push('zhuguang-stable.json', 'SHA256SUMS.txt')
assert.deepEqual((await readdir(source)).sort(), expected.sort())
const checks = []
for (const [kind, asset] of Object.entries(info.assets)) {
  const raw = await read(await safe(source, asset.name), asset.size)
  verifyAsset(asset, raw)
  checks.push(asset.sha256 + '  ' + asset.name)
  if (kind === 'host') {
    const local = resolve(tmpdir())
    const root = await mkdtemp(join(local, 'zg-inspect-'))
    try {
      const ref = await stageSlot(root, proof, raw)
      const slot = await inspectSlot(root, ref)
      const manifest = JSON.parse(slot.files.get('app/package.json'))
      assert.equal(manifest.version, version)
      const built = slot.files.get('app/dist/shared/site.js').toString()
      assert.match(built, /communityRelease = true/)
      const pin = JSON.parse(await readFile(new URL('../shared/update-key.json', import.meta.url)))
      assert(slot.files.get('app/dist/server/upgrades/stable.js').includes(pin.spki))
      console.log('Host', version, slot.files.size, 'verified program files and proofs')
    } finally {
      if (dirname(root) === local && /^zg-inspect-[a-z0-9]{6}$/i.test(basename(root)))
        await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  } else if (kind === 'site') {
    const files = await inspectSiteArchive(raw, version)
    assert(!files.has('site.json'))
    const marker = JSON.parse(files.get('site-template.json'))
    const sequence = parseLauncherLedger(await read(new URL('../launcher/build-sequence.json', import.meta.url), 1024))
    assert.equal(marker.schema, 2)
    assert.equal(sequence.schema, 2)
    assert.equal(sequence.version, version)
    assert.equal(marker.buildVersion, legacyBuildVersion(sequence.legacySerial))
    console.log('Site', version, files.size, 'generic files, no publisher binding')
  } else {
    const files = await unzip(raw, 192 * 1024 ** 2)
    assert.equal(
      files.get('SHA256SUMS.txt').toString().trim(),
      sha(files.get('Zhuguang-LAN.exe')) + '  Zhuguang-LAN.exe'
    )
    assert(![...files.keys()].some(name => /\.(?:zglan|key|dsv|sqlite)$/i.test(name)))
    console.log('LAN', version, files.size, 'verified archive files')
  }
}
checks.push(sha(proof) + '  zhuguang-stable.json')
const list = await read(await safe(source, 'SHA256SUMS.txt'), 2048)
assert.deepEqual(list.toString().trim().split(/\r?\n/).sort(), checks.sort())
console.log('PASS release signature and four checksums')
