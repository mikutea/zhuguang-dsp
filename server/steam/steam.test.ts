import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { Addons } from '../addons/index.js'
import { folder, stat } from '../addons/files.js'
import { Steam, steamActionSchema } from './index.js'
import { allowed, baseline, currentBuild, enumerate } from './content.js'
import { Ledger } from './ledger.js'
import { acf, app, checkOutput, installedBuild, invoke, validateClient, type SteamOptions } from './valve.js'

const stopped = async () => true
const notify = () => {}
const install = { type: 'install', build: '240002' } as const
async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'dyson-steam-'))
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()))
    assert.match(path.basename(root), /^dyson-steam-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const dataDir = path.join(root, 'data'),
    gameDir = path.join(dataDir, 'fixture')
  const opts: SteamOptions = { dataDir, gameDir, demo: true }
  const engine = new Steam(opts)
  const db = new Ledger(dataDir, gameDir)
  return { root, dataDir, gameDir, opts, engine, db }
}

test('Valve KeyValues selects the exact app, public branch and complete install, rejecting lookup ambiguity and auth prompts', async () => {
  const output =
    'Some SteamCMD status\n"1366540"\n{\n"depots" { "branches" { "beta" { "buildid" "13" }\n"public" { "buildid" "27" } } }\n}\nExiting'
  assert.equal(checkOutput(output, 0, 'check'), '27')
  const acfSample = '"AppState"\n{\n"appid" "1366540"\n"StateFlags" "4"\n"buildid" "27"\n}\n'
  assert.equal(installedBuild(acfSample), '27')
  assert.throws(() => installedBuild(acfSample.replace('1366540', '1234567')))
  assert.throws(() => installedBuild(acfSample.replace('"4"', '"6"')))
  assert.throws(() => installedBuild(acfSample.replace('"27"', '"27"\n"buildid" "42"')))
  assert.throws(() => checkOutput(output.replace('public', 'private'), 0, 'check'))
  assert.throws(() => checkOutput(output + '\n' + output, 0, 'check'))
  for (const prefix of [
    'Password: do-not-leak',
    'Steam Guard code: do-not-leak',
    'Access Denied do-not-leak'
  ]) {
    assert.throws(
      () => checkOutput(prefix + '\n' + output, 0, 'check'),
      (err: Error) => !err.message.includes('do-not-leak')
    )
  }
  const success = "Success! App '1366540' fully installed."
  assert.equal(checkOutput(success, 0, 'install'), null)
  assert.throws(() => checkOutput('almost ' + success, 0, 'install'))
  assert.throws(() => checkOutput(success, 9, 'install'))
  assert.throws(() => checkOutput(success.replace('1366540', '13'), 0, 'install'))
  for (const accountName of ['anonymous', 'name pass', 'a+quit', 'x\npassword']) {
    assert.throws(() => validateClient({ executable: path.resolve('steamcmd.exe'), accountName }))
  }
  assert.equal(steamActionSchema.safeParse({ ...install, password: 'ignored' }).success, false)
  assert.equal(steamActionSchema.safeParse({ ...install, build: '0.10.35.29659' }).success, false)
})

