import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import test, { type TestContext } from 'node:test'
import { zip } from './addons/archive.js'
import { sha } from './addons/files.js'
import { buildServer } from './api.js'
import { demoConfig, webSchema } from './config.js'
import { defaults, pagesFor, type Site } from '../shared/site.js'
import { Control } from './control.js'

const endpoint = '/api/public/launcher'
const html = '<!doctype html><html><head><title>Demo</title></head><body></body></html>'

async function fixture(t: TestContext, demo = false, webConfig?: Site) {
  const base = await realpath(tmpdir())
  const root = await mkdtemp(join(base, 'dyson-portal-'))
  const config = demoConfig(root)
  if (webConfig) config.web = webConfig
  const control = await Control.open(config, undefined, false)
  let app: Awaited<ReturnType<typeof buildServer>> | undefined
  t.after(async () => {
    if (app) await app.close()
    else await control.close()
    const actual = await realpath(root)
    assert.equal(dirname(actual), base)
    assert.match(basename(actual), /^dyson-portal-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 4 })
  })
  // The game and all data stay in isolated demo fixtures.
  const host = demo ? '127.0.0.1:' + config.port : 'portal.example.org'
  if (!demo) {
    config.mode = 'windows'
    config.publicOrigin = 'https://' + host
  }
  const web = join(root, 'web')
  await mkdir(join(web, 'assets'), { recursive: true })
  await writeFile(join(web, 'index.html'), html)
  const dir = join(root, 'launcher-release')
  await mkdir(dir, { mode: 0o700 })
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
  await writeFile(join(dir, 'signing.key'), key.export({ format: 'der', type: 'pkcs8' }))
  const archive = join(dir, 'launcher.zip')
  async function publish(version = '1.2.3', payload = Buffer.from('fixture')) {
    const bytes = await zip({ 'Launcher.exe': payload })
    const info = { version, size: bytes.length, sha256: sha(bytes) }
    await writeFile(archive, bytes)
    await writeFile(join(dir, 'release.json'), JSON.stringify({ ...info, catalog: sha('unused') }))
    return { info, bytes, url: endpoint + '/' + info.sha256 }
  }
  app = await buildServer(control, web)
  const headers = { host }
  const get = (url: string) => app!.inject({ url, headers })
  return { app, headers, publish, archive, get }
}

test('the homepage and console share one public index while console data and player feeds stay private', async t => {
  const { app, headers, get } = await fixture(t)
  for (const url of pagesFor(defaults)) {
    const page = await get(url)
    assert.equal(page.statusCode, 200)
    assert.equal(page.body, html)
    assert.equal(page.headers['cache-control'], 'no-cache')
    assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/)
    const head = await app.inject({ method: 'HEAD', url, headers })
    assert.equal(head.statusCode, 200)
    assert.equal(head.body, '')
    assert.equal(head.headers['content-length'], page.headers['content-length'])
  }
  assert.equal((await get('/api/session')).headers['cache-control'], 'private, no-store')
  for (const url of [
    '/api/overview',
    '/api/launcher',
    '/api/launcher/download',
    '/api/clients/profile',
    '/api/clients/direct',
    '/api/player/manifest',
    '/api/player/launcher',
    '/api/player/launcher/' + sha('test'),
    '/api/player/packages/' + sha('test')
  ])
    assert.equal((await get(url)).statusCode, 401, url)
  for (const url of ['/unregistered/logs', '/api/public/clients/direct', '/launcher-release/signing.key'])
    assert.ok((await get(url)).statusCode >= 400, url)
})

test('anonymous GETs disclose only the verified current release and reject stale or noncanonical links', async t => {
  const { app, headers, publish, archive, get } = await fixture(t)
  assert.equal((await get(endpoint)).statusCode, 503)
  const { info, bytes, url } = await publish()
  const metadata = await get(endpoint)
  assert.equal(metadata.statusCode, 200)
  assert.deepEqual(metadata.json(), { data: info })
  const file = await get(url)
  assert.equal(file.statusCode, 200)
  assert.deepEqual(file.rawPayload, bytes)
  assert.equal(file.headers['content-type'], 'application/zip')
  assert.equal(Number(file.headers['content-length']), info.size)
  assert.equal(
    file.headers['content-disposition'],
    "attachment; filename*=UTF-8''Zhuguang-Launcher-1.2.3-Windows-x64.zip"
  )
  for (const response of [metadata, file]) {
    assert.equal(response.headers['set-cookie'], undefined)
    assert.match(String(response.headers['cache-control']), /no-store/)
  }
  for (const path of [endpoint, url]) {
    for (const method of ['HEAD', 'POST', 'DELETE'] as const)
      assert.ok((await app.inject({ method, url: path, headers })).statusCode >= 400)
    for (const bad of [{ host: 'foreign.example.org' }, { origin: 'https://foreign.example.org' }])
      assert.equal((await app.inject({ url: path, headers: { ...headers, ...bad } })).statusCode, 403)
  }
  for (const path of [
    endpoint + '?key=unused',
    '/api/public/%6cauncher',
    url + '?file=launcher.zip',
    endpoint + '/%30' + info.sha256.slice(1),
    endpoint + '/signing.key',
    endpoint + '/%2e%2e%2flauncher.zip',
    endpoint + '/' + 'F'.repeat(64)
  ])
    assert.ok((await get(path)).statusCode >= 400, path)
  const next = await publish('1.2.4', Buffer.from('next'))
  assert.equal((await get(url)).statusCode, 409)
  assert.deepEqual((await get(endpoint)).json(), { data: next.info })
  assert.deepEqual((await get(next.url)).rawPayload, next.bytes)
  await writeFile(archive, Buffer.alloc(next.bytes.length))
  for (const path of [endpoint, next.url]) {
    const denied = await get(path)
    assert.equal(denied.statusCode, 503)
    assert.equal(denied.json().error.code, 'UNAVAILABLE')
    assert.doesNotMatch(denied.body, /launcher-release|signing|目录|模组|清单/)
  }
})

