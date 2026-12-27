import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Secret, TOTP } from 'otpauth'
import { z } from 'zod'
import type { SecuritySetup, SecurityStatus } from '../shared/contracts.js'
import { Problem, type Config } from './config.js'
import type { Journal } from './journal.js'

const issuer = 'Dyson Control'
const recordName = 'administrator-factor-v1'
const bindingMs = 10 * 60_000
const b64 = (bytes: number) => randomBytes(bytes).toString('base64url')
const encoded = (length: number) =>
  z
    .string()
    .length(length)
    .regex(/^[\w-]+$/)
const factorSchema = z.strictObject({
  version: z.literal(1),
  enabledAt: z.iso.datetime(),
  sealed: z.strictObject({ iv: encoded(16), tag: encoded(22), data: encoded(43) }),
  counter: z.number().int().min(0),
  codes: z.array(encoded(43)).max(10)
})
type Factor = z.infer<typeof factorSchema>
type Pending = { id: string; owner: string; secret: string; until: number; remaining: number }
const unavailable = () =>
  new Problem(503, 'FACTOR_STORE', '无法读取两步验证数据，请检查本机密钥和控制台数据库。')
const denied = () => new Problem(401, 'DENIED', '验证码无效、已用过或已过期，请核对时间或使用恢复码。')
const expired = () => new Problem(410, 'SETUP_EXPIRED', '绑定已取消或过期，请重新开始。')

// The private configuration is separate from the journal. Existing installations that
// predate authenticatorKey acquire a private key file only upon successful enrollment.
function wrappingKey(config: Config, create: boolean): Buffer {
  if (config.authenticatorKey) {
    const supplied = Buffer.from(config.authenticatorKey, 'base64url')
    if (supplied.length !== 32) throw unavailable()
    return supplied
  }
  const path = join(config.dataDir, 'authenticator.key')
  if (create && !lstatSync(path, { throwIfNoEntry: false }))
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx', flush: true })
  const info = lstatSync(path)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== 32) throw unavailable()
  return readFileSync(path)
}
const purpose = (key: Buffer, label: string) =>
  createHmac('sha256', key)
    .update('dyson-admin/v1/' + label)
    .digest()
function seal(key: Buffer, secret: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', purpose(key, 'authenticator'), iv)
  const data = Buffer.concat([cipher.update(secret, 'ascii'), cipher.final()])
  return {
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    data: data.toString('base64url')
  }
}
function open(key: Buffer, sealed: Factor['sealed']) {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    purpose(key, 'authenticator'),
    Buffer.from(sealed.iv, 'base64url')
  )
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64url')), decipher.final()]).toString(
    'ascii'
  )
}
function recoveryDigest(key: Buffer, code: string) {
  return createHmac('sha256', purpose(key, 'recovery')).update(code).digest('base64url')
}
function issueCodes(key: Buffer) {
  const raw = new Set<string>()
  while (raw.size < 10) raw.add(new Secret({ size: 10 }).base32)
  return {
    codes: Array.from(raw, code => recoveryDigest(key, code)),
    display: Array.from(raw, code => code.match(/.{4}/g)!.join('-'))
  }
}
function totp(username: string, secret: string) {
  return new TOTP({
    issuer,
    label: username,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret)
  })
}
function validCounter(username: string, secret: string, code: string, last: number | null) {
  if (!/^\d{6}$/.test(code)) return null
  const timestamp = Date.now()
  const otp = totp(username, secret)
  const delta = otp.validate({ token: code, timestamp, window: 1, afterCounter: last })
  return delta === null ? null : otp.counter({ timestamp }) + delta
}

