import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { setImmediate as turn } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { ZipFile } from 'yazl'
import { chunks, stat } from './files.js'
import { Vault, VaultError, type VaultOptions } from './index.js'

const suffixes = ['.dsv', '.server', '.moddsv']
const stopped = async () => true
const cancelled = (error: unknown) =>
  error instanceof VaultError &&
  error.code === 'ABORT_ERR' &&
  error.name === 'AbortError' &&
  !error.message.includes('private-error')

async function fixture(t: TestContext) {
  const base = await realpath(tmpdir())
  const root = await mkdtemp(join(base, 'dyson-vault-abort-'))
  t.after(async () => {
    const path = await realpath(root)
    assert.equal(dirname(path), base)
    assert.match(basename(path), /^dyson-vault-abort-[a-z0-9]{6}$/i)
    await rm(path, { recursive: true, force: true, maxRetries: 4 })
  })
  const options: VaultOptions = {
    saveDir: join(root, 'saves'),
    backupDir: join(root, 'backups'),
    workDir: join(root, 'journal'),
    activeSave: 'demo'
  }
  for (const dir of [options.saveDir, options.backupDir, options.workDir]) await mkdir(dir)
  const file = (ext: string) => join(options.saveDir, 'demo' + ext)
  async function save(generation: string) {
    for (const ext of suffixes) await writeFile(file(ext), generation + ext)
  }
  async function assertLive(generation: string) {
    for (const ext of suffixes) assert.equal(await readFile(file(ext), 'utf8'), generation + ext)
    assert.equal(await stat(join(options.workDir, 'vault-restore.json')), null)
  }
  await save('original')
  return { root, ...options, options, vault: new Vault(options), save, assertLive, file }
}

test('all six entry points honor an already-cancelled signal before work or callbacks', async t => {
  const { vault, backupDir, workDir, assertLive } = await fixture(t)
  const backup = await vault.backup()
  const signal = AbortSignal.abort(new Error('private-error'))
  let probes = 0
  await assert.rejects(vault.verify(backup.id, signal), cancelled)
  await assert.rejects(vault.backup('scheduled', undefined, undefined, signal), cancelled)
  await assert.rejects(vault.preflightRestore(backup.id, signal), cancelled)
  await assert.rejects(
    vault.restore(
      backup.id,
      async () => {
        probes++
        return true
      },
      signal
    ),
    cancelled
  )
  await assert.rejects(vault.importZip(Readable.from(['not a zip']), signal), cancelled)
  await assert.rejects(vault.prune(1, signal), cancelled)
  assert.equal(probes, 0)
  assert.deepEqual(await readdir(backupDir), [backup.id])
  assert.deepEqual(await readdir(workDir), [])
  await assertLive('original')
})

test('chunk cancellation closes the reader and an interrupted verification never marks a valid set corrupt', async t => {
  const { vault, options, file } = await fixture(t)
  const data = Buffer.alloc(1024 * 1024, 7)
  await writeFile(file('.dsv'), data)
  const reader = new AbortController()
  const blocks = chunks(file('.dsv'), data.length, undefined, reader.signal)
  assert.equal((await blocks.next()).value?.length, 256 * 1024)
  reader.abort()
  await assert.rejects(blocks.next(), cancelled)
  assert.equal((await blocks.next()).done, true)
  const backup = await vault.backup()
  const restarted = new Vault(options)
  for (const [instance, before] of [
    [vault, 'verified'],
    [restarted, 'unchecked']
  ] as const) {
    const check = new AbortController()
    const operation = instance.verify(backup.id, check.signal)
    check.abort()
    await assert.rejects(operation, cancelled)
    assert.equal((await instance.listBackups())[0]!.status, before)
  }
})

test(
  'a stalled incoming stream is interrupted and its private upload is removed',
  { timeout: 10_000 },
  async t => {
    const { vault, workDir, backupDir } = await fixture(t)
    const cancel = new AbortController()
    let started = false
    const source = new Readable({
      read() {
        if (started) return
        started = true
        this.push(Buffer.from('partial input'))
        setImmediate(() => cancel.abort())
      }
    })
    await assert.rejects(vault.importZip(source, cancel.signal), cancelled)
    assert.equal(started, true)
    assert.equal(source.destroyed, true)
    assert.deepEqual(await readdir(workDir), [])
    assert.deepEqual(await readdir(backupDir), [])
  }
)

