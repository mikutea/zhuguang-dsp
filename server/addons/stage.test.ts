import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { zip } from './archive.js'
import { BepInEx, catalog, verifyPlugin } from './catalog.js'
import { exampleLoader } from './demo.js'
import { sha } from './files.js'
import { stage } from './stage.js'

const id = 'Orbit-Example',
  version = '1.2.3'
const dependencies = ['Star-Utility-1.0.0', 'Nova-Library-1.1.0']
const file = id + '-' + version + '.zip'
const manifest = { name: 'Example', version_number: version, dependencies }
const archive = (extra: Record<string, string> = {}, identity = {}) =>
  zip({
    'manifest.json': JSON.stringify({ ...manifest, ...identity }),
    'plugins/Example.dll': 'TEST ONLY',
    ...extra
  })
const source = 'https://thunderstore.io/package/download/Orbit/Example/1.2.3/'
const cdn = 'https://gcdn.thunderstore.io/live/repository/packages/' + file
const redirected = (location: string) => new Response(null, { status: 302, headers: { location } })
const body = (data: Buffer) => new Response(new Uint8Array(data))

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'dyson-stage-'))
  t.after(async () => {
    assert.equal(path.resolve(path.dirname(root)), path.resolve(tmpdir()))
    assert.match(path.basename(root), /^dyson-stage-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const repo = path.join(root, 'packages'),
    lock = path.join(root, 'mod-lock.json')
  const local = path.join(repo, 'catalog.json'),
    input = path.join(root, 'download.zip')
  const bytes = await archive()
  await mkdir(repo)
  await writeFile(input, bytes)
  const pkg = { id, version, name: 'Example', dependencies, file, sha256: sha(bytes) }
  const listing = JSON.stringify({ packages: [pkg] })
  const args = ['--repo', repo, '--id', id, '--version', version]
  const download = ['fetch', ...args],
    enter = ['import', ...args, '--file', input]
  const review = (data: Buffer, deps = dependencies.join(',')) => [
    'review',
    ...args,
    '--file',
    input,
    '--sha256',
    sha(data),
    '--deps',
    deps
  ]
  const urls: string[] = []
  const responses: Array<() => Response | Promise<Response>> = []
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    urls.push(url)
    assert.equal(init?.redirect, 'manual')
    assert.equal(init?.credentials, 'omit')
    assert.ok(init?.signal)
    const next = responses.shift()
    if (!next) throw new Error('Unexpected network access in local test')
    return next()
  })
  return { root, repo, lock, local, input, bytes, pkg, listing, download, enter, review, urls, responses }
}

test('local import uses the exact lock record, does not edit it, and publishes a readable single-link ZIP once', async t => {
  const f = await fixture(t)
  await writeFile(f.lock, f.listing)
  const args = [...f.enter, '--lock', f.lock]
  await assert.rejects(stage(f.enter), /精确版本/)
  assert.deepEqual(await stage(args), { file, review: false })
  assert.deepEqual(await readFile(path.join(f.repo, file)), f.bytes)
  assert.ok((await verifyPlugin(f.repo, f.pkg)).has('Example.dll'))
  await assert.rejects(stage(args), /未覆盖/)
  assert.deepEqual(await readdir(f.repo), [file])
  assert.equal(await readFile(f.lock, 'utf8'), f.listing)
  assert.deepEqual(await readFile(f.input), f.bytes)
  assert.deepEqual(f.urls, [])
})

test('review writes only a pending record and requires an independent digest and exact dependencies before approval', async t => {
  const f = await fixture(t)
  await assert.rejects(stage(f.review(f.bytes).slice(0, -2)), /--deps/)
  await assert.rejects(stage(f.review(Buffer.from('different'))), /SHA-256/)
  await assert.rejects(stage(f.review(f.bytes, 'none')), /依赖/)
  await assert.rejects(stage(f.review(f.bytes, dependencies[0] + ',' + dependencies[0])), /依赖/)
  await assert.rejects(stage(f.review(f.bytes, id + '-1.0.0')), /依赖/)
  assert.deepEqual(await readdir(f.repo), [])
  const pending = await stage(f.review(f.bytes))
  assert.deepEqual(pending, { file: 'Orbit-Example-1.2.3.pending.json', review: true })
  assert.deepEqual(await readdir(f.repo), [pending.file])
  const draft = path.join(f.repo, pending.file)
  await assert.rejects(catalog(draft), /清单/)
  await assert.rejects(stage(f.enter), /精确版本/)
  await assert.rejects(stage(f.review(f.bytes)), /未覆盖/)
  const doc = JSON.parse(await readFile(draft, 'utf8'))
  assert.equal(doc.status, 'pending')
  assert.deepEqual(doc.package, { ...f.pkg, namespace: 'Orbit', dependencies: [...dependencies].sort() })
  // Only this explicit administrative step makes the proposal a catalog entry.
  await writeFile(f.local, JSON.stringify({ packages: [doc.package] }))
  assert.equal((await stage(f.enter)).file, file)
  assert.deepEqual(f.urls, [])
})

