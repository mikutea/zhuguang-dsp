import { unlink } from 'node:fs/promises'
import { z } from 'zod'
import type { Addon, AuthorStatus, AuthorUpdate } from '../../shared/addons.js'
import {
  eligible,
  matchRecord,
  packageFor,
  previewAuthor,
  type AuthorAction,
  type Sources
} from './approval.js'
import { compare, packageSources, verifyPlugin, type PluginCatalog, type Publication } from './catalog.js'
import {
  atomic,
  checksum,
  dependency,
  entries,
  fail,
  folder,
  key,
  packageId,
  PackageError,
  parseJSON,
  read,
  safe,
  sha,
  stat,
  version,
  type AddonOptions
} from './files.js'
import { sides, type State } from './history.js'
import { checkPluginPaths, checkRequirements, download, writeExclusive } from './stage.js'

const interval = 6 * 3600_000
const retry = 30 * 60_000
const maxFile = 80 * 1024 ** 2
const maxStore = 256 * 1024 ** 2
const cache = z.strictObject({
  checkedAt: z.iso.datetime(),
  checked: z.number().int().nonnegative(),
  matched: z.number().int().nonnegative(),
  updates: z
    .array(
      z.strictObject({
        id: packageId,
        version,
        currentVersion: version,
        dependencies: z.array(dependency).max(100),
        side: z.union([sides, z.literal('unknown')]),
        stage: z.enum(['blocked', 'failed', 'staged', 'approved']),
        size: z.number().int().positive().nullable(),
        sha256: checksum.nullable(),
        uuid: z.string().uuid().nullable()
      })
    )
    .max(512)
})
type CachedItem = z.infer<typeof cache>['updates'][number]
type Candidate = { update: AuthorUpdate; uuid: string | null; dir?: string }
type Installation = { mods: Addon[]; state: State; sources: () => Promise<Sources> }

function cached({ update, uuid }: Candidate): CachedItem {
  const { id, version, currentVersion, dependencies, side, stage, size, sha256 } = update
  return { id, version, currentVersion, dependencies, side, stage, size, sha256, uuid }
}
function message(error: unknown) {
  return error instanceof PackageError ? error.message : '读取或核验失败，请检查文件、空间和权限。'
}
function fileName(item: { id: string; version: string }) {
  return item.id + '-' + item.version + '.zip'
}

/** One read-only worker. It can write only the private cache, never the
 * repository, game, distribution, job queue or trust records. */
export class AuthorMonitor {
  private timer?: NodeJS.Timeout
  private active?: Promise<void>
  private shutdown = new AbortController()
  private automatic = false
  private attemptedAt: string | null = null
  private checkedAt: string | null = null
  private nextAt: string | null = null
  private checked = 0
  private matched = 0
  private error: string | null = null
  private items: Candidate[] = []
  private generation?: number
  constructor(
    private readonly opts: AddonOptions,
    private readonly catalog: PluginCatalog,
    private readonly current: () => Promise<Installation>,
    private readonly revision: () => number
  ) {}

  private cacheFile() {
    return safe(this.opts.dataDir, 'addons', 'follow-cache.json')
  }

  async init() {
    try {
      const bytes = await read(await this.cacheFile(), 4 * 1024 ** 2)
      if (!bytes) return
      const prior = cache.parse(parseJSON(bytes))
      this.checkedAt = prior.checkedAt
      this.checked = prior.checked
      this.matched = prior.matched
      // Disk summaries are for display and cache verification only. Never
      // restore a permission, source path or approval token after a restart.
      this.items = prior.updates.map(({ uuid, ...item }) => ({
        uuid,
        update: {
          ...item,
          name: item.id.split('-')[1]!,
          source: 'thunderstore',
          installable: false,
          review: null,
          reason: '上次检查的记录，需重新核验。'
        }
      }))
    } catch {
      this.error = '上次检查记录不可用，请重新检查。'
    }
  }

  start() {
    if (this.automatic || this.opts.demo || this.shutdown.signal.aborted) return
    this.automatic = true
    this.schedule(3000)
  }

  private schedule(delay: number) {
    if (!this.automatic || this.shutdown.signal.aborted) return
    clearTimeout(this.timer)
    this.nextAt = new Date(Date.now() + delay).toISOString()
    this.timer = setTimeout(() => this.check(), delay)
    this.timer.unref()
  }

