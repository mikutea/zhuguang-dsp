import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { dirname, join } from 'node:path'
import { addAbortSignal, Readable } from 'node:stream'
import { crc32 } from 'node:zlib'
import * as yauzl from 'yauzl'
import * as yazl from 'yazl'
import type { BackupMember } from '../../shared/vault.js'
import { manifest, parseManifest, suffix, validName, type Manifest } from './catalog.js'
import {
  check,
  checkAbort,
  chunks,
  decodeJson,
  directory,
  discardStaged,
  hasCode,
  integrity,
  MAX_JSON_BYTES,
  MAX_SET_BYTES,
  MAX_UPLOAD_BYTES,
  regular,
  stamp,
  stat,
  unchanged,
  VaultError,
  writeStream,
  type Staged
} from './files.js'

function archive(valid: unknown): asserts valid {
  check(valid, 'INVALID_ZIP', '请上传仅含一组同名存档和可选 manifest.json 的有效 ZIP。')
}

function openZip(path: string) {
  return new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(
      path,
      { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => (error ? reject(error) : resolve(zip))
    )
  })
}

// The 2.x type declarations omit this public yauzl 3.x method.
interface LocalHeader {
  fileName: Buffer
  fileDataStart: number
  generalPurposeBitFlag: number
  compressionMethod: number
  crc32: number
}
interface ZipWithHeader extends yauzl.ZipFile {
  readLocalFileHeader(entry: yauzl.Entry, cb: (error: Error | null, value: LocalHeader) => void): void
}

function localHeader(zip: yauzl.ZipFile, entry: yauzl.Entry) {
  return new Promise<LocalHeader>((resolve, reject) => {
    const reader = zip as ZipWithHeader
    reader.readLocalFileHeader(entry, (error, header) => (error ? reject(error) : resolve(header)))
  })
}

async function inventory(zip: yauzl.ZipFile, signal?: AbortSignal) {
  checkAbort(signal)
  archive(Number.isInteger(zip.entryCount) && zip.entryCount >= 2 && zip.entryCount <= 4)
  const centralOffset = Number(zip.readEntryCursor)
  const entries = await new Promise<yauzl.Entry[]>((resolve, reject) => {
    const result: yauzl.Entry[] = []
    zip.on('error', reject)
    zip.on('entry', (entry: yauzl.Entry) => {
      result.push(entry)
      zip.readEntry()
    })
    zip.on('end', () => resolve(result))
    zip.readEntry()
  })
  let total = 0
  let end = 0
  const names = new Set<string>()
  for (const entry of entries.sort((a, b) => a.relativeOffsetOfLocalHeader - b.relativeOffsetOfLocalHeader)) {
    checkAbort(signal)
    const {
      fileName,
      compressedSize,
      uncompressedSize,
      externalFileAttributes,
      relativeOffsetOfLocalHeader
    } = entry
    const kind = (externalFileAttributes >>> 16) & 0xf000
    archive((kind === 0 || kind === 0x8000) && !(externalFileAttributes & 0x410))
    archive(!(entry.generalPurposeBitFlag & ~0x80e) && [0, 8].includes(entry.compressionMethod))
    archive(!names.has(fileName) && !/[\\/]/.test(fileName))
    names.add(fileName)
    archive(Number.isSafeInteger(compressedSize) && compressedSize > 0 && compressedSize <= MAX_UPLOAD_BYTES)
    archive(Number.isSafeInteger(uncompressedSize) && uncompressedSize > 0)
    if (fileName === 'manifest.json') archive(uncompressedSize <= MAX_JSON_BYTES)
    else {
      total += uncompressedSize
      archive(total <= MAX_SET_BYTES)
    }
    archive(Number.isSafeInteger(relativeOffsetOfLocalHeader) && relativeOffsetOfLocalHeader >= end)
    const local = await localHeader(zip, entry)
    archive(
      local.fileName.equals(Buffer.from(fileName)) &&
        local.generalPurposeBitFlag === entry.generalPurposeBitFlag
    )
    archive(
      local.compressionMethod === entry.compressionMethod &&
        (local.generalPurposeBitFlag & 8 || local.crc32 === entry.crc32)
    )
    end = local.fileDataStart + compressedSize
    archive(end <= centralOffset)
  }
  return entries
}

