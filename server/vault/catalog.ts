import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Backup, BackupMember, BackupReason, Save } from '../../shared/vault.js'
import {
  check,
  checkAbort,
  digest,
  directory,
  integrity,
  MAX_SET_BYTES,
  readJson,
  regular,
  stamp,
  stat,
  unchanged,
  VaultError
} from './files.js'

export const suffixes = ['.dsv', '.server', '.moddsv'] as const
export type Suffix = (typeof suffixes)[number]

export function suffix(name: string) {
  return suffixes.find(ext => name.toLowerCase().endsWith(ext))
}

const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:lpt|com)[0-9¹²³]) *(?:\.|$)/i

export function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 120 &&
    value === value.trim() &&
    !value.endsWith('.') &&
    !reserved.test(value) &&
    !/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value) &&
    Buffer.byteLength(value) <= 248
  )
}

export function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(value) &&
    !value.endsWith('.') &&
    !reserved.test(value)
  )
}

export function managedId(id: string) {
  return /^dsv-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
}

export function nameKey(value: string) {
  return value.normalize('NFC').toUpperCase()
}

export interface Group {
  save: Save
  fingerprint: string
}

async function inspect(saveDir: string, name: string, members: string[], current: boolean): Promise<Group> {
  const save: Save = { name, current, members, bytes: 0, modifiedAt: null, status: 'complete', issue: null }
  const fingerprints: string[] = []
  const found = new Set<Suffix>()
  let modified: number | null = null
  try {
    check(validName(name), 'INVALID_NAME', '存档名称不符合文件名要求。')
    for (const file of members) {
      const ext = suffix(file)!
      check(
        !found.has(ext) && file.slice(0, -ext.length) === name,
        'AMBIGUOUS_NAME',
        '同组文件名称冲突，请核对大小写。'
      )
      found.add(ext)
      const info = await stat(join(saveDir, file))
      regular(info)
      check(info.size > 0n && info.size <= BigInt(MAX_SET_BYTES), 'BAD_SIZE', '文件为空或过大。')
      save.bytes += Number(info.size)
      modified = Math.max(modified ?? -Infinity, Number(info.mtimeMs))
      fingerprints.push(file, stamp(info))
    }
    check(save.bytes <= MAX_SET_BYTES, 'BAD_SIZE', '存档总量超过 16 GiB。')
    const missing = suffixes.slice(0, 2).filter(ext => !found.has(ext))
    if (missing.length) {
      save.status = 'incomplete'
      save.issue = '缺少 ' + missing.join('、') + ' 文件。'
    }
    if (modified !== null) save.modifiedAt = new Date(modified).toISOString()
  } catch (error) {
    save.status = 'invalid'
    save.issue = error instanceof VaultError ? error.message : '无法读取存档信息。'
  }
  return { save, fingerprint: JSON.stringify(fingerprints) }
}

export async function scan(saveDir: string, activeSave: string, filter?: string) {
  const groups = new Map<string, string[]>()
  await directory(saveDir)
  for (const file of await readdir(saveDir)) {
    const ext = suffix(file)
    if (!ext) continue
    const key = nameKey(file.slice(0, -ext.length))
    if (filter !== undefined && key !== nameKey(filter)) continue
    const files = groups.get(key) ?? []
    files.push(file)
    groups.set(key, files)
  }
  const results: Group[] = []
  for (const [key, files] of groups) {
    files.sort((a, b) => suffixes.indexOf(suffix(a)!) - suffixes.indexOf(suffix(b)!))
    const first = files[0]!
    const name = first.slice(0, -suffix(first)!.length)
    results.push(await inspect(saveDir, name, files, key === nameKey(activeSave)))
  }
  return results
}

export async function group(saveDir: string, name: string) {
  check(validName(name), 'INVALID_NAME', '存档名称无效。')
  const [record] = await scan(saveDir, name, name)
  if (record) {
    check(record.save.status === 'complete', 'SAVE_INVALID', record.save.issue ?? '存档不完整。')
  }
  return record
}

export interface Manifest {
  schema: 1 | 2
  id: string
  saveName: string
  createdAt: string
  reason: BackupReason
  members: BackupMember[]
}

export function manifest(
  saveName: string,
  reason: Exclude<BackupReason, 'legacy' | 'unknown'>,
  members: BackupMember[]
): Manifest {
  return {
    schema: 2,
    id: 'dsv-' + randomUUID(),
    saveName,
    createdAt: new Date().toISOString(),
    reason,
    members
  }
}

