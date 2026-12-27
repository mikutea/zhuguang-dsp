import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { Problem } from './config.js'

export const devicePath = '/api/player/device'
const invalid = () => new Problem(403, 'DEVICE', '设备验证未通过，请用新版逐光重新同步。')
const occupied = () => new Problem(409, 'BOUND', '邀请已绑定其他设备。换电脑或重装系统后，请联系房主换发邀请。')
const challenge = z.string().regex(/^[\w-]{43}$/)
const key = z.string().regex(/^[\w-]{122}$/)
const request = z.union([
  z.strictObject({ key }),
  z.strictObject({ key, challenge, proof: z.string().regex(/^[\w-]{86}$/) })
])
const tag = (bytes: Buffer) => createHash('sha256').update(bytes).digest('base64url')
const secret = () => randomBytes(32).toString('base64url')
function decode(s: string, len: number) {
  const bytes = Buffer.from(s, 'base64url')
  if (bytes.length !== len || bytes.toString('base64url') !== s) throw invalid()
  return bytes
}
function device(s: string) {
  try {
    const der = decode(s, 91)
    const publicKey = createPublicKey({ key: der, type: 'spki', format: 'der' })
    if (publicKey.asymmetricKeyType !== 'ec' || publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
        !publicKey.export({ type:'spki',format:'der' }).equals(der)) throw invalid()
    return { publicKey, fingerprint: tag(der) }
  } catch { throw invalid() }
}
const minute = 60_000

// Only the management process opens the invitation database. A game proof
// has a separate domain, binds the exact Nebula identity and is spent once.
export class Entry {
  private initialized = false
  private pending = new Map<string, { invite: string; key: string; until: number }>()
  private sessions = new Map<string, { invite: string; until: number }>()
  constructor(private readonly origin: string, private readonly store: () => DatabaseSync | undefined) {}