test('correct digest alone cannot authorize malformed ZIP, identity mismatch, unsafe members or ambiguous plugin targets', async t => {
  const f = await fixture(t)
  for (const bytes of [
    Buffer.from('fake'),
    Buffer.from('PK\x03\x04truncated'),
    await archive({}, { owner: 'Someone' }),
    await archive({}, { full_name: 'Other-Example' }),
    await archive({}, { name: 'Wrong' }),
    await archive({}, { version_number: '2.1.0' }),
    await archive({ 'plugins/EXAMPLE.dll': 'duplicate' }),
    await archive({ 'Example.dll': 'ambiguous plugin destination' }),
    await archive({ 'plugins/Example.dll/nested': 'file used as directory' }),
    await archive({ 'plugins/config/sensitive.txt': 'private' }),
    await archive({ 'plugins/DysonControlBridge.dll': 'not permitted' }),
    await archive({ 'player.key': 'not permitted' }),
    await archive({ 'extras/launch.lnk': 'not permitted' }),
    await archive({ 'extras/install.ps1': 'not permitted' })
  ]) {
    await writeFile(f.input, bytes)
    await assert.rejects(stage(f.review(bytes)), /ZIP|身份|保护|重复目标/)
    assert.deepEqual(await readdir(f.repo), [])
  }
  assert.deepEqual(f.urls, [])
})

test('two concurrent imports publish exactly one archive without overwriting', async t => {
  const f = await fixture(t)
  await writeFile(f.local, f.listing)
  const results = await Promise.allSettled([stage(f.enter), stage(f.enter)])
  assert.equal(results.filter(entry => entry.status === 'fulfilled').length, 1)
  assert.deepEqual(await readFile(path.join(f.repo, file)), f.bytes)
  assert.deepEqual((await readdir(f.repo)).sort(), [file, 'catalog.json'].sort())
  assert.ok((await verifyPlugin(f.repo, f.pkg)).has('Example.dll'))
})

test('fetch uses a fixed HTTPS endpoint, ignores metadata URLs and retries safely after a transient failure', async t => {
  const f = await fixture(t)
  const original = JSON.stringify({ packages: [{ ...f.pkg, source: 'https://invalid.example/override' }] })
  await writeFile(f.local, original)
  f.responses.push(
    () => new Response(null, { status: 503 }),
    () => redirected(cdn),
    () => body(f.bytes)
  )
  await assert.rejects(stage(f.download), /重试/)
  assert.deepEqual(await readdir(f.repo), ['catalog.json'])
  assert.equal((await stage(f.download)).file, file)
  assert.deepEqual(f.urls, [source, source, cdn])
  assert.deepEqual(await readFile(path.join(f.repo, file)), f.bytes)
  assert.equal(await readFile(f.local, 'utf8'), original)
})

