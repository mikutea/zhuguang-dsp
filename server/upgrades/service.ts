import { rm } from 'node:fs/promises'
import { z } from 'zod'
import { version, type Notice } from '../../shared/contracts.js'
import type { UpdateAction, UpdatePolicy, UpdatesView } from '../../shared/updates.js'
import type { Control } from '../control.js'
import { Problem } from '../config.js'
import { atomic, read, safe, sha } from '../addons/files.js'
import { github } from './github.js'
import type { Runtime } from './runtime.js'
import { inspectSlot, pruneSlots, room, stageSlot, workingDir } from './slots.js'
import {
  compareVersions,
  displayVersion,
  maxZip,
  stableVersion,
  verifyAsset,
  verifyStable,
  type StableRelease
} from './stable.js'

const policy = z.strictObject({
  mode: z.enum(['manual', 'notify', 'idle']),
  locked: z.boolean(),
  syncSite: z.boolean()
})
export const actionSchema = z.union([
  z.strictObject({ action: z.literal('policy'), policy }),
  z.strictObject({ action: z.enum(['check', 'discard']) }),
  z.strictObject({ action: z.enum(['install', 'publish']), version: stableVersion }),
  // The verified previous selection can be the original local installation.
  z.strictObject({ action: z.literal('rollback'), version: displayVersion })
])
type Kind = 'host' | 'site'
type Offer = { proof: Buffer; release: StableRelease; offline: Kind | null; at: string }
type Mark = { version: string; digest: string }
const settingsKey = 'system.policy'
const offerKey = 'system.offer'
const historyKey = 'system.history'
const highKey = 'system.highest'
const intentKey = 'system.transition'
const hour = 3600_000
const conflict = (msg: string) => new Problem(409, 'UPDATE', msg)
const time = () => new Date().toISOString()
function mark(release: StableRelease) {
  return { version: release.version, digest: sha(JSON.stringify(release.assets)) }
}

export class SystemUpdates {
  private policy: UpdatePolicy
  private history: UpdatesView['history']
  private offer?: Offer
  private highest?: Mark
  private timer?: NodeJS.Timeout
  private retryAfter = 0
  private active?: Promise<void>
  private cleaning?: Promise<void>
  private readonly stop = new AbortController()
  private status: UpdatesView['status'] = 'idle'
  private message = '尚未检查。仅手动检查时访问 GitHub。'
  private siteVersion: string | null = null
  private lastAutoCheck = 0
  private readonly channel: UpdatesView['channel']
  private readonly previous: string | null

  constructor(
    private readonly control: Control,
    private readonly runtime?: Runtime,
    private readonly receiving = () => false,
    private readonly remote = github
  ) {
    const demo = control.config.mode === 'demo'
    this.channel = demo ? 'demo' : (runtime?.channel ?? 'source')
    const prior = runtime?.selection.previous?.version ?? runtime?.selection.base
    this.previous = prior && compareVersions(prior, version) < 0 ? prior : null
    const db = control.db
    this.policy = policy.safeParse(db.get(settingsKey)).data ?? {
      mode: 'manual',
      syncSite: false,
      locked: false
    }
    this.history = db.get<UpdatesView['history']>(historyKey) ?? []
    this.highest = db.get<Mark>(highKey)
    if (demo) return
    const cache = db.get<{ proof: string; offline: Kind | null; at: string }>(offerKey)
    if (cache) {
      try {
        this.offer = this.validate(Buffer.from(cache.proof), cache.offline, cache.at)
        this.lastAutoCheck = Date.parse(cache.at)
        this.describe()
      } catch {
        this.status = 'failed'
        this.message = '已忽略无效或过旧的检查记录，请重新检查。'
      }
    } else if (this.policy.mode !== 'manual') this.message = '已设置定期检查。'
  }

