import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { inspectBackup, suffixes } from './catalog.js'
import { stamp } from './files.js'
import { Vault, VaultError } from './index.js'

async function fixture(t: TestContext, mod = true) {
  const parent = await fs.realpath(tmpdir())
  const root = await fs.mkdtemp(join(parent, 'dyson-idle-'))
  t.after(async () => {
    const path = await fs.realpath(root)
    assert.equal(dirname(path), parent)
    assert.match(basename(path), /^dyson-idle-[a-z0-9]{6}$/i)
    await fs.rm(path, { recursive: true, force: true, maxRetries: 4 })
  })
  const saveDir = join(root, 'live')
  const backupDir = join(root, 'backups')
  const workDir = join(root, 'state')
  const activeSave = 'world'
  const options = { saveDir, backupDir, workDir, activeSave }
  const live = (ext: string) => join(saveDir, activeSave + ext)
  await fs.mkdir(saveDir)
  for (const ext of suffixes.slice(0, mod ? 3 : 2)) await fs.writeFile(live(ext), 'first' + ext)
  const vault = new Vault(options)
  const { id, createdAt } = await vault.backup('scheduled')
  assert.ok(createdAt)
  const source = join(backupDir, id)
  const backup = (ext: string) => join(source, activeSave + ext)
  const receipt = join(workDir, 'scheduled-' + id + '.json')
  const marker = join(workDir, 'vault-restore.json')
  const matches = (signal?: AbortSignal) => vault.matchesScheduled(id, createdAt, signal)
  return { root, options, id, createdAt, source, live, backup, receipt, marker, vault, matches }
}

async function inventory(root: string) {
  const paths = (await fs.readdir(root, { recursive: true })).sort()
  return Promise.all(
    paths.map(async path => [path, stamp(await fs.lstat(join(root, path), { bigint: true }))])
  )
}

// Inject a change between member reads without timing assumptions or real game data.
function onOpen(t: TestContext, file: string, action: () => Promise<void>) {
  const open = fs.open
  let triggered = false
  const hook = t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    if (!triggered && args[0] === file) {
      triggered = true
      await action()
    }
    return open(...args)
  })
  syncBuiltinESMExports()
  t.after(() => {
    hook.mock.restore()
    syncBuiltinESMExports()
    assert.equal(triggered, true)
  })
}

for (const mod of [false, true]) {
  test('matching ' + (mod ? 'three' : 'two') + '-file set stays read-only across a restart', async t => {
    const f = await fixture(t, mod)
    await fs.writeFile(join(f.options.saveDir, 'other.server'), 'unrelated')
    const before = await inventory(f.root)
    assert.equal(await f.matches(), true)
    assert.equal(await new Vault(f.options).matchesScheduled(f.id, f.createdAt), true)
    assert.deepEqual(await inventory(f.root), before)
  })
}

test('only a managed local schedule for the exact timestamp and active slot qualifies', async t => {
  const f = await fixture(t)
  for (const id of ['legacy', '../invalid', f.id.toUpperCase()]) {
    assert.equal(await f.vault.matchesScheduled(id, f.createdAt), false)
  }
  assert.equal(await f.vault.matchesScheduled(f.id, f.createdAt.replace('Z', '+00:00')), false)
  const other = new Vault({ ...f.options, activeSave: 'WORLD' })
  assert.equal(await other.matchesScheduled(f.id, f.createdAt), false)
  const sameDirectory = new Vault({ ...f.options, saveDir: f.source })
  assert.equal(await sameDirectory.matchesScheduled(f.id, f.createdAt), false)
  const manual = await f.vault.backup()
  const { fingerprint } = await inspectBackup(join(f.options.backupDir, manual.id), manual.id)
  const manualReceipt = join(f.options.workDir, 'scheduled-' + manual.id + '.json')
  await fs.writeFile(manualReceipt, JSON.stringify({ fingerprint }))
  assert.equal(await f.vault.matchesScheduled(manual.id, manual.createdAt!), false)
  await fs.writeFile(f.receipt, '{}')
  assert.equal(await f.matches(), false)
  await fs.unlink(f.receipt)
  assert.equal(await f.matches(), false)
  const missing = new Vault({ ...f.options, workDir: join(f.root, 'missing') })
  const before = await inventory(f.root)
  assert.equal(await missing.matchesScheduled(f.id, f.createdAt), false)
  assert.deepEqual(await inventory(f.root), before)
})

