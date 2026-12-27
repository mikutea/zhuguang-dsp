import { strict as assert } from 'node:assert'
import { createHash, randomBytes } from 'node:crypto'
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import * as yazl from 'yazl'
import { Vault, VaultError } from './index.js'

const stopped = async () => true
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const fail = (code: string) => (error: unknown) => error instanceof VaultError && error.code === code

async function fixture(t: TestContext) {
  const base = await realpath(tmpdir())
  const root = await mkdtemp(join(base, 'dyson-vault-test-'))
  t.after(async () => {
    const path = await realpath(root)
    assert.equal(dirname(path), base)
    assert.match(basename(path), /^dyson-vault-test-[a-z0-9]{6}$/i)
    await rm(path, { recursive: true, force: true, maxRetries: 3 })
  })
  const saveDir = join(root, 'saves')
  const backupDir = join(root, 'backups')
  const workDir = join(root, 'state')
  const activeSave = '星海'
  const options = { saveDir, backupDir, workDir, activeSave }
  for (const path of [saveDir, backupDir, workDir]) await mkdir(path)
  const save = async (data: string, mod = true, name = activeSave) => {
    for (const ext of mod ? ['dsv', 'server', 'moddsv'] : ['dsv', 'server']) {
      await writeFile(join(saveDir, name + '.' + ext), data + '-' + ext)
    }
  }
  const read = (ext: string, name = activeSave) => readFile(join(saveDir, name + '.' + ext), 'utf8')
  return { ...options, root, options, vault: new Vault(options), save, read }
}

interface Entry {
  name: string
  value: string | Buffer
  mode?: number
}

async function zip(entries: Entry[], zip64 = false) {
  const writer = new yazl.ZipFile()
  const result = buffer(writer.outputStream as Readable)
  for (const { name, value, mode } of entries) {
    writer.addBuffer(Buffer.from(value), name, { compress: false, ...(mode ? { mode } : {}) })
  }
  writer.end({ forceZip64Format: zip64, comment: '' })
  return result
}

test('save inventory includes companion-only, empty and non-file groups, with no unrelated files', async t => {
  const { save, saveDir, vault } = await fixture(t)
  await save('v1')
  await save('v2', false, 'older')
  await writeFile(join(saveDir, 'orphan.server'), 'player')
  await writeFile(join(saveDir, 'empty.dsv'), '')
  await writeFile(join(saveDir, 'player.key'), 'private')
  await mkdir(join(saveDir, 'folder.dsv'))
  const rows = await vault.listSaves()
  assert.equal(rows.length, 5)
  assert.equal(rows[0]!.current, true)
  assert.deepEqual(rows[0]!.members, ['星海.dsv', '星海.server', '星海.moddsv'])
  assert.equal(rows[0]!.status, 'complete')
  assert.equal(rows.find(item => item.name === 'older')?.status, 'complete')
  assert.equal(rows.find(item => item.name === 'orphan')?.status, 'incomplete')
  assert.equal(rows.find(item => item.name === 'empty')?.status, 'invalid')
  assert.equal(rows.find(item => item.name === 'folder')?.status, 'invalid')
  await assert.rejects(vault.backup('manual', 'orphan'), fail('SAVE_INVALID'))
  await assert.rejects(vault.backup('manual', 'empty'), fail('SAVE_INVALID'))
  assert.deepEqual(await vault.listBackups(), [])
})

test('backup checks each member and catches a same-size change at verify, export and restore', async t => {
  const { options, save, vault, backupDir, read } = await fixture(t)
  await save('alpha')
  const backup = await vault.backup()
  assert.equal(backup.status, 'verified')
  assert.equal(backup.reason, 'manual')
  assert.deepEqual(
    backup.members.map(item => item.sha256),
    ['dsv', 'server', 'moddsv'].map(ext => sha('alpha-' + ext))
  )
  const restarted = new Vault(options)
  assert.equal((await restarted.listBackups())[0]!.status, 'unchecked')
  assert.equal((await restarted.verify(backup.id)).status, 'verified')
  assert.equal((await restarted.listBackups())[0]!.status, 'verified')
  const file = join(backupDir, backup.id, '星海.server')
  await writeFile(file, 'bravo-server')
  await assert.rejects(restarted.verify(backup.id), fail('INTEGRITY_FAILED'))
  assert.equal((await restarted.listBackups())[0]!.status, 'invalid')
  await assert.rejects(restarted.download(backup.id), fail('INTEGRITY_FAILED'))
  await assert.rejects(restarted.restore(backup.id, stopped), fail('INTEGRITY_FAILED'))
  assert.equal(await read('server'), 'alpha-server')
  await unlink(file)
  assert.equal((await vault.listBackups())[0]!.status, 'invalid')
})