test('demo check, pin, install, re-open and explicit rollback preserve loader, plugins and unrelated files', async t => {
  const { dataDir, gameDir, opts, engine, db, root } = await fixture(t)
  const addons = new Addons({
    gameDir,
    dataDir,
    demo: true,
    packagesDir: path.join(root, 'packages'),
    lockFile: ''
  })
  await addons.init()
  await engine.init()
  const preserved = [
    'doorstop_config.ini',
    'winhttp.dll',
    'steam_appid.txt',
    'version.dll',
    'custom.txt',
    'DSPGAME_Data/my-custom-data.txt',
    'BepInEx/plugins/DysonControlBridge.dll'
  ]
  for (const n of preserved) {
    if (!(await stat(path.join(gameDir, n)))) await writeFile(path.join(gameDir, n), 'retain', { flag: 'wx' })
  }
  const untouched = await Promise.all(preserved.map(n => readFile(path.join(gameDir, n))))
  const original = await readFile(path.join(gameDir, 'DSPGAME.exe'))
  const initial = await engine.snapshot()
  assert.equal(initial.installed, '240001')
  assert.equal(initial.latest, null)
  await assert.rejects(engine.validate(install), /检查/)
  const discovered = await engine.check()
  assert.equal(discovered.latest, install.build)
  assert.equal(discovered.installed, initial.installed)
  await engine.run({ type: 'pin', locked: true }, async () => false, notify)
  await assert.rejects(engine.validate(install), /锁/)
  assert.equal(await stat(path.join(db.store, 'staging')), undefined)
  await engine.run({ type: 'pin', locked: false }, stopped, notify)
  await assert.rejects(engine.validate({ type: 'install', build: '12345' }), /检查/)
  await engine.validate(install)
  await assert.rejects(
    engine.run(install, async () => false, notify),
    /停止/
  )
  const steps: string[] = []
  await engine.run(install, stopped, text => steps.push(text))
  assert.ok(steps.some(s => s.includes('不调用 SteamCMD')))
  assert.equal(await currentBuild(gameDir), install.build)
  assert.deepEqual(await readdir(path.join(db.store, 'staging')), [])
  const restarted = new Steam(opts)
  await restarted.init()
  await restarted.assertReady()
  const state = await restarted.snapshot(),
    change = state.changes[0]!
  assert.equal(state.installed, install.build)
  assert.equal(change.state, 'installed')
  assert.equal(change.restorable, true)
  assert.equal(change.count, 4)
  assert.match(change.digest, /^[a-f0-9]{64}$/)
  assert.deepEqual(await readFile(path.join(await db.backup(change.id), 'DSPGAME.exe')), original)
  assert.ok(await stat(path.join(gameDir, 'DSPGAME_Data/Managed/Demo.txt')))
  const rollback = { type: 'rollback', id: change.id } as const
  await restarted.run({ type: 'pin', locked: true }, stopped, notify)
  await assert.rejects(restarted.validate(rollback), /版本锁/)
  await restarted.run({ type: 'pin', locked: false }, stopped, notify)
  await restarted.validate(rollback)
  await restarted.run(rollback, stopped, notify)
  const reverted = await restarted.snapshot()
  assert.equal(reverted.installed, initial.installed)
  assert.deepEqual(
    reverted.changes.map(c => c.state),
    ['reverted', 'rolled-back']
  )
  assert.ok(!reverted.changes.some(c => c.restorable))
  await assert.rejects(restarted.run(rollback, stopped, notify), /最近/)
  assert.equal(await stat(path.join(gameDir, 'DSPGAME_Data/Managed/Demo.txt')), undefined)
  assert.deepEqual(await readFile(path.join(gameDir, 'DSPGAME.exe')), original)
  for (const [i, n] of preserved.entries())
    assert.deepEqual(await readFile(path.join(gameDir, n)), untouched[i])
  assert.equal((await addons.snapshot()).mods.filter(m => m.managed).length, 10)
})

test('a partial promotion failure restores old files and refuses automatic restart when recovery is unsafe', async t => {
  const { engine, opts, gameDir, db } = await fixture(t)
  await engine.init()
  await engine.check()
  const original = await readFile(path.join(gameDir, 'DSPGAME.exe'))
  const interrupt = (s: string) => {
    if (s.includes('已替换 2 / 4')) throw new Error('fault')
  }
  await assert.rejects(engine.run(install, stopped, interrupt), /已恢复/)
  assert.equal((await engine.snapshot()).changes[0]?.state, 'failed')
  assert.deepEqual(await readFile(path.join(gameDir, 'DSPGAME.exe')), original)
  assert.equal(await currentBuild(gameDir), '240001')
  assert.equal(await stat(path.join(gameDir, 'DSPGAME_Data/Managed/Demo.txt')), undefined)
  let running = false
  await assert.rejects(
    engine.run(
      install,
      async () => !running,
      s => {
        if (s.includes('逐项复核')) {
          running = true
          throw new Error('interrupted')
        }
      }
    ),
    /自动恢复受阻/
  )
  const reopened = new Steam(opts)
  await reopened.init()
  const job = (await reopened.snapshot()).changes[0]!
  assert.equal(job.state, 'pending')
  await assert.rejects(reopened.assertReady(), /未完成/)
  await assert.rejects(reopened.check(), /未完成/)
  await assert.rejects(
    reopened.run({ type: 'recover', id: job.id }, async () => false, notify),
    /停止/
  )
  await reopened.validate({ type: 'recover', id: job.id })
  await reopened.run({ type: 'recover', id: job.id }, stopped, notify)
  await reopened.assertReady()
  assert.equal((await db.read()).changes[0]?.state, 'failed')
  assert.equal(await currentBuild(gameDir), '240001')
  assert.deepEqual(await readFile(path.join(gameDir, 'DSPGAME.exe')), original)
})

