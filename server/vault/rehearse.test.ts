import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { validateDemoRestore } from '../host/demo.js'
import { stamp, stat } from './files.js'
import { Vault, VaultError } from './index.js'

const suffixes = ['.dsv', '.server', '.moddsv']
const reject = (code: string) => (error: unknown) =>
  error instanceof VaultError &&
  error.code === code &&
  !/private|dyson-rehearse-|[a-z]:[\\/]/iu.test(error.message)

async function fixture(t: TestContext, mode: 'full' | 'pair' | 'mixed' | 'large' = 'full') {
  const parent = await fs.realpath(tmpdir())
  const root = await fs.mkdtemp(join(parent, 'dyson-rehearse-'))
  t.after(async () => {
    const path = await fs.realpath(root)
    assert.equal(dirname(path), parent)
    assert.match(basename(path), /^dyson-rehearse-[a-z0-9]{6}$/i)
    await fs.rm(path, { recursive: true, force: true, maxRetries: 4 })
  })
  const backupDir = join(root, 'backups')
  const saveDir = join(root, 'live')
  const workDir = join(root, 'journal')
  const activeSave = '星海'
  const options = { backupDir, saveDir, workDir, activeSave }
  const id = mode === 'pair' ? 'old-pair' : 'dsv-' + randomUUID()
  const source = join(backupDir, id)
  await fs.mkdir(source, { recursive: true })
  const session = randomUUID()
  const members = []
  for (const ext of suffixes.slice(0, mode === 'pair' ? 2 : 3)) {
    const fileName = 'foreign' + ext.toUpperCase()
    const saved = mode === 'mixed' && ext === '.moddsv' ? '1723456000002' : '1723456000001'
    const data =
      mode === 'large' && ext === '.dsv'
        ? Buffer.alloc(8 * 1024 ** 2, 7)
        : Buffer.from(
            ['DYSON ISOLATED SIMULATION V1', '_lastexit_' + ext, saved, session, '0', ''].join('\n')
          )
    await fs.writeFile(join(source, fileName), data)
    members.push({ fileName, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })
  }
  const manifest = {
    schema: mode === 'pair' ? 1 : 2,
    id,
    saveName: 'foreign',
    createdAt: new Date().toISOString(),
    reason: 'scheduled',
    members
  }
  await fs.writeFile(join(source, 'manifest.json'), JSON.stringify(manifest))
  const status = async (vault: Vault) => (await vault.listBackups())[0]!.status
  const clean = async () => assert.deepEqual(await fs.readdir(backupDir), [id])
  return { ...options, options, root, id, source, members, status, clean }
}

test('rehearsal reads an entire set under the active name, preserving the source, live files and journal', async t => {
  const f = await fixture(t)
  await fs.mkdir(f.saveDir)
  await fs.mkdir(f.workDir)
  const live = join(f.saveDir, f.activeSave + '.dsv')
  const marker = join(f.workDir, 'vault-restore.json')
  const receipt = join(f.workDir, 'scheduled-' + f.id + '.json')
  for (const file of [live, marker, receipt]) await fs.writeFile(file, 'private existing data')
  const untouched = [live, marker, receipt, ...(await fs.readdir(f.source)).map(name => join(f.source, name))]
  const stamps = async () =>
    Promise.all(untouched.map(async file => stamp(await fs.lstat(file, { bigint: true }))))
  const before = await stamps()
  const stages = new Set<string>()
  const vault: Vault = new Vault({
    ...f.options,
    validateRestore: async files => {
      const stage = dirname(files[0]!)
      stages.add(stage)
      assert.equal(dirname(stage), f.backupDir)
      assert.match(basename(stage), /^\.rehearse-/)
      assert.deepEqual(
        files,
        suffixes.map(ext => join(stage, f.activeSave + ext))
      )
      assert.deepEqual(
        (await vault.listBackups()).map(row => row.id),
        [f.id]
      )
      for (const [i, file] of files.entries())
        assert.deepEqual(await fs.readFile(file), await fs.readFile(join(f.source, f.members[i]!.fileName)))
      await validateDemoRestore(files)
    }
  })
  assert.equal(await f.status(vault), 'unchecked')
  const result = await vault.rehearse(f.id)
  assert.equal(result.status, 'verified')
  assert.equal(result.saveName, 'foreign')
  assert.deepEqual(result.members, f.members)
  assert.equal(
    result.bytes,
    f.members.reduce((sum, member) => sum + member.bytes, 0)
  )
  assert.equal(await f.status(vault), 'verified')
  await vault.rehearse(f.id)
  assert.equal(stages.size, 2)
  await f.clean()
  assert.deepEqual(await stamps(), before)
  assert.deepEqual(await fs.readdir(f.saveDir), [basename(live)])
  assert.deepEqual((await fs.readdir(f.workDir)).sort(), [basename(marker), basename(receipt)].sort())
})