test('ZIP download, streaming re-import and restore preserve large binary data and Unicode names', async t => {
  const { vault, save, saveDir, backupDir, read, workDir } = await fixture(t)
  await save('alpha')
  const world = randomBytes(2 * 1024 * 1024 + 17)
  await writeFile(join(saveDir, '星海.dsv'), world)
  const backup = await vault.backup()
  const output = await vault.download(backup.id)
  const bytes = await buffer(output.stream)
  assert.equal(bytes.length, output.bytes)
  await save('beta')
  const imported = await vault.importZip(Readable.from([bytes]))
  assert.notEqual(imported.id, backup.id)
  assert.deepEqual(imported.members, backup.members)
  assert.equal(imported.reason, 'imported')
  assert.equal(await read('dsv'), 'beta-dsv')
  assert.deepEqual(await readFile(join(backupDir, imported.id, '星海.dsv')), world)
  const result = await vault.restore(imported.id, stopped)
  assert.equal(result.protection?.reason, 'protection')
  assert.equal((await vault.verify(result.protection!.id)).members.length, 3)
  assert.deepEqual(await readFile(join(saveDir, '星海.dsv')), world)
  assert.equal(await read('server'), 'alpha-server')
  assert.equal(await read('moddsv'), 'alpha-moddsv')
  assert.deepEqual(await readdir(workDir), [])
})

test('two-file restore handles a matching pair, protects it and preserves unrelated slots', async t => {
  const { vault, save, saveDir, read, root } = await fixture(t)
  await save('playing', false)
  await save('spare', false, 'other')
  const path = join(root, 'input.zip')
  await writeFile(
    path,
    await zip(
      [
        { name: 'foreign.dsv', value: 'foreign-dsv' },
        { name: 'foreign.server', value: 'foreign-server' }
      ],
      true
    )
  )
  const uploaded = await vault.importZip(path)
  await assert.rejects(
    vault.restore(uploaded.id, async () => false),
    fail('STOP_REQUIRED')
  )
  await assert.rejects(
    vault.restore(uploaded.id, async () => {
      throw new Error('probe')
    }),
    fail('STOP_REQUIRED')
  )
  assert.equal((await vault.listBackups()).length, 1)
  const { protection } = await vault.restore(uploaded.id, stopped)
  assert.equal(await read('dsv'), 'foreign-dsv')
  assert.equal(await read('server'), 'foreign-server')
  await assert.rejects(read('moddsv'), { code: 'ENOENT' })
  assert.equal(await read('server', 'other'), 'spare-server')
  assert.ok(protection)
  await vault.restore(protection.id, stopped)
  await assert.rejects(read('moddsv'), { code: 'ENOENT' })
  assert.equal(await read('dsv'), 'playing-dsv')
  await unlink(join(saveDir, '星海.server'))
  await assert.rejects(vault.restore(uploaded.id, stopped), fail('SAVE_INVALID'))
  assert.equal(await read('dsv'), 'playing-dsv')
})

test('preflight and restore reject losing the current mod companion even after a valid earlier preflight', async t => {
  const { vault, save, read } = await fixture(t)
  await save('before-mod', false)
  const backup = await vault.backup()
  assert.equal((await vault.preflightRestore(backup.id)).status, 'verified')
  await save('with-mod')
  await assert.rejects(vault.preflightRestore(backup.id), fail('MOD_SAVE_REQUIRED'))
  await assert.rejects(vault.restore(backup.id, stopped), fail('MOD_SAVE_REQUIRED'))
  assert.equal((await vault.verify(backup.id)).status, 'verified')
  assert.equal((await vault.listBackups()).length, 1)
  assert.equal(await read('dsv'), 'with-mod-dsv')
  assert.equal(await read('moddsv'), 'with-mod-moddsv')
})

