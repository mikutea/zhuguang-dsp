import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { Problem, type Config } from './config.js'
import type { Session, SecurityChange } from '../shared/contracts.js'
import { defaults, pagesFor } from '../shared/site.js'
import { publicLauncherRoutes } from '../shared/portal.js'
import type { Journal } from './journal.js'
import { SecondFactor } from './second-factor.js'
import { devicePath } from './entry.js'
import { playerRoutes } from './launcher.js'
import { admissionRoutes } from './admission.js'

const token = (bytes: number) => randomBytes(bytes).toString('base64url')
const derive = (raw: string, salt: string) =>
  new Promise<Buffer>((ok, fail) => {
    scrypt(raw, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }, (err, hash) =>
      err ? fail(err) : ok(hash)
    )
  })
export async function hashPassword(input: string) {
  if (input.trim().length < 12 || input.length > 160) throw new Error('管理员密码须为 12 至 160 个字符。')
  const salt = token(16)
  return 'scrypt-v1:' + salt + ':' + (await derive(input, salt)).toString('base64url')
}
interface Ticket {
  csrf: string
  until: number
}
const lifetime = 12 * 3600
export class Sessions {
  private tickets = new Map<string, Ticket>()
  private readonly challenges = new Map<string, { until: number; remaining: number }>()
  private failures: number[] = []
  private factorFailures: number[] = []
  private readonly factor: SecondFactor
  private authenticating = false
  private readonly origins: Set<string>
  private readonly hosts: Set<string>
  private readonly key: string
  private readonly pages: readonly string[]
  constructor(
    private readonly config: Config,
    db: Journal
  ) {
    this.factor = new SecondFactor(config, db)
    this.pages = pagesFor(config.web ?? defaults)
    this.origins = new Set(
      config.publicOrigin
        ? [config.publicOrigin]
        : ['http://127.0.0.1:' + config.port, 'http://localhost:' + config.port]
    )
    if (config.mode === 'demo') this.origins.add('http://127.0.0.1:5174')
    this.hosts = new Set([...this.origins].map(v => new URL(v).host))
    this.key = (config.publicOrigin ? '__Host-' : '') + 'dyson_' + config.port
  }
  guard(req: FastifyRequest) {
    const now = Date.now()
    this.factor.prune(now)
    for (const [id, proof] of this.challenges) if (proof.until <= now) this.challenges.delete(id)
    const origin = req.headers.origin
    if (
      !this.hosts.has((req.headers.host ?? '').toLowerCase()) ||
      (origin && (!this.origins.has(origin) || new URL(origin).host !== req.headers.host))
    ) {
      throw new Problem(403, 'ORIGIN', '请从面板自身的地址访问。')
    }
    if (req.routeOptions.url === devicePath && req.method === 'POST') {
      if (req.raw.url !== devicePath || req.headers.cookie !== undefined || origin !== undefined ||
          req.headers['x-zhuguang'] !== 'device-v1') throw new Problem(403, 'ORIGIN', '请通过逐光启动器验证设备。')
      return
    }
    if (!['GET', 'HEAD'].includes(req.method) && (!origin || req.headers['x-dyson'] !== 'console')) {
      throw new Problem(403, 'ORIGIN', '当前请求缺少来源验证，请刷新页面。')
    }
    // Gate the route Fastify selected, irrespective of request URL encoding.
    // Player GET handlers require their own credential, never a ticket.
    const path = req.routeOptions.url
    if (path === '/api/session' && ['GET', 'POST'].includes(req.method)) return
    if (req.method === 'GET' && path && publicLauncherRoutes.includes(path)) return
    if (req.method === 'GET' && path && playerRoutes.includes(path)) return
    if (req.method === 'POST' && path && Object.values(admissionRoutes).includes(path)) {
      if (req.raw.url !== path || req.headers.cookie !== undefined || req.headers.authorization !== undefined)
        throw new Problem(400, 'ADMISSION', '请从官网申请页面访问。')
      const types = req.raw.rawHeaders.filter((k, i) => !(i % 2) && k.toLowerCase() === 'content-type')
      const mime = req.headers['content-type'] ?? ''
      if (types.length !== 1 || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(mime))
        throw new Problem(415, 'FORMAT', '请使用 JSON 格式。')
      return
    }
    if (
      ['GET', 'HEAD'].includes(req.method) &&
      (path === undefined ||
        this.pages.includes(path) ||
        path === '/healthz' ||
        path.startsWith('/assets/') ||
        /^\/[\w.-]+\.[\w]+$/.test(path))
    )
      return
    const current = this.read(req)
    if (!current.authenticated) throw new Problem(401, 'LOGIN', '会话已过期，请重新登录。')
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-csrf'] !== current.csrf)
      throw new Problem(403, 'CSRF', '会话已更换，请刷新后重试。')
  }
  read(req: FastifyRequest): Session {
    const sid = req.cookies[this.key] ?? ''
    const ticket = this.tickets.get(sid)
    if (ticket && ticket.until > Date.now())
      return { mode: this.config.mode, authenticated: true, csrf: ticket.csrf }
    this.discard(sid)
    return { mode: this.config.mode, authenticated: false, csrf: null }
  }
  status() {
    return this.factor.status()
  }
  private discard(sid: string) {
    this.factor.cancel(sid)
    this.tickets.delete(sid)
  }
  private owner(req: FastifyRequest) {
    if (this.config.mode !== 'windows') throw new Problem(403, 'DEMO', '演示环境不提供验证器绑定。')
    if (!this.read(req).authenticated) throw new Problem(401, 'LOGIN', '会话已更换，请重新登录。')
    return req.cookies[this.key]!
  }
  private async checkPassword(pass: string, name: string) {
    this.failures = this.failures.filter(t => Date.now() - t < 5 * 60_000)
    if (this.failures.length >= 6 || this.authenticating)
      throw new Problem(429, 'RATE', '登录尝试过于频繁，请稍后重试。')
    this.authenticating = true
    try {
      const [, salt, stored] = this.config.passwordHash!.split(':')
      const valid = timingSafeEqual(await derive(pass, salt), Buffer.from(stored, 'base64url'))
      if (!valid || name !== this.factor.username) {
        this.failures.push(Date.now())
        throw new Problem(401, 'DENIED', '账号或密码不正确。')
      }
      this.failures = []
    } finally {
      this.authenticating = false
    }
  }
  private verify<T>(work: () => T) {
    // Successful first steps cannot clear the limit on authenticator attempts.
    this.factorFailures = this.factorFailures.filter(t => Date.now() - t < 5 * 60_000)
    if (this.factorFailures.length >= 6) throw new Problem(429, 'RATE', '验证尝试过于频繁，请稍后重试。')
    try {
      const result = work()
      this.factorFailures = []
      return result
    } catch (error) {
      if (error instanceof Problem && (error.code === 'DENIED' || error.code === 'SETUP_EXPIRED'))
        this.factorFailures.push(Date.now())
      throw error
    }
  }
  async login(
    req: FastifyRequest,
    reply: FastifyReply,
    body: { username?: string; password: string } | { challenge: string; code: string }
  ): Promise<Session> {
    if ('challenge' in body) {
      const proof = this.challenges.get(body.challenge)
      const expired = () => new Problem(410, 'CHALLENGE_EXPIRED', '本次验证已失效，请重新登录。')
      if (!proof || proof.until <= Date.now() || !this.factor.enabled) throw expired()
      try {
        this.verify(() => this.factor.prove(body.code, 'login'))
      } catch (error) {
        if (error instanceof Problem && error.code === 'DENIED' && --proof.remaining === 0) {
          this.challenges.delete(body.challenge)
          throw expired()
        }
        throw error
      }
      this.challenges.delete(body.challenge)
      return this.issue(req, reply)
    }
    if (this.config.mode === 'windows') {
      await this.checkPassword(body.password, body.username?.trim() ?? '')
      if (this.factor.enabled) {
        this.discard(req.cookies[this.key] ?? '')
        if (this.challenges.size >= 8) this.challenges.delete(this.challenges.keys().next().value!)
        const id = token(32),
          until = Date.now() + 180_000
        this.challenges.set(id, { until, remaining: 5 })
        return {
          mode: 'windows',
          authenticated: false,
          csrf: null,
          challenge: {
            token: id,
            expiresAt: new Date(until).toISOString()
          }
        }
      }
    }
    return this.issue(req, reply)
  }
  private async reauthenticate(req: FastifyRequest, password: string) {
    const owner = this.owner(req)
    await this.checkPassword(password, this.factor.username)
    // Reject an in-flight request if its session was revoked while scrypt ran.
    if (this.owner(req) !== owner) throw new Problem(401, 'LOGIN', '会话已更换，请重新登录。')
    return owner
  }
  async setup(req: FastifyRequest, password: string) {
    const owner = await this.reauthenticate(req, password)
    return this.factor.setup(owner)
  }
  cancel(req: FastifyRequest, id: string) {
    this.factor.cancel(this.owner(req), id)
    return { cancelled: true }
  }
  confirm(req: FastifyRequest, reply: FastifyReply, id: string, code: string) {
    const owner = this.owner(req)
    const codes = this.verify(() => this.factor.confirm(owner, id, code))
    return this.changed(req, reply, codes)
  }
  async change(
    req: FastifyRequest,
    reply: FastifyReply,
    action: 'disable' | 'recovery',
    password: string,
    code: string
  ) {
    await this.reauthenticate(req, password)
    const codes = this.verify(() => this.factor.prove(code, action))
    return this.changed(req, reply, codes)
  }
  private changed(req: FastifyRequest, reply: FastifyReply, recoveryCodes?: string[]): SecurityChange {
    this.tickets.clear()
    this.challenges.clear()
    return { session: this.issue(req, reply), status: this.status(), recoveryCodes }
  }
  private issue(req: FastifyRequest, reply: FastifyReply): Session {
    this.discard(req.cookies[this.key] ?? '')
    for (const [id, t] of this.tickets) if (t.until <= Date.now()) this.discard(id)
    if (this.tickets.size >= 16) this.discard(this.tickets.keys().next().value!)
    const id = token(32),
      csrf = token(24)
    this.tickets.set(id, { csrf, until: Date.now() + lifetime * 1000 })
    reply.setCookie(this.key, id, {
      httpOnly: true,
      path: '/',
      sameSite: 'strict',
      secure: !!this.config.publicOrigin,
      maxAge: lifetime
    })
    return { authenticated: true, mode: this.config.mode, csrf }
  }
  logout(req: FastifyRequest, reply: FastifyReply) {
    this.discard(req.cookies[this.key] ?? '')
    reply.clearCookie(this.key, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: !!this.config.publicOrigin
    })
    return this.read(req)
  }
}
