// Start the compiled Windows controller against a disposable host, a local
// release feed, and independent author/operator keys. No production override.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { assetName, displayVersion, spki } from '../server/upgrades/stable.ts'
import { version } from '../shared/contracts.ts'
import { hashPassword } from '../server/auth.ts'
import { genericSiteArchive } from '../server/fixtures/siteArchive.ts'
import { bindSiteArchive } from '../server/siteArchive.ts'
import { sha } from '../server/addons/files.ts'
import { zip, unzip } from '../server/addons/archive.ts'

const repo = resolve(import.meta.dirname, '..')
const scratch = join(repo, '_work')
await mkdir(scratch, { recursive: true })
const home = await mkdtemp(join(scratch, 'updates-'))
assert.equal(dirname(home), scratch)
assert.match(basename(home), /^updates-[a-z0-9]{6}$/i)
const key = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const author = key(),
  owner = key()
const publicPin = pair => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
const here = name => join(home, name)
const json = data => Buffer.from(JSON.stringify(data))
function signed(payload, pair) {
  const signature = sign('sha256', payload, { key: pair.privateKey, dsaEncoding: 'ieee-p1363' })
  return json({ payload: payload.toString('base64url'), signature: signature.toString('base64url') })
}
function verified({ payload, signature }) {
  const body = Buffer.from(payload, 'base64url')
  assert(
    verify(
      'sha256',
      body,
      { key: owner.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    )
  )
  return JSON.parse(body)
}
const write = async (name, data) => {
  const dest = here(name)
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, data)
}
const address = 'room.example.org'
const origin = 'https://' + address
const reserve = createServer()
reserve.listen(0, '127.0.0.1')
await once(reserve, 'listening')
const port = reserve.address().port
await new Promise(resolve => reserve.close(resolve))
const password = randomBytes(24).toString('base64url')
const config = {
  ...JSON.parse(await readFile(join(repo, 'control.config.example.json'), 'utf8')),
  mode: 'windows',
  publicOrigin: origin,
  authorChecks: false,
  port,
  adminUsername: 'admin',
  passwordHash: await hashPassword(password),
  authenticatorKey: randomBytes(32).toString('base64url'),
  dataDir: here('data'),
  backupDir: here('backup'),
  packagesDir: here('mods'),
  lockFile: here('locked.json'),
  game: {
    root: here('game'),
    saveDirectory: here('save'),
    logFile: here('logs/log.txt'),
    bridgeDirectory: here('bridge'),
    bridgeSecretFile: here('private/key'),
    startTaskName: 'Fixture-No-Task'
  }
}
const [base, beta] = displayVersion.parse(version).split('-beta.')
const [major, minor, patch] = base.split('.').map(Number)
// Exercise the transition from a beta to the stable release of the same patch.
const firstPatch = beta === undefined ? patch + 1 : patch
// The test controller can be a preview. Its first-install site file is still a numeric legacy package.
const previousSite = beta === undefined ? version : [major, minor, Math.max(0, patch - 1)].join('.')
const tag = offset => [major, minor, firstPatch + offset - 1].join('.')
const program = 'data/launcher-release/'
const activePointer = here(program + 'active-program.json')
// The preview already has a higher numeric build than the public stable tag.
const preview = tag(1) + '-beta.2'
const previewBuild = tag(6)
const stableBuild = tag(8)
const automaticBuild = tag(9)
const privateInput = {
  'private/config.json': json(config),
  'game/config.ini': randomBytes(36),
  'save/world.dsv': randomBytes(39),
  'backup/previous.dsv': randomBytes(27),
  'mods/operator.zip': randomBytes(6),
  'private/key': randomBytes(32),
  [program + 'signing.key']: owner.privateKey.export({ type: 'pkcs8', format: 'der' }),
  [program + 'launcher.zip']: Buffer.from('initial'),
  [program + 'catalog.json']: json({ direct: sha('direct'), entries: [] })
}
privateInput[program + 'release.json'] = json({
  version: previousSite,
  size: 7,
  sha256: sha('initial'),
  catalog: sha(privateInput[program + 'catalog.json'])
})
const sample = {
  source: 'windows',
  state: 'running',
  pid: 42,
  bridgeReady: true,
  uptimeSeconds: 120,
  currentSave: null,
  lastSavedAt: null,
  playerCount: 0,
  players: [],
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
const roster = count => write('sample.json', json({ ...sample, playerCount: count }))
const dist = {}
async function compileFixture() {
  for (const part of ['server', 'shared']) {
    for (const name of await readdir(join(repo, 'dist', part), { recursive: true })) {
      if (!name.endsWith('.js')) continue
      const path = 'dist/' + part + '/' + name.replaceAll('\\', '/')
      dist[path] = await readFile(join(repo, path), 'utf8')
    }
  }
  const replace = (path, from, to) => {
    const next = dist[path].replace(from, to)
    assert.notEqual(dist[path], next, path)
    dist[path] = next
  }
  replace('dist/server/upgrades/stable.js', spki, publicPin(author))
  if (dist['dist/shared/site.js'].includes('communityRelease = false'))
    replace('dist/shared/site.js', 'communityRelease = false', 'communityRelease = true')
  // Only the test clock is accelerated. The real queue, SQLite, server,
  // switching, metadata verification and HTTP authentication all stay enabled.
  replace('dist/server/upgrades/service.js', /this\.tick\(\), (?:60_000|60000)\)/, 'this.tick(), 600)')
  dist['dist/server/upgrades/github.js'] = [
    "import {readFile} from 'node:fs/promises'",
    'const feed = name => readFile(' + JSON.stringify(here('feed') + '/') + ' + name)',
    "export const github = {manifest: () => feed('proof'), asset: (_,kind) => feed(kind)}"
  ].join('\n')
  dist['dist/server/host/index.js'] = [
    "import {readFile} from 'node:fs/promises'",
    "export {ensureDemoRoot,demoHistory,validateDemoRestore} from './demo.js'",
    'export async function createHost() {return {sample: async () => ({...JSON.parse(await readFile(' +
      JSON.stringify(here('sample.json')) +
      ')),sampledAt:new Date().toISOString()})}}'
  ].join('\n')
  dist['dist/web/index.html'] = '<html><head></head><body>offline check</body></html>'
  dist['dist/web/assets/fixture.js'] = 'void 0'
  for (const name of ['package.json', 'package-lock.json'])
    dist[name] = await readFile(join(repo, name), 'utf8')
}
function bundle(v, broken = false) {
  const files = { ...dist }
  files['dist/shared/contracts.js'] = files['dist/shared/contracts.js'].replace(
    "version = '" + version + "'",
    "version = '" + v + "'"
  )
  if (broken) files['dist/server/index.js'] = 'throw new Error("deliberate failed startup")'
  for (const name of ['package.json', 'package-lock.json'])
    files[name] = files[name].replaceAll('"' + version + '"', '"' + v + '"')
  files['release-manifest.json'] = json({
    schema: 1,
    name: 'dyson-control',
    version: v,
    files: Object.entries(files).map(([path, data]) => ({
      path,
      bytes: Buffer.byteLength(data),
      sha256: sha(data)
    }))
  })
  // Delegate to the checkout's already installed test dependencies, never npm.
  files['node_modules/fastify/package.json'] = json({ main: 'index.js' })
  files['node_modules/fastify/index.js'] =
    'module.exports=require(' + JSON.stringify(fileURLToPath(import.meta.resolve('fastify'))) + ')'
  return files
}
async function prepare(v, { broken = false, buildVersion } = {}) {
  const host = await zip(bundle(v, broken))
  const site = await genericSiteArchive(v, buildVersion)
  const describe = (kind, bytes) => ({ name: assetName(kind, v), sha256: sha(bytes), size: bytes.length })
  const payload = json({
    schema: 1,
    kind: 'zhuguang-stable-win-x64',
    version: v,
    publishedAt: Math.floor(Date.now() / 1000),
    assets: {
      host: describe('host', host),
      site: describe('site', site),
      lan: describe('lan', Buffer.from('lan'))
    }
  })
  const proof = signed(payload, author)
  await write('feed/host', host)
  await write('feed/site', site)
  await write('feed/proof', proof)
  return { host, site, proof }
}
let child,
  output = '',
  auth = {}