test('restore validator receives only verified backup and staging files and can veto without swapping', async t => {
  const { vault, save, read, options, backupDir, saveDir } = await fixture(t)
  await save('first')
  const backup = await vault.backup()
  await save('current')
  let checks = 0
  const guarded = new Vault({
    ...options,
    validateRestore: async files => {
      checks++
      assert.equal(files.length, 3)
      for (const file of files) {
        if (checks === 1) assert.equal(dirname(file), join(backupDir, backup.id))
        else {
          assert.equal(dirname(dirname(file)), saveDir)
          assert.match(basename(file), /^new\.(dsv|server|moddsv)$/)
        }
        assert.match(await readFile(file, 'utf8'), /^first-/)
      }
      if (checks > 1) throw new VaultError('DEMO_SAVE_INVALID', '演示存档不匹配。')
    }
  })
  await guarded.verify(backup.id)
  assert.equal(checks, 0)
  await guarded.preflightRestore(backup.id)
  await assert.rejects(guarded.restore(backup.id, stopped), fail('DEMO_SAVE_INVALID'))
  assert.equal(checks, 2)
  assert.equal(await read('dsv'), 'current-dsv')
  assert.equal(await read('moddsv'), 'current-moddsv')
  const untrusted = new Vault({
    ...options,
    validateRestore: async () => {
      throw new Error(backupDir)
    }
  })
  await assert.rejects(
    untrusted.preflightRestore(backup.id),
    (error: unknown) => fail('RESTORE_REJECTED')(error) && !(error as Error).message.includes(backupDir)
  )
})

test('first installation permits a genuinely empty slot and preserves unrelated saves', async t => {
  const { vault, save, read } = await fixture(t)
  await save('spare', true, 'other')
  const selected = await vault.backup('manual', 'other')
  const result = await vault.restore(selected.id, stopped)
  assert.equal(result.protection, null)
  assert.equal(await read('dsv'), 'spare-dsv')
  assert.equal(await read('dsv', 'other'), 'spare-dsv')
})

test('recover rolls back an interrupted installation only while stopped, including an added mod sidecar', async t => {
  const { options, vault, save, read, workDir, saveDir } = await fixture(t)
  await save('prior', false)
  await save('replacement', true, 'other')
  const target = await vault.backup('manual', 'other')
  let probes = 0
  await assert.rejects(
    vault.restore(target.id, async () => ++probes <= 2),
    fail('RECOVERY_REQUIRED')
  )
  assert.ok((await readdir(workDir)).includes('vault-restore.json'))
  assert.equal(await read('dsv'), 'replacement-dsv')
  const restarted = new Vault(options)
  assert.equal((await restarted.listSaves())[0]!.status, 'invalid')
  await assert.rejects(restarted.backup(), fail('RECOVERY_REQUIRED'))
  await assert.rejects(
    restarted.recover(async () => false),
    fail('STOP_REQUIRED')
  )
  assert.equal(await restarted.recover(stopped), true)
  assert.equal(await restarted.recover(stopped), false)
  assert.equal(await read('dsv'), 'prior-dsv')
  assert.equal(await read('server'), 'prior-server')
  await assert.rejects(read('moddsv'), { code: 'ENOENT' })
  assert.deepEqual(await readdir(workDir), [])
  assert.ok((await readdir(saveDir)).every(name => !name.startsWith('.vault-')))
})

test('a restart between individual file renames restores exactly the previous set without clobbering outside changes', async t => {
  const { options, vault, save, read, saveDir } = await fixture(t)
  await save('new-world')
  const source = await vault.backup()
  await save('original')
  let calls = 0
  await assert.rejects(
    vault.restore(source.id, async () => ++calls <= 2),
    fail('RECOVERY_REQUIRED')
  )
  const staging = join(saveDir, (await readdir(saveDir)).find(file => file.startsWith('.vault-restore-'))!)
  const restarted = new Vault(options)
  // World swapped, players retired but not installed, mod files still untouched.
  await rename(join(saveDir, '星海.server'), join(staging, 'new.server'))
  await rename(join(saveDir, '星海.moddsv'), join(staging, 'new.moddsv'))
  await rename(join(staging, 'old.moddsv'), join(saveDir, '星海.moddsv'))
  await writeFile(join(saveDir, '星海.moddsv'), 'outside-write')
  await assert.rejects(restarted.recover(stopped), fail('INTEGRITY_FAILED'))
  assert.equal(await read('dsv'), 'new-world-dsv')
  assert.equal(await read('moddsv'), 'outside-write')
  await writeFile(join(saveDir, '星海.moddsv'), 'original-moddsv')
  assert.equal(await restarted.recover(stopped), true)
  for (const ext of ['dsv', 'server', 'moddsv']) assert.equal(await read(ext), 'original-' + ext)
})

