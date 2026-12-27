import { randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyReply } from 'fastify'
import { z } from 'zod'
import { contactIssue, type ApplicationContact } from '../shared/admission.js'
import type {
  AdmissionClaim,
  AdmissionReceipt,
  AdmissionStatus,
  Application,
  Applications,
  ApplicationState
} from '../shared/admission.js'
import { Problem, type Config } from './config.js'
import { contactFields, openContact, sealContact } from './contact-store.js'
import { checkInvite, digest, issueInvite, type Issuer } from './invites.js'

export const admissionRoutes = {
  apply: '/api/admission/apply',
  status: '/api/admission/status',
  forgetContact: '/api/admission/forget-contact',
  claim: '/api/admission/claim'
}
const printable = /^[^\p{C}\p{Zl}\p{Zp}]+$/u
const text = z.string().regex(printable).normalize('NFKC').trim().regex(printable)
const fields = z.strictObject({
  nickname: text.max(24),
  reason: text.max(160),
  contact: contactFields.optional()
})
const contactAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('reveal') }),
  z.strictObject({ action: z.literal('clear'), confirmed: z.literal(true) })
])
const receipt = z.strictObject({ ticket: z.string() })
const review = z.strictObject({
  decision: z.enum(['approve', 'reject', 'cancel']),
  confirmed: z.literal(true)
})
const target = z.strictObject({ id: z.uuid() })
const minute = 60_000
const day = 24 * 60 * minute
const iso = (offset = 0) => new Date(Date.now() + offset).toISOString()
const verification = (id: string) => id.slice(0, 8).toUpperCase()
const invalid = () => new Problem(404, 'TICKET', '查询码无效或已过期，请核对后重试或重新申请。')
const changed = () => new Problem(409, 'STATE', '申请状态已变化，请刷新后查看。')
const unavailable = () => new Problem(503, 'ADMISSION', '暂时无法办理申请，请稍后再试或联系房主。')

type RecordRow = Pick<Application, 'id' | 'nickname' | 'state' | 'expiresAt'>

export class Admission {
  private db?: DatabaseSync
  private timer?: NodeJS.Timeout
  private started = Date.now()
  private attempts = 0
  private invalid = 0
  private requests = new Map<string, number>()
  private claiming = new Set<string>()

