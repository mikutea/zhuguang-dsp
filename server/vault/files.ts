import { createHash, randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, join, parse, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { BackupMember } from '../../shared/vault.js'

export const MAX_SET_BYTES = 16 * 1024 ** 3
export const MAX_UPLOAD_BYTES = 17 * 1024 ** 3
export const MAX_JSON_BYTES = 64 * 1024

export class VaultError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'VaultError'
    this.code = code
  }
}

export function check(value: unknown, code: string, message: string): asserts value {
  if (!value) throw new VaultError(code, message)
}

export function checkAbort(signal?: AbortSignal) {
  if (!signal?.aborted) return
  // A caller-supplied reason can contain paths, credentials or arbitrary text.
  const error = new VaultError('ABORT_ERR', '存档操作已取消。')
  error.name = 'AbortError'
  throw error
}

export function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

// Only messages authored here are safe to send to an operator.
export async function safe<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof VaultError) throw error
    if (hasCode(error, 'ENOSPC')) throw new VaultError('NO_SPACE', '磁盘空间不足，请腾出空间后重试。')
    if (hasCode(error, 'EBUSY') || hasCode(error, 'EPERM') || hasCode(error, 'EACCES')) {
      throw new VaultError('ACCESS_DENIED', '文件被占用或权限不足，请检查文件占用和服务账号权限。')
    }
    throw new VaultError('VAULT_IO', '无法读写存档库，请检查目录、磁盘和服务账号权限。')
  }
}

export async function stat(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null
    throw error
  }
}

export async function directory(path: string, create = false) {
  const absolute = resolve(path)
  let current = parse(absolute).root
  for (const part of absolute.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part)
    let value = await stat(current)
    if (!value && create) {
      try {
        await mkdir(current, { mode: 0o700 })
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error
      }
      value = await stat(current)
    }
    check(
      value?.isDirectory() && !value.isSymbolicLink(),
      'UNSAFE_DIRECTORY',
      '目录不存在或含链接，请检查存档库目录。'
    )
  }
  return absolute
}

export function regular(value: BigIntStats | null): asserts value is BigIntStats {
  check(value?.isFile() && value.nlink === 1n, 'UNSAFE_FILE', '文件缺失、存在链接或类型异常。')
}