const endpoint = '/api/system/update'
const post = { action: 'check' }
async function api(path = endpoint, data, proof, expect = 200) {
  const body = Buffer.isBuffer(data) ? data : data && json(data)
  const result = await new Promise((resolve, reject) => {
    const headers = { host: address, origin, 'x-dyson': 'console', ...auth }
    if (body)
      Object.assign(headers, {
        'content-type': proof ? 'application/octet-stream' : 'application/json',
        'content-length': body.length
      })
    if (proof) headers['x-zhuguang-release'] = proof.toString('base64url')
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: body ? 'POST' : 'GET',
        headers,
        agent: false,
        signal: AbortSignal.timeout(12_000)
      },
      res => {
        const chunks = []
        res.on('data', bytes => chunks.push(bytes))
        res.on('error', reject)
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
        )
      }
    )
    req.on('error', reject)
    req.end(body)
  })
  const response = JSON.parse(result.body)
  if (result.status !== expect)
    throw Error(path + ' ' + result.status + ' ' + (response.error?.message ?? 'unexpected'))
  if (path === '/api/session') {
    auth = { cookie: result.headers['set-cookie'][0].split(';')[0], 'x-csrf': response.data.csrf }
  }
  return response.data ?? response
}
async function wait(fn, ms = 35_000) {
  let reason
  const limit = Date.now() + ms
  while (Date.now() < limit) {
    if (child.exitCode !== null) throw Error('fixture exited ' + child.exitCode)
    try {
      const value = await fn()
      if (value) return value
    } catch (err) {
      reason = err
    }
    await sleep(180)
  }
  throw Error('Timed out ' + (reason?.message || 'waiting for version transition'))
}
async function login(expected, restart = false) {
  auth = {}
  await wait(async () => {
    const health = await api('/healthz')
    if (health.version !== expected) return false
    await api('/api/session', { username: 'admin', password })
    return true
  })
  const state = await wait(async () => {
    const view = await api()
    return view.siteConfigured && view.current === expected && view
  })
  assert.equal(state.channel, 'portable')
  if (restart) assert.equal(state.status, 'idle')
  return state
}
async function launch(expected) {
  child = spawn(
    process.execPath,
    [here('base/dist/server/index.js'), '--config', here('private/config.json')],
    {
      cwd: home,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', data => {
      output = (output + data).slice(-1200)
    })
  return login(expected)
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit')
    child.kill()
    await ended
  }
}
const action = (action, version) => api(endpoint, { action, version })
const policy = (mode, syncSite = false) =>
  api(endpoint, { action: 'policy', policy: { mode, syncSite, locked: false } })
