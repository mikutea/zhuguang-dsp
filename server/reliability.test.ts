import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import type { Action, Job } from '../shared/contracts.js'
import { demoConfig, Problem, safeMessage, type Config } from './config.js'
import { Control } from './control.js'

async function fixture(t: TestContext) {
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(join(parent, 'dyson-reliability-'))
  const live = new Set<Control>()
  const config = (instance = 'a') => demoConfig(join(root, instance))
  async function open(options: Config = config()) {
    const ctrl = await Control.open(options, undefined, false)
    live.add(ctrl)
    return ctrl
  }
  async function close(ctrl: Control) {
    await ctrl.close()
    live.delete(ctrl)
  }
  t.after(async () => {
    for (const ctrl of live) await close(ctrl)
    const target = await realpath(root)
    assert.equal(dirname(target), parent)
    assert.match(basename(target), /^dyson-reliability-[a-z0-9]{6}$/i)
    await rm(target, { recursive: true, force: true, maxRetries: 4 })
  })
  return { config, open, close }
}

async function run(ctrl: Control, action: Action) {
  const id = randomUUID()
  ctrl.queue.submit(id, action)
  await ctrl.queue.idle()
  const result = ctrl.db.job(id)
  assert.ok(result?.finishedAt)
  return result
}

test('a confirmed stop still cancels restart intent when the game has already exited', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const config = f.config()
  config.defaults.restart = true
  const ctrl = await f.open(config)
  const initial = await ctrl.vault.listBackups()
  // The game exited between confirmation and the queued action reaching the host.
  await ctrl.host.stop()
  await ctrl.refresh()
  assert.equal(ctrl.snapshot().recovery.wanted, true)
  const calls: string[] = []
  ctrl.host.save = async () => {
    calls.push('save')
    throw new Error('unexpected save')
  }
  ctrl.host.stop = async () => {
    calls.push('stop')
  }
  const stopped = await run(ctrl, { type: 'stop' })
  assert.deepEqual(calls, [])
  assert.deepEqual(await ctrl.vault.listBackups(), initial)
  assert.deepEqual([stopped.state, ctrl.snapshot().recovery.wanted], ['succeeded', false])
  await f.close(ctrl)
  const reopened = await f.open(config)
  t.mock.timers.tick(61_000)
  await reopened.refresh()
  reopened.tick()
  await reopened.queue.idle()
  assert.equal(reopened.snapshot().host.state, 'stopped')
  assert.ok(!reopened.db.activity.jobs.some(job => job.origin === 'recovery'))
})

test('failure persisting the recovery lock rolls back every interrupted-job transition', async t => {
  const f = await fixture(t)
  const config = f.config()
  const ctrl = await f.open(config)
  const jobs: Job[] = (['running', 'queued'] as const).map(state => ({
    id: randomUUID(),
    action: 'stop',
    label: '临时任务',
    state,
    origin: 'admin',
    createdAt: new Date().toISOString(),
    finishedAt: null,
    message: state,
    steps: []
  }))
  for (const job of jobs) ctrl.db.saveJob(job, randomUUID())
  assert.equal(ctrl.db.policy.locked, false)
  await f.close(ctrl)
  // Fail exactly the lock write, even if the implementation uses an upsert.
  const file = join(config.dataDir, 'dyson.sqlite')
  const db = new DatabaseSync(file)
  try {
    for (const op of ['INSERT', 'UPDATE']) {
      db.exec(
        'CREATE TRIGGER fail_lock_' +
          op +
          ' BEFORE ' +
          op +
          ' ON meta ' +
          "WHEN NEW.key='policy' AND json_extract(NEW.value,'$.locked')=1 " +
          "BEGIN SELECT RAISE(ABORT, 'test lock write interrupted'); END"
      )
    }
  } finally {
    db.close()
  }
  await assert.rejects(f.open(config), /test lock write interrupted/)
  const saved = new DatabaseSync(file)
  try {
    const state = saved.prepare('SELECT state FROM jobs WHERE id=?')
    assert.deepEqual(
      jobs.map(job => state.get(job.id)?.state),
      ['running', 'queued']
    )
    saved.exec('DROP TRIGGER fail_lock_INSERT; DROP TRIGGER fail_lock_UPDATE')
  } finally {
    saved.close()
  }
  const restarted = await f.open(config)
  assert.equal(restarted.db.policy.locked, true)
  assert.ok(jobs.every(job => restarted.db.job(job.id)?.state === 'interrupted'))
})

for (const shared of ['game', 'saves'] as const) {
  test('distinct panel databases cannot simultaneously own the same ' + shared + ' directory', async t => {
    const f = await fixture(t)
    const a = f.config('a')
    const b = f.config('b')
    const owner = await f.open(a)
    // Give B its own initialized demo assets first. An empty-root guard must
    // not be mistaken for an exclusive game or save-directory lock.
    await f.close(await f.open(b))
    if (shared === 'game') b.gameDir = a.gameDir
    else b.host = { mode: 'demo', saveDirectory: a.host.saveDirectory }
    assert.notEqual(a.dataDir, b.dataDir)
    await assert.rejects(f.open(b))
    await f.close(owner)
    const next = await f.open(b)
    assert.equal(next.snapshot().host.state, 'running')
  })
}

