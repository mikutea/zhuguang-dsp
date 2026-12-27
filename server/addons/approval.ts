import { access, constants } from 'node:fs/promises'
import type { Addon, AddonAction, AuthorUpdate } from '../../shared/addons.js'
import { clientArchive } from './archive.js'
import {
  approvedCatalog,
  BepInEx,
  compare,
  packageSources,
  verifyPlugin,
  type PackageRecord
} from './catalog.js'
import { atomic, fail, key, read, safe, sha, stat, type AddonOptions } from './files.js'
import { comparePlugin } from './follow.js'
import { installedSource, type State } from './history.js'
import { dependencyProblems, exportProblems, find, resolveInstall, virtualAddon } from './inventory.js'
import { binary } from './loader.js'
import { checkPluginPaths, checkRequirements, writeExclusive } from './stage.js'

export type AuthorAction = Extract<AddonAction, { type: 'follow' }>
export type Sources = Awaited<ReturnType<typeof packageSources>>

export function clientPackages(
  mods: Addon[],
  state: State,
  packages: PackageRecord[],
  replacement?: PackageRecord
) {
  return mods
    .filter(m => m.enabled && (m.side === 'both' || m.side === 'client'))
    .map(m => {
      if (!m.managed || !m.version) fail('无法确认客户端模组身份。')
      if (replacement && m.id === replacement.id && m.version === replacement.version) return replacement
      const found = packages.find(p => key(p.id) === key(m.id) && p.version === m.version)
      if (!found) fail('缺少已核准的客户端组件。')
      const source = installedSource(state, m.id)
      if (source && (source.version !== found.version || source.sha256 !== key(found.sha256))) {
        fail('客户端原包与本服安装记录不符，请核实后再分发。')
      }
      return found
    })
    .sort((a, b) => a.id.localeCompare(b.id, 'en'))
}

export function packageFor(item: AuthorUpdate): PackageRecord {
  if (!item.sha256) fail('未取得有效的作者原包。')
  const { id, name, version, dependencies, sha256 } = item
  return { id, name, version, dependencies, sha256, file: id + '-' + version + '.zip' }
}

export function eligible(mod: Addon) {
  return mod.enabled && mod.managed && !!mod.version && key(mod.id) !== key(BepInEx)
}

export function matchRecord(sources: Sources, pkg: PackageRecord) {
  const known = sources.packages.find(other => key(other.file) === key(pkg.file))
  if (
    known &&
    (known.id !== pkg.id ||
      key(known.sha256) !== pkg.sha256 ||
      [...known.dependencies].sort().join() !== [...pkg.dependencies].sort().join())
  )
    fail('此版本与已登记的作者、摘要或依赖不一致，已停止更新。')
  return sources.originals.some(item => item.file === pkg.file)
}

/** Recompute from disk, including during preflight and after the game stops.
 * A review cannot authorize a new dependency or a different local overlay. */