export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function field(valid: unknown): asserts valid {
  check(valid, 'MANIFEST_INVALID', '备份清单无效，请检查名称、成员、大小和校验值。')
}

// Rebuild an allowlisted record, so extra fields from legacy or uploaded metadata
// never appear in a response, a download or a restore journal.
export function parseManifest(raw: unknown, expectedId?: string): Manifest {
  field(object(raw))
  const { schema, id, saveName, createdAt, reason, members } = raw
  field(
    (schema === 1 || schema === 2) && validId(id) && (!expectedId || id === expectedId) && validName(saveName)
  )
  field(
    typeof createdAt === 'string' &&
      /^\d{4}-\d\d-\d\dT/.test(createdAt) &&
      Number.isFinite(Date.parse(createdAt))
  )
  field(typeof reason === 'string' && reason.length >= 1 && reason.length <= 100)
  field(schema === 1 || (managedId(id) && ['manual', 'scheduled', 'protection', 'imported'].includes(reason)))
  field(Array.isArray(members) && members.length <= 3)
  const found = new Set<Suffix>()
  const clean: BackupMember[] = []
  let total = 0
  for (const item of members as unknown[]) {
    field(object(item))
    const { fileName, bytes, sha256 } = item
    field(typeof fileName === 'string')
    const ext = suffix(fileName)
    field(ext && !found.has(ext) && fileName.slice(0, -ext.length) === saveName)
    field(typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0)
    field(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256))
    total += bytes
    field(total <= MAX_SET_BYTES)
    found.add(ext)
    clean.push({ fileName, bytes, sha256 })
  }
  for (const ext of ['.dsv', '.server'] as const)
    check(found.has(ext), 'MANIFEST_INVALID', '备份清单缺少 ' + ext + '。')
  return {
    schema,
    id,
    saveName,
    createdAt: new Date(createdAt).toISOString(),
    reason: schema === 1 ? 'legacy' : (reason as BackupReason),
    members: clean
  }
}

export function summary(record: Manifest, status: Backup['status']): Backup {
  const { id, saveName, reason, createdAt, members } = record
  return {
    id,
    saveName,
    reason,
    createdAt,
    members,
    status,
    bytes: members.reduce((sum, item) => sum + item.bytes, 0),
    issue: status === 'invalid' ? '完整性校验失败，请检查备份。' : null
  }
}

export async function inspectBackup(root: string, id: string) {
  check(validId(id), 'INVALID_ID', '备份编号无效。')
  await directory(root)
  const info = await stat(root)
  check(info && info.isDirectory(), 'BACKUP_MISSING', '备份目录不存在。')
  const record = parseManifest(await readJson(join(root, 'manifest.json')), id)
  const entries = await readdir(root)
  const signatures = [JSON.stringify(record), String(info.dev), String(info.ino)]
  const names = ['manifest.json', ...record.members.map(member => member.fileName)]
  const missing = record.members.filter(m => !entries.includes(m.fileName)).map(m => suffix(m.fileName))
  check(!missing.length, 'BACKUP_CONTENTS', '备份缺少清单中的 ' + missing.join('、') + ' 文件。')
  check(
    entries.length === names.length && names.every(name => entries.includes(name)),
    'BACKUP_CONTENTS',
    '备份目录与清单不一致。'
  )
  for (const member of record.members) {
    const file = await stat(join(root, member.fileName))
    regular(file)
    integrity(file.size === BigInt(member.bytes), suffix(member.fileName))
    signatures.push(stamp(file))
  }
  return { record, fingerprint: signatures.join('|') }
}

export async function verifyMembers(root: string, members: BackupMember[], signal?: AbortSignal) {
  for (const item of members) {
    checkAbort(signal)
    const file = join(root, item.fileName)
    const info = await stat(file)
    regular(info)
    integrity(
      info.size === BigInt(item.bytes) && (await digest(file, signal)) === item.sha256,
      suffix(item.fileName)
    )
  }
}

export async function verifyRecord(root: string, id: string, signal?: AbortSignal) {
  checkAbort(signal)
  const result = await inspectBackup(root, id)
  await verifyMembers(root, result.record.members, signal)
  unchanged((await inspectBackup(root, id)).fingerprint === result.fingerprint)
  checkAbort(signal)
  return result
}