test('same-size changes to any live member are detected even after a confirmed match', async t => {
  const f = await fixture(t)
  for (const ext of suffixes) {
    assert.equal(await f.matches(), true)
    await fs.writeFile(f.live(ext), 'later' + ext)
    assert.equal(await f.matches(), false, ext)
    await fs.writeFile(f.live(ext), 'first' + ext)
  }
})

test('missing members, an added mod sidecar or a case-only rename cause a miss', async t => {
  const f = await fixture(t, false)
  await fs.writeFile(f.live('.moddsv'), 'new mod')
  assert.equal(await f.matches(), false)
  const withMod = await f.vault.backup('scheduled')
  await fs.unlink(f.live('.moddsv'))
  assert.equal(await f.vault.matchesScheduled(withMod.id, withMod.createdAt!), false)
  assert.equal(await f.matches(), true)
  const moved = join(f.root, 'moved')
  await fs.rename(f.live('.server'), moved)
  assert.equal(await f.matches(), false)
  await fs.rename(moved, f.live('.SERVER'))
  assert.equal(await f.matches(), false)
})

test('the backup itself must still match both the receipt and all original hashes', async t => {
  const f = await fixture(t)
  assert.equal(await f.matches(), true)
  const file = f.backup('.server')
  const moved = join(f.root, 'moved')
  await fs.rename(file, moved)
  assert.equal(await f.matches(), false)
  await fs.copyFile(moved, file)
  assert.equal(await f.matches(), false)
  // Simulate readable metadata and an intact receipt despite damaged bytes.
  await fs.writeFile(file, 'later.server')
  const { fingerprint } = await inspectBackup(f.source, f.id)
  await fs.writeFile(f.receipt, JSON.stringify({ fingerprint }))
  const before = await inventory(f.root)
  assert.equal(await f.matches(), false)
  assert.deepEqual(await inventory(f.root), before)
})

test('pending recovery and unexpected backup contents are left untouched', async t => {
  const f = await fixture(t)
  for (const file of [f.marker, join(f.source, 'unexpected')]) {
    await fs.writeFile(file, 'keep')
    const before = await inventory(f.root)
    assert.equal(await f.matches(), false)
    assert.deepEqual(await inventory(f.root), before)
    await fs.unlink(file)
  }
})

for (const member of ['live', 'backup', 'receipt', 'manifest'] as const) {
  test('a byte-identical ' + member + ' replacement during hashing prevents a stale match', async t => {
    const f = await fixture(t)
    const file = {
      live: f.live('.dsv'),
      backup: f.backup('.dsv'),
      receipt: f.receipt,
      manifest: join(f.source, 'manifest.json')
    }[member]
    const moved = join(f.root, 'moved')
    onOpen(t, f.backup('.server'), async () => {
      await fs.rename(file, moved)
      await fs.copyFile(moved, file)
    })
    assert.equal(await f.matches(), false)
    assert.deepEqual(await fs.readFile(file), await fs.readFile(moved))
  })
}

test('a restore starting during the comparison blocks a match', async t => {
  const f = await fixture(t)
  onOpen(t, f.backup('.server'), () => fs.writeFile(f.marker, 'pending'))
  assert.equal(await f.matches(), false)
  assert.equal(await fs.readFile(f.marker, 'utf8'), 'pending')
})

test('cancellation before or during the comparison throws a sanitized abort and changes nothing', async t => {
  const f = await fixture(t)
  const reason = new Error('private ' + f.root)
  const cancelled = (error: unknown) =>
    error instanceof VaultError &&
    error.name === 'AbortError' &&
    error.code === 'ABORT_ERR' &&
    !error.message.includes('private')
  const before = await inventory(f.root)
  await assert.rejects(f.matches(AbortSignal.abort(reason)), cancelled)
  const controller = new AbortController()
  onOpen(t, f.live('.server'), async () => controller.abort(reason))
  await assert.rejects(f.matches(controller.signal), cancelled)
  assert.deepEqual(await inventory(f.root), before)
})

test('a new world write while confirming the second empty frame defeats the match', async t => {
  const f = await fixture(t)
  let verified = false
  const ok = await f.vault.matchesScheduled(f.id, f.createdAt, undefined, async () => {
    verified = true
    await fs.writeFile(f.live('.moddsv'), 'later.moddsv')
    return true
  })
  assert.equal(verified, true)
  assert.equal(ok, false)
  assert.equal(await fs.readFile(f.live('.moddsv'), 'utf8'), 'later.moddsv')
  assert.equal(await fs.readFile(f.backup('.moddsv'), 'utf8'), 'first.moddsv')
})