for (const origin of ['timer', 'recovery'] as const) {
  test(
    'a rejected ' + origin + ' job insert does not spend a backup interval or restart attempt',
    async t => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
      const f = await fixture(t)
      const config = f.config()
      config.defaults.backupMinutes = 5
      config.defaults.restart = true
      const ctrl = await f.open(config)
      if (origin === 'recovery') {
        await ctrl.host.stop()
        await ctrl.refresh()
      }
      t.mock.timers.tick(origin === 'timer' ? 300_000 : 61_000)
      await ctrl.refresh()
      const previous = ctrl.db.policy
      const existing = ctrl.db.activity.jobs
      const actualSave = ctrl.db.saveJob.bind(ctrl.db)
      let rejected = 0
      ctrl.db.saveJob = (job, digest) => {
        if (job.origin === origin && digest) {
          rejected++
          throw new Error('test job insert rejected')
        }
        actualSave(job, digest)
      }
      try {
        ctrl.tick()
      } catch (error) {
        assert.match((error as Error).message, /test job insert rejected/)
      } finally {
        ctrl.db.saveJob = actualSave
      }
      await ctrl.queue.idle()
      assert.equal(rejected, 1)
      assert.deepEqual(ctrl.db.activity.jobs, existing)
      assert.deepEqual(ctrl.db.policy.attempts, previous.attempts)
      assert.equal(ctrl.db.policy.nextBackup, previous.nextBackup)
      assert.equal(ctrl.snapshot().host.state, origin === 'timer' ? 'running' : 'stopped')
    }
  )
}

for (const outcome of ['succeeded', 'failed'] as const) {
  test(
    'a telemetry write failure keeps the original ' + outcome + ' save result and marks status unknown',
    async t => {
      const ctrl = await (await fixture(t)).open()
      const file = join(ctrl.config.host.saveDirectory, '_lastexit_.dsv')
      const before = await readFile(file)
      const reason = '保存回执未到达'
      if (outcome === 'failed')
        ctrl.host.save = async () => {
          throw new Problem(422, 'SAVE', reason)
        }
      const record = ctrl.db.record.bind(ctrl.db)
      let fault = false
      ctrl.db.record = sample => {
        if (fault) return record(sample)
        fault = true
        throw new Error('test telemetry write failed')
      }
      const job = await run(ctrl, { type: 'save' })
      assert.equal(fault, true)
      const after = await readFile(file)
      if (outcome === 'succeeded') assert.notDeepEqual(after, before)
      else {
        assert.deepEqual(after, before)
        assert.equal(job.message, reason)
      }
      assert.equal(job.state, outcome)
      const snapshot = ctrl.snapshot()
      assert.equal(snapshot.host.state, 'unknown')
      assert.equal(snapshot.host.players, null)
      assert.equal(snapshot.host.metrics.ups, null)
      await ctrl.refresh()
      assert.equal(ctrl.snapshot().host.state, 'running')
    }
  )
}

test('backing up a different slot does not clear an active-world failure or advance its protection time', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const ctrl = await (await fixture(t)).open()
  const root = ctrl.config.host.saveDirectory
  for (const ext of ['dsv', 'server', 'moddsv']) {
    await copyFile(join(root, '_lastexit_.' + ext), join(root, 'secondary.' + ext))
  }
  ctrl.host.save = async () => {
    throw new Problem(422, 'SAVE', '主档无法保存')
  }
  const failure = await run(ctrl, { type: 'backup' })
  assert.equal(failure.state, 'failed')
  const policy = ctrl.db.policy
  assert.ok(policy.backupError)
  t.mock.timers.tick(1_000)
  const alternate = await run(ctrl, { type: 'backup', name: 'secondary' })
  assert.equal(alternate.state, 'succeeded', alternate.message)
  assert.ok((await ctrl.vault.listBackups()).some(b => b.saveName === 'secondary' && b.status === 'verified'))
  assert.deepEqual(
    [ctrl.db.policy.backupError, ctrl.snapshot().lastBackup],
    [policy.backupError, policy.lastBackup]
  )
  assert.ok(ctrl.snapshot().notices.some(notice => notice.code === 'backup'))
})

test('unknown localized errors cannot publish paths or credentials in the API, notices or job history', async t => {
  const ctrl = await (await fixture(t)).open()
  const inputs = [
    '读写失败 D:/example/private-folder/example.zip',
    '连接失败，密码=fixture-password',
    '错误，认证信息 Bearer fixture-ticket'
  ]
  const forbidden = /private-folder|fixture-password|fixture-ticket/
  for (const text of inputs) {
    ctrl.host.save = async () => {
      throw new Error(text)
    }
    const job = await run(ctrl, { type: 'backup' })
    assert.equal(job.state, 'failed')
  }
  assert.doesNotMatch(
    JSON.stringify([ctrl.snapshot(), ctrl.db.activity, ctrl.db.policy.backupError]),
    forbidden
  )
  for (const text of inputs) assert.doesNotMatch(safeMessage(new Error(text)), forbidden)
})

for (const type of ['restart', 'restore'] as const) {
  test(type + ' must verify relaunch capability before saving or disconnecting players', async t => {
    const ctrl = await (await fixture(t)).open()
    const initial = await ctrl.vault.listBackups()
    const calls: string[] = []
    ctrl.host.assertRestartable = async () => {
      calls.push('preflight')
      throw new Error('test restart unavailable')
    }
    ctrl.host.save = async () => {
      calls.push('save')
      throw new Error('unexpected save')
    }
    ctrl.host.stop = async () => {
      calls.push('stop')
    }
    const fault = await run(ctrl, type === 'restart' ? { type } : { type, id: initial[0]!.id })
    assert.equal(fault.state, 'failed')
    assert.deepEqual(calls, ['preflight'])
    assert.equal(ctrl.snapshot().host.state, 'running')
    assert.deepEqual(await ctrl.vault.listBackups(), initial)
  })
}
