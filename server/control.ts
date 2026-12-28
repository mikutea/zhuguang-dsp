import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { assertUpload, releaseUpload } from './uploads.js'
import { join } from 'node:path'
import {
  expectedGame,
  maintenance,
  type Command,
  type GameExpectation,
  type Host,
  type HostSample,
  type Notice,
  type Origin,
  type Snapshot
} from '../shared/contracts.js'
import { Problem, safeMessage, type Config } from './config.js'
import { acquireTargets } from './ownership.js'
import { createHost, demoHistory, ensureDemoRoot, validateDemoRestore } from './host/index.js'
import { Vault } from './vault/index.js'
import { Drills } from './drills.js'
import { VolumeMonitor } from './volumes.js'
import { diskAlerts, diskTitle } from '../shared/storage.js'
import { Alerts } from './alerts.js'
import { Distribution } from './distribution.js'
import { Addons } from './addons/index.js'
import { Steam } from './steam/index.js'
import { Journal } from './journal.js'
import { Queue, type Progress, type Result } from './queue.js'
import { unchangedIdleWorld } from './idle.js'

const minute = 60_000
function requireState(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Problem(409, 'PRECONDITION', message)
}
function matchConsent(expected: GameExpectation | undefined, current: HostSample) {
  if (!expected) return
  requireState(
    expected.state === current.state && expected.pid === current.pid,
    '游戏进程或运行状态发生变化，请刷新后重新确认。'
  )
  if (expected.state === 'stopped') return
  if (expected.playerCount !== null)
    requireState(
      current.playerCount !== null && current.playerCount <= expected.playerCount,
      '在线人数增加或无法确认，已取消停服。请重新核对玩家名单。'
    )
  if (expected.playerCount === null && expected.connections === null)
    requireState(
      !current.playerCount && !current.players?.length,
      '已检测到在线玩家，已取消停服。请重新核对玩家名单。'
    )
  if (expected.connections) {
    const allowed = new Set(expected.connections)
    requireState(
      current.players?.every(p => allowed.has(p.id)),
      '出现新的玩家连接或无法确认名单，已取消停服。'
    )
  }
}
function unknown(mode: Config['mode']): HostSample {
  return {
    source: mode,
    state: 'unknown',
    sampledAt: new Date().toISOString(),
    pid: null,
    bridgeReady: false,
    uptimeSeconds: null,
    currentSave: null,
    lastSavedAt: null,
    playerCount: null,
    players: null,
    events: null,
    versions: { game: null, nebula: null, bepinex: null, bridge: null },
    metrics: {
      cpuPercent: null,
      memoryBytes: null,
      totalMemoryBytes: null,
      diskFreeBytes: null,
      networkReceiveBytesPerSecond: null,
      networkSendBytesPerSecond: null,
      ups: null,
      tps: null
    },
    capabilities: { save: false, start: false, stop: false, playerActions: false }
  }
}