test('a concurrent game write before the final swap leaves the new progress intact', async t => {
  const { vault, save, read, workDir } = await fixture(t)
  await save('old')
  const source = await vault.backup()
  await save('current')
  let checks = 0
  await assert.rejects(
    vault.restore(source.id, async () => {
      if (++checks === 2) await save('newer-progress')
      return true
    }),
    fail('SAVE_CHANGED')
  )
  assert.equal(await read('dsv'), 'newer-progress-dsv')
  assert.equal(await read('moddsv'), 'newer-progress-moddsv')
  assert.deepEqual(await readdir(workDir), [])
})

test('failed final process probe rolls back immediately when the next probe confirms shutdown', async t => {
  const { vault, save, read, workDir } = await fixture(t)
  await save('old')
  const target = await vault.backup()
  await save('current')
  let probes = 0
  await assert.rejects(
    vault.restore(target.id, async () => ++probes !== 3),
    fail('STOP_REQUIRED')
  )
  assert.equal(await read('dsv'), 'current-dsv')
  assert.equal(await read('moddsv'), 'current-moddsv')
  assert.deepEqual(await readdir(workDir), [])
})

test('legacy backups remain read-only and retention only removes locally receipted scheduled sets', async t => {
  const { options, vault, save, backupDir, workDir } = await fixture(t)
  await save('first')
  const scheduled = await vault.backup('scheduled')
  const ignored = await vault.backup('scheduled')
  await unlink(join(workDir, 'scheduled-' + ignored.id + '.json'))
  const manual = await vault.backup()
  const protectedCopy = await vault.backup('protection')
  const exported = await vault.download(scheduled.id)
  const imported = await vault.importZip(exported.stream)
  const legacy = {
    schema: 1,
    id: '2025-legacy',
    saveName: 'world',
    reason: 'scheduled',
    createdAt: '2025-05-21T00:00:00Z',
    members: ['world.dsv', 'world.server'].map(fileName => ({ fileName, bytes: 3, sha256: sha('old') }))
  }
  const oldRoot = join(backupDir, legacy.id)
  await mkdir(oldRoot)
  const original = '\uFEFF' + JSON.stringify(legacy)
  await writeFile(join(oldRoot, 'manifest.json'), original)
  for (const member of legacy.members) await writeFile(join(oldRoot, member.fileName), 'old')
  assert.equal((await vault.verify(legacy.id)).reason, 'legacy')
  await save('second')
  const latest = await vault.backup('scheduled')
  const restarted = new Vault(options)
  const before = await restarted.listBackups()
  const preview = await restarted.retention(before, 2)
  assert.equal(preview?.managed, 2)
  assert.equal(preview?.groups.find(g => g.reason === 'scheduled')?.count, 3)
  assert.equal(preview?.groups.find(g => g.reason === 'legacy')?.count, 1)
  assert.equal(
    preview?.bytes,
    before.reduce((sum, b) => sum + b.bytes, 0)
  )
  assert.deepEqual(preview?.candidates, [scheduled.id])
  assert.deepEqual((await restarted.retention(before, 3))?.candidates, [])
  assert.deepEqual(
    (await restarted.listBackups()).map(b => b.id),
    before.map(b => b.id)
  )
  assert.equal(JSON.stringify(preview).includes('fingerprint'), false)
  await assert.rejects(restarted.prune(0), fail('INVALID_RETENTION'))
  assert.deepEqual(await restarted.prune(1), [scheduled.id])
  const ids = (await restarted.listBackups()).map(item => item.id).sort()
  assert.deepEqual(ids, [ignored.id, latest.id, manual.id, protectedCopy.id, imported.id, legacy.id].sort())
  assert.deepEqual(await restarted.prune(1), [])
  assert.equal(await readFile(join(oldRoot, 'manifest.json'), 'utf8'), original)
})