for (const operation of ['backup', 'import'] as const) {
  test(
    'cancelling an active ' + operation + ' copy removes the partial set without publishing',
    { timeout: 30_000 },
    async t => {
      const f = await fixture(t)
      const cancel = new AbortController()
      const large = Buffer.alloc(8 * 1024 * 1024, 9)
      const input = join(f.root, 'source.zip')
      if (operation === 'backup') {
        await writeFile(f.file('.dsv'), large)
      } else {
        const zip = new ZipFile()
        const bytes = buffer(zip.outputStream as Readable)
        zip.addBuffer(large, 'demo.dsv')
        zip.addBuffer(Buffer.from('server'), 'demo.server')
        zip.end()
        await writeFile(input, await bytes)
      }
      let settled = false
      const work =
        operation === 'backup'
          ? f.vault.backup('scheduled', 'demo', undefined, cancel.signal)
          : f.vault.importZip(input, cancel.signal)
      const result = assert.rejects(work, cancelled).finally(() => {
        settled = true
      })
      // Wait for bytes on disk instead of guessing the elapsed time of a copy.
      while (!settled) {
        const stage = (await readdir(f.backupDir)).find(name => name.startsWith('.pending-'))
        if (stage && (await stat(join(f.backupDir, stage, 'demo.dsv')))?.size) {
          cancel.abort()
          break
        }
      }
      await result
      assert.equal(cancel.signal.aborted, true)
      assert.deepEqual(await readdir(f.backupDir), [])
      assert.deepEqual(await readdir(f.workDir), [])
      if (operation === 'import') {
        assert.ok(await stat(input))
        await f.assertLive('original')
      } else assert.deepEqual(await readFile(f.file('.dsv')), large)
    }
  )
}

test('cancelled preflight and restore validation do not swap live data or delete a substituted staged file', async t => {
  const f = await fixture(t)
  const backup = await f.vault.backup()
  await f.save('current')
  const preflight = new AbortController()
  const first = new Vault({
    ...f.options,
    validateRestore: async (_files, signal) => {
      assert.equal(signal, preflight.signal)
      preflight.abort()
    }
  })
  await assert.rejects(first.preflightRestore(backup.id, preflight.signal), cancelled)
  assert.equal((await first.listBackups()).length, 1)
  const restore = new AbortController()
  let foreign = ''
  const second = new Vault({
    ...f.options,
    validateRestore: async (files, signal) => {
      assert.equal(signal, restore.signal)
      foreign = files[0]!
      await rename(foreign, join(f.root, 'moved'))
      await writeFile(foreign, 'do not remove', { flag: 'wx' })
      restore.abort()
    }
  })
  await assert.rejects(second.restore(backup.id, stopped, restore.signal), cancelled)
  await f.assertLive('current')
  assert.equal(await readFile(foreign, 'utf8'), 'do not remove')
  assert.deepEqual(await readdir(dirname(foreign)), [basename(foreign)])
  const protection = (await second.listBackups()).find(row => row.reason === 'protection')
  assert.ok(protection)
  assert.equal((await second.verify(protection.id)).status, 'verified')
})

test('cancellation on the last pre-commit stop probe abandons only staging', async t => {
  const f = await fixture(t)
  const source = await f.vault.backup()
  await f.save('current')
  const cancel = new AbortController()
  let calls = 0
  await assert.rejects(
    f.vault.restore(
      source.id,
      async signal => {
        assert.equal(signal, cancel.signal)
        if (++calls === 2) cancel.abort()
        return true
      },
      cancel.signal
    ),
    cancelled
  )
  await f.assertLive('current')
  assert.equal(calls, 2)
  assert.equal((await readdir(f.saveDir)).length, 3)
})