export class Control {
  readonly alerts: Alerts
  private readonly volumes: VolumeMonitor
  readonly drills: Drills
  readonly queue: Queue
  readonly vault: Vault
  readonly addons: Addons
  readonly distribution = new Distribution(this)
  readonly steam: Steam
  readonly updates = new EventEmitter()
  private reading?: Promise<HostSample>
  private timer?: NodeJS.Timeout
  private since = Date.now()
  private last: HostSample
  private constructor(
    readonly config: Config,
    readonly db: Journal,
    readonly host: Host,
    private readonly release: () => Promise<void>
  ) {
    this.last = unknown(config.mode)
    this.vault = new Vault({
      saveDir: config.host.saveDirectory,
      backupDir: config.backupDir,
      activeSave: '_lastexit_',
      workDir: join(config.dataDir, 'vault'),
      validateRestore: config.mode === 'demo' ? validateDemoRestore : undefined
    })
    this.drills = new Drills(db, this.vault)
    this.volumes = new VolumeMonitor(config, db)
    this.alerts = new Alerts(db, () => this.updates.emit('changed'))
    this.addons = new Addons({
      gameDir: config.gameDir,
      dataDir: config.dataDir,
      lockFile: config.lockFile,
      packagesDir: config.packagesDir,
      demo: config.mode === 'demo',
      directZip: config.directZip,
      directSha256: config.directSha256,
      reviewClient: (...args) => this.distribution.review(...args),
      isStopped: this.stopped
    })
    this.steam = new Steam({
      gameDir: config.gameDir,
      dataDir: config.dataDir,
      demo: config.mode === 'demo',
      steam: config.steam
    })
    this.queue = new Queue(db, this.perform.bind(this), () => this.updates.emit('changed'))
  }
  static async open(config: Config, suppliedHost?: Host, monitor = true) {
    if (config.mode === 'demo') await ensureDemoRoot(config.dataDir)
    const release = await acquireTargets(config)
    let journal: Journal | undefined
    try {
      const db = (journal = new Journal(config))
      // An interrupted demo restore can leave a file between renames. The fixture
      // has no process while this database is exclusively owned and the host is
      // not yet constructed. Restore its previous group before validating it.
      if (config.mode === 'demo')
        await new Vault({
          saveDir: config.host.saveDirectory,
          backupDir: config.backupDir,
          workDir: join(config.dataDir, 'vault'),
          activeSave: '_lastexit_',
          validateRestore: validateDemoRestore
        }).recover(async () => true)
      const ctrl = new Control(config, db, suppliedHost ?? (await createHost(config.host)), release)
      await ctrl.vault.recover(ctrl.stopped)
      await ctrl.addons.init()
      await ctrl.steam.init()
      if (config.mode === 'demo' && !db.get('initialized')) {
        db.transact(() => {
          for (const sample of demoHistory()) db.record(sample)
        })
        const copy = await ctrl.vault.backup('scheduled')
        db.policy = { ...db.policy, lastBackup: copy.createdAt }
        const id = randomUUID()
        const at = copy.createdAt!
        db.saveJob(
          {
            id,
            label: '自动备份',
            action: 'backup',
            state: 'succeeded',
            origin: 'timer',
            createdAt: at,
            finishedAt: at,
            steps: [{ at, text: '首次启动演示环境，已备份示例存档。' }],
            message: '已核验 ' + copy.members.length + ' 个文件。'
          },
          id
        )
        db.put('initialized', true)
      }
      await ctrl.refresh()
      if (monitor) ctrl.startMonitoring()
      return ctrl
    } catch (e) {
      journal?.close()
      await release()
      throw e
    }
  }
  startMonitoring() {
    if (this.timer) return
    if (this.config.authorChecks !== false) this.addons.startFollowing()
    this.timer = setInterval(() => {
      this.refresh().then(() => this.tick()).catch(() => {
        this.last = unknown(this.config.mode)
      })
    }, this.config.mode === 'demo' ? 10_000 : 15_000)
    this.timer.unref()
  }
  get latestSample() {
    return this.last
  }
  private async observe(parent?: AbortSignal) {
    const deadline = AbortSignal.timeout(32_000)
    const signal = parent ? AbortSignal.any([parent, deadline]) : deadline
    signal.throwIfAborted()
    // A probe is read-only, so a wedged device must not hold a job forever.
    return new Promise<HostSample>((resolve, reject) => {
      const stop = () =>
        reject(parent?.aborted ? parent.reason : new Problem(503, 'SAMPLE', '主机采样超时，未确认游戏状态。'))
      signal.addEventListener('abort', stop, { once: true })
      this.host
        .sample(signal)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', stop))
    })
  }
  private stopped = async () => (await this.observe()).state === 'stopped'
  async close() {
    clearInterval(this.timer)
    await this.queue.close()
    await this.addons.close()
    await this.reading?.catch(() => {})
    try {
      this.db.close()
    } finally {
      await this.release()
    }
  }
  async refresh(): Promise<HostSample> {
    if (!this.reading)
      this.reading = Promise.all([this.observe().catch(() => unknown(this.config.mode)), this.volumes.poll()])
        .then(([host, readings]) => {
          const now = Date.now(),
            policy = this.db.policy,
            settings = this.db.settings.value
          const sampled = Date.parse(host.sampledAt)
          const gap = sampled - Date.parse(this.last.sampledAt)
          const low =
            host.state === 'running' &&
            host.bridgeReady &&
            host.playerCount !== null &&
            host.playerCount > 0 &&
            host.metrics.ups !== null &&
            host.metrics.ups < settings.lowUps &&
            Math.abs(now - sampled) <= 45_000
          // Only continuous observations of the same process can establish a minute of low UPS.
          const continuous =
            this.last.state === 'running' &&
            host.pid !== null &&
            this.last.pid === host.pid &&
            gap >= 0 &&
            gap < 30_000
          policy.lowSince = low ? (continuous && policy.lowSince !== null ? policy.lowSince : sampled) : null
          if (host.state === 'running' && host.bridgeReady && !this.queue.busy) policy.wanted = true
          policy.stoppedAt = host.state === 'stopped' ? (policy.stoppedAt ?? now) : null
          policy.attempts = policy.attempts.filter(t => now - t < 30 * minute)
          this.db.transact(() => {
            this.db.record(host)
            this.db.policy = policy
          })
          this.last = host
          const maintaining =
            this.queue.busy &&
            this.db
              .pending()
              .some(
                job =>
                  job.state === 'running' &&
                  ['start', 'restart', 'stop', 'restore', 'steam', 'addon', 'backup'].includes(job.action)
              )
          const disks = this.volumes.observe(readings, host.metrics.diskFreeBytes, now)
          this.alerts.observe(host, policy, settings, this.queue.healthy, maintaining, disks)
          return host
        })
        .finally(() => {
          this.reading = undefined
        })
    return this.reading
  }
  tick(now = Date.now()) {
    if (!this.queue.healthy || this.queue.busy || Math.abs(now - Date.parse(this.last.sampledAt)) > 45_000)
      return
    const { value } = this.db.settings
    const p = this.db.policy
    if (
      p.nextBackup &&
      p.nextBackup <= now &&
      value.backupMinutes &&
      this.last.capabilities.save &&
      this.last.bridgeReady
    ) {
      this.queue.submit(randomUUID(), { type: 'backup' }, 'timer', undefined, {
        ...p,
        nextBackup: now + minute * value.backupMinutes
      })
      return
    }
    if (
      !value.restart ||
      !p.wanted ||
      p.locked ||
      !p.stoppedAt ||
      this.last.state !== 'stopped' ||
      !this.last.capabilities.start
    )
      return
    if (now - this.since < minute || now - p.stoppedAt < 30_000 || p.attempts.length >= 3) return
    if (p.attempts.length && now - p.attempts.at(-1)! < p.attempts.length * minute) return
    this.queue.submit(randomUUID(), { type: 'start' }, 'recovery', undefined, {
      ...p,
      attempts: [...p.attempts, now]
    })
  }
  snapshot(): Snapshot {
    const stale = Date.now() - Date.parse(this.last.sampledAt) > 45_000
    const host = stale ? unknown(this.config.mode) : this.last
    const { events: _, ...display } = host
    const notices: Notice[] = []
    const add = (code: string, title: string, text: string, page: Notice['page']) =>
      notices.push({ code, title, text, page })
    const settings = this.db.settings,
      p = this.db.policy
    const { lowDiskGB, lowUps } = settings.value
    const volumes = this.volumes.status(stale)
    if (!this.queue.healthy)
      add(
        'queue',
        '任务队列暂停',
        '请核对活动记录、磁盘空间和文件权限，确认在途操作结束后重启面板。',
        'activity'
      )
    if (host.state === 'unknown')
      add('host', '无法确认游戏状态', '请核对游戏路径、受管进程和读取权限。', 'server')
    else if (host.state === 'running' && !host.bridgeReady)
      add('bridge', '尚未收到就绪心跳', '请检查 Bridge 是否加载且能读到当前存档。', 'server')
    for (const volume of volumes) {
      const code = diskAlerts[volume.roles[0]!]
      if (volume.freeBytes === null) {
        if (!stale)
          add(
            code,
            diskTitle(volume.roles) + '余量未知',
            '未能读取可用空间，请检查磁盘连接和访问权限。',
            'server'
          )
      } else if (volume.freeBytes < lowDiskGB * 1024 ** 3) {
        add(
          code,
          diskTitle(volume.roles) + '空间不足',
          '剩余空间低于 ' + lowDiskGB + ' GiB，请及时处理。',
          'server'
        )
      }
    }
    if (p.lowSince !== null && Date.parse(host.sampledAt) - p.lowSince >= minute && host.metrics.ups !== null)
      add('ups', '逻辑帧率偏低', '实测 UPS 持续低于 ' + lowUps + '，请检查主机负载。', 'server')
    if (p.backupError) add('backup', '最近一次备份未完成', p.backupError, 'activity')
    if (p.cleanupError) add('cleanup', '旧备份清理未完成', p.cleanupError, 'activity')
    if (p.locked)
      add(
        'blocked',
        '已暂停自动恢复',
        '上次操作中断或维护失败。请先核对活动记录和游戏状态，再手动启动或重启。',
        'activity'
      )
    else if (p.wanted && host.state === 'stopped' && !this.queue.busy)
      add(
        'stopped',
        '游戏意外停止',
        settings.value.restart
          ? p.attempts.length >= 3
            ? '恢复尝试已达上限，请查看日志。'
            : '正在等待可用的启动任务和重试间隔。'
          : '自动恢复未开启。',
        'server'
      )
    if (this.alerts.active.includes('overdue'))
      add('overdue', '定时备份逾期', '定时检查已逾期 5 分钟，请核对备份记录与游戏心跳。', 'saves')
    if (this.alerts.unhealthy)
      add('notifications', '通知记录暂不可用', '请检查面板数据目录和磁盘余量。', 'settings')
    return {
      alerts: this.alerts.status(),
      volumes,
      host: display,
      settings,
      notices,
      lastBackup: p.lastBackup,
      lastBackupSkippedAt:
        !p.backupError && p.idleCheck?.copyAt === p.lastBackup ? (p.idleCheck?.checkedAt ?? null) : null,
      nextBackup: p.nextBackup ? new Date(p.nextBackup).toISOString() : null,
      recovery: { wanted: p.wanted, attempts: p.attempts.length, locked: p.locked },
      pending: this.db.pending(),
      lastCompletedId: this.db.lastCompletedId(),
      feed: this.db.feed()
    }
  }
  private async perform(
    command: Command,
    origin: Origin,
    note: Progress,
    signal: AbortSignal
  ): Promise<Result> {
    let interrupting = false,
      backupRecorded = false
    const activeBackup =
      command.type === 'backup' && (!command.name || command.name.toLowerCase() === '_lastexit_')
    const protect = async () => {
      note('请求游戏写入存档，等待匹配的保存回执')
      const saved = await this.host.save(signal)
      requireState(saved.saveName === '_lastexit_', '保存目标不一致，已停止后续操作。')
      note('游戏已确认保存，正在校验保护副本')
      const b = await this.vault.backup('protection', saved.saveName, saved.members, signal)
      requireState(b.status === 'verified', '保护副本未通过校验，已取消停服。')
      this.db.policy = { ...this.db.policy, lastBackup: b.createdAt }
      note('已核实 ' + b.members.length + ' 个文件的 SHA-256，保留副本 ' + b.id)
    }
    const start = async () => {
      await this.vault.recover(this.stopped)
      await this.addons.assertReady()
      await this.steam.assertReady()
      note('启动受管实例，等待游戏世界就绪')
      await this.host.start(signal)
      const running = await this.observe(signal)
      requireState(
        running.state === 'running' && running.bridgeReady,
        '没有收到新实例的就绪确认，请查看日志。'
      )
      this.db.policy = {
        ...this.db.policy,
        wanted: true,
        locked: false,
        stoppedAt: null,
        attempts: origin === 'recovery' ? this.db.policy.attempts : []
      }
    }
    try {
      if (command.type === 'settings' || command.type === 'rollback') {
        const current = this.db.settings
        requireState(current.id === command.base, '设置已由其他页面更改，请刷新后重新预览。')
        const value =
          command.type === 'settings'
            ? command.value
            : this.db.history().find(r => r.id === command.revision)?.value
        requireState(value, '该设置版本已过期。')
        this.db.transact(() => {
          this.db.change(value)
          const p = this.db.policy
          if (value.backupMinutes !== current.value.backupMinutes)
            p.nextBackup = value.backupMinutes ? Date.now() + value.backupMinutes * minute : null
          if (value.lowUps !== current.value.lowUps) p.lowSince = null
          this.db.policy = p
        })
        return '设置已生效，之前的设置可从历史记录恢复。'
      }
      if (command.type === 'rehearse') return await this.drills.run(command.id, signal, note)
      if (command.type === 'verify') {
        const copy = await this.vault.verify(command.id, signal)
        return '校验通过，' + copy.members.length + ' 个文件与清单一致。'
      }
      if (command.type === 'import') {
        note('检查压缩文件路径、大小与文件组完整性')
        await assertUpload(this.db, this.config.dataDir, command.upload, signal)
        const copy = await this.vault.importZip(command.upload, signal)
        return '已导入 ' + copy.saveName + '，尚未替换游戏存档。'
      }
      if (command.type === 'addon' && !maintenance(command)) return await this.addons.run(command.change)
      if (command.type === 'check-steam') {
        const checked = await this.steam.check(signal)
        return '当前 Steam 公共分支构建号为 ' + checked.latest + '。'
      }
      if (command.type === 'steam') {
        if (command.change.type === 'pin')
          return await this.steam.run(command.change, this.stopped, note, signal)
        note('核对 Steam 构建版本、文件和锁定状态')
        await this.steam.validate(command.change, signal)
      }
      if (command.type === 'addon') {
        note('检查文件、版本锁及依赖')
        await this.addons.validate(command.change)
      }
      if (command.type === 'restore') {
        note('恢复前校验所有文件和目标存档')
        await this.vault.preflightRestore(command.id, signal)
      }
      const current = await this.observe(signal)
      const running = current.state === 'running'
      requireState(current.state !== 'unknown', '当前无法确定游戏状态，未执行操作。')
      if (command.type === 'kick') {
        requireState(
          current.capabilities.playerActions && current.players?.some(p => p.id === command.id),
          '连接已过期或游戏未开放此操作。'
        )
        await this.host.kick(command.id, signal)
        return '已确认目标连接离开，玩家仍可重新加入。'
      }
      if (command.type === 'start') {
        requireState(current.capabilities.start && !running, '游戏已运行或启动任务不可用。')
        await start()
        return '受管游戏已就绪。'
      }
      if (command.type === 'save') {
        requireState(current.capabilities.save, '游戏暂未就绪，无法请求保存。')
        const result = await this.host.save(signal)
        return result.saveName + ' 已写入，游戏确认了 ' + result.members.length + ' 个文件。'
      }
      if (command.type === 'backup') {
        let expected: string[] | undefined
        if (running && activeBackup) {
          requireState(current.capabilities.save, '游戏尚未就绪，已取消当前进度备份。')
          if (origin === 'timer') {
            note('检查在线状态、游戏进度和现有存档')
            const idleCheck = await unchangedIdleWorld(this.db, this.host, current, this.vault, signal)
            if (idleCheck) {
              this.db.policy = { ...this.db.policy, idleCheck }
              return {
                backupSkipped: true,
                message: '空服已暂停，存档与已校验副本一致。本次未请求游戏保存，未创建或清理备份。'
              }
            }
          }
          note('正在请求游戏保存当前进度')
          const saved = await this.host.save(signal)
          requireState(saved.saveName === '_lastexit_', '保存文件名不一致，未创建副本。')
          expected = saved.members
        }
        note('复制完整存档组并逐件校验')
        const backup = await this.vault.backup(
          origin === 'timer' ? 'scheduled' : 'manual',
          command.name,
          expected,
          signal
        )
        if (activeBackup)
          this.db.policy = { ...this.db.policy, lastBackup: backup.createdAt, backupError: null }
        backupRecorded = true
        note('备份已校验，副本编号 ' + backup.id)
        if (origin === 'timer') {
          note('按保留数量清理旧的定时备份')
          try {
            await this.vault.prune(this.db.settings.value.keep, signal)
            if (this.db.policy.cleanupError) this.db.policy = { ...this.db.policy, cleanupError: null }
          } catch (error) {
            const message = '新备份已校验，旧备份清理未完成。' + safeMessage(error)
            this.db.policy = { ...this.db.policy, cleanupError: message }
            throw new Problem(500, 'CLEANUP', message)
          }
        }
        return backup.saveName + ' 已备份，' + backup.members.length + ' 个文件均通过校验。'
      }
      if (command.type === 'stop' && !running) {
        this.db.policy = { ...this.db.policy, wanted: false }
        return '已确认游戏停止，未重复备份或发送停止指令。'
      }
      const consent = command.expected ?? expectedGame(command, current)
      matchConsent(consent, current)
      if (!maintenance(command)) requireState(running, '服务器已经停止，请使用启动操作。')
      if (running) {
        requireState(current.capabilities.stop && current.capabilities.save, '游戏未就绪，无法安全停服。')
        if (command.type !== 'stop') {
          note('检查当前账户能否重新启动游戏')
          await this.host.assertRestartable?.(signal)
        }
        await protect()
        signal.throwIfAborted()
        note('重新确认游戏进程及待断开的玩家连接')
        const verified = await this.observe(signal)
        matchConsent(consent, verified)
        requireState(verified.capabilities.stop && verified.bridgeReady, '已失去游戏心跳，取消停服。')
        interrupting = true
        this.db.policy = { ...this.db.policy, wanted: false }
        note('请求优雅退出并核对原进程是否结束')
        await this.host.stop(signal)
        requireState(await this.stopped(), '未确认游戏已停止，已取消后续操作。')
      }
      if (command.type === 'stop') return '已保留保护副本，游戏已正常退出。'
      if (command.type === 'restart') {
        await start()
        return '游戏已重启，并收到新的就绪心跳。'
      }
      interrupting = true
      signal.throwIfAborted()
      requireState(await this.stopped(), '游戏仍在运行，已停止变更。')
      // A deliberate maintenance action on a stopped game supersedes a pending crash restart.
      if (!running) this.db.policy = { ...this.db.policy, wanted: false }
      let message = ''
      if (command.type === 'restore') {
        note('保留当前文件组，校验并替换整组存档')
        const result = await this.vault.restore(command.id, this.stopped, signal)
        if (result.protection) note('替换前的存档已保留，副本编号 ' + result.protection.id)
        message =
          result.saveName === result.backup.saveName
            ? '已从备份还原 ' + result.saveName + ' 的 ' + result.backup.members.length + ' 个配套文件。'
            : '已将 ' + result.backup.saveName + ' 恢复到 ' + result.saveName + '。'
      } else if (command.type === 'steam') {
        message = await this.steam.run(command.change, this.stopped, note, signal)
      } else if (command.type === 'addon') {
        note('重新核对待改内容并保存变更历史')
        message = await this.addons.run(command.change)
      } else throw new Error('未知操作。')
      note(message)
      if (running) await start()
      return message + (running ? ' 游戏已重新就绪。' : ' 游戏保持停止。')
    } catch (e) {
      if (interrupting) this.db.policy = { ...this.db.policy, locked: true }
      if (activeBackup && !backupRecorded) this.db.policy = { ...this.db.policy, backupError: safeMessage(e) }
      throw e
    } finally {
      if (command.type === 'import')
        await releaseUpload(this.db, this.config.dataDir, command.upload).catch(() => {})
      // A telemetry fault must not change a completed operation's receipt.
      try {
        if (this.reading) await this.reading
        if (!signal.aborted) await this.refresh()
        else this.last = unknown(this.config.mode)
      } catch {
        this.last = unknown(this.config.mode)
      }
    }
  }
}