test('a legacy pair needs neither a live slot nor a work directory and creates neither', async t => {
  const f = await fixture(t, 'pair')
  const vault = new Vault({ ...f.options, validateRestore: validateDemoRestore })
  const result = await vault.rehearse(f.id)
  assert.equal(result.reason, 'legacy')
  assert.equal(result.members.length, 2)
  assert.deepEqual(await fs.readdir(f.root), ['backups'])
  await f.clean()
})

test('rehashing detects same-size corruption even after a pass, then rejects missing and extra members', async t => {
  const f = await fixture(t)
  const vault = new Vault(f.options)
  await vault.rehearse(f.id)
  const member = join(f.source, f.members[2]!.fileName)
  const original = await fs.readFile(member)
  await fs.writeFile(member, Buffer.alloc(original.length, 1))
  await assert.rejects(vault.rehearse(f.id), reject('INTEGRITY_FAILED'))
  assert.equal(await f.status(vault), 'invalid')
  await fs.unlink(member)
  await assert.rejects(vault.rehearse(f.id), reject('BACKUP_CONTENTS'))
  await fs.writeFile(member, original)
  await fs.writeFile(join(f.source, 'unexpected'), 'private')
  await assert.rejects(vault.rehearse(f.id), reject('BACKUP_CONTENTS'))
  await assert.rejects(vault.rehearse('../private'), reject('INVALID_ID'))
  await f.clean()
})

test('demo generation mismatch and private validator errors leave the original integrity status intact', async t => {
  const f = await fixture(t, 'mixed')
  for (const validateRestore of [
    validateDemoRestore,
    async () => {
      throw new Error(f.root + '/private')
    }
  ]) {
    const vault = new Vault({ ...f.options, validateRestore })
    await assert.rejects(vault.rehearse(f.id), reject('RESTORE_REJECTED'))
    assert.equal(await f.status(vault), 'unchecked')
    await f.clean()
  }
})

test('substituting a source member after copying prevents a stale success', async t => {
  const f = await fixture(t)
  const vault = new Vault({
    ...f.options,
    validateRestore: async () => {
      const file = join(f.source, f.members[0]!.fileName)
      const moved = join(f.root, 'moved')
      await fs.rename(file, moved)
      await fs.copyFile(moved, file)
    }
  })
  await assert.rejects(vault.rehearse(f.id), reject('SAVE_CHANGED'))
  assert.equal(await f.status(vault), 'unchecked')
  await f.clean()
})

test('the backup volume must accommodate the entire copy plus the reserve, including between writes', async t => {
  const f = await fixture(t)
  const vault = new Vault(f.options)
  const gib = 1024 ** 3
  const paths: string[] = []
  let available = gib
  const space = t.mock.method(fs, 'statfs', async (folder: string) => {
    paths.push(folder)
    if (folder !== f.backupDir && (await fs.readdir(folder)).length) available = gib - 1
    return { bavail: BigInt(available), bsize: 1n }
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(vault.rehearse(f.id, undefined, -1), reject('INVALID_RESERVE'))
    await assert.rejects(vault.rehearse(f.id), reject('NO_SPACE'))
    available = 5 * gib
    await assert.rejects(vault.rehearse(f.id, undefined, 5 * gib), reject('NO_SPACE'))
    assert.deepEqual(paths, [f.backupDir, f.backupDir])
    await assert.rejects(vault.rehearse(f.id, undefined, 0), reject('NO_SPACE'))
    assert.equal(available, gib - 1)
    assert.equal(dirname(paths.at(-1)!), f.backupDir)
  } finally {
    space.mock.restore()
    syncBuiltinESMExports()
  }
  await f.clean()
  assert.equal(await f.status(vault), 'unchecked')
})

test('one source pass and independent disk reads detect a bad readback without blaming the backup', async t => {
  const f = await fixture(t)
  const vault = new Vault(f.options)
  const reads: string[] = []
  const open = fs.open
  const injected = t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args)
    const [path, flags] = args
    if (typeof path === 'string' && flags !== 'wx' && /\.(dsv|server|moddsv)$/i.test(path)) {
      reads.push(basename(path))
      if (basename(path) === f.activeSave + '.moddsv') {
        const read = handle.read.bind(handle)
        t.mock.method(handle, 'read', async (block: Buffer) => {
          const result = await read(block)
          block[0] ^= 1
          return result
        })
      }
    }
    return handle
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(vault.rehearse(f.id), reject('INTEGRITY_FAILED'))
  } finally {
    injected.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(
    reads.sort(),
    [...f.members.map(file => file.fileName), ...suffixes.map(ext => f.activeSave + ext)].sort()
  )
  assert.equal(await f.status(vault), 'unchecked')
  await f.clean()
})

