// CI smoke test. The installation remains read-only. No game, tasks or secrets.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, relative, isAbsolute, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
const [, , directory, dataDir] = process.argv
const root = await realpath(directory)
const pkg = JSON.parse(await readFile(join(root, 'release-manifest.json'), 'utf8'))
assert.equal(pkg.name, 'dyson-control')
assert.ok(pkg.files.some(member => member.path === 'dist/server/addons/stage.js'))
assert.ok(pkg.files.length > 30)
for (const member of pkg.files) {
  const target = await realpath(join(root, member.path))
  const rel = relative(root, target)
  assert.ok(rel && !isAbsolute(rel) && !rel.startsWith('..' + sep))
  const bytes = await readFile(target)
  assert.equal(bytes.length, member.bytes, member.path)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), member.sha256, member.path)
}
const installed = part => import(pathToFileURL(join(root, 'dist/server', part + '.js')).href)
const [{ buildServer }, { Control }, { demoConfig }] = await Promise.all(
  ['api', 'control', 'config'].map(installed)
)
const address = await new Promise((ok, fail) => {
  const test = createServer()
  test.on('error', fail)
  test.listen(0, '127.0.0.1', () => {
    const { port } = test.address()
    test.close(() => ok(port))
  })
})
const service = await Control.open(demoConfig(dataDir, address))
const app = await buildServer(service, join(root, 'dist/web'))
try {
  const origin = await app.listen({ port: address, host: '127.0.0.1' })
  const read = (url, opts = {}) =>
    fetch(origin + url, { signal: AbortSignal.timeout(15000), redirect: 'error', ...opts })
  const health = await read('/healthz')
  assert.deepEqual(await health.json(), { ready: true, version: pkg.version })
  const home = await read('/')
  assert.match(home.headers.get('content-type'), /^text\/html/)
  const entry = await home.text()
  const { defaults, pagesFor } = await installed('../shared/site')
  for (const path of pagesFor(defaults)) {
    const consolePage = await read(path)
    assert.equal(consolePage.status, 200)
    assert.equal(await consolePage.text(), entry)
  }
  for (const path of ['/api/launcher/download', '/api/clients/direct'])
    assert.equal((await read(path)).status, 401, path)
  const player = await read('/api/player/launcher')
  assert.equal(player.status, 403)
  assert.equal((await player.json()).error.code, 'DEMO')
  assert.equal((await read('/api/public/launcher')).status, 503) // isolated demo has no release
  const assets = entry.match(/\/assets\/[\w.-]+\.(?:css|js)/g)
  assert.ok(assets.length >= 2)
  for (const file of [
    ...assets,
    '/orbit.png',
    '/orbit.svg',
    '/sunrise.webp',
    '/sunrise-square.webp',
    '/sunrise-portrait.webp',
    '/sunrise-wide.webp',
    '/earth-lights.webp',
    '/earth-clouds.webp'
  ]) {
    const response = await read(file)
    assert.equal(response.status, 200)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (file.endsWith('.webp')) {
      assert.equal(response.headers.get('content-type'), 'image/webp')
      assert.equal(bytes.toString('ascii', 8, 12), 'WEBP')
    }
  }
  assert.equal((await read('/api/overview')).status, 401)
  const headers = { origin, 'x-dyson': 'console', 'content-type': 'application/json' }
  const signIn = await read('/api/session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ password: '' })
  })
  const { data: session } = await signIn.json()
  assert.equal(session.mode, 'demo')
  assert.equal(session.authenticated, true)
  const cookie = signIn.headers.get('set-cookie').split(';')[0]
  const auth = { cookie, 'x-csrf': session.csrf }
  const id = randomUUID()
  const backup = await read('/api/actions', {
    method: 'POST',
    headers: { ...headers, ...auth },
    body: JSON.stringify({ id, action: { type: 'backup' } })
  })
  assert.equal(backup.status, 202)
  await service.queue.idle()
  const receipt = await read('/api/jobs/' + id, { headers: auth })
  assert.equal((await receipt.json()).data.state, 'succeeded')
  const storage = await read('/api/storage', { headers: auth })
  const copies = (await storage.json()).data.backups
  assert.equal(copies.length, 2)
  assert.ok(copies.every(item => item.members.length === 3 && item.status === 'verified'))
  console.log(
    'Checked ' +
      pkg.files.length +
      ' release members, HTTP, authorization and a three-file backup with installed dependencies.'
  )
} finally {
  await app.close()
}