  async start() {
    if (this.channel === 'demo' || this.timer) return
    await this.refreshSite()
    if (this.stop.signal.aborted) return
    const intent = this.control.db.get<string>(intentKey)
    if (intent || this.runtime?.recovery) {
      if (this.runtime?.recovery || intent !== version) {
        this.policy = { ...this.policy, locked: true }
        this.control.db.put(settingsKey, this.policy)
        this.record('控制台切换未通过检查，已保留可用版本 ' + version + ' 并锁定自动安装。', 'failed')
      } else {
        this.record('控制台 ' + version + ' 已通过启动检查。')
      }
      this.control.db.put(intentKey, null)
      // Prune only after the trial has been accepted, outside the restart gap.
      const chosen = this.runtime?.selection
      if (chosen)
        this.cleaning = workingDir(this.control.config.dataDir)
          .then(root => pruneSlots(root, chosen))
          .catch(() => {})
    }
    if (this.offer?.offline === 'host' && this.offer.release.version === version) await this.clearOffer()
    this.timer = setInterval(() => this.tick(), 60_000)
    this.timer.unref()
  }
  async close() {
    clearInterval(this.timer)
    this.stop.abort()
    await this.active
    await this.cleaning
  }
  get switching() {
    return this.status === 'restarting'
  }
  get busy() {
    return !!this.active || this.switching
  }
  private async refreshSite() {
    this.siteVersion = await this.control.distribution.programVersion().catch(() => null)
  }
  private record(message: string, status: UpdatesView['status'] = 'idle') {
    this.status = status
    this.message = message
    if (this.history[0]?.message !== message) {
      this.history = [{ message, at: time() }, ...this.history].slice(0, 12)
      this.control.db.put(historyKey, this.history)
    }
    this.control.updates.emit('changed')
  }
  private describe() {
    const offer = this.offer!
    this.status = 'ready'
    this.message = offer.offline
      ? '离线包已验签，请确认后再安装或发布。'
      : offer.release.version === version
        ? '控制台已是当前稳定版。'
        : '发现稳定版 ' + offer.release.version + '，清单签名已验证。'
  }
  notice(): Notice | undefined {
    if (this.channel === 'demo') return
    if (this.status === 'failed')
      return { code: 'system-update', title: '系统更新未完成', text: this.message, page: 'server' }
    if (this.offer && this.offer.release.version !== version && !this.policy.locked)
      return {
        code: 'system-update',
        title: '逐光 ' + this.offer.release.version + ' 可用',
        text: '在「服务器 → 系统更新」查看发布版本与更新策略。',
        page: 'server'
      }
  }
  private barrier() {
    const { db, queue, latestSample: host } = this.control
    if (this.channel === 'demo') return '演示模式只读。'
    if (this.policy.locked) return '已锁定版本，请先解除锁定。'
    if (!queue.healthy || queue.busy || this.receiving()) return '请等待当前任务结束。'
    const now = Date.now(),
      game = db.policy
    if (game.locked || (host.state === 'stopped' && game.wanted && db.settings.value.restart))
      return '请先核对游戏维护或恢复状态。'
    if (
      !(Math.abs(now - Date.parse(host.sampledAt)) < 40_000) ||
      (host.state !== 'stopped' &&
        !(host.state === 'running' && host.bridgeReady && host.playerCount !== null))
    )
      return '无法确认游戏状态或在线人数，暂缓切换。'
    if (host.state === 'running' && host.playerCount !== 0) return '有玩家在线，暂缓切换。'
    if (
      host.state === 'running' &&
      game.nextBackup &&
      db.settings.value.backupMinutes &&
      game.nextBackup <= now + 180_000
    )
      return '定时备份即将开始或已到期，暂缓切换。'
    return null
  }
  private async reserve() {
    this.stop.signal.throwIfAborted()
    await this.control.refresh()
    this.stop.signal.throwIfAborted()
    const issue = this.barrier()
    if (issue) throw conflict(issue)
    return this.control.queue.reserveSwitch()
  }
  view(): UpdatesView {
    const offer = this.offer,
      latest = offer?.release.version ?? null
    const blocked = this.barrier()
    const ready = !this.busy && !blocked
    return {
      channel: this.channel,
      current: version,
      latest,
      previous: this.previous,
      policy: this.policy,
      siteConfigured: !!this.siteVersion,
      siteVersion: this.siteVersion,
      checkedAt: offer?.at ?? null,
      offlineKind: offer?.offline ?? null,
      source: offer ? (offer.offline ? 'offline' : 'github') : null,
      status: this.status,
      message: this.message,
      blocked,
      history: this.history,
      installable:
        ready &&
        !!this.runtime &&
        !!latest &&
        offer?.offline !== 'site' &&
        compareVersions(latest, version) > 0,
      publishable:
        ready &&
        !!latest &&
        offer?.offline !== 'host' &&
        !!this.siteVersion &&
        compareVersions(latest, this.siteVersion) > 0,
      rollbackable: ready && !!this.runtime && !!this.previous
    }
  }
  private validate(proof: Buffer, offline: Kind | null, at = time()): Offer {
    const release = verifyStable(proof)
    const last = this.highest
    if (
      compareVersions(release.version, version) < 0 ||
      (last &&
        (compareVersions(release.version, last.version) < 0 ||
          (release.version === last.version && last.digest !== mark(release).digest)))
    )
      throw conflict('已拒绝过期版本或同一版本下不同的发布包。')
    return { proof, release, offline, at }
  }
  private async offlinePath() {
    return safe(await workingDir(this.control.config.dataDir), 'offline.zip')
  }
  private async saveOffer(offer: Offer, bytes?: Buffer) {
    const highest = mark(offer.release)
    if (bytes) {
      await room(await workingDir(this.control.config.dataDir), bytes.length)
      await atomic(await this.offlinePath(), bytes)
    }
    const db = this.control.db
    db.transact(() => {
      db.put(offerKey, { proof: offer.proof.toString('utf8'), offline: offer.offline, at: offer.at })
      db.put(highKey, highest)
    })
    this.highest = highest
    this.offer = offer
    this.describe()
  }
  private async clearOffer() {
    if (this.offer?.offline) await rm(await this.offlinePath(), { force: true })
    this.control.db.put(offerKey, null)
    this.offer = undefined
  }
  private ensureFree() {
    if (this.channel === 'demo') throw new Problem(403, 'DEMO', '演示模式不执行系统更新。')
    if (this.busy || this.stop.signal.aborted) throw conflict('更新任务正在执行。')
  }
  private launch(status: 'downloading' | 'checking', note: string, operation: () => Promise<void>) {
    this.ensureFree()
    this.status = status
    this.message = note
    this.active = Promise.resolve(this.cleaning)
      .then(operation)
      .catch(error => {
        if (this.stop.signal.aborted) return
        this.retryAfter = Date.now() + (error instanceof Problem && error.code === 'UPDATE' ? 60_000 : hour)
        const reason =
          error instanceof Problem && error.code === 'UPDATE'
            ? error.message
            : status === 'checking'
              ? '检查失败，请核对网络、系统时间和发布签名，也可以导入离线包。'
              : '更新未完成，请核对发布包、站点身份、权限和可用空间。原版本仍保留。'
        this.record(reason, 'failed')
      })
      .catch(() => {
        this.status = 'failed'
        this.message = '无法写入更新记录，请检查磁盘。'
      })
      .finally(() => {
        this.active = undefined
      })
  }
  private check() {
    if (this.offer?.offline) throw conflict('请先使用或清除已导入的离线包。')
    this.launch('checking', '正在向 GitHub 检查稳定版…', async () => {
      const bytes = await this.remote.manifest(this.stop.signal)
      this.stop.signal.throwIfAborted()
      const next = this.validate(bytes, null)
      await this.saveOffer(next)
      this.lastAutoCheck = Date.now()
      this.retryAfter = 0
      this.record(this.message, 'ready')
    })
  }
  private async apply(op: 'install' | 'publish' | 'rollback', target: string) {
    const area = await workingDir(this.control.config.dataDir)
    const offer = this.offer
    let next = this.runtime?.selection.previous ?? null
    if (op === 'rollback') {
      if (!this.runtime || this.previous !== target) throw conflict('回退点已经变化，请刷新。')
      if (next) await inspectSlot(area, next)
    } else {
      if (!offer || offer.release.version !== target) throw conflict('版本已变更，请重新检查。')
      const kind = op === 'publish' ? 'site' : 'host'
      const { release, proof, offline } = this.validate(offer.proof, offer.offline)
      const asset = release.assets[kind]
      if (offline && offline !== kind) throw conflict('离线包类型不匹配。')
      await room(area, asset.size)
      const bytes = offline
        ? await read(await this.offlinePath(), maxZip)
        : await this.remote.asset(release, kind, this.stop.signal)
      if (!bytes) throw conflict('离线包已丢失，请重新导入。')
      verifyAsset(asset, bytes)
      this.stop.signal.throwIfAborted()
      if (op === 'publish') {
        await this.control.distribution.publishProgram(proof, bytes, () => this.reserve())
        await this.refreshSite()
        if (offline) await this.clearOffer()
        this.record('已使用本站身份发布玩家启动器 ' + target + '。')
        return
      }
      next = await stageSlot(area, proof, bytes)
    }
    if (!this.runtime) throw conflict('请使用完整发行包更新控制台。')
    const unlock = await this.reserve()
    try {
      if (op === 'rollback') {
        this.policy = { ...this.policy, locked: true }
        this.control.db.put(settingsKey, this.policy)
      }
      this.control.db.put(intentKey, target)
      this.record('正在切换到 ' + target + '，控制台将重新连接。', 'restarting')
      this.runtime.switchTo(next)
    } catch (error) {
      unlock()
      throw error
    }
  }
  private begin(op: 'install' | 'publish' | 'rollback', target: string) {
    const view = this.view()
    if (view.blocked) throw conflict(view.blocked)
    if (
      op === 'rollback'
        ? !view.rollbackable || view.previous !== target
        : target !== view.latest || !(op === 'install' ? view.installable : view.publishable)
    )
      throw conflict('选择的版本或目标已不可用，请刷新后再试。')
    this.launch('downloading', '正在准备并校验 ' + target + '…', () => this.apply(op, target))
  }
  async command(op: UpdateAction) {
    this.ensureFree()
    if (op.action === 'policy') {
      const value = policy.parse(op.policy)
      if (value.mode === 'idle' && !this.runtime && (!this.siteVersion || !value.syncSite))
        throw conflict('请先配置本站分发，或选择仅提醒。')
      if (value.syncSite && (value.mode !== 'idle' || !this.siteVersion))
        throw conflict('自动发布需要可用的玩家站点和空服更新模式。')
      this.control.db.put(settingsKey, value)
      this.policy = value
      this.record(
        value.locked
          ? '已锁定当前版本。'
          : value.mode === 'manual'
            ? '已切换到手动检查。'
            : value.mode === 'notify'
              ? '已开启稳定版更新提醒。'
              : '已开启空服自动更新。'
      )
    } else if (op.action === 'check') this.check()
    else if (op.action === 'discard') {
      this.launch('checking', '正在清除待用更新包…', async () => {
        await this.clearOffer()
        this.lastAutoCheck = Date.now()
        this.record('已清除待用更新包。')
      })
    } else if ('version' in op) this.begin(op.action, op.version)
    return this.view()
  }
  async importArchive(proof: Buffer, size: number, body: AsyncIterable<Buffer>, recheck: () => void) {
    this.ensureFree()
    let offer: Offer
    try {
      offer = this.validate(proof, null)
    } catch {
      throw new Problem(400, 'UPDATE', '清单验签失败、版本过旧或资产不一致。')
    }
    const options = (['host', 'site'] as const).filter(k => offer.release.assets[k].size === size)
    if (!options.length) throw new Problem(400, 'UPDATE', '请选择清单对应的 Host 或 Site 原始 ZIP。')
    this.launch('checking', '正在校验离线包…', async () => {
      const chunks: Buffer[] = []
      let length = 0
      for await (const chunk of body) {
        this.stop.signal.throwIfAborted()
        if ((length += chunk.length) > size) throw conflict('离线包过大。')
        chunks.push(chunk)
      }
      if (length !== size) throw conflict('离线包不完整。')
      const bytes = Buffer.concat(chunks, length)
      const digest = sha(bytes)
      const kind = options.find(k => digest === offer.release.assets[k].sha256)
      if (!kind) throw conflict('离线包与签名清单不一致。')
      if (kind === 'host' && (!this.runtime || compareVersions(offer.release.version, version) <= 0))
        throw conflict('此安装方式或版本不能使用该控制台更新包。')
      if (
        kind === 'site' &&
        (!this.siteVersion || compareVersions(offer.release.version, this.siteVersion) <= 0)
      )
        throw conflict('请先配置本站发行目录，并选择更高版本的 Site 更新包。')
      recheck()
      await this.saveOffer({ ...offer, offline: kind }, bytes)
      this.record(this.message, 'ready')
    })
    await this.active
    if (this.status === 'failed') throw new Problem(400, 'UPDATE', this.message)
    return this.view()
  }
  tick(now = Date.now()) {
    if (
      this.channel === 'demo' ||
      this.busy ||
      this.stop.signal.aborted ||
      this.policy.mode === 'manual' ||
      this.offer?.offline ||
      this.retryAfter > now
    )
      return
    if (now - this.lastAutoCheck >= 24 * hour) {
      this.check()
      return
    }
    if (this.policy.mode !== 'idle' || !this.offer) return
    if (this.status === 'failed') {
      // A failed check must never trigger an older cached download.
      if (this.policy.locked) return
      this.check()
      return
    }
    const view = this.view()
    if (view.installable) this.begin('install', this.offer.release.version)
    else if (this.policy.syncSite && view.publishable) this.begin('publish', this.offer.release.version)
  }
}
