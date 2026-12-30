import assert from 'node:assert/strict'
import { copyFile, link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { legacyBuildVersion, withLauncherBuild } from '../../scripts/launcher-build.mjs'

const seed = { schema: 1, version: '1.6.4-beta.1', buildVersion: '1.6.5' }
const migrated = { schema: 2, version: seed.version, legacySerial: 4295229440 }
const beta = '1.6.4-beta.2'
const load = async file => JSON.parse(await readFile(file, 'utf8'))

async function fixture(t) {
  const base = await realpath(tmpdir())
  const dir = await mkdtemp(join(base, 'launcher-build-'))
  t.after(async () => {
    assert.equal(dirname(dir), base)
    assert.match(basename(dir), /^launcher-build-[a-z0-9]{6}$/i)
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const file = join(dir, 'build-sequence.json')
  await writeFile(file, JSON.stringify(seed), { flag: 'wx' })
  return file
}

function issue(file, version) {
  return withLauncherBuild(file, version, async (number, commit) => {
    await commit()
    const [major, minor, patch] = number.split('.').map(Number)
    const legacySerial = major * 65535 ** 2 + minor * 65535 + patch
    assert.deepEqual(await load(file), { schema: 2, version, legacySerial })
    return number
  })
}

test('encode the legacy Windows version across component boundaries and reject invalid serials', () => {
  for (const [serial, value] of [
    [0, '0.0.0'], [65534, '0.0.65534'], [65535, '0.1.0'], [65535 ** 2 - 1, '0.65534.65534'],
    [65535 ** 2, '1.0.0'], [4295229441, '1.6.6'], [65535 ** 3 - 1, '65534.65534.65534']
  ]) assert.equal(legacyBuildVersion(serial), value)
  for (const serial of [-1, 65535 ** 3, 1.5, NaN, Infinity, null, undefined, '1'])
    assert.throws(() => legacyBuildVersion(serial))
})

test('migrate a legacy ledger only at commit, without allocating on a same-version retry', async t => {
  const file = await fixture(t)
  const original = await readFile(file)
  await assert.rejects(issue(file, '1.6.3'), /倒退/)
  await withLauncherBuild(file, seed.version, async (number, commit) => {
    assert.equal(number, seed.buildVersion)
    assert.deepEqual(await readFile(file), original)
    await commit()
    assert.deepEqual(await load(file), migrated)
  })
  const compact = JSON.stringify(migrated)
  await writeFile(file, compact)
  assert.equal(await issue(file, seed.version), seed.buildVersion)
  assert.equal(await readFile(file, 'utf8'), compact)
  assert.equal(await issue(file, beta), '1.6.6')
  assert.deepEqual(await load(file), { schema: 2, version: beta, legacySerial: 4295229441 })
})

test('increment independently across numeric betas, stable releases and public version jumps', async t => {
  const file = await fixture(t)
  assert.equal(await issue(file, seed.version), '1.6.5')
  assert.equal(await issue(file, beta), '1.6.6')
  assert.equal(await issue(file, beta), '1.6.6')
  assert.equal(await issue(file, '1.6.4-beta.10'), '1.6.7')
  await assert.rejects(issue(file, beta), /倒退/)
  assert.equal(await issue(file, '1.6.4'), '1.6.8')
  await assert.rejects(issue(file, '1.6.4-beta.65534'), /倒退/)
  assert.equal(await issue(file, '3.0.0'), '1.6.9')
  assert.equal(await issue(file, '3.0.1-beta.1'), '1.6.10')
})

test('carry on 65534 without wrapping the last possible build', async t => {
  const file = await fixture(t)
  for (const [buildVersion, next] of [['1.2.65534', '1.3.0'], ['4.65534.65534', '5.0.0']]) {
    await writeFile(file, JSON.stringify({ ...seed, buildVersion }))
    assert.equal(await issue(file, beta), next)
  }
  const max = '65534.65534.65534'
  await writeFile(file, JSON.stringify({ ...seed, buildVersion: max }))
  await assert.rejects(issue(file, beta), /用尽/)
  assert.equal(await issue(file, seed.version), max)
  await assert.rejects(issue(file, beta), /用尽/)
  assert.deepEqual(await load(file), { ...migrated, legacySerial: 65535 ** 3 - 1 })
  await writeFile(file, JSON.stringify({ ...migrated, legacySerial: 0 }))
  assert.equal(await issue(file, seed.version), '0.0.0')
  assert.equal(await issue(file, beta), '0.0.1')
})

test('failed validation does not allocate, publication failure keeps a retryable allocation', async t => {
  const file = await fixture(t)
  const original = await readFile(file)
  await assert.rejects(withLauncherBuild(file, beta, async () => { throw Error('validation') }), /validation/)
  let late
  await assert.rejects(withLauncherBuild(file, beta, async (_, commit) => { late = commit }), /未提交/)
  assert.throws(late, /延迟/)
  assert.deepEqual(await readFile(file), original)
  await assert.rejects(withLauncherBuild(file, beta, async (number, commit) => {
    assert.equal(number, '1.6.6')
    assert.deepEqual(await readFile(file), original)
    await commit()
    assert.throws(commit, /重复/)
    throw Error('publication')
  }), /publication/)
  assert.equal((await load(file)).version, beta)
  assert.equal(await issue(file, beta), '1.6.6')
})

test('keep other builds out through publication, and never claim a stale or replaced lock', async t => {
  const file = await fixture(t)
  await withLauncherBuild(file, beta, async (_, commit) => {
    await assert.rejects(issue(file, beta), /锁定/)
    await commit()
    await assert.rejects(issue(file, '1.6.4'), /锁定/)
  })
  const lock = file + '.lock'
  await assert.rejects(withLauncherBuild(file, '1.6.4', async (_, commit) => {
    await writeFile(lock, 'another owner')
    await commit()
  }), /构建锁已失效/)
  await assert.rejects(issue(file, '1.6.4'), /锁定/)
  assert.equal(await readFile(lock, 'utf8'), 'another owner')
  assert.equal((await load(file)).version, beta)
})

test('refuse a lock replaced by a byte-identical copy, without removing the replacement', async t => {
  const file = await fixture(t)
  const lock = file + '.lock'
  const original = lock + '.original'
  await assert.rejects(withLauncherBuild(file, beta, async (_, commit) => {
    await rename(lock, original)
    await copyFile(original, lock)
    await commit()
  }), /构建锁已失效/)
  assert.deepEqual(await readFile(lock), await readFile(original))
  assert.deepEqual(await load(file), seed)
})

test('refuse a ledger changed during the build, even to another valid record', async t => {
  const file = await fixture(t)
  const foreign = { ...seed, buildVersion: '1.7.9' }
  await assert.rejects(withLauncherBuild(file, beta, async (_, commit) => {
    await writeFile(file, JSON.stringify(foreign))
    await commit()
  }), /记录已改变/)
  assert.deepEqual(await load(file), foreign)
})

test('fail closed on missing, damaged or noncanonical versions and ledgers', async t => {
  const file = await fixture(t)
  for (const version of ['1.06.4', '1.6.4-beta.0', '1.6.4-beta.65535', '65535.0.0'])
    await assert.rejects(issue(file, version), /公开版本无效/)
  for (const text of [
    '{', '{}', ' '.repeat(1025), JSON.stringify({ ...seed, schema: 2 }),
    JSON.stringify({ ...seed, extra: true }), JSON.stringify({ ...seed, version: '1.06.4' }),
    JSON.stringify({ ...seed, buildVersion: beta }), JSON.stringify({ ...seed, buildVersion: '1.6.65535' }),
    JSON.stringify(seed).replace('{', '{"schema":2,'),
    JSON.stringify({ ...migrated, buildVersion: seed.buildVersion }),
    JSON.stringify({ ...migrated, schema: 1 }), JSON.stringify({ ...migrated, version: '1.06.4' }),
    JSON.stringify(migrated).replace('{', '{"legacySerial":0,'),
    ...['-1', '-0', '1.5', '1e2', '1.0', '4295229440.000000001', String(65535 ** 3), '"1"', 'null', 'true']
      .map(raw => JSON.stringify(migrated).replace(String(migrated.legacySerial), raw))
  ]) {
    await writeFile(file, text)
    await assert.rejects(issue(file, beta), /记录损坏|文件类型或大小异常/)
    assert.equal(await readFile(file, 'utf8'), text)
  }
  await unlink(file)
  await assert.rejects(issue(file, beta), /缺少/)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
})

test('reject linked ledgers and redirected parent directories', async t => {
  const file = await fixture(t)
  const hard = file + '.link'
  await link(file, hard)
  await assert.rejects(issue(file, beta), /链接/)
  await unlink(hard)
  const target = join(dirname(file), 'target')
  const alias = join(dirname(file), 'redirected')
  await mkdir(target)
  await writeFile(join(target, 'ledger.json'), JSON.stringify(seed))
  await symlink(target, alias, 'junction')
  await assert.rejects(issue(join(alias, 'ledger.json'), beta), /链接/)
  assert.deepEqual(await load(join(target, 'ledger.json')), seed)
  assert.deepEqual(await load(file), seed)
})