export async function previewAuthor(
  opts: AddonOptions,
  state: State,
  mods: Addon[],
  sources: Sources,
  pkg: PackageRecord,
  dir: string,
  files?: Map<string, Buffer>
) {
  const current = find(mods, pkg.id)
  if (state.pending) fail('请先恢复上次中断的模组变更。')
  if (
    !current?.version ||
    current.id !== pkg.id ||
    !eligible(current) ||
    compare(pkg.version, current.version) <= 0
  )
    fail('本服安装版本或启用状态已变化，请重新检查。')
  if (current.locked) fail('版本已锁定，解锁后请重新检查。')
  checkRequirements(pkg)
  matchRecord(sources, pkg)
  const next = files ?? (await verifyPlugin(dir, pkg))
  checkPluginPaths(next)
  for (const [name, data] of next) {
    if (!/\.dll$/i.test(name)) continue
    try {
      binary(name, data, false)
    } catch {
      fail('新版包含非托管、无效或不兼容的 DLL，请单独核对运行环境。')
    }
  }
  const comparison = await comparePlugin(opts, state, current, pkg, sources.originals, next)
  const { sync, expected, upstreamBefore } = comparison
  if (comparison.reason) return { sync, reason: comparison.reason, review: null }
  if (current.side === 'unknown') fail('请先核对本服适用端，确认后重新检查。')
  if (current.side === 'client') fail('仅客户端模组需单独核实玩家发行包。')
  // Restrict this approval to one already installed package. In particular, no
  // automatically chosen or previously unreviewed dependency can join it.
  resolveInstall(pkg, [pkg], mods, state)
  const target = virtualAddon(pkg, state)
  if (target.side !== 'unknown' && target.side !== current.side)
    fail('新版适用端与当前记录不同，请另行审核。')
  target.side = current.side
  const after = mods.map(m => (m === current ? target : m))
  const issues = [...after.flatMap(m => dependencyProblems(m, after)), ...exportProblems(after)]
  if (issues.length) fail('请先解决依赖、版本锁或客户端清单问题。')
  if (current.side === 'both') {
    if (comparison.overrides.size)
      return {
        sync,
        review: null,
        reason: '本服改动不能随作者原包发给玩家，请先审核并配套发布双端补丁。'
      }
    if (!opts.reviewClient || !opts.directZip || !opts.directSha256)
      fail('双端更新需要先核实逐光启动器和直连包。')
    const selected = clientPackages(after, state, sources.packages, pkg)
    const direct = await clientArchive(after, { file: opts.directZip, sha256: opts.directSha256 })
    try {
      await opts.reviewClient(pkg, dir, selected, direct.bytes)
    } catch {
      fail('新版未通过启动器双端分发检查，请核对依赖、兼容补丁和玩家发行包。')
    }
  }
  if (opts.demo) fail('演示环境仅允许安装本地示例包。')
  const destination = await safe(opts.packagesDir, pkg.file)
  const exists = await stat(destination)
  if (exists && dir !== opts.packagesDir) {
    const bytes = await read(destination, 80 * 1024 ** 2)
    if (!bytes || sha(bytes) !== pkg.sha256) fail('仓库已有同名的其他文件，已阻止替换。')
  }
  if (!exists || !sources.originals.some(p => p.file === pkg.file)) {
    const registered = await safe(opts.packagesDir, approvedCatalog)
    try {
      await access(opts.packagesDir, constants.W_OK)
      if (await stat(registered)) await access(registered, constants.W_OK)
    } catch {
      fail('本地仓库不可写，已暂停审核。请检查仓库权限。')
    }
  }
  const review = sha(
    JSON.stringify([
      pkg,
      current.version,
      current.side,
      upstreamBefore,
      expected,
      mods.map(m => [m.id, m.version, m.side, m.enabled, m.locked, m.dependencies])
    ])
  )
  return { sync, review, reason: null, expected }
}

/** The administrator has explicitly approved this SHA. Write the original
 * archive first, never replace existing bytes, and only then publish trust.
 * Preexisting operator catalogs and deployment locks are never rewritten. */
export async function approveAuthor(opts: AddonOptions, pkg: PackageRecord, dir: string) {
  if (!opts.isStopped || !(await opts.isStopped())) fail('未确认游戏停止，无法批准或应用更新。')
  const { packagesDir } = opts
  const destination = await safe(packagesDir, pkg.file)
  const sources = await packageSources(opts)
  const known = matchRecord(sources, pkg)
  if (!(await stat(destination))) {
    const data = await read(await safe(dir, pkg.file), 80 * 1024 ** 2)
    if (!data || sha(data) !== pkg.sha256) fail('待审核的原包已变化，请重新检查。')
    await writeExclusive(packagesDir, pkg.file, data)
  }
  checkPluginPaths(await verifyPlugin(packagesDir, pkg))
  if (known) return
  const fresh = await packageSources(opts)
  if (matchRecord(fresh, pkg)) return
  if (fresh.approvals.length >= 500) fail('核准记录已满，请先归档。')
  const catalog = { community: 'dyson-sphere-program', packages: [...fresh.approvals, pkg] }
  const data = JSON.stringify(catalog, null, 2) + '\n'
  if (Buffer.byteLength(data) > 4 * 1024 ** 2) fail('核准记录已满，请先归档。')
  await atomic(await safe(packagesDir, approvedCatalog), data)
  if (!matchRecord(await packageSources(opts), pkg)) fail('未能核实审批记录，已取消安装。')
}
