import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type {
  Addon,
  AddonAction,
  AddonOffer,
  AddonSnapshot,
  AddonSync,
  PackageKind
} from '../../shared/addons.js'
import { clientArchive } from './archive.js'
import { approveAuthor, clientPackages } from './approval.js'
import { AuthorMonitor } from './author.js'
import { BepInEx, compare, localOffer, packageSources, PluginCatalog, verifyPlugin } from './catalog.js'
import { configName, edits, listConfigs, parseConfig } from './config.js'
import { seedDemo } from './demo.js'
import {
  atomic,
  checksum,
  fail,
  folder,
  key,
  packageId,
  safe,
  read,
  version,
  PackageError,
  type AddonOptions
} from './files.js'
import { History, publicHistory, sides, type Edit, type State } from './history.js'
import { addSync, emptySync, follow, overlayLimit, overlayTooLarge, sourceOf } from './follow.js'
import {
  assertDependencies,
  exportProblems,
  find,
  inventory,
  plugin,
  resolveInstall,
  sideFor
} from './inventory.js'
import { checkLoaderChange, prepareLoader } from './loader.js'
import { starterSides } from './starter.js'

export type { AddonOptions } from './files.js'
const singleAction = z.discriminatedUnion('type', [
  z.object({ type: z.enum(['enable', 'disable', 'remove']), id: packageId }).strict(),
  z.object({ type: z.literal('install'), id: packageId, version, sha256: checksum.optional() }).strict(),
  z.strictObject({
    type: z.literal('follow'),
    id: packageId,
    version,
    sha256: checksum,
    review: checksum,
    side: z.enum(['server', 'both']),
    approved: z.literal(true)
  }),
  z.object({ type: z.literal('side'), id: packageId, side: sides }).strict(),
  z.object({ type: z.literal('pin'), id: packageId, locked: z.boolean() }).strict(),
  z.object({ type: z.literal('restore'), id: z.string().uuid() }).strict(),
  z.object({ type: z.literal('config'), file: configName, revision: checksum, changes: edits }).strict(),
  z.object({ type: z.literal('profile') }).strict()
])
export const addonActionSchema = z.union([
  singleAction,
  z.strictObject({
    type: z.literal('side'),
    side: z.literal('both'),
    starter: z.array(z.strictObject({ id: packageId, version })).min(1).max(5)
  })
])

/** Never include paths, raw metadata or parser input in the API or queue. */
function detail(error: unknown) {
  if (error instanceof PackageError) return error.message
  return '读取或写入模组失败，请检查文件、权限及格式。'
}
async function guarded<T>(fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (error) {
    fail(detail(error))
  }
}

