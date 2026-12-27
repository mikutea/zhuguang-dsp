import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Vault } from './index.js'

const workerFlag = '--vault-restart-fixture'
const rootPattern = /^dyson-vault-restart-[a-z0-9]{6}$/i
const parts = ['.dsv', '.server', '.moddsv'] as const
const stopped = async () => true
type Stage = 'install' | 'rollback' | 'finish'
type Generation = 'incoming' | 'current'

function config(root: string) {
  return {
    activeSave: 'demo',
    saveDir: join(root, 'saves'),
    backupDir: join(root, 'backups'),
    workDir: join(root, 'work')
  }
}

function contents(generation: Generation, extension: (typeof parts)[number]) {
  const index = parts.indexOf(extension)
  const data = Buffer.alloc(512 * 1024 + 17 + index, (generation === 'incoming' ? 16 : 32) + index)
  data.write(generation + extension)
  return data
}

async function checkSet(dir: string, generation: Generation) {
  for (const ext of parts) {
    const bytes = await fs.readFile(join(dir, 'demo' + ext))
    assert.ok(bytes.equals(contents(generation, ext)), generation + ext + ' must match byte for byte')
  }
}

// Only the dedicated child intercepts rename. Perform the real operation, then
// wait for the parent to kill this process before the calling code can continue.
function pauseAfterRename(stage: 'install' | 'rollback', saveDir: string) {
  const rename = fs.rename
  fs.rename = async (from, to) => {
    await rename(from, to)
    const [live, staged] = stage === 'install' ? [to, from] : [from, to]
    if (live !== join(saveDir, 'demo.dsv') || typeof staged !== 'string' || basename(staged) !== 'new.dsv')
      return
    assert.equal(dirname(dirname(staged)), saveDir)
    assert.match(basename(dirname(staged)), /^\.vault-restore-/)
    process.once('disconnect', () => process.exit(2))
    process.send!({ stage, pid: process.pid })
    await new Promise<never>(() => {})
  }
  syncBuiltinESMExports()
}

async function worker() {
  const [name, token, stage, source] = process.argv.slice(3)
  assert.ok(process.send && name && token && source)
  assert.match(name, rootPattern)
  assert.ok(stage === 'install' || stage === 'rollback' || stage === 'finish')
  const root = join(await fs.realpath(tmpdir()), name)
  assert.equal(await fs.realpath(root), root)
  assert.equal(await fs.readFile(join(root, '.fixture'), 'utf8'), token)
  const options = config(root)
  process.send('ready')
  if (stage !== 'finish') pauseAfterRename(stage, options.saveDir)
  const vault = new Vault(options)
  if (stage === 'install') {
    await vault.restore(source, stopped)
    assert.fail('missed the first installed member')
  }
  assert.equal((await vault.listSaves()).find(save => save.current)?.status, 'invalid')
  await assert.rejects(vault.backup(), { code: 'RECOVERY_REQUIRED' })
  await assert.rejects(
    vault.recover(async () => false),
    { code: 'STOP_REQUIRED' }
  )
  assert.equal(await vault.recover(stopped), true)
  assert.equal(stage, 'finish', 'missed the rollback interruption')
  await checkSet(options.saveDir, 'current')
  assert.equal(await vault.recover(stopped), false)
  process.send({ stage, pid: process.pid })
}

async function runWorker(root: string, token: string, stage: Stage, source: string) {
  const child = fork(fileURLToPath(import.meta.url), [workerFlag, basename(root), token, stage, source], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { SystemRoot: process.env.SystemRoot, TMPDIR: tmpdir(), TEMP: tmpdir(), TMP: tmpdir() }
  })
  let reported: unknown
  let killed = false
  let timedOut = false
  let ready = false
  let stderr = ''
  child.stderr!.setEncoding('utf8').on('data', chunk => {
    stderr += chunk
  })
  const expire = () => {
    timedOut = true
    child.kill('SIGKILL')
  }
  // Loading Node and tsx from a network checkout can be much slower than
  // working with the actual fixture, which always lives in the temp directory.
  let timeout = setTimeout(expire, 180_000)
  child.on('message', message => {
    if (message === 'ready' && !ready) {
      ready = true
      clearTimeout(timeout)
      timeout = setTimeout(expire, 60_000)
      return
    }
    reported = message
    if (stage !== 'finish') killed = child.kill('SIGKILL')
  })
  try {
    const [code, signal] = await once(child, 'close')
    assert.ok(!timedOut, 'worker timed out during ' + (ready ? stage : 'startup') + '\n' + stderr)
    assert.ok(ready, stderr)
    assert.deepEqual(reported, { stage, pid: child.pid }, stage + '\n' + stderr)
    if (stage === 'finish') {
      assert.equal(code, 0, stderr)
      assert.equal(signal, null)
    } else {
      assert.ok(killed && (signal === 'SIGKILL' || (process.platform === 'win32' && code !== 0)), stderr)
    }
  } finally {
    clearTimeout(timeout)
  }
}