test('cancellation, lost shutdown confirmation, modified backup or changed live file cannot be promoted', async t => {
  const { engine, db, gameDir } = await fixture(t)
  await engine.init()
  await engine.check()
  await assert.rejects(engine.run(install, stopped, notify, AbortSignal.abort()))
  let samples = 0
  await assert.rejects(
    engine.run(install, async () => ++samples < 3, notify),
    /恢复运行/
  )
  assert.equal(await currentBuild(gameDir), '240001')
  await engine.run(install, stopped, notify)
  const id = (await engine.snapshot()).changes[0]!.id
  const rollback = { type: 'rollback', id } as const
  const active = path.join(gameDir, 'DSPGAME.exe')
  const inUse = await readFile(active)
  await writeFile(active, 'external edit')
  await assert.rejects(engine.validate(rollback), /校验失败/)
  await writeFile(active, inUse)
  await writeFile(path.join(await db.backup(id), 'DSPGAME.exe'), 'damaged')
  await assert.rejects(engine.run(rollback, stopped, notify), /校验失败/)
  assert.deepEqual(await readFile(active), inUse)
  await writeFile(path.join(db.store, 'history', id, 'manifest.json'), '{}')
  await assert.rejects(engine.validate(rollback), /记录/)
})

test('protected paths, wrong staged build and conflicts with unowned files fail before a game write', async t => {
  const { engine, gameDir, dataDir, root } = await fixture(t)
  await engine.init()
  for (const rel of [
    'BepInEx/plugins/Example.dll',
    'bepinex/file.dll',
    'userData/anything',
    'Steam_appid.txt',
    'version.dll',
    'doorstop_config.ini',
    'player.key',
    '.dyson-addons/history/test',
    'data/abc.dsv',
    'unknown/../secret',
    'test:stream',
    'steamapps/anything',
    'saves/current.dsv',
    'con.txt',
    'BEPINE~1/test'
  ]) {
    assert.equal(allowed(rel), false, rel)
  }
  const stage = await folder(root, 'stage')
  await new Steam({ dataDir: path.join(root, 'stage-private'), gameDir: stage, demo: true }).init()
  await assert.rejects(enumerate(stage, '240002'), /构建号/)
  await writeFile(path.join(stage, 'third-party.dll'), 'unknown')
  await writeFile(path.join(gameDir, 'third-party.dll'), 'keep me')
  await assert.rejects(baseline(gameDir, await enumerate(stage, '240001'), null), /未受管/)
  assert.equal(await readFile(path.join(gameDir, 'third-party.dll'), 'utf8'), 'keep me')
  await writeFile(path.join(stage, 'winhttp.dll'), 'do not promote')
  await assert.rejects(enumerate(stage, '240001'), /不可覆盖/)
  await assert.rejects(new Steam({ dataDir: gameDir, gameDir, demo: true }).init(), /独立/)
  await assert.rejects(
    invoke({ dataDir, gameDir, demo: true, steam: { executable: 'ignored', accountName: 'ignored' } }, null)
  )
  await rename(path.join(gameDir, acf), path.join(root, 'saved.acf'))
  const missing = await engine.snapshot()
  assert.equal(missing.installed, null)
  await assert.rejects(engine.check(), /清单/)
  assert.equal(app, '1366540')
})