async function* data(zip: yauzl.ZipFile, entry: yauzl.Entry, signal?: AbortSignal) {
  checkAbort(signal)
  const stream = await new Promise<Readable>((resolve, reject) => {
    zip.openReadStream(entry, (error, value) => (error ? reject(error) : resolve(value)))
  })
  if (signal) addAbortSignal(signal, stream)
  let checksum = 0
  let bytes = 0
  for await (const block of stream as AsyncIterable<Buffer>) {
    checkAbort(signal)
    bytes += block.length
    archive(bytes <= entry.uncompressedSize)
    checksum = crc32(block, checksum)
    yield block
  }
  archive(bytes === entry.uncompressedSize && checksum === entry.crc32)
}

async function extract(zip: yauzl.ZipFile, target: string, written: Staged, signal?: AbortSignal) {
  const all = await inventory(zip, signal)
  const metadata = all.find(entry => entry.fileName === 'manifest.json')
  const entries = all.filter(entry => entry !== metadata)
  let expected: Manifest | undefined
  if (metadata) {
    const blocks: Buffer[] = []
    for await (const block of data(zip, metadata, signal)) blocks.push(block)
    expected = parseManifest(decodeJson(Buffer.concat(blocks)))
    archive(entries.length === expected.members.length)
  }
  const files = new Set<string>()
  let name = expected?.saveName
  for (const { fileName, uncompressedSize } of entries) {
    const ext = suffix(fileName)
    archive(ext && !files.has(ext))
    files.add(ext)
    name ??= fileName.slice(0, -ext.length)
    archive(validName(name) && fileName.slice(0, -ext.length) === name)
    if (expected)
      integrity(expected.members.some(item => item.fileName === fileName && item.bytes === uncompressedSize))
  }
  archive(name && files.has('.dsv') && files.has('.server'))
  const members: BackupMember[] = []
  for (const entry of entries) {
    checkAbort(signal)
    const { fileName } = entry
    const member = expected?.members.find(item => item.fileName === fileName)
    const value = await writeStream(
      Readable.from(data(zip, entry, signal)),
      join(target, fileName),
      entry.uncompressedSize,
      member,
      signal,
      written
    )
    members.push({ fileName, ...value })
  }
  return manifest(name, 'imported', members)
}

export async function importArchive(
  source: NodeJS.ReadableStream | string,
  target: string,
  work: string,
  written: Staged,
  signal?: AbortSignal
) {
  const temp = typeof source !== 'string'
  const temporary: Staged = new Map()
  const path = temp ? join(work, 'upload-' + randomUUID() + '.zip') : source
  try {
    checkAbort(signal)
    if (temp) await writeStream(source, path, MAX_UPLOAD_BYTES, undefined, signal, temporary)
    else await directory(dirname(path))
    checkAbort(signal)
    const start = await stat(path)
    regular(start)
    archive(start.size > 0n && start.size <= BigInt(MAX_UPLOAD_BYTES))
    const zip = await openZip(path)
    try {
      const result = await extract(zip, target, written, signal)
      checkAbort(signal)
      const end = await stat(path)
      regular(end)
      unchanged(stamp(start) === stamp(end))
      return result
    } finally {
      zip.close()
    }
  } catch (error) {
    checkAbort(signal)
    if (error instanceof VaultError || hasCode(error, 'ENOSPC') || hasCode(error, 'EACCES')) throw error
    throw new VaultError('INVALID_ZIP', 'ZIP 无法读取，请检查压缩包是否完整。')
  } finally {
    if (temp) await discardStaged(temporary)
  }
}

export async function exportArchive(root: string, record: Manifest, work: string) {
  const path = join(work, 'download-' + randomUUID() + '.zip')
  const zip = new yazl.ZipFile()
  const output = zip.outputStream as Readable
  const owned: Staged = new Map()
  const cleanup = () => discardStaged(owned)
  let current: Readable | undefined
  zip.on('error', (error: Error) => output.destroy(error))
  try {
    zip.addBuffer(Buffer.from(JSON.stringify(record) + '\n'), 'manifest.json')
    for (const member of record.members) {
      zip.addReadStreamLazy(member.fileName, { size: member.bytes, compressionLevel: 1 }, provide => {
        current = Readable.from(chunks(join(root, member.fileName), member.bytes, member))
        current.on('error', (error: Error) => output.destroy(error))
        provide(null, current)
      })
    }
    zip.end()
    const { bytes } = await writeStream(output, path, MAX_UPLOAD_BYTES, undefined, undefined, owned)
    const stream = createReadStream(path)
    stream.once('close', cleanup)
    return { fileName: record.id + '.zip', bytes, stream }
  } catch (error) {
    current?.destroy()
    output.destroy()
    await cleanup()
    throw error
  }
}