export class Addons {
  private readonly history: History
  private readonly catalogs = new PluginCatalog()
  private readonly opts: AddonOptions
  private readonly monitor: AuthorMonitor
  private readonly store: string
  private writing = false
  private revision = 0
  constructor(options: AddonOptions) {
    this.opts = options
    this.history = new History(options)
    this.monitor = new AuthorMonitor(
      options,
      this.catalogs,
      () => this.current(),
      () => this.distributionRevision()
    )
    this.store = path.join(options.dataDir, 'addons')
  }
  async init() {
    return guarded(async () => {
      await folder(this.opts.dataDir, 'addons')
      if (this.opts.demo) await seedDemo(this.opts)
      await this.history.init(this.opts.demo)
      await this.monitor.init()
    })
  }
  startFollowing() {
    this.monitor.start()
  }
  followStatus() {
    return this.monitor.status()
  }
  checkFollowing() {
    return this.monitor.check()
  }
  async close() {
    await this.monitor.close()
  }
  async discover(query: string) {
    return this.catalogs.discover(query)
  }
  async updates(): Promise<AddonOffer[]> {
    return guarded(async () => {
      const generation = this.distributionRevision()
      const { mods } = await this.current()
      const versions = new Map<string, string>()
      for (const m of mods) {
        if (m.managed && m.enabled && m.version && key(m.id) !== key(BepInEx)) versions.set(m.id, m.version)
      }
      if (!versions.size) return []
      // Fetch one public index. No local identities, file data or search terms
      // are sent to the publisher, and a listing cannot grant install rights.
      const releases = await this.catalogs.releases()
      if (generation !== this.distributionRevision()) fail('模组清单已变化，请重新检查更新。')
      return releases.filter(item => {
        const installed = versions.get(item.id)
        return installed && compare(item.version, installed) > 0
      })
    })
  }
  async assertReady() {
    return guarded(() => this.history.ready())
  }
  async config(file: string) {
    return guarded(async () => (await parseConfig(this.opts.gameDir, file)).view)
  }
  private async current() {
    const state = await this.history.state()
    let read: ReturnType<typeof packageSources> | undefined
    const sources = () => (read ??= packageSources(this.opts))
    const mods = await inventory(this.opts, state, async () => (await sources()).packages)
    const issues = this.profileIssues(mods)
    if (state.pending) issues.unshift('上次模组变更中断，请先从变更记录恢复。')
    return { state, mods, issues, sources }
  }
  private profileIssues(mods: Addon[]) {
    const issues = exportProblems(mods)
    if (this.opts.demo && mods.some(m => m.enabled && m.id === 'Demo-OrbitNotes' && m.side !== 'server')) {
      issues.push('演示插件没有公开下载源，停用或设为仅服务器后才能生成档案。')
    }
    return issues
  }
  // Take one checked inventory for a distribution. Recheck the generation
  // after any slow ZIP work so an in-flight change cannot mix two versions.
  distributionRevision() {
    if (this.writing) fail('模组正在变更，请完成后重试。')
    return this.revision
  }
  async clientSources() {
    return guarded(async () => {
      const generation = this.distributionRevision()
      const { state, mods, issues, sources } = await this.current()
      if (issues.length) fail('联机模组尚未就绪，请房主核对清单。')
      const { packages } = await sources()
      const selected = clientPackages(mods, state, packages)
      if (!selected.length || generation !== this.distributionRevision()) fail('客户端清单已变化，请重试。')
      return { generation, selected }
    })
  }

  private archive(kind: PackageKind, mods: Addon[]) {
    if (kind === 'profile') return clientArchive(mods)
    if (kind !== 'direct') fail('客户端包类型无效。')
    const file = this.opts.directZip
    if (!file) fail('尚未配置直连包。')
    return clientArchive(mods, { file, sha256: this.opts.directSha256 })
  }

  async download(kind: PackageKind) {
    return guarded(async () => {
      const revision = this.revision
      if (this.writing) fail('模组正在变更，请完成后重试。')
      const { mods, issues } = await this.current()
      if (issues.length) fail('客户端清单与当前要求不一致。' + issues[0])
      const { archive, bytes } = await this.archive(kind, mods)
      // A short write may have both started and finished during the disk reads.
      if (this.writing || revision !== this.revision) fail('模组清单已变更，请重新下载。')
      return { name: archive.name, bytes }
    })
  }