  private database() {
    const db = this.store()
    if (!db || !this.origin) throw invalid()
    if (!this.initialized) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS entry_devices (' +
        'invite TEXT PRIMARY KEY REFERENCES invites(id), fingerprint TEXT UNIQUE NOT NULL, publicKey TEXT NOT NULL,' +
        'boundAt TEXT NOT NULL, certificate TEXT UNIQUE, lastEntryAt TEXT) STRICT;' +
        'CREATE TABLE IF NOT EXISTS entry_spent (name TEXT PRIMARY KEY, until INTEGER NOT NULL) STRICT;'
      )
      this.initialized = true
    }
    return db
  }

  // No hardware identifiers, key material, IP, certificate hash or player name
  // are needed by the management client.
  bindings() {
    const db = this.store()
    if (!db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='entry_devices'").get())
      return new Map<string, { boundAt: string; lastEntryAt: string | null }>()
    const rows = db.prepare('SELECT invite,boundAt,lastEntryAt FROM entry_devices').all() as unknown as
      { invite: string; boundAt: string; lastEntryAt: string | null }[]
    return new Map(rows.map(({invite, ...state}) => [invite, state]))
  }

  forget(id: string) {
    for (const [k,v] of this.sessions) if (v.invite === id) this.sessions.delete(k)
    for (const [k,v] of this.pending) if (v.invite === id) this.pending.delete(k)
    const db = this.store()
    if (db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='entry_devices'").get())
      db.prepare('DELETE FROM entry_devices WHERE invite=?').run(id)
  }

  enroll(id: string, body: unknown) {
    const fields = request.parse(body)
    const now = Date.now()
    for (const [k,v] of this.pending) if (v.until <= now) this.pending.delete(k)
    for (const [k,v] of this.sessions) if (v.until <= now) this.sessions.delete(k)
    const db = this.database()
    if (!db.prepare('SELECT 1 FROM invites WHERE id=? AND revokedAt IS NULL').get(id)) throw invalid()
    const { publicKey, fingerprint } = device(fields.key)
    const other = db.prepare('SELECT invite, fingerprint FROM entry_devices WHERE invite=? OR fingerprint=?')
      .all(id, fingerprint)
    if (other.some(r => r.invite !== id || r.fingerprint !== fingerprint)) throw occupied()
    if (!('proof' in fields)) {
      const issued = secret()
      const attempts = [...this.pending].filter(([,v]) => v.invite === id)
      if (attempts.length >= 4) this.pending.delete(attempts[0][0])
      this.pending.set(issued, { invite: id, key: fields.key, until: now + 2 * minute })
      return { challenge: issued }
    }
    const proof = this.pending.get(fields.challenge)
    if (!proof || proof.invite !== id || proof.key !== fields.key || proof.until <= now) throw invalid()
    this.pending.delete(fields.challenge)
    const bytes = Buffer.from(['zhuguang-bind-v1', this.origin, fields.challenge, fields.key].join('\n'))
    if (!verify('sha256', bytes, { key: publicKey, dsaEncoding:'ieee-p1363' }, decode(fields.proof,64)))
      throw invalid()
    // The first successfully proven key wins. No database change on challenge creation.
    if (!other.length) db.prepare(
      'INSERT INTO entry_devices(invite,fingerprint,publicKey,boundAt) VALUES(?,?,?,?)'
    ).run(id, fingerprint, fields.key, new Date(now).toISOString())
    const session = secret()
    for (const [k,v] of this.sessions) if (v.invite === id) this.sessions.delete(k)
    this.sessions.set(tag(Buffer.from(session)), { invite:id, until:now + 15 * minute })
    return { session, fingerprint }
  }

  requireSession(id: string, session: string | string[] | undefined) {
    if (typeof session !== 'string' || !challenge.safeParse(session).success) throw invalid()
    const state = this.sessions.get(tag(Buffer.from(session)))
    if (!state || state.invite !== id || state.until <= Date.now()) throw invalid()
  }

  authorize(name: string, password: string) {
    try {
      const m = /^zg2\.([\w-]{43})\.([\w-]{22})$/.exec(name)
      const p = /^([0-9]{10})\.([\w-]{43})\.([\w-]{86})$/.exec(password)
      if (!m || !p) return false
      const now = Date.now()
      const issued = Number(p[1]) * 1000
      if (Math.abs(issued - now) > 120_000) return false
      decode(m[2],16)
      decode(p[2],32)
      const db = this.database()
      const row = db.prepare(
        'SELECT d.invite,d.publicKey,d.certificate FROM entry_devices d JOIN invites i ON d.invite=i.id ' +
        'WHERE d.fingerprint=? AND i.revokedAt IS NULL'
      ).get(m[1])
      if (!row || row.certificate !== null && row.certificate !== p[2]) return false
      const {publicKey, fingerprint} = device(String(row.publicKey))
      const bytes = Buffer.from(['zhuguang-game-v1',this.origin,name,p[1],p[2]].join('\n'))
      if (fingerprint !== m[1] || !verify('sha256', bytes,
        { key: publicKey, dsaEncoding:'ieee-p1363' }, decode(p[3],64))) return false
      // Keep the replay window across controller restarts. Only signatures from
      // a currently authorized device get to insert a nonce or claim an identity.
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('DELETE FROM entry_spent WHERE until<?').run(now)
        const used = db.prepare('INSERT OR IGNORE INTO entry_spent(name,until) VALUES(?,?)')
          .run(name,issued + 120_000)
        if (!used.changes) { db.exec('ROLLBACK'); return false }
        const accepted = db.prepare(
          'UPDATE entry_devices SET certificate=?,lastEntryAt=? WHERE invite=? AND ' +
          '(certificate IS NULL OR certificate=?) AND EXISTS ' +
          '(SELECT 1 FROM invites WHERE id=entry_devices.invite AND revokedAt IS NULL)'
        ).run(p[2],new Date(now).toISOString(),row.invite,p[2])
        if (!accepted.changes) { db.exec('ROLLBACK'); return false }
        db.exec('COMMIT')
        return true
      } catch (e) { db.exec('ROLLBACK'); throw e }
    } catch { return false }
  }
}
