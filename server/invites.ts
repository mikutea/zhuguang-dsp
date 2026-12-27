import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CreatedInvite } from '../shared/launcher.js'
import { Problem } from './config.js'

export type Issuer = { origin: string; publicKey: string }
export const digest = (secret: string) => createHash('sha256').update(secret, 'ascii').digest('hex')

export function checkInvite(db: DatabaseSync, label: string, claiming = '') {
  if (db.prepare('SELECT 1 FROM invites WHERE revokedAt IS NULL AND label=? COLLATE NOCASE').get(label))
    throw new Problem(409, 'LABEL', '此备注已有有效邀请，请换个备注或先撤销旧邀请。')
  // An approval reserves one name and one slot. Old stores may have only invites.
  let reserved = 0
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='applications'").get()) {
    const usage = db
      .prepare(
        'SELECT COUNT(*) AS slots, MAX(nickname=? COLLATE NOCASE) AS taken FROM applications ' +
          "WHERE state='approved' AND expiresAt>? AND id<>?"
      )
      .get(label, new Date().toISOString(), claiming)!
    if (usage.taken) throw new Problem(409, 'LABEL', '已有同名申请获批，请核对后再处理。')
    reserved = Number(usage.slots)
  }
  if (db.prepare('SELECT 1 FROM invites WHERE revokedAt IS NULL LIMIT 1 OFFSET ?').get(255 - reserved))
    throw new Problem(409, 'INVITES', '已达到 256 个有效邀请，请先撤销不用的邀请。')
}

export function issueInvite(
  db: DatabaseSync,
  label: string,
  { origin, publicKey }: Issuer,
  claiming?: string
): CreatedInvite {
  checkInvite(db, label, claiming)
  const secret = randomBytes(32).toString('base64url')
  const invite = {
    id: randomUUID(),
    label,
    createdAt: new Date().toISOString(),
    revokedAt: null
  }
  db.prepare('INSERT INTO invites(id,label,createdAt,digest) VALUES (?,?,?,?)').run(
    invite.id,
    invite.label,
    invite.createdAt,
    digest(secret)
  )
  return { invite, code: ['ZG1', Buffer.from(origin).toString('base64url'), publicKey, secret].join('.') }
}
