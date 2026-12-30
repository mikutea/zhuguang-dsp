import { randomUUID } from 'node:crypto'
import { lstat, realpath, unlink, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { z } from 'zod'
import { atomic, fail, read } from '../server/addons/files.ts'
import { compareVersions, displayVersion, legacyBuildVersion, legacySerialFor, stableVersion } from '../server/upgrades/stable.ts'
export { legacyBuildVersion }

// The legacy Windows protocol has three components in 0..65534. Its entire range fits in a safe integer.
const base = 65535
const limit = base ** 3
const serial = z.int().min(0).lt(limit)
const ledger = z.discriminatedUnion('schema', [
  z.strictObject({ schema: z.literal(1), version: displayVersion, buildVersion: stableVersion }),
  z.strictObject({ schema: z.literal(2), version: displayVersion, legacySerial: serial })
])

export function parseLauncherLedger(bytes) {
  if (!bytes) fail('缺少启动器构建号记录，请恢复上次发行的记录。')
  const raw = bytes.toString('utf8')
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    // Report the same error as an invalid schema, without disclosing the file contents.
  }
  // This schema has no spaces or escapes in its values. Reject duplicate JSON keys too.
  if (!ledger.safeParse(value).success || JSON.stringify(value) !== raw.replace(/[\t\r\n ]/g, ''))
    fail('启动器构建号记录损坏，请恢复上次发行的记录。')
  return value
}

async function checkDirectory(dir) {
  if (relative(dir, await realpath(dir))) fail('启动器构建号目录不能使用链接。')
}

// Hold the lock through output publication. An interrupted release leaves a lock for manual review.
export async function withLauncherBuild(file, version, work) {
  if (!displayVersion.safeParse(version).success) fail('启动器公开版本无效。')
  file = resolve(file)
  const dir = dirname(file)
  await checkDirectory(dir)
  const lock = file + '.lock'
  const token = Buffer.from(randomUUID())
  try {
    await writeFile(lock, token, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code === 'EEXIST') fail('启动器构建号已锁定。请确认没有其他构建任务，再检查遗留锁。')
    throw error
  }

  const owner = await lstat(lock, { bigint: true })
  async function checkLock() {
    await checkDirectory(dir)
    const current = await lstat(lock, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (current?.ino !== owner.ino || current.dev !== owner.dev || !(await read(lock, 64))?.equals(token))
      fail('启动器构建锁已失效。')
  }

  let closed = false
  let pending
  try {
    const before = await read(file, 1024)
    const previous = parseLauncherLedger(before)
    const order = compareVersions(version, previous.version)
    if (order < 0) fail('启动器公开版本不能倒退。')
    const last = previous.schema === 1 ? legacySerialFor(previous.buildVersion) : previous.legacySerial
    const legacySerial = last + (order ? 1 : 0)
    if (legacySerial >= limit) fail('启动器构建号已用尽，不能回绕。')
    const buildVersion = legacyBuildVersion(legacySerial)
    const update = order !== 0 || previous.schema === 1
    const after = update ? Buffer.from(JSON.stringify({ schema: 2, version, legacySerial }, null, 2) + '\n') : before

    let committed = false
    async function save() {
      await checkLock()
      if (!(await read(file, 1024))?.equals(before)) fail('构建期间启动器构建号记录已改变。')
      if (update) await atomic(file, after)
      await checkLock()
      if (!(await read(file, 1024))?.equals(after)) fail('无法确认启动器构建号记录。')
      committed = true
    }
    const result = await work(buildVersion, () => {
      if (pending || closed) fail('启动器构建号不能重复或延迟提交。')
      pending = save()
      return pending
    })
    if (!committed) fail('构建任务未提交启动器构建号。')
    return result
  } finally {
    closed = true
    try {
      await pending
    } finally {
      await checkLock()
      await unlink(lock)
    }
  }
}