  async snapshot(): Promise<AddonSnapshot> {
    return guarded(async () => {
      const revision = this.revision
      const { state, mods, issues, sources } = await this.current()
      const configs = await listConfigs(this.opts.gameDir)
      const { packages, originals, approvals } = await sources()
      const problems = new Map<string, string>()
      for (const p of packages) {
        // Already-installed versions cannot enter an install plan. A matching
        // catalog entry need not read its entire ZIP just to display the list.
        if (find(mods, p.id)?.version === p.version) continue
        if (key(p.id) === key(BepInEx)) {
          try {
            await prepareLoader(this.opts, p, mods, state)
          } catch (e) {
            problems.set(key(p.file), detail(e))
          }
          continue
        }
        const issue = await this.catalogs.check(this.opts.packagesDir, p)
        if (issue) problems.set(key(p.file), issue)
      }
      // A dependency may appear in several plans. Keep just its counts and
      // diagnostics for this read, never a cached overlay for a later write.
      const previews = new Map<string, { sync: AddonSync; reason: string | null; total: number }>()
      const offers: AddonOffer[] = []
      for (const p of packages) {
        try {
          if (key(p.id) === key(BepInEx)) {
            offers.push(
              localOffer(
                p,
                state.pending
                  ? '需先恢复中断的操作。'
                  : find(mods, p.id)?.version === p.version
                    ? '已经安装该版本。'
                    : (problems.get(key(p.file)) ?? null)
              )
            )
            continue
          }
          const plan = resolveInstall(p, packages, mods, state)
          this.requireAuthorReview(plan, approvals, mods)
          const sync = emptySync()
          let compared = false
          let overlayBytes = 0
          let reason: string | null = state.pending ? '需先恢复中断的操作。' : null
          for (const selected of plan) {
            const problem = problems.get(key(selected.file))
            if (problem) reason ??= selected.id + ' ' + problem
          }
          if (!reason) {
            for (const selected of plan) {
              const current = find(mods, selected.id)
              if (!current) continue
              compared = true
              let result = previews.get(selected.file)
              if (!result) {
                try {
                  const preview = await follow(this.opts, state, current, selected, originals)
                  result = { sync: preview.sync, reason: preview.reason, total: preview.total }
                } catch (error) {
                  result = { sync: { ...emptySync(), conflicts: 1 }, reason: detail(error), total: 0 }
                }
                previews.set(selected.file, result)
              }
              addSync(sync, result.sync)
              reason ??= result.reason
              overlayBytes += result.total
            }
            if (!reason && overlayBytes > overlayLimit) {
              reason = overlayTooLarge
              sync.conflicts++
            }
          }
          const offer = localOffer(p, reason)
          if (compared) offer.sync = sync
          offers.push(offer)
        } catch (e) {
          offers.push(localOffer(p, detail(e)))
        }
      }
      let profile = null,
        direct = null,
        directIssue = null
      if (!issues.length) {
        try {
          profile = (await this.archive('profile', mods)).archive
        } catch (error) {
          issues.push(detail(error))
        }
        if (profile && this.opts.directZip) {
          try {
            direct = (await this.archive('direct', mods)).archive
          } catch (error) {
            directIssue = detail(error)
          }
        }
      }
      const targets = await starterSides(this.opts, mods, state)
      const snapshot: AddonSnapshot = {
        mods, issues, configs, offers, profile, direct, directIssue, changes: publicHistory(state)
      }
      if (this.writing || revision !== this.revision) {
        snapshot.profile = snapshot.direct = null
        snapshot.directIssue = null
        issues.unshift('模组清单正在变更，请完成后重新核对。')
      } else if (targets.length) snapshot.starterSides = targets
      return snapshot
    })
  }

  /** Preflight runs before a maintenance window. Re-read everything immediately before commit. */
  async validate(action: AddonAction): Promise<void> {
    await guarded(() => this.prepare(addonActionSchema.parse(action)))
  }
  async run(action: AddonAction): Promise<string> {
    if (this.writing) fail('模组操作尚未完成。')
    this.writing = true
    this.revision++
    try {
      return await guarded(async () => {
        const execute = await this.prepare(addonActionSchema.parse(action))
        return execute()
      })
    } finally {
      this.revision++
      this.writing = false
    }
  }