export class SecondFactor {
  private pending?: Pending
  private key?: Buffer
  private value: Factor | null
  readonly username: string
  constructor(
    private config: Config,
    private db: Journal
  ) {
    this.username = config.adminUsername ?? 'admin'
    const record = db.get<unknown>(recordName)
    // Never turn corrupt, unreadable, or unsupported credentials into a password-only login.
    if (
      record === undefined ||
      (record !== null &&
        typeof record === 'object' &&
        Object.keys(record).length === 1 &&
        'disabled' in record &&
        record.disabled === true)
    ) {
      this.value = null
    } else {
      const parsed = factorSchema.safeParse(record)
      if (!parsed.success) throw unavailable()
      this.value = parsed.data
    }
  }
  get enabled() {
    return this.value !== null
  }
  status(): SecurityStatus {
    const available = this.config.mode === 'windows'
    return {
      username: available ? this.username : '',
      enabled: this.enabled,
      available,
      enabledAt: this.value?.enabledAt ?? null,
      remaining: this.value?.codes.length ?? 0
    }
  }
  private unlock(create = false) {
    try {
      return (this.key ??= wrappingKey(this.config, create))
    } catch {
      throw unavailable()
    }
  }
  private save(value: Factor | null) {
    try {
      this.db.put(recordName, value ? factorSchema.parse(value) : { disabled: true })
    } catch {
      throw unavailable()
    }
    this.value = value
  }
  setup(owner: string): SecuritySetup {
    if (this.enabled) throw new Problem(409, 'ALREADY_BOUND', '两步验证已开启，请先完成身份验证再变更。')
    const id = b64(24),
      secret = new Secret({ size: 20 }).base32,
      until = Date.now() + bindingMs
    this.pending = { id, owner, secret, until, remaining: 5 }
    return {
      id,
      secret,
      uri: totp(this.username, secret).toString(),
      expiresAt: new Date(until).toISOString()
    }
  }
  cancel(owner: string, id?: string) {
    if (this.pending?.owner === owner && (!id || id === this.pending.id)) this.pending = undefined
  }
  prune(now: number) {
    if (this.pending && this.pending.until <= now) this.pending = undefined
  }
  confirm(owner: string, id: string, code: string) {
    this.prune(Date.now())
    const attempt = this.pending
    if (!attempt || attempt.id !== id || attempt.owner !== owner || this.enabled) throw expired()
    const counter = validCounter(this.username, attempt.secret, code.trim(), null)
    if (counter === null) {
      if (--attempt.remaining === 0) {
        this.pending = undefined
        throw expired()
      }
      throw new Problem(401, 'DENIED', '动态码不正确，请检查手机时间后重试。')
    }
    const key = this.unlock(true)
    const { codes, display } = issueCodes(key)
    const sealed = seal(key, attempt.secret)
    this.save({ version: 1, sealed, enabledAt: new Date().toISOString(), counter, codes })
    this.pending = undefined
    return display
  }
  // Validation, one-use consumption, and any management change form one synchronous
  // journal update. A failed commit must never issue a signed-in session.
  prove(input: string, action: 'login' | 'disable' | 'recovery') {
    const current = this.value
    if (!current) throw new Problem(409, 'NOT_BOUND', '尚未启用两步验证。')
    const key = this.unlock()
    const code = input.trim()
    const next = { ...current }
    if (/^\d{6}$/.test(code)) {
      let secret: string
      try {
        secret = open(key, current.sealed)
      } catch {
        throw unavailable()
      }
      const counter = validCounter(this.username, secret, code, current.counter)
      if (counter === null) throw denied()
      next.counter = counter
    } else {
      const clean = code.toUpperCase().replace(/[-\s]/g, '')
      if (!/^[A-Z2-7]{16}$/.test(clean)) throw denied()
      const digest = Buffer.from(recoveryDigest(key, clean), 'base64url')
      next.codes = current.codes.filter(stored => !timingSafeEqual(digest, Buffer.from(stored, 'base64url')))
      if (next.codes.length === current.codes.length) throw denied()
    }
    if (action === 'recovery') {
      const { codes, display } = issueCodes(key)
      this.save({ ...next, codes })
      return display
    }
    this.save(action === 'disable' ? null : next)
    return undefined
  }
}