  async close() {
    clearTimeout(this.timer)
    this.automatic = false
    this.nextAt = null
    this.shutdown.abort()
    await this.active
  }

  status(): AuthorStatus {
    let error = this.error
    if (!error && this.checkedAt && !this.active) {
      try {
        if (this.generation !== this.revision() || !this.fresh())
          error = '显示上次检查记录。请重新检查后再审核。'
      } catch {
        error = '模组正在变更，请稍后重新检查。'
      }
    }
    return {
      automatic: this.automatic,
      running: !!this.active,
      attemptedAt: this.attemptedAt,
      checkedAt: this.checkedAt,
      nextAt: this.nextAt,
      checked: this.checked,
      matched: this.matched,
      error,
      updates: this.items.map(({ update }) =>
        error || this.active ? { ...update, review: null } : { ...update }
      )
    }
  }

  check(): AuthorStatus {
    if (!this.active && !this.shutdown.signal.aborted) {
      clearTimeout(this.timer)
      this.nextAt = null
      this.attemptedAt = new Date().toISOString()
      this.active = this.scan()
        .catch(error => {
          if (!this.shutdown.signal.aborted) this.error = message(error)
        })
        .finally(() => {
          this.active = undefined
          this.schedule(this.error || this.items.some(i => i.update.stage === 'failed') ? retry : interval)
        })
    }
    return this.status()
  }

  private fresh() {
    const age = this.checkedAt ? Date.now() - Date.parse(this.checkedAt) : Infinity
    return age >= 0 && age <= interval
  }

  async authorize(action: AuthorAction, state: State, mods: Addon[]) {
    const found = this.items.find(
      ({ update }) => update.id === action.id && update.version === action.version
    )
    if (
      this.error ||
      !this.fresh() ||
      this.active ||
      !found?.dir ||
      found.update.review !== action.review ||
      found.update.sha256 !== action.sha256 ||
      found.update.side !== action.side ||
      !action.approved
    )
      fail('审核记录已过期或不匹配，请重新检查作者更新。')
    const pkg = packageFor(found.update)
    const sources = await packageSources(this.opts)
    const result = await previewAuthor(this.opts, state, mods, sources, pkg, found.dir)
    if (result.reason) fail(result.reason)
    if (result.review !== action.review) fail('本服改动或版本清单已变化，请重新检查并确认。')
    return { pkg, dir: found.dir, expected: result.expected }
  }