test('fetch refuses untrusted hosts, arbitrary redirects, overlong, partial or changed responses', async t => {
  const f = await fixture(t)
  await writeFile(f.local, f.listing)
  for (const location of [
    cdn.replace('https:', 'http:'),
    cdn.replace('gcdn.', 'gcdn.example.'),
    cdn.replace('Orbit-', 'Other-'),
    cdn + '?next=other',
    'http://127.0.0.1/',
    '/different'
  ]) {
    f.responses.push(() => redirected(location))
    await assert.rejects(stage(f.download), /重定向/)
    assert.ok(f.urls.every(url => url === source))
  }
  f.responses.push(
    () => redirected(cdn),
    () => redirected(cdn)
  )
  await assert.rejects(stage(f.download), /响应/)
  for (const reply of [
    () => new Response(null, { status: 200 }),
    () => new Response('oversize', { headers: { 'content-length': '83886081' } }),
    () => new Response('truncated', { headers: { 'content-length': '100' } }),
    () => new Response('part', { status: 206 }),
    () => new Response('corrupt'),
    () => {
      throw new Error('private network data')
    }
  ]) {
    f.responses.push(reply)
    await assert.rejects(stage(f.download), /响应|完整|SHA-256|中断/)
    assert.deepEqual(await readdir(f.repo), ['catalog.json'])
  }
})

test('catalog is rechecked between download and publication, including a concurrently created output', async t => {
  const f = await fixture(t)
  await writeFile(f.local, f.listing)
  f.responses.push(async () => {
    await writeFile(f.local, JSON.stringify({ packages: [{ ...f.pkg, sha256: '1'.repeat(64) }] }))
    return body(f.bytes)
  })
  await assert.rejects(stage(f.download), /变化/)
  assert.deepEqual(await readdir(f.repo), ['catalog.json'])
  await writeFile(f.local, f.listing)
  f.responses.push(async () => {
    await writeFile(path.join(f.repo, file), 'external', { flag: 'wx' })
    return body(f.bytes)
  })
  await assert.rejects(stage(f.download), /未覆盖/)
  await assert.rejects(verifyPlugin(f.repo, f.pkg), /SHA-256/)
  await assert.rejects(stage(f.enter), /未覆盖/)
  assert.equal(await readFile(path.join(f.repo, file), 'utf8'), 'external')
})

test('unknown CLI options, non-local paths, mismatched catalog identities and game subdirectories fail before network', async t => {
  const f = await fixture(t)
  await writeFile(f.local, f.listing)
  for (const args of [
    [...f.download, '--url', 'https://invalid.example/'],
    [...f.download, '--file', f.input],
    [...f.download, '--version', version],
    [...f.download, '--sha256', f.pkg.sha256],
    [...f.enter.slice(0, -1), 'https://invalid.example/download.zip'],
    ['fetch', '--repo', '../game', '--id', id, '--version', version],
    ['fetch', '--repo', '//host/share', '--id', id, '--version', version],
    [...f.download.slice(0, -1), 'latest'],
    [...f.download.slice(0, -1), '2.0.0'],
    ['fetch', '--repo', f.repo, '--id', 'Other-Bridge', '--version', version],
    ['fetch', '--repo', f.repo, '--id', id.toLowerCase(), '--version', version]
  ])
    await assert.rejects(stage(args))
  const inside = path.join(f.repo, 'unverified.zip')
  await writeFile(inside, f.bytes)
  await assert.rejects(stage([...f.enter.slice(0, -1), inside]), /独立 ZIP/)
  for (const conflict of [{ sha256: '0'.repeat(64) }, { dependencies: [] }, { namespace: 'Other' }]) {
    await writeFile(f.lock, JSON.stringify({ packages: [{ ...f.pkg, ...conflict }] }))
    await assert.rejects(stage([...f.download, '--lock', f.lock]), /清单/)
  }
  await writeFile(path.join(f.root, 'DSPGAME.exe'), 'fixture')
  await assert.rejects(stage(f.download), /游戏目录/)
  assert.deepEqual(f.urls, [])
})

test('BepInEx staging reuses non-demo Doorstop and Windows DLL checks and never loads a library', async t => {
  const f = await fixture(t)
  const release = '5.4.17'
  const args = [
    'review',
    '--repo',
    f.repo,
    '--id',
    BepInEx,
    '--version',
    release,
    '--file',
    f.input,
    '--deps',
    'none'
  ]
  const loader = exampleLoader(release)
  const propose = async () => {
    const bytes = await zip(loader)
    await writeFile(f.input, bytes)
    return stage([...args, '--sha256', sha(bytes)])
  }
  await assert.rejects(propose(), /架构/)
  loader['BepInExPack/doorstop_config.ini'] = 'enabled=true\ntargetAssembly=redirect.dll\n'
  await assert.rejects(propose(), /预加载/)
  assert.deepEqual(await readdir(f.repo), [])
})