const done = () =>
  wait(async () => {
    const view = await api()
    return !['checking', 'downloading'].includes(view.status) && view
  })
async function unchanged() {
  for (const [path, data] of Object.entries(privateInput))
    assert.deepEqual(await readFile(here(path)), data, path)
  for (const directory of ['game', 'save', 'backup', 'mods']) {
    assert.deepEqual(
      await readdir(here(directory)),
      Object.keys(privateInput)
        .filter(n => n.startsWith(directory + '/'))
        .map(n => basename(n))
    )
  }
}
async function checkOffers(distribution, label, build, archive) {
  const sha256 = sha(archive)
  const size = archive.length
  const publicRelease = await distribution.publicLauncher()
  assert.deepEqual(publicRelease.info, { version: label, sha256, size })
  assert.deepEqual(publicRelease.archive, archive)
  const read = async channel => verified(JSON.parse(await distribution.launcherUpdate(undefined, channel)))
  const legacy = await read()
  assert.deepEqual(legacy, {
    schema: 1,
    kind: 'zhuguang-launcher-win-x64',
    origin,
    version: build,
    sha256,
    size,
    issuedAt: legacy.issuedAt,
    expiresAt: legacy.issuedAt + 300
  })
  for (const channel of ['follow', 'beta', 'stable']) {
    const route = await read(channel)
    assert.equal(route.kind, 'zhuguang-channel-v1')
    assert.equal(route.channel, channel)
    assert.equal(route.defaultChannel, 'beta')
    const original = label === preview && channel === 'stable'
    assert.equal(route.displayVersion, original ? previousSite : label)
    const offer = verified(route.offer)
    assert.equal(offer.version, original ? previousSite : build)
    assert.equal(offer.sha256, original ? sha('initial') : sha256)
  }
}
async function checkPublication(distribution, label, build, site) {
  const pointer = await readFile(activePointer)
  const info = verified(JSON.parse(pointer))
  assert.equal(info.kind, 'zhuguang-local-program-v1')
  assert.equal(info.origin, origin)
  assert.equal(info.displayVersion, label)
  assert.equal(info.version, build)
  const bound = await readFile(here(program + 'program-' + info.sha256 + '.zip'))
  assert.equal(sha(bound), info.sha256)
  assert.equal(bound.length, info.size)
  const files = await unzip(bound)
  assert.deepEqual(JSON.parse(files.get('site.json')), {
    schema: 1,
    version: build,
    origin,
    publicKey: publicPin(owner)
  })
  const generic = await unzip(site)
  assert.equal(sha(files.get('Zhuguang.exe')), sha(generic.get('Zhuguang.exe')))
  assert.deepEqual(files.get('site-template.json'), generic.get('site-template.json'))
  assert.deepEqual(await distribution.channels(), { defaultChannel: 'beta', stable: label, beta: null })
  await checkOffers(distribution, label, build, bound)
  return { pointer, bound }
}
try {
  await compileFixture()
  const betaArchive = await bindSiteArchive(
    await genericSiteArchive(preview, previewBuild),
    { origin, publicKey: publicPin(owner) },
    preview
  )
  privateInput[program + 'program-' + sha(betaArchive) + '.zip'] = betaArchive
  privateInput[program + 'beta-program.json'] = signed(
    json({
      kind: 'zhuguang-local-program-v1',
      origin,
      version: previewBuild,
      displayVersion: preview,
      sha256: sha(betaArchive),
      size: betaArchive.length
    }),
    owner
  )
  for (const [name, data] of Object.entries(privateInput)) await write(name, data)
  await mkdir(here('bridge'))
  await roster(0)
  for (const [path, data] of Object.entries(bundle(version))) await write('base/' + path, data)
  await write('base/runtime/node.exe', 'presence marker only')
  // Use the disposable controller's author pin. The HTTP update service separately
  // rejects different assets for the same tag, before they reach publishProgram.
  const { Distribution } = await import(pathToFileURL(here('base/dist/server/distribution.js')).href)
  const distribution = new Distribution({ config })
  assert.deepEqual(await distribution.channels(), {
    defaultChannel: 'stable',
    stable: previousSite,
    beta: preview
  })
  for (const buildVersion of [previewBuild, tag(5)]) {
    const rejected = await prepare(tag(1), { buildVersion })
    await assert.rejects(distribution.publishProgram(rejected.proof, rejected.site, async () => () => {}), {
      status: 409,
      code: 'UPDATE',
      message: /构建号/
    })
    await assert.rejects(readFile(activePointer), { code: 'ENOENT' })
    await unchanged()
  }
  await distribution.setDefaultChannel('beta', 'stable', () => {})
  privateInput[program + 'default-channel.json'] = await readFile(here(program + 'default-channel.json'))
  await checkOffers(distribution, preview, previewBuild, betaArchive)
  const first = await prepare(tag(1), { buildVersion: stableBuild })
  assert.equal((await launch(version)).policy.mode, 'manual')
  assert.equal((await api()).latest, null)
  const bad = Buffer.from(first.host)
  bad[0] ^= 1
  await api(endpoint + '/import', bad, first.proof, 400)
  assert.equal((await api()).latest, null)
  await api(endpoint, post)
  const checked = await done()
  assert.equal(checked.latest, tag(1))
  assert.equal(checked.publishable, true)
  await roster(2)
  await action('publish', tag(1))
  const late = await done()
  assert.match(late.message, /玩家在线/)
  assert.equal(late.siteVersion, previousSite)
  await roster(0)
  await api('/api/refresh', {})
  await action('publish', tag(1))
  assert.equal((await done()).siteVersion, tag(1))
  const published = await checkPublication(distribution, tag(1), stableBuild, first.site)
  await unchanged()
  console.log(
    'PASS admin HTTP, local mirror, bad hash, late player, independent site identity, unchanged operator files'
  )
  const loaded = await api(endpoint + '/import', first.host, first.proof)
  assert.equal(loaded.offlineKind, 'host')
  await api(endpoint, post, undefined, 409)
  await roster(1)
  await action('install', tag(1))
  assert.match((await done()).message, /玩家在线/)
  await roster(0)
  await api('/api/refresh', {})
  const pid = child.pid
  await action('install', tag(1))
  const updated = await login(tag(1), true)
  assert.equal(child.pid, pid)
  assert.equal(updated.previous, version)
  assert.equal(updated.siteVersion, tag(1))
  await stop()
  assert.equal((await launch(tag(1))).rollbackable, true)
  await action('rollback', version)
  const restored = await login(version, true)
  assert.equal(restored.policy.locked, true)
  assert.equal(restored.siteVersion, tag(1))
  await unchanged()
  console.log(
    'PASS offline import, player joining between samples, new worker, reboot persistence and locked rollback'
  )
  await policy('manual')
  const second = await prepare(tag(2), { broken: true })
  await api(endpoint + '/import', second.host, second.proof)
  await action('install', tag(2))
  await wait(async () => {
    const r = await api()
    return r.status === 'restarting'
  }, 3000).catch(() => {})
  await wait(async () => {
    try {
      await api()
      return false
    } catch {
      return true
    }
  })
  const recovered = await login(version)
  assert.equal(recovered.policy.locked, true)
  assert.equal(recovered.status, 'failed')
  await api(endpoint + '/import', first.host, first.proof, 400)
  await api(endpoint, { action: 'discard' })
  await done()
  await unchanged()
  console.log('PASS failed trial, automatic fallback, pin after fallback and old release replay rejection')
  await policy('manual')
  for (const [next, buildVersion] of [
    [tag(3), stableBuild],
    [tag(4), tag(7)]
  ]) {
    await prepare(next, { buildVersion })
    await api(endpoint, post)
    const pending = await done()
    assert.equal(pending.latest, next)
    assert.equal(pending.publishable, true)
    await action('publish', next)
    const rejected = await done()
    assert.equal(rejected.status, 'failed')
    assert.match(rejected.message, /构建号/)
    assert.equal(rejected.siteVersion, tag(1))
    assert.deepEqual(await readFile(activePointer), published.pointer)
    assert.deepEqual((await distribution.publicLauncher()).archive, published.bound)
    await unchanged()
  }
  console.log('PASS signed beta.2 promotion, legacy and channel offers, equal and lower build rejection')
  const automatic = await prepare(tag(5), { buildVersion: automaticBuild })
  await api(endpoint, post)
  assert.equal((await done()).latest, tag(5))
  await policy('idle', true)
  await login(tag(5))
  await wait(async () => (await api()).siteVersion === tag(5))
  await checkPublication(distribution, tag(5), automaticBuild, automatic.site)
  await unchanged()
  console.log(
    'PASS opted-in empty-host install and site publication, original config, game, mods, saves and backups intact'
  )
} catch (error) {
  console.error(output.replaceAll(home, '[test root]'))
  throw error
} finally {
  await stop()
  if (dirname(home) === scratch && /^updates-[a-z0-9]{6}$/i.test(basename(home)))
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
}