if (process.argv[2] === workerFlag) {
  await worker()
} else {
  test('fresh processes recover one complete three-file save after kills during installation and rollback', async t => {
    const base = await fs.realpath(tmpdir())
    const root = await fs.mkdtemp(join(base, 'dyson-vault-restart-'))
    const token = randomUUID()
    await fs.writeFile(join(root, '.fixture'), token, { flag: 'wx' })
    t.after(async () => {
      assert.equal(await fs.realpath(root), root)
      assert.equal(dirname(root), base)
      assert.match(basename(root), rootPattern)
      assert.equal(await fs.readFile(join(root, '.fixture'), 'utf8'), token)
      await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
    })
    const options = config(root)
    const { saveDir, backupDir, workDir } = options
    const seed = new Vault(options)
    const write = async (generation: Generation) => {
      for (const ext of parts) await fs.writeFile(join(saveDir, 'demo' + ext), contents(generation, ext))
    }
    await fs.mkdir(saveDir)
    await fs.writeFile(join(saveDir, 'unrelated.txt'), 'untouched')
    await write('incoming')
    const source = await seed.backup()
    await write('current')
    await runWorker(root, token, 'install', source.id)
    const stageName = (await fs.readdir(saveDir)).find(name => name.startsWith('.vault-restore-'))
    assert.ok(stageName)
    const staging = join(saveDir, stageName)
    assert.deepEqual(await fs.readdir(workDir), ['vault-restore.json'])
    assert.ok((await fs.readFile(join(saveDir, 'demo.dsv'))).equals(contents('incoming', '.dsv')))
    assert.ok((await fs.readFile(join(staging, 'old.dsv'))).equals(contents('current', '.dsv')))
    for (const ext of ['.server', '.moddsv'] as const) {
      assert.ok((await fs.readFile(join(saveDir, 'demo' + ext))).equals(contents('current', ext)))
      assert.ok((await fs.readFile(join(staging, 'new' + ext))).equals(contents('incoming', ext)))
    }
    await runWorker(root, token, 'rollback', source.id)
    await assert.rejects(fs.stat(join(saveDir, 'demo.dsv')), { code: 'ENOENT' })
    assert.ok((await fs.readFile(join(staging, 'new.dsv'))).equals(contents('incoming', '.dsv')))
    assert.ok((await fs.readFile(join(staging, 'old.dsv'))).equals(contents('current', '.dsv')))
    assert.deepEqual(await fs.readdir(workDir), ['vault-restore.json'])
    await runWorker(root, token, 'finish', source.id)
    await checkSet(saveDir, 'current')
    assert.deepEqual(await fs.readdir(workDir), [])
    assert.deepEqual((await fs.readdir(saveDir)).sort(), [
      'demo.dsv',
      'demo.moddsv',
      'demo.server',
      'unrelated.txt'
    ])
    const reopened = new Vault(options)
    const backups = await reopened.listBackups()
    assert.equal(backups.length, 2)
    const copy = backups.find(backup => backup.reason === 'protection')
    assert.ok(copy)
    for (const [id, generation] of [
      [source.id, 'incoming'],
      [copy.id, 'current']
    ] as const) {
      assert.equal((await reopened.verify(id)).members.length, 3)
      await checkSet(join(backupDir, id), generation)
    }
    await reopened.restore(source.id, stopped)
    await checkSet(saveDir, 'incoming')
    await reopened.restore(copy.id, stopped)
    await checkSet(saveDir, 'current')
    assert.equal(await fs.readFile(join(saveDir, 'unrelated.txt'), 'utf8'), 'untouched')
  })
}
