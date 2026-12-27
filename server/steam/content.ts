import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, open, readdir, rename } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { checksum, fail, folder, key, read, safe, safeName, sha, stat } from '../addons/files.js'
import { acf, buildId, installedBuild } from './valve.js'

const markers = ['DSPGAME.exe', 'UnityPlayer.dll', 'DSPGAME_Data/globalgamemanagers', acf]
const blockedRoots =
  /^(?:BepInEx|\.dyson[^/]*|dsp-mod-lock\.json|steam_appid\.txt|doorstop_config\.ini|\.doorstop_version|winhttp\.dll|version\.dll|doorstop|mods?|plugins?|userdata|users?|saves?|backups?|profiles?|config|credentials?|logs?|bridge|dysoncontrolbridge|scripts?|workshop|steamcmd(?:\.exe)?)$/i
const blockedFile =
  /(?:^|\/)(?:player\.key|\.env|[^/]*bridge[^/]*|[^/]*\.(?:server|dsv|moddsv|key|pem|pfx|cfg|bat|ps1|vbs|cmd|lnk))$/i
export function allowed(rel: string) {
  const parts = rel.split('/')
  return (
    rel.length <= 400 &&
    parts.length <= 25 &&
    parts.every(n => safeName(n) && !n.startsWith('.') && !n.includes('~')) &&
    !blockedRoots.test(parts[0]!) &&
    !blockedFile.test(rel) &&
    !parts
      .slice(1)
      .some(p =>
        /^(?:BepInEx|userdata|saves?|backups?|bridge|steamapps|winhttp\.dll|doorstop_config\.ini|steam_appid\.txt)$/i.test(
          p
        )
      ) &&
    (key(parts[0]!) !== 'steamapps' || key(rel) === acf)
  )
}

export const fileDoc = z.object({
  name: z.string().refine(allowed),
  hash: checksum,
  size: z.number().int().nonnegative()
})
export type Item = z.infer<typeof fileDoc>
export const inventoryDoc = z
  .object({ build: buildId, files: z.array(fileDoc).min(4).max(100000) })
  .refine(obj => {
    const seen = new Set(obj.files.map(f => key(f.name)))
    return seen.size === obj.files.length && markers.every(n => seen.has(key(n)))
  })
export type Inventory = z.infer<typeof inventoryDoc>
export interface Delta {
  name: string
  before: Item | null
  after: Item | null
}
export const digest = (content: Inventory) => sha(JSON.stringify(content))
const normalized = (a: Item, b: Item) => (key(a.name) > key(b.name) ? 1 : -1)
export function differences(before: Inventory, after: Inventory): Delta[] {
  const olds = new Map(before.files.map(item => [key(item.name), item]))
  const news = new Map(after.files.map(item => [key(item.name), item]))
  const result: Delta[] = []
  for (const id of [...new Set([...olds.keys(), ...news.keys()])].sort()) {
    const previous = olds.get(id) ?? null,
      next = news.get(id) ?? null
    if (previous && next && previous.name !== next.name) fail('Steam 文件路径大小写发生歧义，已中止。')
    if (previous?.hash !== next?.hash) {
      const row = { name: (next ?? previous)!.name, before: previous, after: next }
      result.push(row)
    }
  }
  return result.sort((a, b) => Number(key(a.name) === acf) - Number(key(b.name) === acf))
}
export async function target(root: string, rel: string, create = false) {
  if (!allowed(rel)) fail('更新清单包含受保护位置或不安全的文件名。')
  const parts = rel.split('/')
  if (create) await folder(root, ...parts.slice(0, -1))
  return safe(root, ...parts)
}
export async function inspect(root: string, rel: string, signal?: AbortSignal): Promise<Item | null> {
  const file = await target(root, rel)
  const s = await stat(file)
  if (!s) return null
  if (!s.isFile() || s.size > 64 * 1024 ** 3) fail('游戏文件类型或大小异常。')
  const hash = createHash('sha256')
  const stream = createReadStream(file, { signal })
  for await (const chunk of stream) hash.update(chunk)
  const end = await stat(file)
  if (!end || s.size !== end.size || s.mtimeMs !== end.mtimeMs || s.ino !== end.ino)
    fail('检查期间文件发生变化，请重试。')
  return { name: rel, hash: hash.digest('hex'), size: s.size }
}
export async function verify(root: string, item: Item, signal?: AbortSignal) {
  if ((await inspect(root, item.name, signal))?.hash !== item.hash)
    fail('游戏文件或恢复副本校验失败，已停止写入。')
}
export async function currentBuild(root: string) {
  const manifest = await read(await target(root, acf), 2 * 1024 ** 2)
  if (!manifest) fail('未找到 Steam 安装清单，无法确定构建号。')
  for (const marker of markers) {
    const info = await stat(await target(root, marker))
    if (!info?.isFile() || !info.size) fail('缺少必需的游戏文件，请先通过官方渠道检查安装。')
  }
  return installedBuild(manifest.toString('utf8'))
}
export async function audit(root: string, inventory: Inventory, signal?: AbortSignal) {
  if ((await currentBuild(root)) !== inventory.build) fail('安装构建号发生变化，请重新检查。')
  for (const item of inventory.files) {
    signal?.throwIfAborted()
    await verify(root, item, signal)
  }
}
export async function enumerate(stage: string, wanted: string, signal?: AbortSignal) {
  if ((await currentBuild(stage)) !== wanted) fail('暂存清单中的 Steam 构建号与所选版本不一致。')
  const files: Item[] = []
  async function walk(dir: string, prefix: string) {
    for (const name of await readdir(dir)) {
      signal?.throwIfAborted()
      const rel = prefix + name
      const item = await safe(dir, name)
      const s = await stat(item)
      if (!s) fail('暂存文件已消失。')
      if (key(rel) === 'steamapps' && s.isDirectory()) {
        const meta = await inspect(stage, acf, signal)
        if (!meta) fail('暂存安装清单缺失。')
        files.push(meta)
        continue
      }
      if (!allowed(rel)) fail('Steam 暂存内容包含不可覆盖的位置。')
      if (s.isDirectory()) await walk(item, rel + '/')
      else {
        const meta = await inspect(stage, rel, signal)
        if (!meta || files.length >= 100000) fail('暂存文件数量或类型异常。')
        files.push(meta)
      }
    }
  }
  await walk(stage, '')
  return inventoryDoc.parse({ build: wanted, files: files.sort(normalized) })
}

