import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Retention } from '../../shared/storage.js'
import type { Backup, BackupMember, RestoreResult, Save, SnapshotReason } from '../../shared/vault.js'
import {
  group,
  inspectBackup,
  managedId,
  manifest,
  object,
  parseManifest,
  scan,
  suffix,
  summary,
  validId,
  validName,
  verifyMembers,
  verifyRecord,
  type Manifest
} from './catalog.js'
import {
  assertFile,
  check,
  checkAbort,
  chunks,
  directory,
  discardStaged,
  integrity,
  MAX_SET_BYTES,
  readJson,
  remember,
  safe,
  stat,
  syncDirectory,
  unchanged,
  VaultError,
  writeJson,
  writeStream,
  type Staged
} from './files.js'
import { createRehearsal } from './rehearse.js'
import {
  hasPending,
  noPending,
  recoverRestore,
  replaceSet,
  requireSidecar,
  requireStopped,
  validateFiles,
  type Stopped,
  type VaultOptions
} from './restore.js'
import { exportArchive, importArchive } from './zip.js'

export { VaultError, MAX_UPLOAD_BYTES } from './files.js'
export type { VaultOptions } from './restore.js'

const newestFirst = (a: Pick<Backup, 'id' | 'createdAt'>, b: Pick<Backup, 'id' | 'createdAt'>) =>
  (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.id.localeCompare(b.id)

function ownsScheduled(receipt: unknown, fingerprint: string, reason: Backup['reason']) {
  // All schema-1 manifests are projected to legacy by parseManifest.
  return reason === 'scheduled' && object(receipt) && receipt.fingerprint === fingerprint
}

interface Verification {
  fingerprint: string
  status: 'verified' | 'invalid'
}

type Populate = (staging: string, written: Staged) => Promise<Manifest>

// The application's single game-operation queue serializes mutations. No other
// process should manage this copy of the save, backup and work directories.
export class Vault {
  readonly #options: VaultOptions
  readonly #checked = new Map<string, Verification>()
  // Keep file identity and timestamps off all wire objects and downloadable manifests.
  readonly #evidence = new WeakMap<Backup, string>()
  fingerprintOf(backup: Backup) {
    return this.#evidence.get(backup)
  }

  constructor(options: VaultOptions) {
    const { activeSave } = options
    check(validName(activeSave), 'INVALID_NAME', '当前存档名称无效。')
    const roots = [options.saveDir, options.backupDir, options.workDir]
    check(
      roots.every(path => typeof path === 'string' && path.trim() && !path.includes('\0')),
      'INVALID_DIRECTORY',
      '请配置存档、备份和工作目录。'
    )
    const [saveDir, backupDir, workDir] = roots.map(path => resolve(path)) as [string, string, string]
    check(
      new Set([saveDir, backupDir, workDir].map(path => path.toUpperCase())).size === 3,
      'INVALID_DIRECTORY',
      '存档、备份和工作目录不能相同。'
    )
    this.#options = { ...options, saveDir, backupDir, workDir, activeSave }
  }

  async #ready(signal?: AbortSignal) {
    checkAbort(signal)
    await directory(this.#options.workDir, true)
    await directory(this.#options.backupDir, true)
    await noPending(this.#options)
    checkAbort(signal)
  }

  #root(id: string) {
    check(validId(id), 'INVALID_ID', '备份编号无效。')
    return join(this.#options.backupDir, id)
  }

  #receipt(id: string) {
    return join(this.#options.workDir, 'scheduled-' + id + '.json')
  }

  listSaves(): Promise<Save[]> {
    return safe(async () => {
      const { saveDir, workDir, activeSave } = this.#options
      const groups = await scan(saveDir, activeSave)
      await directory(workDir, true)
      const current = groups.find(group => group.save.current)
      if (current && (await hasPending(this.#options))) {
        current.save.status = 'invalid'
        current.save.issue = '上次恢复尚未完成，请保持停服并执行故障恢复。'
      }
      return groups
        .map(item => item.save)
        .sort(
          (a, b) =>
            Number(b.current) - Number(a.current) ||
            (b.modifiedAt ?? '').localeCompare(a.modifiedAt ?? '') ||
            a.name.localeCompare(b.name)
        )
    })
  }

  async #describe(id: string): Promise<Backup | null> {
    const root = this.#root(id)
    try {
      if (!managedId(id) && !(await stat(join(root, 'manifest.json')))) return null
      const { record, fingerprint } = await inspectBackup(root, id)
      const known = this.#checked.get(id)
      const item = summary(record, known?.fingerprint === fingerprint ? known.status : 'unchecked')
      this.#evidence.set(item, fingerprint)
      return item
    } catch (error) {
      const issue = error instanceof VaultError ? error.message : '无法读取备份信息。'
      try {
        await directory(root)
        const value = await readJson(join(root, 'manifest.json'))
        // Older installations may share this directory with non-save histories.
        if (!managedId(id) && object(value) && !('saveName' in value) && !('members' in value)) return null
        return { ...summary(parseManifest(value, id), 'invalid'), issue }
      } catch {
        return {
          id,
          saveName: '',
          createdAt: null,
          reason: 'unknown',
          bytes: 0,
          members: [],
          status: 'invalid',
          issue
        }
      }
    }
  }

  listBackups(): Promise<Backup[]> {
    return safe(async () => {
      const root = await directory(this.#options.backupDir, true)
      const result: Backup[] = []
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || !validId(entry.name)) continue
        const backup = await this.#describe(entry.name)
        if (backup) result.push(backup)
      }
      return result.sort(newestFirst)
    })
  }

  /** Project the preview from an already inspected list. It never grants permission to
   * remove a copy. prune reopens the receipt and the entire manifest after a new backup. */
  async retention(backups: Backup[], limit: number): Promise<Retention | undefined> {
    const groups = new Map<Backup['reason'], Retention['groups'][number]>()
    const owned: Backup[] = []
    let bytes = 0,
      unreadable = 0
    try {
      const files = new Set(await readdir(await directory(this.#options.workDir)))
      for (const item of backups) {
        const { reason, id } = item
        const group = groups.get(reason) ?? { reason, count: 0, bytes: 0 }
        group.count++
        group.bytes += item.bytes
        bytes += item.bytes
        groups.set(reason, group)
        if (item.status === 'invalid') unreadable++
        if (reason !== 'scheduled' || !managedId(id) || !files.has('scheduled-' + id + '.json')) continue
        const fingerprint = this.#evidence.get(item)
        if (!fingerprint) continue
        const receipt = await readJson(this.#receipt(id)).catch(() => null)
        if (ownsScheduled(receipt, fingerprint, reason)) owned.push(item)
      }
    } catch {
      return undefined
    }
    owned.sort(newestFirst)
    return {
      limit,
      managed: owned.length,
      bytes,
      unreadable,
      groups: [...groups.values()],
      candidates: owned.slice(Math.max(0, limit - 1)).map(b => b.id)
    }
  }

  async #verify(id: string, signal?: AbortSignal) {
    checkAbort(signal)
    const root = this.#root(id)
    try {
      const { record, fingerprint } = await verifyRecord(root, id, signal)
      this.#checked.set(id, { fingerprint, status: 'verified' })
      return record
    } catch (error) {
      // Cancellation says nothing about the backup's integrity.
      checkAbort(signal)
      const metadata = await inspectBackup(root, id).catch(() => null)
      checkAbort(signal)
      if (metadata) this.#checked.set(id, { fingerprint: metadata.fingerprint, status: 'invalid' })
      throw error
    }
  }

  verify(id: string, signal?: AbortSignal): Promise<Backup> {
    return safe(async () => summary(await this.#verify(id, signal), 'verified'))
  }

  rehearse(id: string, signal?: AbortSignal, reserveBytes?: number): Promise<Backup> {
    return safe(async () => {
      checkAbort(signal)
      const root = this.#root(id)
      const { record, fingerprint } = await inspectBackup(root, id)
      const result = summary(record, 'verified')
      const stage = await createRehearsal(this.#options, result.bytes, reserveBytes, signal)
      const written: Staged = new Map()
      const staged: BackupMember[] = []
      let complete = false
      try {
        for (const item of record.members) {
          const fileName = this.#options.activeSave + suffix(item.fileName)
          const input = await stage.source(join(root, item.fileName), item.bytes)
          const copy = await writeStream(
            input,
            join(stage.path, fileName),
            item.bytes,
            undefined,
            signal,
            written
          )
          checkAbort(signal)
          // Only a mismatch in the source stream implicates this backup.
          // A full disk, a failed readback or a demo veto must not mark it bad.
          const matches = copy.bytes === item.bytes && copy.sha256 === item.sha256
          if (!matches) this.#checked.set(id, { fingerprint, status: 'invalid' })
          integrity(matches, suffix(item.fileName))
          staged.push({ ...item, fileName })
        }
        await stage.checkSpace()
        await verifyMembers(stage.path, staged, signal)
        await validateFiles(this.#options, [...written.keys()], signal)
        await stage.assertDirectory()
        for (const [file, expected] of written) await assertFile(file, expected)
        checkAbort(signal)
        complete = true
      } finally {
        await stage.cleanup(written, complete)
      }
      checkAbort(signal)
      unchanged((await inspectBackup(root, id)).fingerprint === fingerprint)
      checkAbort(signal)
      this.#checked.set(id, { fingerprint, status: 'verified' })
      this.#evidence.set(result, fingerprint)
      return result
    })
  }

  async #publish(populate: Populate, signal?: AbortSignal): Promise<Manifest> {
    checkAbort(signal)
    const { backupDir } = this.#options
    const staging = join(backupDir, '.pending-' + randomUUID())
    const written: Staged = new Map()
    await mkdir(staging, { mode: 0o700 })
    let published = false
    try {
      checkAbort(signal)
      const record = await populate(staging, written)
      checkAbort(signal)
      const metadata = join(staging, 'manifest.json')
      written.set(metadata, await writeJson(metadata, record))
      const { fingerprint } = await verifyRecord(staging, record.id, signal)
      const root = this.#root(record.id)
      check(!(await stat(root)), 'CONFLICT', '备份编号冲突，请重新创建。')
      // Publish the ownership record first. A crash can leave a harmless orphan
      // receipt but cannot turn a failed write into a visible scheduled backup.
      if (record.reason === 'scheduled') {
        checkAbort(signal)
        const receipt = this.#receipt(record.id)
        written.set(receipt, await writeJson(receipt, { fingerprint }))
      }
      checkAbort(signal)
      await rename(staging, root)
      published = true
      await syncDirectory(backupDir)
      this.#checked.set(record.id, { fingerprint, status: 'verified' })
      return record
    } finally {
      if (!published) {
        await discardStaged(written)
        await rmdir(staging).catch(() => {})
      }
    }
  }

  async #snapshot(
    reason: SnapshotReason,
    saveName: string,
    expectedMembers?: readonly string[],
    signal?: AbortSignal
  ) {
    checkAbort(signal)
    const { saveDir } = this.#options
    check(['manual', 'scheduled', 'protection'].includes(reason), 'INVALID_REASON', '备份类型无效。')
    const before = await group(saveDir, saveName)
    check(before, 'SAVE_MISSING', '没有找到指定存档。')
    if (expectedMembers) {
      const names = new Set(expectedMembers.map(name => name.toLowerCase()))
      check(
        names.size === expectedMembers.length &&
          names.size === before.save.members.length &&
          before.save.members.every(file => names.has(file.toLowerCase())),
        'MEMBERS_CHANGED',
        '存档文件与游戏保存回执不一致，已取消备份和后续操作。'
      )
    }
    return this.#publish(async (staging, written) => {
      const members: BackupMember[] = []
      for (const fileName of before.save.members) {
        checkAbort(signal)
        const source = Readable.from(chunks(join(saveDir, fileName), MAX_SET_BYTES, undefined, signal))
        const result = await writeStream(
          source,
          join(staging, fileName),
          MAX_SET_BYTES,
          undefined,
          signal,
          written
        )
        members.push({ fileName, ...result })
      }
      unchanged(before.fingerprint === (await group(saveDir, saveName))?.fingerprint)
      return manifest(before.save.name, reason, members)
    }, signal)
  }

  backup(
    reason: SnapshotReason = 'manual',
    saveName = this.#options.activeSave,
    expectedMembers?: readonly string[],
    signal?: AbortSignal
  ): Promise<Backup> {
    return safe(async () => {
      await this.#ready(signal)
      return summary(await this.#snapshot(reason, saveName, expectedMembers, signal), 'verified')
    })
  }

  importZip(source: NodeJS.ReadableStream | string, signal?: AbortSignal): Promise<Backup> {
    return safe(async () => {
      await this.#ready(signal)
      const record = await this.#publish(
        (staging, written) => importArchive(source, staging, this.#options.workDir, written, signal),
        signal
      )
      return summary(record, 'verified')
    })
  }

  download(id: string) {
    return safe(async () => {
      const root = this.#root(id)
      const work = await directory(this.#options.workDir, true)
      const { record, fingerprint } = await inspectBackup(root, id)
      const archive = await exportArchive(root, record, work)
      this.#checked.set(id, { fingerprint, status: 'verified' })
      return archive
    })
  }

  async #target(id: string, signal?: AbortSignal) {
    const source = await this.#verify(id, signal)
    const { saveDir, activeSave } = this.#options
    const existing = await group(saveDir, activeSave)
    checkAbort(signal)
    requireSidecar(existing?.save.members ?? [], source)
    return { source, existing }
  }

  preflightRestore(id: string, signal?: AbortSignal): Promise<Backup> {
    return safe(async () => {
      await this.#ready(signal)
      const { source } = await this.#target(id, signal)
      const root = this.#root(id)
      await validateFiles(
        this.#options,
        source.members.map(item => join(root, item.fileName)),
        signal
      )
      return summary(source, 'verified')
    })
  }

  restore(id: string, isStopped: Stopped, signal?: AbortSignal): Promise<RestoreResult> {
    return safe(async () => {
      await this.#ready(signal)
      await requireStopped(isStopped, signal)
      const { source, existing } = await this.#target(id, signal)
      const { activeSave } = this.#options
      const protection = existing ? await this.#snapshot('protection', activeSave, undefined, signal) : null
      await replaceSet(this.#options, source, protection, isStopped, signal)
      return {
        saveName: protection?.saveName ?? activeSave,
        backup: summary(source, 'verified'),
        protection: protection ? summary(protection, 'verified') : null
      }
    })
  }

  recover(isStopped: Stopped): Promise<boolean> {
    return safe(async () => {
      await directory(this.#options.workDir, true)
      return recoverRestore(this.#options, isStopped)
    })
  }

  async #owned(id: string, root = this.#root(id)) {
    const receipt = await readJson(this.#receipt(id))
    const { fingerprint, record } = await inspectBackup(root, id)
    if (record.schema !== 2 || !ownsScheduled(receipt, fingerprint, record.reason)) return null
    return record
  }

  async matchesScheduled(
    id: string,
    createdAt: string,
    signal?: AbortSignal,
    confirmIdle?: () => Promise<boolean>
  ): Promise<boolean> {
    checkAbort(signal)
    try {
      if (!managedId(id)) return false
      const { workDir, saveDir, activeSave } = this.#options
      const root = this.#root(id)
      if (root.toUpperCase() === saveDir.toUpperCase()) return false
      // This probe must never create missing directories or recover a pending restore.
      await directory(workDir)
      await noPending(this.#options)
      await directory(root)
      const metadata = new Map<string, string>()
      await remember(metadata, this.#receipt(id))
      await remember(metadata, join(root, 'manifest.json'))
      const record = await this.#owned(id, root)
      if (!record || record.createdAt !== createdAt || record.saveName !== activeSave) return false
      const before = await group(saveDir, activeSave)
      if (
        !before ||
        before.save.members.length !== record.members.length ||
        !record.members.every(item => before.save.members.includes(item.fileName))
      )
        return false

      // Hash both sets against the same manifest. A cached verification cannot prove
      // the backup is still readable, even when all file sizes are unchanged.
      await verifyMembers(saveDir, record.members, signal)
      await verifyMembers(root, record.members, signal)
      // Recheck file identities *after* the second live sample, not before waiting for it.
      checkAbort(signal)
      if (confirmIdle && !(await confirmIdle())) return false
      await directory(workDir)
      unchanged(!!(await this.#owned(id, root)))
      for (const [file, expected] of metadata) await assertFile(file, expected)
      unchanged((await group(saveDir, activeSave))?.fingerprint === before.fingerprint)
      await noPending(this.#options)
      return true
    } catch {
      return false
    } finally {
      checkAbort(signal)
    }
  }

  prune(keep: number, signal?: AbortSignal): Promise<string[]> {
    return safe(async () => {
      checkAbort(signal)
      check(Number.isSafeInteger(keep) && keep >= 1, 'INVALID_RETENTION', '请至少保留一份定时备份。')
      await this.#ready(signal)
      const { workDir, backupDir } = this.#options
      const owned: Manifest[] = []
      for (const file of await readdir(workDir)) {
        checkAbort(signal)
        if (!file.startsWith('scheduled-') || !file.endsWith('.json')) continue
        const id = file.slice('scheduled-'.length, -'.json'.length)
        if (!managedId(id)) continue
        const record = await this.#owned(id).catch(() => null)
        if (record) owned.push(record)
      }
      checkAbort(signal)
      owned.sort(newestFirst)
      if (owned.length <= keep) return []
      // Never age out anything unless we can still read the most recent full set.
      await this.#verify(owned[0]!.id, signal)
      const removed: string[] = []
      for (const { id } of owned.slice(keep)) {
        checkAbort(signal)
        const record = await this.#owned(id).catch(() => null)
        checkAbort(signal)
        if (!record) continue
        const root = this.#root(id)
        const retired = join(backupDir, '.retired-' + randomUUID())
        // Retire one whole verified set before honoring the next cancellation.
        await rename(root, retired)
        const files: Staged = new Map()
        try {
          await directory(retired)
          for (const item of record.members) await remember(files, join(retired, item.fileName))
          await remember(files, join(retired, 'manifest.json'))
          await remember(files, this.#receipt(id))
          unchanged(!!(await this.#owned(id, retired)))
        } catch (error) {
          if (!(await stat(root))) await rename(retired, root)
          throw error
        }
        await discardStaged(files, true)
        await rmdir(retired)
        this.#checked.delete(id)
        removed.push(id)
      }
      return removed
    })
  }
}
