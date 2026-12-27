import { createHash, randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { z } from 'zod'
import { Problem } from './config.js'
import type { Journal } from './journal.js'
import { chunks, directory, MAX_UPLOAD_BYTES, regular, stamp, stat } from './vault/files.js'

// Keep the receipts in the exclusively owned database, never next to the
// untrusted archives. A filename or a file inside uploads cannot confer ownership.
const key = 'upload-receipts-v1'
const receipt = z.strictObject({
  id: z.uuid(),
  directory: z.string(),
  file: z.string(),
  stamp: z.string(),
  digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
})
type Receipt = z.infer<typeof receipt>

function receipts(db: Journal) {
  const parsed = z.array(receipt).safeParse(db.get(key) ?? [])
  if (!parsed.success) throw new Problem(409, 'UPLOAD', '上传暂存记录异常，请先检查数据目录。')
  return parsed.data
}

function remember(db: Journal, row: Receipt | null, id: string) {
  const rows = receipts(db).filter(r => r.id !== id)
  if (row) rows.push(row)
  db.put(key, rows)
}

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Problem(409, 'UPLOAD_CHANGED', '上传文件或目录已改变，未继续处理。')
}

function identity(info: BigIntStats) {
  requireMatch(info.ino !== 0n)
  return [info.dev, info.ino, info.birthtimeNs].join(':')
}

function pathFor(dataDir: string, id: string) {
  return join(resolve(dataDir), 'uploads', id + '.zip')
}

async function folder(dataDir: string, create = false) {
  const dir = await directory(join(resolve(dataDir), 'uploads'), create)
  const info = await stat(dir)
  requireMatch(info && info.isDirectory() && !info.isSymbolicLink())
  return identity(info)
}

async function checkFile(dataDir: string, row: Receipt) {
  requireMatch(row.directory === (await folder(dataDir)))
  const file = pathFor(dataDir, row.id)
  const info = await stat(file)
  regular(info)
  requireMatch(row.file === identity(info) && row.stamp === stamp(info))
}

async function verifyDigest(file: string, expected: string, signal?: AbortSignal) {
  const sum = createHash('sha256').update('upload:')
  for await (const data of chunks(file, MAX_UPLOAD_BYTES, undefined, signal)) sum.update(data)
  requireMatch(sum.digest('hex') === expected)
}

export async function assertUpload(db: Journal, dataDir: string, file: string, signal?: AbortSignal) {
  const row = receipts(db).find(entry => pathFor(dataDir, entry.id) === file)
  requireMatch(row?.digest)
  await checkFile(dataDir, row)
  await verifyDigest(file, row.digest, signal)
}

export async function releaseUpload(db: Journal, dataDir: string, file: string) {
  const row = receipts(db).find(entry => pathFor(dataDir, entry.id) === file)
  if (!row) return
  requireMatch(row.directory === (await folder(dataDir)))
  if (await stat(file)) {
    await checkFile(dataDir, row)
    if (row.digest) {
      await verifyDigest(file, row.digest)
      await checkFile(dataDir, row)
    }
    await unlink(file)
  }
  remember(db, null, row.id)
}

export async function recoverUploads(db: Journal, dataDir: string) {
  // Control.open has already marked interrupted jobs terminal. Never resume one
  // or traverse the directory looking for plausible archive names.
  if (db.pending().some(job => job.action === 'import')) return
  let rows: Receipt[]
  try {
    rows = receipts(db)
  } catch {
    // An unreadable receipt table disables imports, not the rest of the API.
    return
  }
  for (const row of rows) {
    try {
      await releaseUpload(db, dataDir, pathFor(dataDir, row.id))
    } catch {
      // A replaced directory, changed file, or write interrupted before its
      // final fingerprint was recorded must be preserved for manual inspection.
    }
  }
}

export async function stageUpload(db: Journal, dataDir: string, source: Readable, length: number) {
  if (!Number.isSafeInteger(length) || length < 1 || length > MAX_UPLOAD_BYTES) {
    throw new Problem(400, 'SIZE', '请选择有效的存档 ZIP，最大 17 GiB。')
  }
  receipts(db)
  const dir = await folder(dataDir, true)
  const id = randomUUID()
  const file = pathFor(dataDir, id)
  const handle = await open(file, 'wx', 0o600)
  const sum = createHash('sha256').update('upload:')
  let received = 0
  let row: Receipt | undefined
  try {
    try {
      const info = await handle.stat({ bigint: true })
      regular(info)
      row = { id, directory: dir, file: identity(info), stamp: stamp(info), digest: null }
      await checkFile(dataDir, row)
      remember(db, row, id)
      for await (const chunk of source as AsyncIterable<Buffer>) {
        if (received + chunk.length > length) throw new Problem(422, 'SIZE', '上传大小不一致。')
        await handle.writeFile(chunk)
        sum.update(chunk)
        received += chunk.length
      }
      if (received !== length) throw new Problem(422, 'SIZE', '未收到完整文件。')
      await handle.sync()
    } finally {
      await handle.close()
    }
    const info = await stat(file)
    regular(info)
    requireMatch(identity(info) === row.file && info.size === BigInt(length))
    const digest = sum.copy().digest('hex')
    const complete = { ...row, stamp: stamp(info), digest }
    await checkFile(dataDir, complete)
    remember(db, complete, id)
    return { file, digest }
  } catch (error) {
    // An ordinary client disconnect is still in this process. We can compare
    // the partial file against the exact bytes observed on the wire.
    if (row) {
      try {
        requireMatch((await folder(dataDir)) === row.directory)
        const info = await stat(file)
        regular(info)
        requireMatch(identity(info) === row.file && info.size === BigInt(received))
        if (received) await verifyDigest(file, sum.digest('hex'))
        remember(db, { ...row, stamp: stamp(info) }, id)
        await releaseUpload(db, dataDir, file)
      } catch {
        // No verifiable ownership. Keep the file and the original error.
      }
    }
    throw error
  }
}