test('demo never publishes a launcher even if a valid release exists', async t => {
  const { publish, get } = await fixture(t, true)
  const { url } = await publish()
  for (const path of [endpoint, url]) assert.equal((await get(path)).statusCode, 503)
})

test('slow downloads respect backpressure, keep metadata available and release capacity on close and finish', async t => {
  const { app, publish, headers, get } = await fixture(t)
  const { url, bytes } = await publish('1.2.3', randomBytes(512 * 1024))
  const open = () => app.inject({ url, headers, payloadAsStream: true })
  const pending = await Promise.all(Array.from({ length: 8 }, open))
  try {
    for (const response of pending) {
      assert.equal(response.statusCode, 200)
      assert.ok(response.stream().readableLength < bytes.length)
    }
    const busy = await get(url)
    assert.equal(busy.statusCode, 429)
    assert.ok(Number(busy.headers['retry-after']) > 0)
    assert.equal((await get(endpoint)).statusCode, 200)
    const closed = once(pending[0].raw.res, 'close')
    pending[0].raw.res.destroy()
    await closed
    assert.equal((await get(url)).statusCode, 200)
    assert.deepEqual(await buffer(pending[1].stream()), bytes)
  } finally {
    for (const response of pending) response.raw.res.destroy()
  }
  assert.equal((await get(url)).statusCode, 200)
})

test('custom routes never expose the admin slug or unescaped labels to players', async t => {
  const site = webSchema.parse({ consolePath: '/control-room', playerPath: '/join',
    publicName: '星海 "$&<b> & 测试' })
  const { get, app, headers } = await fixture(t, false, site)
  for (const url of ['/join', '/join/']) {
    const page = await get(url)
    assert.equal(page.statusCode, 200)
    assert.match(page.body, /dyson-surface" content="player"/)
    assert.doesNotMatch(page.body, /control-room|<b>|<script|portal\.example|dyson\.example/)
    assert.ok(page.body.includes('&quot;$&amp;&lt;b&gt; &amp; 测试'))
  }
  const admin = await get('/control-room')
  assert.match(admin.body, /dyson-surface" content="console"/)
  assert.match(admin.body, /dyson-player" content="\/join"/)
  assert.equal((await get('/')).statusCode, 404)
  assert.equal((await get('/api/overview')).statusCode, 401)
  assert.equal((await app.inject({method:'HEAD', url:'/control-room/', headers})).statusCode, 200)
})

test('console-only mode closes the anonymous download and submission surfaces', async t => {
  const { get, app, headers } = await fixture(t, false, { consolePath: '/', playerPath: null })
  assert.match((await get('/')).body, /dyson-player" content=""/)
  for (const path of ['/join',endpoint,endpoint + '/' + 'a'.repeat(64)])
    assert.equal((await get(path)).statusCode, 404, path)
  const r = await app.inject({method:'POST',url:'/api/admission/apply',
    headers:{...headers, origin:'https://'+headers.host,'x-dyson':'console'}, payload:{}})
  assert.equal(r.statusCode,404)
  assert.equal(r.json().error.code, 'CLOSED')
  assert.equal((await get('/api/launcher')).statusCode,401)
})

test('page names cannot replace reserved routes, collide or create navigation targets', () => {
  for (const path of ['/api','/assets','/healthz','/socket','/other/','//host','https://example.com',
    '/%20','/a.b','/a\n','/a/b','/bad?ok','/bad#anchor','/a"', '/apply'])
    assert.equal(webSchema.safeParse({ consolePath:path,playerPath:'/apply' }).success, false, path)
})