/** On first adoption, intersect the staged official list with known game paths. Do not walk the live tree. */
export async function baseline(
  root: string,
  staged: Inventory,
  stored: Inventory | null,
  signal?: AbortSignal
) {
  const build = await currentBuild(root)
  if (stored) await audit(root, stored, signal)
  const files = stored ? [...stored.files] : []
  const managed = new Set(files.map(f => key(f.name)))
  for (const item of staged.files) {
    if (managed.has(key(item.name))) continue
    const actual = await inspect(root, item.name, signal)
    if (actual) {
      if (
        stored ||
        !/^(?:DSPGAME\.exe|UnityPlayer\.dll|UnityCrashHandler(?:32|64)\.exe|GameAssembly\.dll|steam_api64\.dll|steamapps\/appmanifest_1366540\.acf|(?:DSPGAME_Data|MonoBleedingEdge)\/.+)$/i.test(
          item.name
        )
      ) {
        fail('新版本与现有未受管文件重名，已保留原文件并取消安装。')
      }
      files.push(actual)
    }
  }
  return inventoryDoc.parse({ build, files: files.sort(normalized) })
}

export async function copyVerified(
  sourceRoot: string,
  destinationRoot: string,
  item: Item,
  signal?: AbortSignal
) {
  const src = await target(sourceRoot, item.name)
  const dst = await target(destinationRoot, item.name, true)
  await copyFile(src, dst, constants.COPYFILE_EXCL)
  const handle = await open(dst, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  await verify(destinationRoot, item, signal)
}
export async function replace(root: string, source: string, item: Delta, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const destination = await target(root, item.name, true)
  const temporary = await folder(root, '.dyson-steam')
  const swap = path.join(temporary, randomUUID())
  if (item.after) {
    const src = await target(source, item.name)
    await copyFile(src, swap, constants.COPYFILE_EXCL)
    const handle = await open(swap, 'r+')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    if ((await inspect(temporary, path.basename(swap), signal))?.hash !== item.after.hash)
      fail('同卷临时文件校验失败。')
  }
  const current = await inspect(root, item.name, signal)
  if (current?.hash !== item.before?.hash) fail('目标文件与原清单不符，已停止写入。')
  if (item.after) await rename(swap, destination)
  else await rename(destination, swap)
}