export function stamp(value: BigIntStats) {
  return [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(':')
}

export function unchanged(match: boolean) {
  check(match, 'SAVE_CHANGED', '操作期间存档发生变化，请等待写入结束后重试。')
}

export function integrity(match: boolean, member?: '.dsv' | '.server' | '.moddsv') {
  check(
    match,
    'INTEGRITY_FAILED',
    (member ? member + ' 文件' : '成员') + '大小或 SHA-256 校验失败，请检查备份完整性。'
  )
}

// Pin the opened file and compare both the handle and directory entry after reading.
// The live game may replace an entire save between the first stat and the last read.
export async function* chunks(file: string, limit: number, expected?: BackupMember, signal?: AbortSignal) {
  checkAbort(signal)
  const info = await stat(file)
  regular(info)
  check(info.size > 0n && info.size <= BigInt(limit), 'BAD_SIZE', '文件为空或超过大小限制。')
  if (expected) integrity(info.size === BigInt(expected.bytes))
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  const hash = expected && createHash('sha256')
  try {
    const start = stamp(info)
    unchanged(stamp(await handle.stat({ bigint: true })) === start)
    let left = Number(info.size)
    while (left) {
      checkAbort(signal)
      const block = Buffer.allocUnsafe(Math.min(left, 256 * 1024))
      const { bytesRead } = await handle.read(block)
      checkAbort(signal)
      unchanged(bytesRead > 0)
      const data = block.subarray(0, bytesRead)
      hash?.update(data)
      left -= bytesRead
      yield data
    }
    const end = await stat(file)
    checkAbort(signal)
    regular(end)
    unchanged(stamp(end) === start && stamp(await handle.stat({ bigint: true })) === start)
    if (expected) integrity(hash?.digest('hex') === expected.sha256)
  } finally {
    await handle.close()
  }
}

export async function digest(file: string, signal?: AbortSignal) {
  const hash = createHash('sha256')
  for await (const data of chunks(file, MAX_SET_BYTES, undefined, signal)) hash.update(data)
  checkAbort(signal)
  return hash.digest('hex')
}

export type Staged = Map<string, string>

export async function remember(files: Staged, path: string) {
  const info = await stat(path)
  regular(info)
  files.set(path, stamp(info))
}

export async function assertFile(path: string, fingerprint: string) {
  const info = await stat(path)
  regular(info)
  unchanged(stamp(info) === fingerprint)
}

export async function discardStaged(files: Staged, strict = false) {
  for (const [path, fingerprint] of files) {
    try {
      await directory(dirname(path))
      await assertFile(path, fingerprint)
      await unlink(path)
    } catch (error) {
      // Never hide a failed retention operation. During error cleanup keep the
      // original error and leave any unrelated or unreadable files in place.
      if (strict) throw error
    }
  }
}

export function sameFile(start: BigIntStats, end: BigIntStats) {
  return start.dev === end.dev && start.ino === end.ino && start.birthtimeNs === end.birthtimeNs
}

export async function writeStream(
  source: NodeJS.ReadableStream,
  target: string,
  limit: number,
  expected?: BackupMember,
  signal?: AbortSignal,
  staged?: Staged
) {
  checkAbort(signal)
  let bytes = 0
  const hash = createHash('sha256')
  const meter = new Transform({
    transform(data: Buffer, _encoding, done) {
      bytes += data.length
      if (bytes > limit) return done(new VaultError('BAD_SIZE', '文件超过大小限制。'))
      hash.update(data)
      done(null, data)
    }
  })
  const handle = await open(target, 'wx', 0o600)
  let created: BigIntStats | undefined
  try {
    try {
      created = await handle.stat({ bigint: true })
      regular(created)
      await pipeline(source, meter, handle.createWriteStream({ flush: true }), { signal })
    } finally {
      await handle.close()
    }
    checkAbort(signal)
    const end = await stat(target)
    regular(end)
    unchanged(sameFile(created, end) && end.size === BigInt(bytes))
    const sha256 = hash.digest('hex')
    check(bytes > 0, 'BAD_SIZE', '文件内容为空。')
    if (expected) integrity(bytes === expected.bytes && sha256 === expected.sha256)
    staged?.set(target, stamp(end))
    return { bytes, sha256 }
  } catch (error) {
    const current = await stat(target).catch(() => null)
    if (created && current && sameFile(created, current)) {
      await discardStaged(new Map([[target, stamp(current)]]))
    }
    checkAbort(signal)
    throw error
  }
}

export async function copy(
  source: string,
  target: string,
  expected?: BackupMember,
  signal?: AbortSignal,
  staged?: Staged
) {
  const limit = expected?.bytes ?? MAX_SET_BYTES
  const result = await writeStream(
    Readable.from(chunks(source, limit, undefined, signal)),
    target,
    limit,
    expected,
    signal,
    staged
  )
  integrity((await digest(target, signal)) === result.sha256)
  return result
}

export async function readJson(path: string): Promise<unknown> {
  const blocks: Buffer[] = []
  for await (const data of chunks(path, MAX_JSON_BYTES)) blocks.push(data)
  return decodeJson(Buffer.concat(blocks))
}

export function decodeJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new VaultError('INVALID_JSON', '清单格式错误，无法读取。')
  }
}

export async function syncDirectory(path: string) {
  // Windows does not support opening a directory for fsync through node:fs.
  if (process.platform === 'win32') return
  const dir = await open(path, 'r')
  try {
    await dir.sync()
  } finally {
    await dir.close()
  }
}

export async function writeJson(path: string, value: unknown) {
  const parent = dirname(path)
  const temp = join(parent, '.write-' + randomUUID())
  const handle = await open(temp, 'wx', 0o600)
  let created: BigIntStats | undefined
  let moved = false
  try {
    try {
      created = await handle.stat({ bigint: true })
      regular(created)
      await handle.writeFile(JSON.stringify(value) + '\n')
      await handle.sync()
    } finally {
      await handle.close()
    }
    check(!(await stat(path)), 'CONFLICT', '记录已存在，请先处理未完成的操作。')
    const written = await stat(temp)
    regular(written)
    unchanged(sameFile(created, written))
    await rename(temp, path)
    moved = true
    await syncDirectory(parent)
    const published = await stat(path)
    regular(published)
    // On Windows, renaming to a recently removed journal name may inherit
    // its former creation time. Compare the file ID and the completed write.
    unchanged(
      written.dev === published.dev &&
        written.ino === published.ino &&
        written.size === published.size &&
        written.mtimeNs === published.mtimeNs
    )
    return stamp(published)
  } finally {
    if (!moved && created) {
      const current = await stat(temp).catch(() => null)
      if (current && sameFile(created, current)) await discardStaged(new Map([[temp, stamp(current)]]))
    }
  }
}