  private async scan() {
    const generation = this.revision()
    const installation = await this.current()
    if (installation.state.pending) fail('请先恢复上次中断的模组变更。')
    const installed = installation.mods.filter(eligible)
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(5 * 60_000)])
    const publications = installed.length ? await this.catalog.publications(signal) : []
    if (installed.length && !publications.length) fail('Thunderstore 未返回有效的社区目录，保留上次记录。')
    const listed = new Map(publications.map(p => [p.offer.id, p]))
    const dir = await folder(this.opts.dataDir, 'addons', 'follow')
    const budget = { used: 0 }
    for (const name of await entries(dir)) budget.used += (await stat(await safe(dir, name)))?.size ?? 0
    const items: Candidate[] = []
    let matched = 0
    for (const mod of installed) {
      if (signal.aborted) fail('本轮检查超时，保留上次检查记录。')
      if (this.revision() !== generation) fail('模组清单已变化，请重新检查更新。')
      const entry = listed.get(mod.id)
      if (entry?.file) matched++
      if (!entry || compare(entry.offer.version, mod.version!) <= 0) continue
      items.push(
        await this.candidate(entry, mod, installation, await installation.sources(), dir, signal, budget)
      )
    }
    if (signal.aborted) fail('本轮检查超时，保留上次检查记录。')
    if (this.revision() !== generation) fail('模组清单已变化，请重新检查更新。')
    const checkedAt = new Date().toISOString()
    const data = JSON.stringify(
      cache.parse({ checkedAt, checked: installed.length, matched, updates: items.map(cached) })
    )
    if (Buffer.byteLength(data) > 4 * 1024 ** 2) fail('更新清单过大，请分批核对。')
    await atomic(await this.cacheFile(), data)
    const old = this.items
    this.items = items
    this.generation = generation
    this.checkedAt = checkedAt
    this.checked = installed.length
    this.matched = matched
    this.error = null
    for (const { update } of old) {
      if (!update.sha256 || items.some(i => fileName(i.update) === fileName(update))) continue
      // Only our previous, intact quarantine copy may be discarded. Never
      // touch the operator's repository, another version or an unknown file.
      try {
        const file = await safe(dir, fileName(update))
        const bytes = await read(file, maxFile)
        if (bytes && sha(bytes) === update.sha256) await unlink(file)
      } catch {
        // Retain unexpected files. The size budget still counts them.
      }
    }
  }

  private async candidate(
    { offer, file }: Publication,
    mod: Addon,
    { mods, state }: Installation,
    sources: Sources,
    dir: string,
    signal: AbortSignal,
    budget: { used: number }
  ): Promise<Candidate> {
    const update: AuthorUpdate = {
      ...offer,
      currentVersion: mod.version!,
      side: mod.side,
      stage: 'blocked',
      review: null,
      size: file?.size ?? null
    }
    const name = fileName(offer)
    const prior = this.items.find(item => fileName(item.update) === name)
    const result: Candidate = { update, uuid: file?.uuid ?? null }
    if (prior?.update.sha256) {
      // Retain the original identity even on failed or blocked rechecks. A
      // second refresh must not accept a changed archive of the same version.
      update.sha256 = prior.update.sha256
      update.size = prior.update.size
      result.uuid = prior.uuid
    }
    try {
      if (!file) fail('作者、版本或下载地址信息不完整，未自动获取。')
      if (this.opts.demo) fail('演示环境仅查询作者目录，不下载真实模组。')
      if (mod.locked) fail('版本已锁定，解锁后请重新检查。')
      if (
        ['jhosef-essentials', 'commonapi-commonapi'].includes(key(offer.id)) ||
        (await stat(await safe(this.opts.gameDir, 'BepInEx', 'patchers', offer.id)))
      )
        fail('该模组有本服补丁或独立预加载器，请配套重建和测试。')
      if (file.size > maxFile) fail('作者原包超过 80 MiB，请另行核对。')
      checkRequirements(offer)
      if (prior?.update.sha256 && (prior.uuid !== file.uuid || prior.update.size !== file.size))
        fail('同版本的发布标识或大小已变化，请核实作者发布记录。')
      const known = sources.originals.find(p => p.file === name)
      const approved = known && (await stat(await safe(this.opts.packagesDir, name)))
      const root = approved ? this.opts.packagesDir : dir
      const path = await safe(root, name)
      const cachedBytes = await read(path, maxFile)
      const expected = prior?.update.sha256 ?? known?.sha256
      if (!cachedBytes && budget.used + file.size > maxStore)
        fail('待审包已达到 256 MiB 上限，请先处理积压的更新。')
      update.stage = 'failed'
      const bytes = (expected && cachedBytes) || (await download({ ...offer, file: name }, signal, file.size))
      update.stage = 'blocked'
      const digest = sha(bytes)
      if (
        (expected && key(expected) !== digest) ||
        (cachedBytes && bytes !== cachedBytes && sha(cachedBytes) !== digest)
      )
        fail('同一版本出现不同的 ZIP 摘要，已阻止替换。')
      if (bytes.length !== file.size || bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50)
        fail('作者 ZIP 的大小或文件头不符合目录记录。')
      const pkg = packageFor({ ...update, sha256: digest })
      matchRecord(sources, pkg)
      const files = await verifyPlugin(root, pkg, bytes)
      checkPluginPaths(files)
      if (!cachedBytes) {
        signal.throwIfAborted()
        await writeExclusive(root, name, bytes)
        budget.used += bytes.length
      }
      update.sha256 = digest
      update.stage = approved ? 'approved' : 'staged'
      result.dir = root
      const preview = await previewAuthor(this.opts, state, mods, sources, pkg, root, files)
      update.reason = preview.reason
      update.review = preview.review
      update.sync = preview.sync
    } catch (error) {
      update.reason = message(error)
    }
    return result
  }
}
