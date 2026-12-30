import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { Problem, safeMessage, type Config } from './config.js'
import type { Distribution } from './distribution.js'
import { Entry } from './entry.js'
import { EntryBroker } from './entry-broker.js'
import { Admission } from './admission.js'
import { digest, issueInvite } from './invites.js'
import type { CreatedInvite, Invite, LauncherState } from '../shared/launcher.js'

const label = z
  .string()
  .normalize('NFKC')
  .trim()
  .min(1)
  .max(36)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u)
const create = z.strictObject({ label })
const confirm = z.strictObject({ confirmed: z.literal(true) })
const inviteId = z.strictObject({ id: z.uuid() })
const unavailable = () => new Problem(503, 'INVITES', '无法读取或保存玩家邀请，请检查面板数据目录。')
const disabled = () => new Problem(503, 'LAUNCHER', '请先为面板配置公开的 HTTPS 地址。')
const demo = () => new Problem(403, 'DEMO', '演示环境不提供启动器下载或玩家邀请。')
const denied = () => new Problem(401, 'INVITE', '邀请口令无效或已撤销，请联系房主。')
const minute = 60_000
// Both registration and the console session guard use these exact Fastify routes.
export const playerRoutes: readonly string[] = [
  '/api/player/manifest',
  '/api/player/packages/:hash',
  '/api/player/launcher',
  '/api/player/launcher/:hash'
]

