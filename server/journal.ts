import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type {
  Activity,
  FeedItem,
  HostSample,
  Job,
  RecordPoint,
  Revision,
  RosterEntry,
  Settings,
  TimeSpan
} from '../shared/contracts.js'
import { Problem, type Config } from './config.js'
import { intervalMs } from './performance.js'

export const spans: Record<TimeSpan, number> = {
  '1h': 3600_000,
  '6h': 21600_000,
  '24h': 86400_000,
  '7d': 604800_000
}
const parse = <T>(row: Record<string, unknown>) => JSON.parse(String(row.value)) as T
const iso = (ms = Date.now()) => new Date(ms).toISOString()
export interface Policy {
  wanted: boolean
  locked: boolean
  stoppedAt: number | null
  attempts: number[]
  nextBackup: number | null
  lastBackup: string | null
  backupError: string | null
  cleanupError?: string | null
  lowSince: number | null
  idleCheck?: { checkedAt: string; copyAt: string; copyId: string; fingerprint: string }
}
// Separate lock database keeps ownership for the lifetime of this process. SQLite
// releases the lock on process exit, including unclean exits. Keep both files local.
export class Journal {
  private readonly db!: DatabaseSync
  private readonly owner: DatabaseSync
  private trimmedAt = 0
  constructor(config: Config) {
    mkdirSync(config.dataDir, { recursive: true })
    this.owner = new DatabaseSync(join(config.dataDir, 'instance.sqlite'))
    try {
      this.owner.exec('BEGIN EXCLUSIVE')
    } catch {
      this.owner.close()
      throw new Error('此数据目录已由另一个面板使用，未接管任务。')
    }
    try {
      this.db = new DatabaseSync(join(config.dataDir, 'dyson.sqlite'))
      this.db.exec(
        'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;' +
          'CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);' +
          'CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,digest TEXT NOT NULL,state TEXT NOT NULL,created TEXT NOT NULL,value TEXT NOT NULL);' +
          'CREATE INDEX IF NOT EXISTS job_time ON jobs(created DESC);' +
          'CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY AUTOINCREMENT,value TEXT NOT NULL,at TEXT NOT NULL);' +
          'CREATE TABLE IF NOT EXISTS samples(t INTEGER PRIMARY KEY,value TEXT NOT NULL);' +
          'CREATE TABLE IF NOT EXISTS events(sid TEXT NOT NULL,seq INTEGER NOT NULL,at TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(sid,seq));' +
          'CREATE INDEX IF NOT EXISTS event_time ON events(at DESC);'
      )
      const mode = this.get<string>('mode')
      if (mode && mode !== config.mode) throw new Error('演示数据与真实面板数据必须使用不同目录。')
      if (!mode) this.put('mode', config.mode)
      if (!this.db.prepare('SELECT 1 FROM changes LIMIT 1').get()) this.change(config.defaults)
      if (!this.get('policy'))
        this.policy = {
          wanted: false,
          locked: false,
          stoppedAt: null,
          attempts: [],
          nextBackup: config.defaults.backupMinutes
            ? Date.now() + config.defaults.backupMinutes * 60_000
            : null,
          lastBackup: null,
          backupError: null,
          cleanupError: null,
          lowSince: null
        }
      this.interruptPending('面板曾中断，任务未重放。请先核对游戏和存档状态。')
    } catch (error) {
      this.db?.close()
      this.owner.close()
      throw error
    }
  }
  close() {
    this.db.close()
    this.owner.close()
  }
  interruptPending(message: string) {
    this.transact(() => {
      const pending = this.pending()
      for (const job of pending) {
        job.state = 'interrupted'
        job.finishedAt = iso()
        job.message = message
        this.saveJob(job)
      }
      if (pending.length) this.policy = { ...this.policy, locked: true }
    })
  }
  private query<T>(sql: string, ...args: (number | string)[]): T[] {
    return this.db
      .prepare(sql)
      .all(...args)
      .map(row => parse<T>(row))
  }
  transact(fn: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  get<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)
    return row ? parse<T>(row) : undefined
  }
  put(key: string, value: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, JSON.stringify(value))
  }
  get policy() {
    return this.get<Policy>('policy')!
  }
  set policy(v: Policy) {
    this.put('policy', v)
  }
  get settings(): Revision {
    return this.history(1)[0]!
  }
  history(limit = 100): Revision[] {
    return this.db
      .prepare('SELECT * FROM changes ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map(r => ({ id: Number(r.id), value: parse<Settings>(r), at: String(r.at) }))
  }
  change(settings: Settings) {
    this.db.prepare('INSERT INTO changes(value,at) VALUES(?,?)').run(JSON.stringify(settings), iso())
    this.db.exec('DELETE FROM changes WHERE id <= (SELECT max(id)-100 FROM changes)')
  }
  saveJob(job: Job, digest?: string) {
    if (digest)
      this.db
        .prepare('INSERT INTO jobs VALUES(?,?,?,?,?)')
        .run(job.id, digest, job.state, job.createdAt, JSON.stringify(job))
    else
      this.db
        .prepare('UPDATE jobs SET state=?, value=? WHERE id=?')
        .run(job.state, JSON.stringify(job), job.id)
  }
  job(id: string, digest?: string) {
    const entry = this.db.prepare('SELECT digest,value FROM jobs WHERE id=?').get(id)
    if (!entry) return undefined
    if (digest && entry.digest !== digest)
      throw new Problem(409, 'CONFLICT', '相同请求编号对应不同操作，请重新提交。')
    return parse<Job>(entry)
  }
  pending() {
    return this.query<Job>("SELECT value FROM jobs WHERE state IN ('queued','running') ORDER BY rowid")
  }
  lastCompletedId(): string | null {
    // Jobs run serially. Use the durable order even if clocks move or player events fill the feed.
    const row = this.db
      .prepare("SELECT id FROM jobs WHERE state NOT IN ('queued','running') ORDER BY rowid DESC LIMIT 1")
      .get()
    return row ? String(row.id) : null
  }
  // Relate an existing snapshot to a completed timer job, including across panel upgrades.
  timerStarted(copyAt: string) {
    const matches = this.query<Job>(
      `SELECT value FROM jobs WHERE state='succeeded' AND created<=?
       AND json_extract(value, '$.action')='backup' AND json_extract(value, '$.finishedAt')>=?
       ORDER BY rowid DESC LIMIT 2`,
      copyAt,
      copyAt
    )
    if (matches.length !== 1) return null
    const job = matches[0]
    if (
      job?.action !== 'backup' ||
      job.origin !== 'timer' ||
      job.backupSkipped ||
      !job.finishedAt ||
      job.finishedAt < copyAt
    )
      return null
    const at = Date.parse(job.createdAt)
    return Number.isFinite(at) && at <= Date.parse(copyAt) ? at : null
  }
  emptySince(since: number, until = Date.now()) {
    if (!Number.isSafeInteger(since) || since >= until || until - since > spans['7d']) return false
    if (this.db.prepare('SELECT 1 FROM events WHERE at>=? LIMIT 1').get(iso(since))) return false
    let seen = since
    const rows = this.db.prepare('SELECT t,value FROM samples WHERE t>=? ORDER BY t').iterate(since)
    for (const row of rows) {
      const point = parse<RecordPoint>(row)
      if (
        point.time !== row.t ||
        point.time > until ||
        point.time - seen > 45_000 ||
        point.state !== 'running' ||
        point.playerCount !== 0 ||
        point.ups !== null ||
        point.tps !== null
      )
        return false
      seen = point.time
    }
    return seen > since && until - seen <= 45_000
  }
  private recent(limit: number) {
    return this.query<Job>('SELECT value FROM jobs ORDER BY created DESC, rowid DESC LIMIT ?', limit)
  }
  private events(limit: number) {
    return this.query<RosterEntry>('SELECT value FROM events ORDER BY at DESC, seq DESC LIMIT ?', limit)
  }
  get activity(): Activity {
    return { jobs: this.recent(500), players: this.events(1000) }
  }
  feed(): FeedItem[] {
    // Apply the overview filter before LIMIT so even days of idle checks
    // cannot crowd out a real backup or failure. Activity retains every job.
    const jobs = this.query<Job>(
      `SELECT value FROM jobs
       WHERE state != 'succeeded'
          OR json_extract(value, '$.backupSkipped') IS NOT 1
          OR json_extract(value, '$.action') IS NOT 'backup'
          OR json_extract(value, '$.origin') IS NOT 'timer'
       ORDER BY created DESC, rowid DESC LIMIT 10`
    ).map(job => ({
      id: job.id,
      at: job.finishedAt ?? job.createdAt,
      label:
        job.label +
        { queued: '已排队', running: '进行中', succeeded: '完成', failed: '失败', interrupted: '中断' }[
          job.state
        ],
      kind: job.action,
      job
    }))
    const players = this.events(10).map(e => ({
      id: e.sessionId + e.sequence,
      at: e.occurredAt,
      label:
        e.type === 'gap'
          ? '缺少 ' + e.count + ' 条玩家记录'
          : e.name + ' ' + { join: '加入游戏', leave: '离开游戏', firstObserved: '首次观测在线' }[e.type],
      kind: e.type
    }))
    return [...jobs, ...players].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6)
  }
  record(host: HostSample) {
    const t = Date.parse(host.sampledAt)
    if (!Number.isFinite(t)) return
    const point: RecordPoint = { time: t, state: host.state, playerCount: host.playerCount, ...host.metrics }
    this.db.prepare('INSERT OR REPLACE INTO samples VALUES(?,?)').run(t, JSON.stringify(point))
    if (host.events?.length) {
      const insert = this.db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?,?)')
      const last = new Map<string, number>()
      for (const e of host.events) {
        const { sessionId: sid, sequence: seq, occurredAt } = e
        let n = last.get(sid)
        if (n === undefined)
          n = Number(this.db.prepare('SELECT max(seq) AS v FROM events WHERE sid=?').get(sid)?.v ?? 0)
        if (seq <= n || Date.parse(occurredAt) < Date.now() - 30 * 86400_000) continue
        if (seq > n + 1) {
          const gap: RosterEntry = {
            type: 'gap',
            sessionId: sid,
            sequence: seq - 1,
            occurredAt,
            count: seq - 1 - n
          }
          insert.run(sid, seq - 1, occurredAt, JSON.stringify(gap))
        }
        insert.run(sid, seq, occurredAt, JSON.stringify(e))
        last.set(sid, seq)
      }
    }
    if (t - this.trimmedAt > 3600_000) {
      this.db.prepare('DELETE FROM samples WHERE t<?').run(t - spans['7d'])
      this.db.prepare('DELETE FROM events WHERE at<?').run(iso(t - 30 * 86400_000))
      this.db.exec(
        'DELETE FROM events WHERE rowid IN (SELECT rowid FROM events ORDER BY at DESC LIMIT -1 OFFSET 10000)'
      )
      this.trimmedAt = t
    }
  }
  private buckets(from: number, until: number, width: number) {
    // node:sqlite binds Number as REAL. Cast the quotient explicitly so an
    // extra request in a bucket can replace its last point but never duplicate it.
    return this.query<RecordPoint>(
      'SELECT value FROM samples WHERE t IN (SELECT max(t) FROM samples WHERE t>? AND t<=? GROUP BY CAST((t - ? - 1) / ? AS INTEGER)) ORDER BY t',
      from,
      until,
      from,
      width
    )
  }
  observations(span: TimeSpan, until: number) {
    const from = until - spans[span]
    return { rows: this.buckets(from, until, intervalMs), from, until }
  }
  series(span: TimeSpan): RecordPoint[] {
    const duration = spans[span],
      until = Date.now()
    return this.buckets(until - duration, until, duration / 240)
  }
}
