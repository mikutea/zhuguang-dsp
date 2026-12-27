import { randomUUID } from 'node:crypto'
import { mkdir, rmdir, statfs } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { Readable } from 'node:stream'
import {
  check,
  checkAbort,
  chunks,
  directory,
  discardStaged,
  sameFile,
  stat,
  unchanged,
  type Staged
} from './files.js'
import type { VaultOptions } from './restore.js'

const minimumReserve = 1024 ** 3
const spaceCheckInterval = 64 * 1024 ** 2

function contains(parent: string, child: string) {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

export async function createRehearsal(
  { workDir, saveDir, backupDir }: VaultOptions,
  bytes: number,
  reserveBytes = minimumReserve,
  signal?: AbortSignal
) {
  checkAbort(signal)
  check(Number.isSafeInteger(reserveBytes) && reserveBytes >= 0, 'INVALID_RESERVE', '演练保留空间设置无效。')
  // Compare configured paths only. A running game may be writing a save, and
  // the entire live slot may be absent when rehearsing a disaster recovery.
  for (const other of [saveDir, workDir])
    check(
      !contains(other, backupDir) && !contains(backupDir, other),
      'INVALID_DIRECTORY',
      '备份目录须独立于存档和工作目录。'
    )
  const reserve = BigInt(Math.max(minimumReserve, reserveBytes))
  let remaining = bytes
  async function requireSpace(folder: string) {
    checkAbort(signal)
    const { bavail, bsize } = await statfs(folder, { bigint: true })
    checkAbort(signal)
    check(
      bavail * bsize >= BigInt(remaining) + reserve,
      'NO_SPACE',
      '备份卷可用空间不足，无法在保留安全余量的情况下完成演练。'
    )
  }

  // A leading dot is never a valid backup ID, even while the copy is in use.
  await directory(backupDir)
  await requireSpace(backupDir)
  const path = join(backupDir, '.rehearse-' + randomUUID())
  await mkdir(path, { mode: 0o700 })
  const created = await stat(path)
  check(
    created && created.isDirectory() && !created.isSymbolicLink(),
    'UNSAFE_DIRECTORY',
    '演练暂存目录异常。'
  )
  const assertDirectory = async () => {
    await directory(path)
    const current = await stat(path)
    unchanged(!!current && sameFile(created, current))
  }
  async function checkSpace() {
    await assertDirectory()
    await requireSpace(path)
  }
  async function* read(file: string, limit: number) {
    let sinceCheck = 0
    for await (const block of chunks(file, limit, undefined, signal)) {
      if (sinceCheck >= spaceCheckInterval) {
        await checkSpace()
        sinceCheck = 0
      }
      yield block
      remaining -= block.length
      sinceCheck += block.length
    }
  }
  async function source(file: string, limit: number) {
    await checkSpace()
    return Readable.from(read(file, limit))
  }
  async function cleanup(files: Staged, complete: boolean) {
    try {
      await assertDirectory()
      await discardStaged(files)
      await assertDirectory()
      await rmdir(path)
    } catch (error) {
      // Preserve the original failure. Never remove an exchanged directory or
      // report success if our private staging area could not be emptied.
      if (complete) throw error
    }
  }
  return { path, assertDirectory, checkSpace, source, cleanup }
}
