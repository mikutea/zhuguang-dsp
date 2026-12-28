import { createHash } from 'node:crypto'
import { actionTitle, type Job, type Command, type Origin } from '../shared/contracts.js'
import { Problem, safeMessage } from './config.js'
import { Journal, type Policy } from './journal.js'

export type Progress = (text: string) => void
type Task = { job: Job; cmd: Command }
export type Result = string | { backupSkipped: true; message: string }
export type Perform = (cmd: Command, origin: Origin, note: Progress, signal: AbortSignal) => Promise<Result>
export const digestOf = (cmd: Command) => createHash('sha256').update(JSON.stringify(cmd)).digest('hex')

/** Journal first, execute serially. Persist only display data + a digest, never
 * raw mod configuration or a client-supplied path. Interrupted jobs stay terminal. */
export class Queue {
  private waiting: Task[] = []
  private active?: Promise<void>
  private failure: unknown
  private closing = false
  constructor(
    private journal: Journal,
    private perform: Perform,
    private change: () => void,
    private deadlineMs = 20 * 60_000
  ) {}
  private switching = false
  get busy() {
    return this.switching || !!this.active || !!this.waiting.length
  }
  reserveSwitch() {
    if (this.busy || !this.healthy) throw new Problem(409, 'BUSY', '控制台正在执行其他任务。')
    this.switching = true
    return () => { this.switching = false }
  }
  get healthy() {
    return !this.failure && !this.closing
  }
  submit(id: string, cmd: Command, origin: Origin = 'admin', digest = digestOf(cmd), policy?: Policy): Job {
    const old = this.journal.job(id, digest)
    if (old) return old
    if (this.switching) throw new Problem(409, 'BUSY', '控制台正在切换版本，请稍后再试。')
    if (!this.healthy) throw new Problem(503, 'QUEUE', '任务队列暂停，请检查数据库和磁盘空间。')
    if (this.waiting.length >= 20) throw new Problem(429, 'QUEUE', '等待中的任务过多，请稍后再试。')
    const label = origin === 'timer' ? '自动备份' : origin === 'recovery' ? '故障恢复' : actionTitle(cmd)
    const job: Job = {
      id,
      origin,
      action: cmd.type,
      label,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      steps: [],
      message: '已进入队列',
      state: 'queued'
    }
    this.journal.transact(() => {
      this.journal.saveJob(job, digest)
      if (policy) this.journal.policy = policy
    })
    this.waiting.push({ job, cmd })
    if (!this.active)
      this.active = Promise.resolve()
        .then(() => this.drain())
        .catch(e => {
          this.failure = e
        })
    return structuredClone(job)
  }
  private async drain() {
    while (this.waiting.length) {
      const { job, cmd } = this.waiting.shift()!
      const controller = new AbortController()
      const { signal } = controller
      const note: Progress = text => {
        signal.throwIfAborted()
        job.message = text
        job.steps.push({ text, at: new Date().toISOString() })
        this.journal.saveJob(job)
        this.change()
      }
      job.state = 'running'
      note('开始' + job.label)
      // Read-only probes can be cancelled. A write may still be returning from
      // the OS. Stop admissions, retain the mutex and do not advance the queue.
      const timer = setTimeout(() => {
        const reason = new Problem(
          503,
          'DEADLINE',
          '任务已超时。请核对操作结果后重启面板，后续任务不会自动执行。'
        )
        this.failure = reason
        controller.abort(reason)
        try {
          job.message = '任务超时，正在等待文件操作结束。请勿同时操作游戏。'
          this.journal.transact(() => {
            this.journal.saveJob(job)
            this.journal.policy = { ...this.journal.policy, locked: true }
          })
          this.change()
        } catch (error) {
          this.failure = error
        }
      }, this.deadlineMs)
      try {
        const result = await this.perform(cmd, job.origin, note, signal)
        signal.throwIfAborted()
        if (typeof result === 'string') job.message = result
        else {
          job.label = '定时检查'
          job.backupSkipped = true
          job.message = result.message
        }
        job.state = 'succeeded'
      } catch (error) {
        job.state = 'failed'
        job.message = safeMessage(signal.aborted ? signal.reason : error)
      } finally {
        clearTimeout(timer)
      }
      job.finishedAt = new Date().toISOString()
      this.journal.saveJob(job)
      if (signal.aborted) {
        this.journal.interruptPending('前一个任务超时，已取消排队的操作，请核对现场后手动重试。')
        this.waiting.length = 0
      }
      this.change()
    }
    this.active = undefined
  }
  async idle() {
    await this.active
  }
  async close() {
    this.closing = true
    await this.idle()
  }
}
