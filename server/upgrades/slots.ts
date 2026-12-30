import { mkdir, mkdtemp, readdir, rename, rm, rmdir, statfs, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { unzip } from '../addons/archive.js'
import { atomic, folder, parseJSON, read, safe, sha, stat } from '../addons/files.js'
import { version } from '../../shared/contracts.js'
import {
  compareVersions,
  displayVersion,
  maxEnvelope,
  maxZip,
  stableVersion,
  verifyAsset,
  verifyStable
} from './stable.js'

const slot = z.strictObject({ version: stableVersion, digest: z.string().regex(/^[0-9a-f]{64}$/) })
const selection = z
  .strictObject({
    base: displayVersion,
    active: slot.nullable(),
    previous: slot.nullable(),
    failed: displayVersion.nullable()
  })
  .refine(({ base, failed }) => failed === null || failed === base || stableVersion.safeParse(failed).success)
export type Slot = z.infer<typeof slot>
export type Selection = z.infer<typeof selection>
export function toVersion(ref: Slot | null) {
  return ref?.version ?? version
}
function slotName(ref: Slot) {
  return 'v' + slot.parse(ref).version + '-' + ref.digest.slice(0, 16)
}
export function workingDir(dataDir: string) {
  return folder(dataDir, 'system-updates')
}
export async function loadSelection(root: string): Promise<Selection> {
  const data = await read(await safe(root, 'selection.json'), 2048)
  const saved = data && selection.parse(parseJSON(data))
  if (saved && saved.base === version) {
    for (const item of [saved.active, saved.previous])
      if (item && compareVersions(item.version, version) <= 0) throw new Error('版本槽位异常。')
    return saved
  }
  // A manual, newer full installation supersedes older slots.
  if (
    saved &&
    (compareVersions(saved.base, version) > 0 ||
      (saved.active && compareVersions(saved.active.version, version) > 0))
  )
    throw new Error('请从上次使用的完整安装包启动，避免覆盖新版本。')
  return { base: version, active: null, previous: null, failed: null }
}
export async function saveSelection(root: string, value: Selection) {
  await atomic(await safe(root, 'selection.json'), JSON.stringify(selection.parse(value)))
}
export async function room(root: string, bytes: number) {
  const info = await statfs(root)
  if (info.bavail * info.bsize < bytes + 512 * 1024 ** 2) throw new Error('更新空间不足。')
}

const required = [
  'package.json',
  'package-lock.json',
  'dist/server/index.js',
  'dist/shared/contracts.js',
  'dist/web/index.html',
  'node_modules/fastify/package.json'
]
const contents = z.object({
  name: z.literal('dyson-control'),
  version: stableVersion,
  schema: z.literal(1),
  files: z.array(z.object({ path: z.string(), sha256: z.string(), bytes: z.number().int() }))
})
// The full public ZIP is signed. Only the panel and its pinned dependencies
// enter the new process. No npm lifecycle scripts, installers or game files run.
async function unpack(proof: Buffer, archive: Buffer, ref: Slot) {
  const release = verifyStable(proof)
  if (release.version !== ref.version || release.assets.host.sha256 !== ref.digest)
    throw new Error('版本文件不一致。')
  verifyAsset(release.assets.host, archive)
  const entries = await unzip(archive, 512 * 1024 ** 2, 12_000)
  const manifest = contents.parse(parseJSON(entries.get('release-manifest.json') ?? Buffer.alloc(0)))
  const pkg = z
    .object({ name: z.literal('dyson-control'), version: stableVersion, type: z.literal('module') })
    .parse(parseJSON(entries.get('package.json') ?? Buffer.alloc(0)))
  const listed = new Map(manifest.files.map(file => [file.path, file]))
  if (
    manifest.version !== ref.version ||
    pkg.version !== ref.version ||
    listed.size !== manifest.files.length
  )
    throw new Error('控制台清单不匹配。')
  const files = new Map<string, Buffer>()
  for (const [name, data] of entries) {
    if (name.startsWith('node_modules/')) files.set('app/' + name, data)
    else if (/^(?:dist\/(?:server|shared|web)\/.+|package(?:-lock)?\.json)$/.test(name)) {
      const item = listed.get(name)
      if (!item || item.bytes !== data.length || item.sha256 !== sha(data))
        throw new Error('控制台文件异常。')
      files.set('app/' + name, data)
    }
  }
  if (required.some(name => !files.has('app/' + name))) throw new Error('控制台文件不完整。')
  for (const name of listed.keys())
    if (name.startsWith('dist/') && !files.has('app/' + name)) throw new Error('控制台文件缺失。')
  files.set('release.zip', archive)
  files.set('proof.json', proof)
  return files
}
async function batch<T>(items: T[], work: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 24) {
    const result = await Promise.allSettled(items.slice(i, i + 24).map(work))
    for (const row of result) if (row.status === 'rejected') throw row.reason
  }
}
async function verifyTree(dir: string, files: Map<string, Buffer>) {
  let count = 0
  const pending = ['']
  while (pending.length) {
    const prefix = pending.pop()!
    const here = join(dir, prefix)
    if (!(await stat(here))?.isDirectory()) throw new Error('更新目录失效。')
    const names = await readdir(here)
    await batch(names, async name => {
      const key = prefix + name
      const file = join(here, name)
      if ((await stat(file))?.isDirectory()) {
        if (![...files.keys()].some(k => k.startsWith(key + '/'))) throw new Error('检测到额外目录。')
        pending.push(key + '/')
        return
      }
      const data = files.get(key)
      if (!data || !(await read(file, data.length))?.equals(data)) throw new Error('已展开的更新文件有变化。')
      count++
    })
  }
  if (count !== files.size) throw new Error('更新文件缺失。')
}
async function removeKnown(dir: string, files: Map<string, Buffer>) {
  // Never recursively remove an unknown tree, a junction, or even an extra file.
  const dirs = new Set<string>()
  for (const key of files.keys()) {
    const parts = key.split('/')
    const file = await safe(dir, ...parts)
    await rm(file, { force: true })
    while (parts.length > 1) {
      parts.pop()
      dirs.add(join(dir, ...parts))
    }
  }
  for (const target of [...dirs].sort((a, b) => b.length - a.length))
    if ((await stat(target))?.isDirectory()) await rmdir(target)
  await rmdir(dir)
}
export async function inspectSlot(root: string, ref: Slot) {
  const dir = await safe(root, slotName(ref))
  const proof = await read(await safe(dir, 'proof.json'), maxEnvelope)
  const archive = await read(await safe(dir, 'release.zip'), maxZip)
  if (!proof || !archive) throw new Error('找不到已验证的版本。')
  const files = await unpack(proof, archive, ref)
  await verifyTree(dir, files)
  return { dir, files, entry: join(dir, 'app', 'dist', 'server', 'index.js') }
}
export async function stageSlot(root: string, proof: Buffer, archive: Buffer): Promise<Slot> {
  const release = verifyStable(proof)
  const ref = { version: release.version, digest: release.assets.host.sha256 }
  const dest = await safe(root, slotName(ref))
  if (await stat(dest)) {
    await inspectSlot(root, ref)
    return ref
  }
  const files = await unpack(proof, archive, ref)
  await room(
    root,
    [...files.values()].reduce((sum, f) => sum + f.length + 4096, 0)
  )
  const temp = await mkdtemp(join(root, 'preparing-'))
  try {
    await batch([...files], async ([name, bytes]) => {
      const file = join(temp, name)
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
    })
    await verifyTree(temp, files)
    await rename(temp, dest)
    return ref
  } catch (error) {
    await removeKnown(temp, files).catch(() => {})
    throw error
  }
}
export async function pruneSlots(root: string, selected: Selection) {
  const pinned = [selected.active, selected.previous].filter((ref): ref is Slot => !!ref).map(slotName)
  for (const name of await readdir(root)) {
    if (!/^v\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(name) || pinned.includes(name)) continue
    try {
      const proof = await read(await safe(root, name, 'proof.json'), maxEnvelope)
      if (!proof) continue
      const release = verifyStable(proof)
      const ref = { version: release.version, digest: release.assets.host.sha256 }
      if (slotName(ref) !== name) continue
      const { dir, files } = await inspectSlot(root, ref)
      await removeKnown(dir, files)
    } catch {
      // Preserve unrecognised or modified files for the owner.
    }
  }
}
