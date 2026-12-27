import { randomUUID } from 'node:crypto'
import { lstat, open, rename, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

export class HostError extends Error {}

export function check(
  condition: unknown,
  message = 'Bridge 返回的证据无效，无法确认操作结果。'
): asserts condition {
  if (!condition) throw new HostError(message)
}

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/** Reject symlinks and Windows directory junctions, including those in parent components. */
export async function plainDirectory(path: string): Promise<void> {
  let current = resolve(path)
  while (current !== dirname(current)) {
    check((await lstat(current)).isDirectory(), '目录无效或包含链接。')
    current = dirname(current)
  }
}

export async function readBytes(path: string, limit: number, tail = false) {
  const before = await lstat(path, { bigint: true })
  check(before.isFile() && before.nlink === 1n, '只能读取独立的普通文件。')
  const file = await open(path, 'r')
  try {
    const stat = await file.stat({ bigint: true })
    check(stat.dev === before.dev && stat.ino === before.ino && stat.isFile(), '读取期间文件已替换。')
    const size = Number(stat.size)
    check(Number.isSafeInteger(size) && (tail || size <= limit), '文件超过读取上限。')
    const offset = Math.max(0, size - limit)
    const bytes = Buffer.alloc(size - offset)
    let count = 0
    while (count < bytes.length) {
      const read = await file.read(bytes, count, bytes.length - count, offset + count)
      check(read.bytesRead > 0, '读取期间文件已改变。')
      count += read.bytesRead
    }
    return { bytes, offset }
  } finally {
    await file.close()
  }
}

export async function readText(path: string, limit: number) {
  const { bytes } = await readBytes(path, limit)
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
}

/** Publish only fully written regular files. The Bridge watches for .request, never .tmp. */
export async function publish(path: string, text: string, signal?: AbortSignal) {
  const directory = dirname(path)
  await plainDirectory(directory)
  const temp = join(directory, '.host-' + randomUUID() + '.tmp')
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(text)
      await file.sync()
    } finally {
      await file.close()
    }
    signal?.throwIfAborted()
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

export const iso = (time: number) => new Date(time).toISOString()
