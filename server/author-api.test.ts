import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setImmediate as pause } from 'node:timers/promises'
import { expectedGame, type Action, type AuthorStatus } from '../shared/contracts.js'
import { treeHash } from './addons/files.js'
import { buildServer } from './api.js'
import { demoConfig } from './config.js'
import { Control } from './control.js'

test('author check is administrator-only, read status is inert, and forged reviews never interrupt players', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dyson-author-api-'))
  const config = demoConfig(root)
  const control = await Control.open(config, undefined, false)
  const server = await buildServer(control)
  t.after(async () => {
    await server.close()
    assert.equal(path.dirname(root), path.resolve(tmpdir()))
    assert.match(path.basename(root), /^dyson-author-api-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const stop = t.mock.method(control.host, 'stop')
  const save = t.mock.method(control.host, 'save')
  const host = '127.0.0.1:' + config.port
  const browser = { host, origin: 'http://' + host, 'x-dyson': 'console' }
  const url = '/api/addons/follow'
  const upstream = t.mock.method(globalThis, 'fetch', async (location: string) => {
    assert.equal(location, 'https://thunderstore.io/c/dyson-sphere-program/api/v1/package/')
    return Response.json([
      {
        owner: 'starfi5h',
        name: 'BulletTime',
        full_name: 'starfi5h-BulletTime',
        is_deprecated: false,
        has_nsfw_content: false,
        versions: [
          {
            full_name: 'starfi5h-BulletTime-9.9.9',
            name: 'BulletTime',
            version_number: '9.9.9',
            dependencies: [],
            file_size: 1234,
            uuid4: randomUUID(),
            is_active: true,
            download_url: 'https://thunderstore.io/package/download/starfi5h/BulletTime/9.9.9/'
          }
        ]
      }
    ])
  })
  for (const method of ['GET', 'POST'] as const)
    assert.equal((await server.inject({ method, url, headers: browser })).statusCode, 401)
  const auth = await server.inject({
    method: 'POST',
    url: '/api/session',
    headers: browser,
    payload: { password: '' }
  })
  const ticket = auth.cookies[0]!
  const headers = {
    ...browser,
    cookie: ticket.name + '=' + ticket.value,
    'x-csrf': auth.json().data.csrf as string
  }
  const get = async () => (await server.inject({ url, headers })).json<{ data: AuthorStatus }>().data
  const unauthorized = await server.inject({
    method: 'POST',
    url,
    headers: { ...headers, 'x-csrf': 'invalid' }
  })
  assert.equal(unauthorized.statusCode, 403)
  assert.equal((await get()).running, false)
  assert.equal(upstream.mock.callCount(), 0)
  const before = await treeHash(config.gameDir)
  const queued = await server.inject({ method: 'POST', url, headers })
  assert.equal(queued.statusCode, 200)
  const deadline = performance.now() + 10_000
  while (control.addons.followStatus().running && performance.now() < deadline) await pause()
  const result = await get()
  assert.equal(result.automatic, false)
  assert.equal(result.running, false)
  assert.equal(result.error, null)
  assert.equal(result.updates[0]?.review, null)
  assert.match(result.updates[0]!.reason!, /演示/)
  assert.equal(upstream.mock.callCount(), 1)
  const command: Action = {
    type: 'addon',
    change: {
      type: 'follow',
      id: 'starfi5h-BulletTime',
      version: '9.9.9',
      approved: true,
      side: 'both',
      sha256: 'a'.repeat(64),
      review: 'b'.repeat(64)
    }
  }
  const post = (confirmed: boolean, action: unknown = command) =>
    server.inject({
      method: 'POST',
      url: '/api/actions',
      headers,
      payload: {
        action,
        id: randomUUID(),
        confirmed,
        expected: expectedGame(command, control.snapshot().host)
      }
    })
  assert.equal((await post(false)).statusCode, 409)
  assert.equal(
    (await post(true, { ...command, change: { ...command.change, approved: false } })).statusCode,
    400
  )
  const submitted = await post(true)
  assert.equal(submitted.statusCode, 202)
  await control.queue.idle()
  const receipt = await server.inject({ url: '/api/jobs/' + submitted.json().data.id, headers })
  assert.equal(receipt.json().data.state, 'failed')
  assert.equal(stop.mock.callCount(), 0)
  assert.equal(save.mock.callCount(), 0)
  assert.equal(await treeHash(config.gameDir), before)
  assert.equal(upstream.mock.callCount(), 1)
})