  private async prepare(action: AddonAction): Promise<() => Promise<string>> {
    const state = await this.history.state()
    if (state.pending) {
      if (action.type !== 'restore' || action.id !== state.pending.id) fail('请先恢复上次中断的操作。')
      return () => this.history.recover(state)
    }
    if (action.type === 'config') {
      const cfg = await parseConfig(this.opts.gameDir, action.file)
      const proposed = cfg.update(action)
      return () =>
        this.history.transact(state, action.file, '已更新 ' + action.file, [
          {
            target: action.file,
            from: 'config',
            to: 'config',
            expected: cfg.digest,
            create: async stage => writeFile(stage, proposed, { flag: 'wx', mode: 0o600 })
          }
        ])
    }
    const mods = await inventory(this.opts, state)
    if (action.type === 'side' && 'starter' in action) {
      const targets = await starterSides(this.opts, mods, state)
      if (targets.length !== action.starter.length || targets.some(({ id, version }, i) =>
        action.starter[i].id !== id || action.starter[i].version !== version
      )) fail('基础模组、来源或适用端已变化，本次未修改任何项目。请刷新后重新确认。')
      // One queue entry and one atomic history write. A failure cannot apply a prefix of the list.
      for (const { id, version } of targets) sideFor(id, version, 'both', state)
      const names = targets.map(t => t.id + ' ' + t.version).join('、')
      return () => this.history.note(state, 'Starter', '已设为双端安装（' + targets.length + ' 项） · ' + names)
    }
    if (action.type === 'profile') {
      const issues = this.profileIssues(mods)
      if (issues.length) fail(issues[0]!)
      return async () => {
        // An explicit export saves a local copy. Downloads never depend on it.
        const { archive, bytes } = await this.archive('profile', mods)
        const destination = await safe(this.store, archive.name)
        await atomic(destination, bytes)
        if (!(await read(destination))?.equals(bytes)) fail('档案生成后核对失败，请检查版本。')
        return this.history.note(state, archive.name, '已生成含 ' + archive.count + ' 项的客户端档案。')
      }
    }
    if (action.type === 'restore') return this.prepareRestore(action.id, mods, state)
    if (action.type === 'install') return this.prepareInstall(action, mods, state)
    if (action.type === 'follow') {
      const { pkg, dir, expected } = await this.monitor.authorize(action, state, mods)
      return async () => {
        await approveAuthor(this.opts, pkg, dir)
        sideFor(pkg.id, pkg.version, action.side, state)
        const apply = await this.prepareInstall(
          { type: 'install', id: pkg.id, version: pkg.version, sha256: pkg.sha256 },
          mods,
          state,
          expected
        )
        return apply()
      }
    }
    const mod = find(mods, action.id)
    if (!mod?.version || !mod.managed) fail('此模组没有可核实的安装版本。')
    if (action.type === 'side') {
      sideFor(mod.id, mod.version, action.side, state)
      const text = { both: '两端使用', server: '仅服务器', client: '仅客户端' }[action.side]
      return () => this.history.note(state, mod.id, mod.name + ' ' + mod.version + ' 已设为' + text)
    }
    if (action.type === 'pin') {
      if (action.locked) state.pins[key(mod.id)] = mod.version
      else delete state.pins[key(mod.id)]
      const summary = action.locked ? '已锁定 ' + mod.id + ' ' + mod.version : '已解锁 ' + mod.id
      return () => this.history.note(state, mod.id, summary)
    }
    if (mod.protected) fail('基础组件不可停用或移除。')
    const remove = action.type === 'remove'
    const enabled = action.type === 'enable'
    if (!remove && mod.enabled === enabled) fail('模组已经处于目标状态。')
    const after = mods.filter(m => m !== mod)
    if (!remove) after.push({ ...mod, enabled })
    assertDependencies(mods, after, state)
    const summary = (remove ? '已移除并保留副本 ' : enabled ? '已启用 ' : '已停用 ') + mod.id
    return () =>
      this.history.transact(state, mod.id, summary, [
        {
          target: mod.id,
          from: mod.enabled ? 'plugins' : 'inactive',
          to: remove ? null : enabled ? 'plugins' : 'inactive'
        }
      ])
  }

