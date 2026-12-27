import type { Addon, AddonSync } from '../../shared/addons.js'
import { verifyPlugin, type PackageRecord } from './catalog.js'
import { fail, key, PackageError, safe, stat, treeHash, type AddonOptions } from './files.js'
import { installedSource, type State } from './history.js'
import { mergeText } from './merge.js'
import { optional } from './recognize.js'

export const sourceOf = ({ version, sha256 }: PackageRecord) => ({ version, sha256: key(sha256) })
export const emptySync = (): AddonSync => ({ retained: 0, merged: 0, conflicts: 0 })
export const overlayLimit = 64 * 1024 ** 2
export const overlayTooLarge = '本次本服改动超过 64 MiB，请分批核对。'
export function addSync(total: AddonSync, item: AddonSync) {
  total.retained += item.retained
  total.merged += item.merged
  total.conflicts += item.conflicts
}

// File names never leave the host. Reject case aliases and file/directory
// substitutions before building an overlay, including on case-sensitive hosts.
function pathCheck() {
  const seen = new Map<string, string>()
  return (relative: string, directory = false) => {
    const parts = relative.split('/')
    let name = ''
    for (const part of parts) {
      name += (name ? '/' : '') + part
      const identity = key(name.normalize('NFC'))
      const value = directory || name !== relative ? name + '/' : name
      if (seen.has(identity) && seen.get(identity) !== value) {
        fail('本服与原包的路径、大小写或文件类型冲突，请人工核对。')
      }
      seen.set(identity, value)
    }
  }
}

/** Compare the actual installation with two independently verified archives.
 * The digest and the overlay come from the same read, never from a prior scan.
 * Only the counts and fixed diagnostics are safe to publish.
 */
export async function follow(
  opts: AddonOptions,
  state: State,
  installed: Addon,
  pkg: PackageRecord,
  originals: PackageRecord[]
) {
  if (
    !originals.some(p => p.id === pkg.id && p.version === pkg.version && key(p.sha256) === key(pkg.sha256))
  ) {
    fail(pkg.id + ' 新版缺少独立审核的作者原包，请核实并入库。')
  }
  return comparePlugin(opts, state, installed, pkg, originals, await verifyPlugin(opts.packagesDir, pkg))
}

/** A quarantine preview uses the same comparison as an approved installation.
 * Its output grants no installation or distribution rights. */
export async function comparePlugin(
  opts: AddonOptions,
  state: State,
  installed: Addon,
  pkg: PackageRecord,
  originals: PackageRecord[],
  next: Map<string, Buffer>
) {
  const id = pkg.id
  if (
    ['jhosef-essentials', 'commonapi-commonapi'].includes(key(id)) ||
    (await stat(await safe(opts.gameDir, 'BepInEx', 'patchers', id)))
  ) {
    fail(id + ' 含独立预加载器或定制 DLL，请将本服修订与新版组件配套重建并审核。')
  }
  const original = originals.find(p => p.id === id && p.version === installed.version)
  if (!original) fail(id + ' 缺少已独立核准的当前版本原包基线，请先核实并入库。')
  const upstreamBefore = sourceOf(original)
  const pinned = installedSource(state, id)
  if (pinned && (pinned.version !== upstreamBefore.version || pinned.sha256 !== upstreamBefore.sha256)) {
    fail(id + ' 原包基线与上次安装记录不符，请核对版本与 SHA-256。')
  }
  const base = await verifyPlugin(opts.packagesDir, original).catch(() =>
    fail(id + ' 当前版本原包基线缺失或校验失败，请核对原始 ZIP 和 SHA-256。')
  )
  const check = pathCheck()
  for (const name of base.keys()) check(name)
  for (const name of next.keys()) check(name)
  const sync = emptySync()
  const report: { reason: string | null } = { reason: null }
  const reject = (message: string) => {
    report.reason ??= id + ' ' + message
    sync.conflicts++
  }
  const files = new Set<string>()
  const emptyDirectories = new Set<string>()
  const overrides = new Map<string, Buffer>()
  let total = 0
  const root = await safe(opts.gameDir, 'BepInEx', 'plugins', installed.id)
  const expected = await treeHash(root, (name, data) => {
    check(name, !data)
    if (name.includes('/')) emptyDirectories.delete(name.slice(0, name.lastIndexOf('/')))
    if (!data) {
      emptyDirectories.add(name)
      return
    }
    files.add(name)
    const before = base.get(name)
    if (before?.equals(data)) return
    if (/\.dll$/i.test(name)) {
      reject('本服存在新增或修改的 DLL，请为新版重建并核对汉化及兼容补丁。')
      return
    }
    if (name === 'manifest.json' || /(?:^|\/)(?:\.env|\.git|\.ssh|\.aws|doorstop_config\.ini)/i.test(name)) {
      reject('本服清单或受保护文件有改动，请人工核对。')
      return
    }
    try {
      const result = mergeText(name, before, data, next.get(name))
      if ((total += result.length) > 16 * 1024 ** 2) fail('本服改动超过 16 MiB，请人工核对。')
      overrides.set(name, result)
      if (result === data) sync.retained++
      else sync.merged++
    } catch (error) {
      if (!(error instanceof PackageError)) throw error
      reject(error.message)
    }
  })
  if (emptyDirectories.size) reject('本服存在无法确认归属的空目录，请人工核对。')
  for (const name of base.keys()) {
    if (files.has(name)) continue
    if (installed.verifiedFrom === 'archive' && (name === 'manifest.json' || optional.test(name))) continue
    reject('本服删除了原包文件，存在删除冲突，请人工核对。')
  }
  return { expected, upstreamBefore, overrides, sync, reason: report.reason, total }
}
