import { readFile, readdir } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { Readable } from 'node:stream'
import Fastify, { type FastifyReply, type FastifyInstance } from 'fastify'
import cookie from '@fastify/cookie'
import { z } from 'zod'
import { needsConfirmation, needsGameCheck, version, type Action, type Command } from '../shared/contracts.js'
import { defaults, pagesFor, type Site } from '../shared/site.js'
import { publicLauncherPath, publicLauncherRoutes } from '../shared/portal.js'
import { digestOf } from './queue.js'
import { addonActionSchema } from './addons/index.js'
import { steamActionSchema } from './steam/index.js'
import { Sessions } from './auth.js'
import { settingsSchema, safeMessage, Problem } from './config.js'
import { Control } from './control.js'
import { playerLatency } from './host/latency.js'
import type { Distribution } from './distribution.js'
import { devicePath } from './entry.js'
import { Launcher, playerRoutes } from './launcher.js'
import { buildLanPack } from './lan.js'
import { lanAddress } from '../shared/lan.js'
import { admissionRoutes } from './admission.js'
import { cutoff, intervalMs, performanceCsv, summarize } from './performance.js'
import { actionSchema, SystemUpdates } from './upgrades/service.js'
import { decode, maxEnvelope, maxZip } from './upgrades/stable.js'
import type { Runtime } from './upgrades/runtime.js'
import { recoverUploads, releaseUpload, stageUpload } from './uploads.js'

const named = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[^/\\:\u0000-\u001f]+$/)
const revision = z.number().int().positive()
const launcherChannel = z.enum(['stable', 'beta'])
const channelChange = z
  .strictObject({ channel: launcherChannel, expected: launcherChannel, confirmed: z.literal(true) })
  .refine(body => body.channel !== body.expected)
const period = z.enum(['1h', '6h', '24h', '7d'])
const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.enum(['save', 'start', 'stop', 'restart']) }),
  z.strictObject({ type: z.literal('backup'), name: named.optional() }),
  z.strictObject({ type: z.enum(['verify', 'restore', 'rehearse']), id: named }),
  z.strictObject({
    type: z.literal('kick'),
    id: z
      .string()
      .max(100)
      .regex(/^[a-z0-9-]+:player-\d{6,12}$/)
  }),
  z.strictObject({ type: z.literal('settings'), base: revision, value: settingsSchema }),
  z.strictObject({ type: z.literal('rollback'), base: revision, revision }),
  z.strictObject({ type: z.literal('steam'), change: steamActionSchema }),
  z.strictObject({ type: z.literal('check-steam') }),
  z.strictObject({ type: z.literal('addon'), change: addonActionSchema })
])
const expected = z.strictObject({
  state: z.enum(['running', 'stopped']),
  pid: z.number().int().positive().nullable(),
  playerCount: z.number().int().nonnegative().nullable(),
  connections: z.array(z.string().min(1).max(100)).max(1024).nullable()
})
const submit = z.strictObject({
  id: z.uuid(),
  action,
  confirmed: z.boolean().optional(),
  expected: expected.optional()
})
const contentType: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp'
}
const attachment = (res: FastifyReply, name: string, mime = 'application/zip') =>
  res
    .type(mime)
    .header(
      'Content-Disposition',
      "attachment; filename*=UTF-8''" +
        encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
    )