  private async prepareRestore(id: string, mods: Addon[], state: State) {
    const old = state.changes.find(c => c.id === id)
    if (!old || !publicHistory(state).some(c => c.id === id && c.restorable))
      fail('该变更已被后续操作覆盖或无法回退。')
    const plan = await this.history.inverse(old)
    if (old.loader) {
      if ((find(mods, BepInEx)?.version ?? null) !== old.loader.to) fail('当前运行库版本与变更记录不符。')
      checkLoaderChange(mods, state, old.loader.from)
      const loader = { from: old.loader.to, to: old.loader.from }
      return () => this.history.transact(state, old.target, '已回退 BepInEx 运行库', plan, loader)
    }
    const updated = mods.filter(m => !old.files.some(f => key(f.target) === key(m.id)))
    for (const [index, item] of old.files.entries()) {
      if (item.before && item.before.where !== 'config') {
        const restored = await plugin(
          await this.history.original(old, index),
          item.target,
          item.before.where === 'plugins',
          state,
          this.opts
        )
        if (!restored.managed) fail('无法核实原模组身份。')
        updated.push(restored)
      }
    }
    assertDependencies(mods, updated, state)
    return () => this.history.transact(state, old.target, '已回退 ' + old.target, plan)
  }

  private requireAuthorReview(
    plan: { file: string; id: string }[],
    approvals: { file: string }[],
    mods: Addon[]
  ) {
    for (const pkg of plan) {
      const current = find(mods, pkg.id)
      if (
        approvals.some(record => record.file === pkg.file) ||
        (!this.opts.demo && this.opts.reviewClient && current && current.side !== 'server')
      )
        fail('请在「作者更新」核对已安装版本、本服改动和双端分发后再批准。')
    }
  }

  private async prepareInstall(
    action: Extract<AddonAction, { type: 'install' }>,
    mods: Addon[],
    state: State,
    reviewedTree?: string
  ) {
    const { packages, originals, approvals } = await packageSources(this.opts)
    const pkg = packages.find(o => key(o.id) === key(action.id) && o.version === action.version)
    if (!pkg) fail('版本不在受信任的本地清单中。')
    if (action.sha256 && key(action.sha256) !== key(pkg.sha256)) {
      fail('待安装的 ZIP 摘要已变化，请刷新并重新确认。')
    }
    if (key(pkg.id) === key(BepInEx)) {
      const { edits, loader } = await prepareLoader(this.opts, pkg, mods, state)
      return () =>
        this.history.transact(
          state,
          BepInEx,
          '已安装 BepInEx ' + pkg.version + '，已核对启动文件。',
          edits,
          loader
        )
    }
    const plan = resolveInstall(pkg, packages, mods, state)
    if (reviewedTree) {
      if (plan.length !== 1) fail('依赖已变化，请重新核对更新。')
    } else this.requireAuthorReview(plan, approvals, mods)
    const operations: Edit[] = []
    const sync = emptySync()
    let overlayBytes = 0
    for (const item of plan) {
      const current = find(mods, item.id)
      const result = current ? await follow(this.opts, state, current, item, originals) : undefined
      if (reviewedTree && result?.expected !== reviewedTree) fail('本服改动已变化，请重新核对更新。')
      if (result) {
        if (result.reason) fail(result.reason)
        addSync(sync, result.sync)
        if ((overlayBytes += result.total) > overlayLimit) fail(overlayTooLarge)
      } else await verifyPlugin(this.opts.packagesDir, item)
      operations.push({
        target: item.id,
        from: current ? 'plugins' : null,
        to: 'plugins',
        expected: result?.expected,
        upstreamBefore: result?.upstreamBefore,
        upstreamAfter: sourceOf(item),
        create: async stage => {
          const files = await verifyPlugin(this.opts.packagesDir, item)
          for (const [name, data] of result?.overrides ?? []) files.set(name, data)
          await mkdir(stage)
          for (const [filename, content] of files) {
            const target = path.join(stage, ...filename.split('/'))
            await mkdir(path.dirname(target), { recursive: true })
            await writeFile(target, content, { flag: 'wx', mode: 0o600 })
          }
        }
      })
    }
    return () =>
      this.history.transact(
        state,
        pkg.id,
        (reviewedTree ? '已核准并更新 ' : '已安装 ') +
          pkg.id +
          ' ' +
          pkg.version +
          '，本次共 ' +
          plan.length +
          ' 项。' +
          (sync.retained || sync.merged
            ? '本服文件保留 ' + sync.retained + ' 个，合并 ' + sync.merged + ' 个。'
            : ''),
        operations
      )
  }
}
