import assert from 'node:assert/strict'
import { link, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { clientArchive, unzip } from './archive.js'
import { bootstrap, verifiedBootstrapMods } from './bootstrap.js'
import { Api } from './catalog.js'
import { direct } from './direct.js'
import { sha } from './files.js'
import { fixture, header } from './fixtures/bootstrap.js'

async function prepared(t: TestContext) {
  const f = await fixture(t)
  await writeFile(f.review, JSON.stringify(f.form))
  const review = await bootstrap(f.verify)
  await bootstrap(f.publish(review.digest!))
  const dll = path.join(f.root, 'ZhuguangDirect.dll')
  const out = path.join(f.root, 'direct.zip')
  const data = header()
  await writeFile(dll, data)
  const args = (patch: Record<string, string> = {}) =>
    Object.entries({ repo: f.repo, lock: f.lock, dll, sha256: sha(data), out, ...patch })
      .flatMap(([flag, value]) => ['--' + flag, value])
  return { ...f, dll, out, data, args }
}

test('Direct uses exactly the reviewed DLL and matched profile, excludes nearby files and never overwrites', async t => {
  const f = await prepared(t)
  await writeFile(path.join(f.root, 'nebula.cfg'), 'not part of this archive')
  await writeFile(path.join(f.root, 'Other.dll'), header())
  const before = await readdir(f.root)
  const result = await direct(f.args({ sha256: sha(f.data).toUpperCase() }))
  const output = await readFile(f.out)
  assert.deepEqual(result, { directZip: f.out, directSha256: sha(output), count: 4, size: output.length })
  assert.notEqual(result.directSha256, sha(f.data))
  const members = await unzip(output)
  const dll = 'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll'
  assert.deepEqual([...members.keys()].sort(), [dll, 'Dyson-Zhuguang.r2z'].sort())
  assert.deepEqual(members.get(dll), f.data)
  const inner = await unzip(members.get('Dyson-Zhuguang.r2z')!)
  assert.deepEqual([...inner.keys()], ['export.r2x'])
  const profile = JSON.parse(inner.get('export.r2x')!.toString())
  assert.deepEqual(profile.mods.map((m: { name: string }) => m.name).sort(), f.form.candidates.map(m => m.id).sort())
  const mods = await verifiedBootstrapMods(f.repo, f.lock)
  const checked = await clientArchive(mods, { file: f.out, sha256: result.directSha256 })
  assert.deepEqual(checked.bytes, output)
  await assert.rejects(direct(f.args()), /未覆盖/)
  assert.deepEqual(await readFile(f.out), output)
  assert.deepEqual(await readFile(f.dll), f.data)
  assert.deepEqual((await readdir(f.root)).sort(), [...before, 'direct.zip'].sort())
})

test('Direct refuses missing or changed independent evidence, malformed DLLs and stale ZIPs', async t => {
  const f = await prepared(t)
  for (const bad of [
    f.args().slice(0, 6), f.args({ sha256: '' }), f.args({ sha256: 'bad' }),
    f.args({ sha256: '0'.repeat(64) }), f.args({ lock: f.review }),
    f.args({ dll: path.join(f.root, 'Other.dll') }), [...f.args(), '--dll', f.dll],
    [...f.args(), '--url', 'https://example.com']
  ]) await assert.rejects(direct(bad))
  for (const bytes of [header(true), Buffer.from('invalid library')]) {
    await writeFile(f.dll, bytes)
    await assert.rejects(direct(f.args({ sha256: sha(bytes) })), /架构/)
  }
  await writeFile(f.dll, f.data)
  await f.alter(Api, { 'README.md': 'changed since review' })
  await assert.rejects(direct(f.args()), /SHA-256/)
  await assert.rejects(readFile(f.out), { code: 'ENOENT' })
})

test('Direct requires independent non-linked local files and output outside the repository or game', async t => {
  const f = await prepared(t)
  const game = path.join(f.root, 'game')
  await mkdir(game)
  await writeFile(path.join(game, 'DSPGAME.exe'), 'fixture only')
  const rejected: Record<string, string>[] = [
    { dll: 'ZhuguangDirect.dll' }, { dll: '//example.com/share/ZhuguangDirect.dll' },
    { out: 'relative.zip' }, { out: '//example.com/share/new.zip' },
    { out: path.join(f.root, 'wrong.json') }, { out: path.join(f.repo, 'extra.zip') },
    { out: path.join(game, 'extra.zip') }, { lock: 'lock.json' }
  ]
  for (const patch of rejected) await assert.rejects(direct(f.args(patch)))
  try {
    await link(f.dll, path.join(f.root, 'alias.dll'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    t.diagnostic('The sandbox forbids hard links. Simulate a linked file attribute for this fixture only.')
    const target = await lstat(f.dll)
    const original = target.isSymbolicLink
    t.mock.method(Object.getPrototypeOf(target), 'isSymbolicLink', function (this: typeof target) {
      return (this.dev === target.dev && this.ino === target.ino) || original.call(this)
    })
  }
  await assert.rejects(direct(f.args()), /链接/)
  assert.deepEqual(await readdir(game), ['DSPGAME.exe'])
  await assert.rejects(readFile(f.out), { code: 'ENOENT' })
})