const ok = <T>(data: T) => ({ data })
function problemCode(err: unknown) {
  if (err instanceof Problem) return err
  if (err instanceof z.ZodError)
    return new Problem(400, 'INPUT', '参数格式不正确，请检查必填项、名称、版本或地址。')
  if (
    err &&
    typeof err === 'object' &&
    'statusCode' in err &&
    typeof err.statusCode === 'number' &&
    err.statusCode < 500
  )
    return new Problem(err.statusCode, 'FORMAT', '请求内容或格式不受支持。')
  return new Problem(422, 'OPERATION', safeMessage(err))
}
// Keep role selection separate from authentication. Never include the private
// address, origin, admin name or any config object in the anonymous document.
function pageHtml(body: Buffer, url: string, site?: Site) {
  if (!site) return body
  const player = (url.replace(/\/$/, '') || '/') === site.playerPath
  const label = (site.publicName ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  const meta = [
    '<meta name="dyson-surface" content="' + (player ? 'player' : 'console') + '">',
    '<meta name="dyson-player" content="' + (site.playerPath ?? '') + '">',
    '<meta name="dyson-label" content="' + label + '">',
    player ? '' : '<meta name="dyson-console" content="' + site.consolePath + '">'
  ]
  return Buffer.from(body.toString('utf8').replace('</head>', () => meta.join('') + '</head>'))
}

async function mountWeb(server: FastifyInstance, dir: string, site?: Site) {
  const portalPages = pagesFor(site ?? defaults)
  // Register only built public files; never expose a directory listing or a
  // request-controlled path into game data, configuration, or source files.
  for (const prefix of ['', 'assets/']) {
    for (const file of await readdir(join(dir, prefix), { withFileTypes: true })) {
      const mime = contentType[extname(file.name)]
      if (!file.isFile() || !mime || !/^[\w.-]+$/.test(file.name)) continue
      const body = await readFile(join(dir, prefix, file.name))
      const urls = !prefix && file.name === 'index.html' ? portalPages : ['/' + prefix + file.name]
      for (const url of urls) {
        const document = !prefix && file.name === 'index.html' ? pageHtml(body, url, site) : body
        server.get(url, async (_req, res) =>
          res
            .type(mime)
            .header('Cache-Control', prefix ? 'public, max-age=31536000, immutable' : 'no-cache')
            .send(document)
        )
      }
    }
  }
}

// Stream views of the verified buffer at the socket's pace, never a reopened file.
function* archiveChunks(bytes: Buffer) {
  const chunk = 64 * 1024
  for (let i = 0; i < bytes.length; i += chunk) yield bytes.subarray(i, i + chunk)
}

function mountPublicLauncher(server: FastifyInstance, distribution: Distribution) {
  for (const path of publicLauncherRoutes) {
    // Keep slow downloads independent of metadata, player synchronization and the console.
    const download = path !== publicLauncherPath
    let active = 0
    server.get<{ Params: { hash?: string } }>(path, { exposeHeadRoute: false }, async (req, res) => {
      const hash = req.params.hash
      if (
        (download && !/^[a-f0-9]{64}$/.test(hash ?? '')) ||
        req.raw.url !== (download ? publicLauncherPath + '/' + hash : publicLauncherPath)
      )
        throw new Problem(400, 'PACKAGE', '启动器下载地址无效。')
      if (active >= (download ? 8 : 16)) {
        res.header('Retry-After', 2)
        throw new Problem(429, 'BUSY', '下载请求较多，请稍后重试。')
      }
      active++
      const release = () => {
        res.raw.off('close', release).off('finish', release)
        active--
      }
      res.raw.once('close', release).once('finish', release)
      const { info, archive } = await distribution.publicLauncher(hash).catch(error => {
        if (error instanceof Problem && error.code === 'REFRESH') throw error
        throw new Problem(503, 'UNAVAILABLE', '启动器暂时无法下载，请稍后再试。')
      })
      if (res.raw.destroyed) return res
      if (!download) return ok(info)
      res.raw.setTimeout(60_000, () => res.raw.destroy())
      return attachment(res, 'Zhuguang-Launcher-' + info.version + '-Windows-x64.zip')
        .header('Content-Length', info.size)
        .send(Readable.from(archiveChunks(archive), { objectMode: false }))
    })
  }
}

export async function buildServer(control: Control, webDir?: string, runtime?: Runtime) {
  const server = Fastify({
    http: { maxHeaderSize: 32 * 1024 },
    bodyLimit: 256 * 1024,
    requestTimeout: 30 * 60_000,
    connectionTimeout: 0,
    logger: false,
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error'
  })
  const auth = new Sessions(control.config, control.db)
  let receiving = false
  const system = new SystemUpdates(control, runtime, () => receiving)
  const distribution = control.distribution
  const launcher = new Launcher(control.config, distribution)
  const admission = launcher.admission
  await launcher.broker.open()
  server.addHook('onClose', async () => {
    await launcher.broker.close()
    launcher.close()
  })
  await server.register(cookie)
  server.addHook('onRequest', async (req, res) => {
    res
      .header('Cache-Control', 'private, no-store')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
      )
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'DENY')
      .header('Referrer-Policy', 'no-referrer')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
    auth.guard(req)
    if (runtime && !runtime.active && req.routeOptions.url !== '/healthz')
      throw new Problem(503, 'BOOT', '控制台正在检查新版本。')
    if (system.switching && req.method !== 'GET') throw new Problem(503, 'BOOT', '控制台正在切换版本。')
  })
  server.setErrorHandler((err, _req, res) => {
    const issue = problemCode(err)
    res.status(issue.status).send({ error: { code: issue.code, message: issue.message } })
  })
  server.setNotFoundHandler((_req, res) =>
    res.status(404).send({ error: { code: 'NOT_FOUND', message: '没有找到该资源。' } })
  )
  server.get('/healthz', async (_req, res) => {
    const ready = control.queue.healthy
    return res.status(ready ? 200 : 503).send({
      ready, version, ...(runtime ? { baseVersion: runtime.selection.base } : {})
    })
  })
  const password = z.string().max(160)
  const code = z.string().min(1).max(64)
  const id = z.string().min(1).max(100)
  const credentials = z.union([
    z.strictObject({ username: z.string().max(64).optional(), password }),
    z.strictObject({ challenge: id, code })
  ])
  server.get('/api/session', async req => ok(auth.read(req)))
  server.post('/api/session', async (req, res) => ok(await auth.login(req, res, credentials.parse(req.body))))
  server.delete('/api/session', async (req, res) => ok(auth.logout(req, res)))
  server.get('/api/security', async () => ok(auth.status()))
  server.post('/api/security/setup', async req =>
    ok(await auth.setup(req, z.strictObject({ password }).parse(req.body).password))
  )
  server.post('/api/security/cancel', async req =>
    ok(auth.cancel(req, z.strictObject({ id }).parse(req.body).id))
  )
  server.post('/api/security/confirm', async (req, res) => {
    const body = z.strictObject({ id, code }).parse(req.body)
    return ok(auth.confirm(req, res, body.id, body.code))
  })
  for (const action of ['disable', 'recovery'] as const) {
    server.post('/api/security/' + action, async (req, res) => {
      const body = z.strictObject({ password, code }).parse(req.body)
      return ok(await auth.change(req, res, action, body.password, body.code))
    })
  }
  server.get('/api/system/update', async () => ok(system.view()))
  server.post('/api/system/update', { bodyLimit: 2048 }, async req =>
    ok(await system.command(actionSchema.parse(req.body))))
  await server.register(async child => {
    child.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload))
    child.post('/api/system/update/import', { bodyLimit: maxZip }, async req => {
      const field = req.headers['x-zhuguang-release']
      if (req.headers['content-type'] !== 'application/octet-stream' || req.headers['content-encoding'] ||
          typeof field !== 'string' || field.length > Math.ceil(maxEnvelope * 4 / 3))
        throw new Problem(400, 'UPDATE', '请选择原始清单和对应的更新包。')
      let proof: Buffer
      try { proof = decode(field) } catch {
        throw new Problem(400, 'UPDATE', '清单编码无效。')
      }
      return ok(await system.importArchive(proof, Number(req.headers['content-length']), req.body as Readable,
        () => auth.guard(req)))
    })
  })
  const overview = () => {
    const snapshot = control.snapshot()
    const update = system.notice()
    if (update) snapshot.notices.push(update)
    return ok({ ...snapshot, ...admission.pendingSummary() })
  }
  server.get('/api/overview', async () => overview())
  server.get('/api/player-latency', async req => {
    const host = control.latestSample
    const result = await playerLatency(control.config.host, host)
    auth.guard(req)
    return ok(host === control.latestSample ? result : { samples: [] })
  })
  server.post('/api/refresh', async () => {
    await control.refresh()
    return overview()
  })
  server.get('/api/series', async req => {
    const { span } = z.object({ span: period }).parse(req.query)
    return ok(control.db.series(span))
  })
  server.get('/api/performance', async req => {
    const { span } = z.object({ span: period }).parse(req.query)
    const { rows, from, until } = control.db.observations(span, cutoff())
    return ok(summarize(rows, from, until))
  })
  server.get('/api/performance/download', async (req, res) => {
    const { span, until } = z
      .object({ span: period, until: z.coerce.number().int().positive() })
      .parse(req.query)
    if (until % intervalMs !== 0 || until > cutoff() || Date.now() - until > 3600_000)
      throw new Problem(400, 'WINDOW', '统计窗口已过期，请先重新读取性能记录。')
    const { rows } = control.db.observations(span, until)
    return attachment(
      res,
      'dyson-' + control.config.mode + '-' + span + '-' + until + '.csv',
      'text/csv; charset=utf-8'
    ).send(performanceCsv(rows, control.config.mode))
  })
  server.get('/api/activity', async () => ok(control.db.activity))
  server.get('/api/settings/history', async () => ok(control.db.history()))
  server.get('/api/logs', async () => ok(await control.host.logs()))
  server.get('/api/logs/download', async (_req, res) => {
    const logs = await control.host.logs()
    return attachment(res, 'dyson-logs.txt', 'text/plain; charset=utf-8').send(
      '\uFEFF' + logs.map(l => (l.time ?? '时间未记录') + ' [' + l.level + '] ' + l.message).join('\r\n')
    )
  })
  server.get('/api/storage', async () => {
    const [saves, backups] = await Promise.all([control.vault.listSaves(), control.vault.listBackups()])
    const retention = await control.vault.retention(backups, control.db.settings.value.keep)
    return ok({ saves, backups: control.drills.annotate(backups), retention })
  })
  server.get('/api/backups/:id/download', async (req, res) => {
    const { id } = z.object({ id: named }).parse(req.params)
    const file = await control.vault.download(id)
    if (req.raw.destroyed && !req.raw.complete) {
      file.stream.destroy()
      return res.status(499).send()
    }
    return attachment(res, file.fileName).header('Content-Length', file.bytes).send(file.stream)
  })
  server.get('/api/addons', async () => ok(await control.addons.snapshot()))
  server.get('/api/addons/follow', async () => ok(control.addons.followStatus()))
  server.post('/api/addons/follow', async () => ok(await control.addons.checkFollowing()))
  server.get('/api/addons/updates', async req => {
    const offers = await control.addons.updates()
    auth.guard(req)
    return ok(offers)
  })
  server.get('/api/steam', async () => ok(await control.steam.snapshot()))
  server.get('/api/addons/config', async req => {
    const { file } = z.object({ file: named }).parse(req.query)
    return ok(await control.addons.config(file))
  })
  server.get('/api/addons/discover', async req => {
    const { q } = z.object({ q: z.string().trim().min(1).max(80) }).parse(req.query)
    return ok(await control.addons.discover(q))
  })
  server.get('/api/clients/:kind', async (req, res) => {
    const { kind } = z.object({ kind: z.enum(['direct', 'profile']) }).parse(req.params)
    const file = await control.addons.download(kind)
    return attachment(res, file.name).send(file.bytes)
  })
  const playerPage = (control.config.web ?? defaults).playerPath
  if (playerPage) mountPublicLauncher(server, distribution)
  function launcherChanged<T>(result: T) {
    // Wake the authenticated stream without sending data to subscribers.
    // A failed notification must not hide a committed change from the caller.
    try {
      control.updates.emit('changed')
    } catch {
      // The next read also reconciles the current state.
    }
    return ok(result)
  }
  server.post(admissionRoutes.apply, { bodyLimit: 2048 }, async (req, res) => {
    if (!playerPage) throw new Problem(404, 'CLOSED', '房主尚未开放入服申请。')
    return res.status(201).send(launcherChanged(admission.apply(req.body, res)))
  })
  server.post(admissionRoutes.status, { bodyLimit: 256 }, async (req, res) =>
    ok(admission.status(req.body, res))
  )
  server.post(admissionRoutes.claim, { bodyLimit: 256 }, async (req, res) =>
    launcherChanged(await admission.claim(req.body, res))
  )
  server.post(admissionRoutes.forgetContact, { bodyLimit: 256 }, async (req, res) =>
    launcherChanged(admission.forgetContact(req.body, res))
  )
  server.get('/api/launcher/applications', async () => ok(admission.list()))
  server.post<{ Params: { id: string } }>(
    '/api/launcher/applications/:id/contact', { bodyLimit: 128 }, async req => {
      auth.guard(req)
      if (req.raw.url !== '/api/launcher/applications/' + req.params.id + '/contact')
        throw new Problem(400, 'INPUT', '请使用申请详情中的联系入口。')
      const result = admission.contact(req.params, req.body)
      return 'cleared' in result ? launcherChanged(result) : ok(result)
    }
  )
  server.post('/api/launcher/applications/:id', { bodyLimit: 256 }, async (req, res) => {
    const result = await admission.decide(req.params, req.body, () => {
      auth.guard(req)
      if (res.raw.destroyed) throw new Problem(499, 'CANCELLED', '审核请求已取消。')
    })
    return launcherChanged(result)
  })
  const localDistribution = control.config.mode === 'windows' && control.config.web?.playerPath === null &&
    !control.config.publicOrigin && !control.config.directZip && !control.config.directSha256
  const siteDistribution = control.config.mode === 'windows' && !!control.config.publicOrigin
  server.get('/api/launcher', async req => {
    const status = await launcher.status()
    if (siteDistribution && status.release) {
      try {
        const { defaultChannel, stable, beta } = await distribution.channels()
        status.channels = { defaultChannel, stable, beta }
      } catch {
        // A channel read failure must not prevent the owner from revoking invitations.
        status.issue = '暂时无法读取本站的启动器更新通道。'
      }
    }
    auth.guard(req)
    if (localDistribution) {
      const { id, value } = control.db.settings
      const address = lanAddress(value.address)
      status.local = { base: id, address, revision: address ? control.addons.distributionRevision() : 0 }
    }
    return ok(status)
  })
  const channelPath = '/api/launcher/channel'
  server.post(channelPath, { bodyLimit: 256 }, async (req, res) => {
    if (req.raw.url !== channelPath) throw new Problem(400, 'INPUT', '请从客户端管理页切换更新通道。')
    if (!siteDistribution) throw new Problem(403, 'CHANNEL', '仅已配置 HTTPS 站点的 Windows 服可设置更新通道。')
    const { channel, expected } = channelChange.parse(req.body)
    if (!(await launcher.status()).release)
      throw new Problem(503, 'UNAVAILABLE', '启动器尚未就绪，请重新核对发行包。')
    await distribution.setDefaultChannel(channel, expected, () => {
      auth.guard(req)
      if (res.raw.destroyed) throw new Problem(499, 'CANCELLED', '切换更新通道的请求已取消。')
    })
    return launcherChanged({ defaultChannel: channel })
  })
  let exporting = false
  server.post('/api/clients/lan', { bodyLimit: 192 }, async (req,res) => {
    if (!localDistribution || req.raw.url !== '/api/clients/lan')
      throw new Problem(403,'LAN_CLOSED','仅本机管理的局域网服可以导出联机包。')
    if (exporting) throw new Problem(409,'LAN_BUSY','正在准备局域网包，请稍后重试。')
    const body = z.strictObject({ confirmed: z.literal(true), base: revision,
      revision:z.number().int().min(0) }).parse(req.body)
    if (body.base !== control.db.settings.id || body.revision !== control.addons.distributionRevision())
      throw new Problem(409,'STALE','设置或模组已变更，请刷新后核对清单。')
    exporting = true
    try {
      const pack = await buildLanPack(control,body.confirmed)
      auth.guard(req)
      if (res.raw.destroyed) throw new Problem(499,'CANCELLED','下载已取消。')
      return attachment(res,pack.name,'application/octet-stream')
        .header('X-Content-SHA256',pack.sha256).header('X-Mod-Count',pack.count).send(pack.bytes)
    } finally { exporting = false }
  })
  server.get('/api/launcher/download', async (req, res) => {
    const bytes = await launcher.download()
    auth.guard(req)
    return attachment(res, 'Zhuguang-Launcher-Windows-x64.zip').send(bytes)
  })
  server.post('/api/launcher/invites', { bodyLimit: 1024 }, async (req, res) => {
    const result = await launcher.create(req.body, () => {
      auth.guard(req)
      if (res.raw.destroyed) throw new Problem(499, 'CANCELLED', '邀请请求已取消。')
    })
    return res.status(201).send(ok(result))
  })
  server.post('/api/launcher/invites/:id/replace', { bodyLimit: 256 }, async (req, res) =>
    ok(
      await launcher.replace(req.params, req.body, () => {
        auth.guard(req)
        if (res.raw.destroyed) throw new Problem(499, 'CANCELLED', '邀请请求已取消。')
      })
    )
  )
  server.post(devicePath, { bodyLimit: 1024 }, async (req, res) => launcher.device(req, res))
  server.delete('/api/launcher/invites/:id', { bodyLimit: 1024 }, async req =>
    ok(launcher.revoke(req.params, req.body))
  )
  for (const path of playerRoutes) {
    server.get(path, { exposeHeadRoute: false }, (req, res) => launcher.player(req, res))
  }
  server.post('/api/actions', async (req, res) => {
    const body = submit.parse(req.body)
    const cmd: Action = body.action
    if (needsConfirmation(cmd) && body.confirmed !== true)
      throw new Problem(409, 'CONFIRM', '此操作需要先确认影响。')
    if (needsGameCheck(cmd) && !body.expected)
      throw new Problem(409, 'GAME_STATE', '请先刷新并核对本次维护的游戏状态。')
    const job = control.queue.submit(
      body.id,
      body.expected ? { ...cmd, expected: body.expected } : cmd,
      'admin',
      digestOf(cmd)
    )
    return res.status(202).send(ok(job))
  })
  server.get('/api/jobs/:id', async req => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const job = control.db.job(id)
    if (!job) throw new Problem(404, 'JOB', '未找到这次任务。')
    return ok(job)
  })
  await recoverUploads(control.db, control.config.dataDir)
  server.addContentTypeParser('application/zip', (_req, payload, done) => done(null, payload))
  server.post('/api/import', async (req, res) => {
    if (system.switching) throw new Problem(409, 'BUSY', '控制台正在切换版本。')
    const id = z.uuid().parse(req.headers['x-request-id'])
    const length = Number(req.headers['content-length'])
    if (req.headers['content-type'] !== 'application/zip') throw new Problem(400, 'SIZE', '请选择存档 ZIP。')
    if (receiving) throw new Problem(409, 'UPLOAD', '正在接收另一个文件，请稍后再试。')
    receiving = true
    let file: string | undefined
    let queued = false
    try {
      const staged = await stageUpload(control.db, control.config.dataDir, req.body as Readable, length)
      file = staged.file
      const digest = staged.digest
      const cmd: Command = { type: 'import', upload: file }
      const existing = control.db.job(id, digest)
      const job = existing ?? control.queue.submit(id, cmd, 'admin', digest)
      queued = !existing
      return res.status(202).send(ok(job))
    } finally {
      receiving = false
      if (file && !queued) await releaseUpload(control.db, control.config.dataDir, file).catch(() => {})
    }
  })
  const streams = new Set<() => void>()
  server.get('/api/events', async (req, res) => {
    if (streams.size >= 10) throw new Problem(429, 'STREAMS', '请关闭多余的面板标签页。')
    res.hijack()
    const stream = res.raw
    stream.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'Cross-Origin-Resource-Policy': 'same-origin'
    })
    stream.write('retry: 4000\n\n')
    const emit = () => {
      if (!stream.destroyed) stream.write('data: refresh\n\n')
    }
    const ping = setInterval(() => {
      if (!auth.read(req).authenticated) close()
      else if (!stream.destroyed) stream.write(': ok\n\n')
    }, 25_000)
    const close = () => {
      streams.delete(close)
      clearInterval(ping)
      control.updates.off('changed', emit)
      if (!stream.destroyed) stream.end()
    }
    control.updates.on('changed', emit)
    streams.add(close)
    stream.once('close', close)
  })
  server.addHook('preClose', async () => {
    for (const close of streams) close()
    await system.close()
  })
  server.addHook('onClose', async () => control.close())
  if (webDir) await mountWeb(server, webDir, control.config.web)
  if (runtime) runtime.onActive = () => system.start()
  else await system.start()
  return server
}