test('retention never erases extra files or treats an altered receipt as proof of ownership', async t => {
  const { vault, save, backupDir, workDir } = await fixture(t)
  await save('first')
  const withExtra = await vault.backup('scheduled')
  const other = await vault.backup('scheduled')
  await writeFile(join(backupDir, withExtra.id, 'unrelated.txt'), 'keep')
  await writeFile(join(workDir, 'scheduled-' + other.id + '.json'), '{}')
  const valid = await vault.backup('scheduled')
  const preview = await vault.retention(await vault.listBackups(), 1)
  assert.equal(preview?.unreadable, 1)
  assert.equal(preview?.managed, 1)
  assert.deepEqual(preview?.candidates, [valid.id])
  assert.deepEqual(await vault.prune(1), [])
  assert.equal(await readFile(join(backupDir, withExtra.id, 'unrelated.txt'), 'utf8'), 'keep')
  assert.equal((await vault.verify(other.id)).status, 'verified')
  assert.equal((await vault.listBackups()).find(item => item.id === withExtra.id)?.status, 'invalid')
})

test('live hard links are rejected', async t => {
  const { vault, root, saveDir, save } = await fixture(t)
  await save('v1')
  try {
    await link(join(saveDir, '星海.server'), join(root, 'outside'))
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      return t.skip('Windows sandbox cannot create hard links')
    }
    throw error
  }
  assert.equal((await vault.listSaves())[0]!.status, 'invalid')
  await assert.rejects(vault.backup(), fail('SAVE_INVALID'))
})

test('backup roots reached through a directory junction are rejected', async t => {
  const { vault, options, root, save, backupDir } = await fixture(t)
  await save('v1')
  const backup = await vault.backup()
  const alias = join(root, 'linked')
  try {
    await symlink(backupDir, alias, 'junction')
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      return t.skip('Windows sandbox cannot create junctions')
    }
    throw error
  }
  await assert.rejects(
    new Vault({ ...options, backupDir: alias }).verify(backup.id),
    fail('UNSAFE_DIRECTORY')
  )
})

test('invalid names and escaped IDs are refused without paths in responses', async t => {
  const { vault, root } = await fixture(t)
  for (const id of ['..', '../escape', '..\\file', 'CON', 'bad:stream', 'COM1.txt', 'NUL.']) {
    await assert.rejects(vault.verify(id), fail('INVALID_ID'))
    await assert.rejects(vault.backup('manual', id), fail('INVALID_NAME'))
  }
  await assert.rejects(
    vault.verify('missing'),
    (error: unknown) => error instanceof VaultError && !error.message.includes(root)
  )
})

test('invalid ZIPs never publish or replace a save, even if metadata claims trusted ownership', async t => {
  const { vault, save, read, workDir, backupDir } = await fixture(t)
  await save('do-not-touch')
  const main = { name: 'x.dsv', value: 'world' }
  const player = { name: 'x.server', value: 'players' }
  const invalidManifest = {
    schema: 1,
    id: 'legacy',
    reason: 'scheduled',
    saveName: 'x',
    createdAt: new Date().toISOString(),
    members: [main, player].map(({ name, value }) => ({
      fileName: name,
      bytes: value.length,
      sha256: sha('wrong')
    }))
  }
  for (const entries of [
    [main],
    [main, main],
    [main, player, player],
    [main, { ...player, name: 'y.server' }],
    [main, player, { ...main, name: 'player.key' }],
    [main, { ...player, mode: 0o120777 }],
    [main, { ...player, name: 'dir/x.server' }],
    [main, { ...player, value: '' }],
    [main, player, { name: 'manifest.json', value: JSON.stringify(invalidManifest) }],
    [main, player, { name: 'manifest.json', value: ' '.repeat(65537) }]
  ]) {
    await assert.rejects(vault.importZip(Readable.from([await zip(entries)])), VaultError)
  }
  const damaged = await zip([main, player])
  damaged[damaged.indexOf('world')] = 33
  await assert.rejects(vault.importZip(Readable.from([damaged])), fail('INVALID_ZIP'))
  const local = await zip([main, player])
  local.write('../xx', local.indexOf('x.dsv'))
  await assert.rejects(vault.importZip(Readable.from([local])), fail('INVALID_ZIP'))
  const oversized = await zip([main, player])
  const central = oversized.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  oversized.writeUInt32LE(0xffffffff, central + 24)
  await assert.rejects(vault.importZip(Readable.from([oversized])), fail('INVALID_ZIP'))
  await assert.rejects(vault.importZip(Readable.from(['bad-zip'])), fail('INVALID_ZIP'))
  assert.equal(await read('dsv'), 'do-not-touch-dsv')
  assert.deepEqual(await readdir(workDir), [])
  assert.deepEqual(await readdir(backupDir), [])
})
