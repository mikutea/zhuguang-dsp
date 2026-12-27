import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { PackageRecord } from './catalog.js'

export interface AddonOptions {
  gameDir: string
  dataDir: string
  lockFile: string
  packagesDir: string
  demo: boolean
  directZip?: string
  directSha256?: string
  isStopped?: () => Promise<boolean>
  reviewClient?: (
    replacement: PackageRecord,
    sourceDir: string,
    selected: PackageRecord[],
    direct: Buffer
  ) => Promise<void>
}
export const installedPackages = 'BepInEx/.dyson-control-packages.json'
export const serverComponent = (name: string) => /bridge|zhuguang-?(?:access|entry)/i.test(name)
export const reservedPlugin = (id: string) => serverComponent(id) || /^dyson-control$/i.test(id)
export function loaderTarget(name: string) {
  return (
    name === installedPackages ||
    name === 'winhttp.dll' ||
    name === 'doorstop_config.ini' ||
    name === '.doorstop_version' ||
    /^BepInEx\/core\/(?:BepInEx(?:\.Preloader|\.Harmony|\.MonoMod)?|0Harmony(?:20|X)?|HarmonyXInterop|Mono\.Cecil(?:\.Mdb|\.Pdb|\.Rocks)?|MonoMod(?:\.Utils|\.RuntimeDetour|\.Backports|\.Core|\.ILHelpers|\.Iced)?|Iced)\.(?:dll|xml|pdb|dll\.mdb)$/i.test(
      name
    )
  )
}
export const packageId = z.string().regex(/^[a-zA-Z0-9_]{1,80}-[a-zA-Z0-9_]{1,96}$/)
export const version = z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/)
export const dependency = z
  .string()
  .max(208)
  .refine(value => {
    const split = value.lastIndexOf('-')
    return (
      packageId.safeParse(value.slice(0, split)).success && version.safeParse(value.slice(split + 1)).success
    )
  })
export const checksum = z.string().regex(/^[a-f0-9]{64}$/i)
export const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export const key = (id: string) => id.toLowerCase()
export const parseJSON = (data: Buffer) => JSON.parse(data.toString('utf8').replace(/^\uFEFF/, '')) as unknown
export class PackageError extends Error {}
export function fail(message: string): never {
  throw new PackageError(message)
}

export function safeName(segment: string) {
  return (
    segment.length > 0 &&
    segment.length <= 180 &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(segment) &&
    !/[ .]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment)
  )
}
export async function stat(file: string) {
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (
    info &&
    ((!info.isDirectory() && !info.isFile()) || info.isSymbolicLink() || (info.isFile() && info.nlink > 1))
  ) {
    fail('检测到链接或非普通文件，已拒绝访问。')
  }
  return info
}
/** The configured root is trusted. Inspect every child, including junctions on Windows. */
export async function safe(root: string, ...names: string[]) {
  let current = path.resolve(root)
  await stat(current)
  for (const name of names) {
    if (!safeName(name)) fail('文件名不安全。')
    current = path.join(current, name)
    await stat(current)
  }
  return current
}
export async function folder(root: string, ...names: string[]) {
  const dir = await safe(root, ...names)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return dir
}
export async function read(file: string, max = 2 ** 20): Promise<Buffer | null> {
  const info = await stat(file)
  if (!info) return null
  if (!info.isFile() || info.size > max) fail('文件类型或大小异常。')
  return readFile(file)
}
export async function atomic(file: string, data: string | Buffer) {
  await stat(file)
  const tmp = file + '.' + randomUUID() + '.tmp'
  const handle = await open(tmp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true })
  }
}
export async function entries(dir: string) {
  const s = await stat(dir)
  if (!s) return []
  if (!s.isDirectory()) fail('模组目录不可用。')
  return (await readdir(dir)).sort()
}
export async function treeHash(root: string, visit?: (relative: string, data: Buffer | null) => void) {
  const hash = createHash('sha256')
  let bytes = 0,
    count = 0
  async function walk(file: string, rel: string, depth: number): Promise<void> {
    const s = await stat(file)
    if (!s || depth > 16 || ++count > 3000 || (bytes += s.size) > 512 * 1024 ** 2) {
      fail('模组文件缺失或超出安全限制。')
    }
    const data = s.isFile() ? await readFile(file) : null
    hash.update(JSON.stringify([rel, data ? sha(data) : null]))
    if (rel && visit) visit(rel.slice(1), data)
    if (s.isDirectory()) {
      for (const child of await readdir(file).then(a => a.sort())) {
        if (!safeName(child)) fail('模组内含不安全文件名。')
        await walk(path.join(file, child), rel + '/' + child, depth + 1)
      }
    }
  }
  await walk(root, '', 0)
  return hash.digest('hex')
}