  constructor(
    private readonly config: Pick<Config, 'mode' | 'publicOrigin' | 'dataDir' | 'authenticatorKey'>,
    private readonly connect: (initialize: boolean) => DatabaseSync | undefined,
    private readonly release: () => Promise<Issuer>
  ) {
    if (config.mode === 'windows') {
      // Expire private application text even when the portal is idle after a restart.
      const cleanup = () => {
        try {
          const db = this.connect(false)
          if (db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='applications'").get())
            this.purge(db)
        } catch {
          // An unavailable store is reported to the next caller. Never log its contents.
        }
      }
      cleanup()
      this.timer = setInterval(cleanup, 15 * minute).unref()
    }
  }

  close() {
    clearInterval(this.timer)
  }

  private ready() {
    if (this.config.mode !== 'windows') throw new Problem(403, 'DEMO', '演示环境不开放联机申请。')
    if (!this.config.publicOrigin) throw unavailable()
  }

  private store() {
    if (!this.db) {
      const db = this.connect(true)!
      // Additive only: older launchers can continue to issue and revoke invitations.
      db.exec(
        'CREATE TABLE IF NOT EXISTS applications (' +
          'id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, nickname TEXT NOT NULL, reason TEXT NOT NULL,' +
          "state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','claimed','cancelled'))," +
          'createdAt TEXT NOT NULL, expiresAt TEXT NOT NULL) STRICT;' +
          'CREATE INDEX IF NOT EXISTS application_expiry ON applications(expiresAt);' +
          'CREATE UNIQUE INDEX IF NOT EXISTS approved_name ON applications(nickname COLLATE NOCASE) ' +
          "WHERE state='approved';" +
          // Keep contact out of the application projection and all invitation records.
          // This store enables foreign keys and secure_delete. Expiry cascades on DELETE.
          'CREATE TABLE IF NOT EXISTS application_contacts (' +
          'applicationId TEXT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,' +
          'envelope BLOB NOT NULL) STRICT;' +
          'CREATE TRIGGER IF NOT EXISTS forget_finished_contact AFTER UPDATE OF state ON applications ' +
          "WHEN NEW.state NOT IN ('pending','approved') BEGIN " +
          'DELETE FROM application_contacts WHERE applicationId=NEW.id; END;'
      )
      this.db = db
    }
    return this.db
  }

  private purge(db: DatabaseSync) {
    db.prepare('DELETE FROM applications WHERE expiresAt <= ?').run(iso())
  }

  private resetWindow() {
    if (Date.now() - this.started < minute) return
    this.started = Date.now()
    this.attempts = this.invalid = 0
    this.requests.clear()
  }

  private limited(res: FastifyReply): never {
    res.header('Retry-After', Math.max(1, Math.ceil((this.started + minute - Date.now()) / 1000)))
    throw new Problem(429, 'RATE', '请求较多，请稍后重试。')
  }

  apply(body: unknown, res: FastifyReply): AdmissionReceipt {
    this.ready()
    const { nickname, reason, contact } = fields.parse(body)
    const issue = contact && contactIssue(contact, nickname, reason)
    if (issue) throw new Problem(400, 'CONTACT', issue)
    this.resetWindow()
    if (++this.attempts > 12) this.limited(res)
    const db = this.store()
    this.purge(db)
    if (
      db
        .prepare("SELECT 1 FROM applications WHERE state IN ('pending','approved') LIMIT 1 OFFSET 127")
        .get() ||
      db.prepare('SELECT 1 FROM applications LIMIT 1 OFFSET 511').get()
    )
      throw new Problem(429, 'CAPACITY', '申请名额暂满，请稍后再试或联系房主。')
    const id = randomUUID()
    const ticket = 'ZGA1.' + randomBytes(32).toString('base64url')
    const expiresAt = iso(3 * day)
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(
        'INSERT INTO applications(id,digest,nickname,reason,state,createdAt,expiresAt) ' +
          "VALUES (?,?,?,?,'pending',?,?)"
      ).run(id, digest(ticket), nickname, reason, iso(), expiresAt)
      if (contact?.value.trim()) {
        // The write lock prevents competing applicants from racing key creation.
        // Never generate a replacement for a key lost while rows still depend on it.
        const empty = !db.prepare('SELECT 1 FROM application_contacts LIMIT 1').get()
        const envelope = sealContact(this.config, id, { ...contact, value: contact.value.trim() }, empty)
        db.prepare('INSERT INTO application_contacts(applicationId,envelope) VALUES (?,?)').run(id, envelope)
      }
      db.exec('COMMIT')
    } catch {
      if (db.isTransaction) db.exec('ROLLBACK')
      if (contact?.value.trim())
        throw new Problem(503, 'CONTACT', '暂时无法保存联系方式。可取消勾选后重新申请。')
      throw unavailable()
    }
    return { ticket, verification: verification(id), expiresAt }
  }

  private lookup(proof: string) {
    return this.store()
      .prepare('SELECT id,state,nickname,expiresAt FROM applications WHERE digest=? AND expiresAt>?')
      .get(proof, iso()) as RecordRow | undefined
  }

  // Quotas belong to valid tickets, not a reverse proxy's shared IP address.
  // Guesses consume a separate fixed counter and never allocate map entries.
  private identify(body: unknown, res: FastifyReply) {
    this.ready()
    const { ticket } = receipt.parse(body)
    this.resetWindow()
    const proof = /^ZGA1\.[\w-]{43}$/.test(ticket) ? digest(ticket) : undefined
    const row = proof && this.lookup(proof)
    if (!proof || !row) {
      if (++this.invalid > 30) this.limited(res)
      throw invalid()
    }
    const count = this.requests.get(row.id) ?? 0
    if (count >= 30) this.limited(res)
    this.requests.set(row.id, count + 1)
    return { row, proof }
  }

  status(body: unknown, res: FastifyReply): AdmissionStatus {
    const { id, state, expiresAt } = this.identify(body, res).row
    return { state, verification: verification(id), expiresAt }
  }

  private clearContact(id: string) {
    this.store().prepare('DELETE FROM application_contacts WHERE applicationId=?').run(id)
    return { cleared: true as const }
  }

  // A ticket can erase its own contact but can never read it or discover if one existed.
  forgetContact(body: unknown, res: FastifyReply) {
    return this.clearContact(this.identify(body, res).row.id)
  }