// The panel has exclusive ownership of dataDir. On Windows provision a
// private service-account ACL on launcher-access or its parent. Keep hashes
// outside the activity journal, game files and the release tree.
function openStore(dataDir: string, initialize: boolean) {
  const dir = join(dataDir, 'launcher-access')
  if (!lstatSync(dir, { throwIfNoEntry: false })) {
    if (!initialize) return
    mkdirSync(dir, { mode: 0o700 })
  }
  const folder = lstatSync(dir)
  if (!folder.isDirectory() || folder.isSymbolicLink()) throw unavailable()
  const file = join(dir, 'invites.sqlite')
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    if (!initialize) return
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
  }
  const info = lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw unavailable()
  if (process.platform !== 'win32' && ((folder.mode | info.mode) & 0o077) !== 0) throw unavailable()
  // A crash can leave the exclusive-create file empty before the first commit.
  if (!initialize && !info.size) return
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF;')
    if (initialize) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS invites (' +
          'id TEXT PRIMARY KEY, label TEXT NOT NULL, createdAt TEXT NOT NULL, revokedAt TEXT, digest TEXT UNIQUE,' +
          'CHECK ((revokedAt IS NULL) = (digest IS NOT NULL))) STRICT;' +
          'CREATE UNIQUE INDEX IF NOT EXISTS active_label ON invites(label COLLATE NOCASE) WHERE revokedAt IS NULL;'
      )
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export class Launcher {
  readonly admission: Admission
  readonly entry: Entry
  readonly broker: EntryBroker
  private db?: DatabaseSync
  private started = Date.now()
  private failures = 0
  private requests = new Map<string, number>()
  private transfers = new Map<string, number>()
  private active = 0
  constructor(
    private readonly config: Config,
    private readonly distribution: Pick<
      Distribution,
      'status' | 'admissionIssuer' | 'launcher' | 'launcherUpdate' | 'manifest' | 'package'
    >
  ) {
    this.entry = new Entry(config.publicOrigin ?? '', () => this.store())
    this.broker = new EntryBroker(config, this.entry)
    this.admission = new Admission(
      config,
      init => this.store(init),
      async () => {
        this.ready()
        const issuer = await distribution.admissionIssuer()
        if (issuer.origin !== config.publicOrigin) throw disabled()
        this.checkEntry(issuer.requiresEntry)
        return issuer
      }
    )
  }
  close() {
    this.admission.close()
    this.db?.close()
  }
  private store(initialize = false) {
    try {
      this.db ??= openStore(this.config.dataDir, initialize)
      return this.db
    } catch {
      throw unavailable()
    }
  }
  private ready() {
    if (this.config.mode !== 'windows') throw demo()
    if (!this.config.publicOrigin) throw disabled()
  }
  private checkEntry(required: boolean) {
    const state = this.broker.status()
    if (state === 'unavailable' || (state !== 'absent') !== !!required)
      throw new Problem(503,'ENTRY_MISMATCH','入服验证与客户端版本不匹配，请联系房主核对个人验证组件后重试。')
  }
  private async release() {
    this.ready()
    const status = await this.distribution.status()
    if (status.origin !== this.config.publicOrigin) throw disabled()
    this.checkEntry(status.requiresEntry)
    return status
  }
  async status(): Promise<LauncherState> {
    if (this.config.mode !== 'windows') return { release: null, issue: demo().message, invites: [] }
    const bindings = this.entry.bindings()
    const entry = this.broker.status()
    const invites = (this.store()
      ?.prepare('SELECT id,label,createdAt,revokedAt FROM invites ORDER BY revokedAt IS NOT NULL, rowid DESC')
      .all() ?? []) as unknown as Invite[]
    for (const invite of invites) {
      const device = !invite.revokedAt && bindings.get(invite.id)
      if (device) invite.device = device
    }
    try {
      const { origin, version, count, size, sha256 } = await this.release()
      return { release: { host: new URL(origin).hostname, version, count, size, sha256 }, invites, issue: null, entry }
    } catch (error) {
      // Even with a missing or damaged release, the owner can still revoke access.
      return { release: null, invites, issue: safeMessage(error), entry }
    }
  }
  async download() {
    this.ready()
    return this.distribution.launcher()
  }
  async create(body: unknown, checkOwner: () => void): Promise<CreatedInvite> {
    const fields = create.parse(body)
    const issuer = await this.release()
    // Package preparation may outlive a revoked or rotated console session.
    checkOwner()
    return issueInvite(this.store(true)!, fields.label, issuer)
  }
  async replace(params: unknown, body: unknown, checkOwner: () => void): Promise<CreatedInvite> {
    const { id } = inviteId.parse(params)
    confirm.parse(body)
    const issuer = await this.release()
    checkOwner()
    const db = this.store(true)!
    db.exec('BEGIN IMMEDIATE')
    try {
      const { invite } = this.revoke({ id }, body)
      const next = issueInvite(db, String(invite.label), issuer)
      db.exec('COMMIT')
      return next
    } catch(error) { db.exec('ROLLBACK'); throw error }
  }
  revoke(params: unknown, body: unknown) {
    if (this.config.mode !== 'windows') throw demo()
    const { id } = inviteId.parse(params)
    confirm.parse(body)
    const invite = this.store()
      ?.prepare(
        'UPDATE invites SET revokedAt=?,digest=NULL WHERE id=? AND revokedAt IS NULL ' +
          'RETURNING id,label,createdAt,revokedAt'
      )
      .get(new Date().toISOString(), id)
    if (!invite) throw new Problem(404, 'INVITE', '此邀请不存在或已经撤销。')
    this.entry.forget(id)
    return { invite }
  }
  private identify(req: FastifyRequest) {
    const match = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')
    if (!match || req.headers.cookie !== undefined) return
    // Node can discard duplicate authorization values in its normalized headers.
    const keys = req.raw.rawHeaders.filter((k, i) => !(i % 2) && k.toLowerCase() === 'authorization')
    if (keys.length !== 1) return
    const row = this.store()
      ?.prepare('SELECT id FROM invites WHERE digest=? AND revokedAt IS NULL')
      .get(digest(match[1]))
    return row && String(row.id)
  }
  private admit(req: FastifyRequest, res: FastifyReply) {
    this.ready()
    const now = Date.now()
    if (now - this.started >= minute) {
      this.started = now
      this.failures = 0
      this.requests.clear()
    }
    const id = this.identify(req)
    // Friends behind the same proxy/NAT keep independent quotas. Invalid
    // guesses never reserve a transfer slot or lock a known-good player out.
    if (!id && ++this.failures <= 30) {
      res.header('WWW-Authenticate', 'Bearer')
      throw denied()
    }
    if (!id || (this.requests.get(id) ?? 0) >= 360) {
      res.header('Retry-After', Math.max(1, Math.ceil((this.started + minute - now) / 1000)))
      throw new Problem(429, 'RATE', '同步请求过于频繁，请稍后重试。')
    }
    if ((this.transfers.get(id) ?? 0) >= 4 || this.active >= 24) {
      res.header('Retry-After', 2)
      throw new Problem(429, 'BUSY', '正在同步的文件过多，请稍后重试。')
    }
    this.requests.set(id, (this.requests.get(id) ?? 0) + 1)
    this.transfers.set(id, (this.transfers.get(id) ?? 0) + 1)
    this.active++
    const release = () => {
      res.raw.off('close', release)
      res.raw.off('finish', release)
      this.active--
      const n = this.transfers.get(id)! - 1
      if (n) this.transfers.set(id, n)
      else this.transfers.delete(id)
    }
    res.raw.once('close', release).once('finish', release)
    return id
  }
  device(req: FastifyRequest, res: FastifyReply) {
    const id = this.admit(req,res)
    if (!this.broker.enabled) throw new Problem(503, 'ENTRY', '入服验证暂不可用，请联系房主。')
    return this.entry.enroll(id,req.body)
  }
  async player(req: FastifyRequest, res: FastifyReply) {
    const id = this.admit(req, res)
    // Use a canonical raw path too. Reject encoded aliases, query strings,
    // path components and filenames before consulting any distribution files.
    const path = req.raw.url
    const archive = /^\/api\/player\/(packages|launcher)\/([a-f0-9]{64})$/.exec(path ?? '')
    let bytes: Buffer
    if (path === '/api/player/manifest') bytes = await this.distribution.manifest()
    else if (path === '/api/player/launcher' || archive?.[1] === 'launcher') {
      const channel = req.headers['x-zhuguang-channel']
      if (channel !== undefined && channel !== 'follow' && channel !== 'stable' && channel !== 'beta')
        throw new Problem(400, 'CHANNEL', '启动器更新通道无效。')
      bytes = await this.distribution.launcherUpdate(archive?.[2], channel)
    }
    else if (archive?.[1] === 'packages') {
      if (this.broker.status() !== 'absent') this.entry.requireSession(id,req.headers['x-zhuguang-session'])
      bytes = await this.distribution.package(archive[2])
    }
    else throw new Problem(400, 'PACKAGE', '同步地址无效。')
    // A revocation while a large package was being verified must take effect
    // before a response is handed to the socket.
    if (!this.db!.prepare('SELECT 1 FROM invites WHERE id=? AND revokedAt IS NULL').get(id)) throw denied()
    return res.type(archive ? 'application/octet-stream' : 'application/json').send(bytes)
  }
}
