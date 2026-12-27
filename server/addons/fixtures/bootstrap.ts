import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { zip } from '../archive.js'
import { Api, BepInEx, Nebula } from '../catalog.js'
import { exampleLoader } from '../demo.js'
import { sha } from '../files.js'

// Minimal header markers only. No executable sections or game binaries.
export function header(native = false) {
  const bytes = Buffer.alloc(512)
  bytes.write('MZ')
  bytes.writeUInt32LE(0x80, 0x3c)
  bytes.write('PE', 0x80)
  bytes.writeUInt16LE(native ? 0x8664 : 0x14c, 0x84)
  bytes.writeUInt16LE(0x2000, 0x80 + 22)
  bytes.writeUInt16LE(native ? 0x20b : 0x10b, 0x80 + 24)
  if (!native) bytes.writeUInt32LE(1, 0x80 + 24 + 96 + 14 * 8)
  return bytes
}

const loader = BepInEx + '-5.4.17'
export const support = 'Fixture-Assist'
const specs: [string, string, string[], string[]][] = [
  [BepInEx, '5.4.17', [], []],
  [Api, '2.1.0', [loader], ['NebulaAPI']],
  [Nebula, '0.9.27', [loader, Api + '-2.1.0', support + '-1.0.0'],
    ['NebulaModel', 'NebulaWorld', 'NebulaNetwork', 'NebulaPatcher', 'websocket-sharp']],
  [support, '1.1.0', [BepInEx + '-5.4.11', Nebula + '-0.9.20'], ['FixtureAssist']]
]

export async function fixture(t: TestContext) {
  const base = await realpath(tmpdir())
  const root = await mkdtemp(path.join(base, 'dyson-bootstrap-'))
  const repo = path.join(root, 'packages')
  const template = path.join(root, 'blank.json')
  const review = path.join(root, 'review.json')
  const lock = path.join(root, 'mod-lock.json')
  const download = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected network access'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(path.dirname(actual), base)
    assert.match(path.basename(actual), /^dyson-bootstrap-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 4 })
    assert.equal(download.mock.callCount(), 0)
  })
  await mkdir(repo)
  const candidates = []
  const paths = new Map<string, string>()
  const sources = new Map<string, Record<string, string | Buffer>>()
  for (const [id, version, dependencies, dlls] of specs) {
    const files: Record<string, string | Buffer> = id === BepInEx ? exampleLoader(version) : {
      'manifest.json': JSON.stringify({ name: id.split('-')[1], version_number: version, dependencies }),
      ...Object.fromEntries(dlls.map(name => [name + '.dll', header()]))
    }
    if (id === BepInEx)
      for (const name of Object.keys(files)) if (name.endsWith('.dll')) files[name] = header(name.endsWith('winhttp.dll'))
    const bytes = await zip(files)
    const file = path.join(repo, id + '-' + version + '.zip')
    await writeFile(file, bytes)
    paths.set(id, file)
    sources.set(id, files)
    candidates.push({ id, version, dependencies, sha256: sha(bytes) })
  }
  const form = { status: 'reviewed', community: 'dyson-sphere-program', scope: 'both', candidates }
  const check = ['check', '--repo', repo]
  const verify = [...check, '--review', review]
  const publish = (digest: string) => ['lock', ...verify.slice(1), '--out', lock, '--confirm', digest]
  const alter = async (id: string, values: Record<string, string | Buffer>) =>
    writeFile(paths.get(id)!, await zip({ ...sources.get(id), ...values }))
  return { root, repo, review, template, lock, paths, form, check, verify, publish, alter }
}