test('closing a download leaves a replacement at the original temporary path alone', async t => {
  const f = await fixture(t)
  const source = await f.vault.backup()
  const { stream } = await f.vault.download(source.id)
  const closed = once(stream, 'close')
  try {
    await once(stream, 'open')
    const name = (await readdir(f.workDir)).find(file => file.startsWith('download-'))
    assert.ok(name)
    const path = join(f.workDir, name)
    await rename(path, join(f.root, 'original.zip'))
    await writeFile(path, 'keep this', { flag: 'wx' })
    stream.destroy()
    await closed
    await f.vault.verify(source.id)
    assert.equal(await readFile(path, 'utf8'), 'keep this')
  } finally {
    stream.destroy()
  }
})

test('late timeout cannot remove a substituted recovery journal', async t => {
  const f = await fixture(t)
  const source = await f.vault.backup()
  await f.save('current')
  const marker = join(f.workDir, 'vault-restore.json')
  const original = join(f.root, 'original-journal')
  const cancel = new AbortController()
  let probes = 0
  await assert.rejects(
    f.vault.restore(
      source.id,
      async () => {
        if (++probes === 3) {
          await rename(marker, original)
          await writeFile(marker, 'keep this', { flag: 'wx' })
          cancel.abort()
        }
        return true
      },
      cancel.signal
    ),
    (error: unknown) => error instanceof VaultError && error.code === 'RECOVERY_REQUIRED'
  )
  assert.equal(cancel.signal.aborted, true)
  assert.equal(await readFile(marker, 'utf8'), 'keep this')
  assert.equal((await f.vault.listSaves())[0]?.status, 'invalid')
  // Simulate an operator restoring the authentic record after investigating.
  await rename(marker, join(f.root, 'unrelated'))
  await rename(original, marker)
  assert.equal(await new Vault(f.options).recover(stopped), true)
  await f.assertLive('current')
})

test('rollback leaves progress written during its last stop probe in place', async t => {
  const f = await fixture(t)
  const source = await f.vault.backup()
  await f.save('current')
  const cancel = new AbortController()
  let probes = 0
  await assert.rejects(
    f.vault.restore(
      source.id,
      async () => {
        if (++probes === 3) {
          cancel.abort()
          return false
        }
        if (probes === 5) await writeFile(f.file('.moddsv'), 'outside progress')
        return true
      },
      cancel.signal
    ),
    (error: unknown) => error instanceof VaultError && error.code === 'RECOVERY_REQUIRED'
  )
  assert.equal(probes, 5)
  assert.equal(await readFile(f.file('.moddsv'), 'utf8'), 'outside progress')
  assert.equal(await readFile(f.file('.dsv'), 'utf8'), 'original.dsv')
  assert.ok(await stat(join(f.workDir, 'vault-restore.json')))
})

for (const outcome of ['commit', 'rollback'] as const) {
  test('late timeout holds the restore open through ' + outcome, { timeout: 10_000 }, async t => {
    const f = await fixture(t)
    const source = await f.vault.backup()
    await f.save('current')
    const cancel = new AbortController()
    let probes = 0
    let settled = false
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const finalCheck = new Promise<void>(resolve => {
      entered = resolve
    })
    const operation = f.vault
      .restore(
        source.id,
        async signal => {
          if (++probes <= 2) return true
          assert.equal(signal, undefined)
          if (probes === 3) {
            cancel.abort()
            entered()
            await gate
            return outcome === 'commit'
          }
          return true
        },
        cancel.signal
      )
      .finally(() => {
        settled = true
      })
    try {
      await Promise.race([finalCheck, operation])
      await turn()
      assert.equal(cancel.signal.aborted, true)
      assert.equal(settled, false)
      assert.ok(await stat(join(f.workDir, 'vault-restore.json')))
    } finally {
      release()
    }
    if (outcome === 'commit') {
      assert.equal((await operation).backup.id, source.id)
      await f.assertLive('original')
    } else {
      await assert.rejects(
        operation,
        (error: unknown) => error instanceof VaultError && error.code === 'STOP_REQUIRED'
      )
      await f.assertLive('current')
    }
    assert.equal((await readdir(f.saveDir)).length, 3)
    assert.equal(await f.vault.recover(stopped), false)
  })
}