  contact(params: unknown, body: unknown): ApplicationContact | { cleared: true } {
    if (this.config.mode !== 'windows') throw new Problem(403, 'DEMO', '演示环境不开放联机申请。')
    const { id } = target.parse(params)
    const { action } = contactAction.parse(body)
    const db = this.store()
    this.purge(db)
    if (action === 'clear') return this.clearContact(id)
    const row = db.prepare(
      'SELECT c.envelope,a.expiresAt FROM application_contacts c JOIN applications a ON a.id=c.applicationId ' +
      "WHERE a.id=? AND a.state IN ('pending','approved') AND a.expiresAt>?"
    ).get(id, iso())
    if (!row) throw new Problem(404, 'CONTACT', '联系方式已清除或申请已结束，请刷新申请。')
    let contact: ApplicationContact
    try {
      contact = openContact(this.config, id, row.envelope)
    } catch {
      throw new Problem(503, 'CONTACT_UNREADABLE', '无法读取这份联系方式。仍可审核申请或删除联系方式。')
    }
    // A legacy installation may have needed a local file permission check.
    if (String(row.expiresAt) <= iso()) throw new Problem(404, 'CONTACT', '联系方式已到期。')
    return contact
  }

  pendingSummary() {
    if (this.config.mode !== 'windows') return {}
    try {
      const db = this.connect(false)
      if (!db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='applications'").get())
        return { pendingApplicationKeys: [] }
      // A new arrival can replace a reviewed application between polls. Only send
      // opaque fingerprints here, never the review IDs, verification numbers or text.
      const pendingApplicationKeys = db
        .prepare("SELECT id FROM applications WHERE state='pending' AND expiresAt>? ORDER BY rowid DESC")
        .all(iso())
        .map(row => digest(String(row.id)).slice(0, 24))
      return { pendingApplications: pendingApplicationKeys.length, pendingApplicationKeys }
    } catch {
      // Omit both fields. An unavailable store is distinct from an empty queue.
      return {}
    }
  }

  list(): Applications {
    if (this.config.mode !== 'windows') return { applications: [] }
    const db = this.store()
    this.purge(db)
    const rows = db
      .prepare(
        'SELECT id,nickname,reason,state,createdAt,expiresAt, ' +
          'EXISTS(SELECT 1 FROM application_contacts c WHERE c.applicationId=applications.id) hasContact ' +
          "FROM applications ORDER BY state='pending' DESC, state='approved' DESC, rowid DESC"
      )
      .all() as unknown as (Omit<Application, 'hasContact'> & { hasContact: number })[]
    const applications = rows.map(({ hasContact, ...row }) => hasContact ? { ...row, hasContact: true as const } : row)
    return { applications }
  }

  async decide(params: unknown, body: unknown, checkOwner: () => void): Promise<{ state: ApplicationState }> {
    if (this.config.mode !== 'windows') throw new Problem(403, 'DEMO', '演示环境不开放联机申请。')
    const { id } = target.parse(params)
    const { decision } = review.parse(body)
    const db = this.store()
    const state = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'cancelled'
    if (state === 'approved') {
      this.ready()
      await this.release()
    }
    checkOwner()
    this.purge(db)
    const from = state === 'cancelled' ? 'approved' : 'pending'
    const current = db
      .prepare('SELECT nickname,expiresAt FROM applications WHERE id=? AND state=?')
      .get(id, from)
    if (!current) throw changed()
    if (state === 'approved') checkInvite(db, String(current.nickname))
    const result = db
      .prepare('UPDATE applications SET state=?,expiresAt=? WHERE id=? AND state=? AND expiresAt>?')
      .run(state, state === 'approved' ? iso(day) : current.expiresAt, id, from, iso())
    if (!result.changes) throw changed()
    return { state }
  }

  async claim(body: unknown, res: FastifyReply): Promise<AdmissionClaim> {
    const { row, proof } = this.identify(body, res)
    if (row.state !== 'approved' || this.claiming.has(row.id)) throw changed()
    if (this.claiming.size >= 4) this.limited(res)
    this.claiming.add(row.id)
    try {
      const issuer = await this.release().catch(() => {
        throw unavailable()
      })
      if (res.raw.destroyed) throw new Problem(499, 'CANCELLED', '领取请求已取消。')
      // Distribution preparation can outlive cancellation or expiry. Recheck
      // the approval in the same transaction that issues the personal invite.
      const db = this.store()
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = this.lookup(proof)
        if (!current) throw invalid()
        if (current.id !== row.id || current.state !== 'approved') throw changed()
        const { code } = issueInvite(db, current.nickname, issuer, current.id)
        const consumed = db
          .prepare("UPDATE applications SET state='claimed' WHERE id=? AND state='approved' AND expiresAt>?")
          .run(current.id, iso())
        if (consumed.changes !== 1) throw invalid()
        db.exec('COMMIT')
        return { code }
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        if (error instanceof Problem && ['TICKET', 'STATE'].includes(error.code)) throw error
        throw unavailable()
      }
    } finally {
      this.claiming.delete(row.id)
    }
  }
}