test(
  'cancelling before or during a large copy leaves no staging or error details',
  { timeout: 30_000 },
  async t => {
    const f = await fixture(t, 'large')
    const vault = new Vault(f.options)
    const reason = new Error(f.root + '/private')
    const cancelled = (error: unknown) => reject('ABORT_ERR')(error) && (error as Error).name === 'AbortError'
    await assert.rejects(vault.rehearse(f.id, AbortSignal.abort(reason)), cancelled)
    const controller = new AbortController()
    let settled = false
    const outcome = assert.rejects(vault.rehearse(f.id, controller.signal), cancelled).finally(() => {
      settled = true
    })
    while (!settled) {
      const dir = (await fs.readdir(f.backupDir)).find(name => name.startsWith('.rehearse-'))
      if (dir && (await stat(join(f.backupDir, dir, f.activeSave + '.dsv')))?.size) {
        controller.abort(reason)
        break
      }
    }
    await outcome
    assert.equal(controller.signal.aborted, true)
    assert.equal(await f.status(vault), 'unchecked')
    await f.clean()
  }
)

test('cancellation after validation preserves a replaced staged file and cleans the other members', async t => {
  const f = await fixture(t)
  const controller = new AbortController()
  let replacement = ''
  const vault = new Vault({
    ...f.options,
    validateRestore: async (files, signal) => {
      assert.equal(signal, controller.signal)
      replacement = files[0]!
      await fs.rename(replacement, join(f.root, 'moved'))
      await fs.writeFile(replacement, 'private replacement', { flag: 'wx' })
      controller.abort(new Error('private'))
    }
  })
  await assert.rejects(vault.rehearse(f.id, controller.signal), reject('ABORT_ERR'))
  assert.equal(await fs.readFile(replacement, 'utf8'), 'private replacement')
  assert.deepEqual(await fs.readdir(dirname(replacement)), [basename(replacement)])
  assert.equal(await f.status(vault), 'unchecked')
})

test('a replaced empty directory is never removed or reported as a successful rehearsal', async t => {
  const f = await fixture(t)
  let replacement = ''
  const vault = new Vault({
    ...f.options,
    validateRestore: async files => {
      replacement = dirname(files[0]!)
      await fs.rename(replacement, join(f.root, 'moved'))
      await fs.mkdir(replacement)
    }
  })
  await assert.rejects(vault.rehearse(f.id), reject('SAVE_CHANGED'))
  assert.deepEqual(await fs.readdir(replacement), [])
  assert.equal(await f.status(vault), 'unchecked')
})

test('an overlapping backup root cannot cause writes in the save directory', async t => {
  const f = await fixture(t)
  const vault = new Vault({ ...f.options, saveDir: f.root })
  await assert.rejects(vault.rehearse(f.id), reject('INVALID_DIRECTORY'))
  const missing = join(f.root, 'missing')
  await assert.rejects(
    new Vault({ ...f.options, backupDir: missing }).rehearse(f.id),
    reject('UNSAFE_DIRECTORY')
  )
  assert.equal(await stat(missing), null)
  await f.clean()
})

for (const kind of ['hard link', 'junction'] as const) {
  test('rehearsal rejects a backup reached through a ' + kind, async t => {
    const f = await fixture(t)
    const member = join(f.source, f.members[1]!.fileName)
    const alias = join(f.root, 'alias')
    let backupDir = f.backupDir
    try {
      if (kind === 'hard link') await fs.link(member, alias)
      else {
        await fs.symlink(backupDir, alias, 'junction')
        backupDir = alias
      }
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      t.diagnostic('Windows denied creation of the ' + kind + '. Simulating its lstat metadata only.')
      const lstat = fs.lstat
      const metadata = t.mock.method(fs, 'lstat', async (...args: Parameters<typeof lstat>) => {
        const info = await lstat(...args)
        if (kind === 'hard link' && args[0] === member) Object.assign(info, { nlink: 2n })
        if (kind === 'junction' && args[0] === f.backupDir) info.isSymbolicLink = () => true
        return info
      })
      syncBuiltinESMExports()
      t.after(() => {
        metadata.mock.restore()
        syncBuiltinESMExports()
      })
    }
    const vault = new Vault({ ...f.options, backupDir })
    await assert.rejects(
      vault.rehearse(f.id),
      reject(kind === 'hard link' ? 'UNSAFE_FILE' : 'UNSAFE_DIRECTORY')
    )
    await f.clean()
  })
}
