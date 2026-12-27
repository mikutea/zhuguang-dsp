import { randomUUID } from 'node:crypto'
import { mkdir, rename, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { BackupMember } from '../../shared/vault.js'
import {
  group,
  nameKey,
  object,
  parseManifest,
  suffix,
  suffixes,
  validName,
  verifyMembers,
  type Manifest,
  type Suffix
} from './catalog.js'
import {
  assertFile,
  check,
  checkAbort,
  copy,
  digest,
  directory,
  discardStaged,
  integrity,
  readJson,
  regular,
  remember,
  stamp,
  stat,
  syncDirectory,
  unchanged,
  VaultError,
  writeJson,
  type Staged
} from './files.js'

export type Stopped = (signal?: AbortSignal) => Promise<boolean>

export interface VaultOptions {
  saveDir: string
  backupDir: string
  workDir: string
  activeSave: string
  validateRestore?: (files: readonly string[], signal?: AbortSignal) => Promise<void>
}

interface Journal {
  version: 1
  token: string
  target: string
  incoming: Manifest
  previous: Manifest | null
}

export async function validateFiles(options: VaultOptions, files: string[], signal?: AbortSignal) {
  checkAbort(signal)
  try {
    await options.validateRestore?.(files, signal)
  } catch (error) {
    checkAbort(signal)
    if (error instanceof VaultError) throw error
    throw new VaultError(
      'RESTORE_REJECTED',
      '当前实例无法接收这组存档。演示模式仅可恢复同一次保存的完整演示存档。'
    )
  }
  checkAbort(signal)
}

export async function requireStopped(probe: Stopped, signal?: AbortSignal) {
  checkAbort(signal)
  let stopped = false
  try {
    stopped = (await probe(signal)) === true
  } catch {
    // A failed process probe is not proof that it is safe to change files.
  }
  checkAbort(signal)
  check(stopped, 'STOP_REQUIRED', '请先确认游戏已经停服，再恢复存档。')
}

function marker(options: VaultOptions) {
  return join(options.workDir, 'vault-restore.json')
}

export async function hasPending(options: VaultOptions) {
  return !!(await stat(marker(options)))
}

export async function noPending(options: VaultOptions) {
  check(!(await hasPending(options)), 'RECOVERY_REQUIRED', '上次存档恢复未完成，请先停服并执行故障恢复。')
}

export function requireSidecar(names: string[], incoming: Manifest) {
  check(
    !names.some(file => suffix(file) === '.moddsv') || member(incoming, '.moddsv'),
    'MOD_SAVE_REQUIRED',
    '当前存档包含 .moddsv，所选备份缺少同组模组文件，不能恢复。'
  )
}

function parseJournal(value: unknown, active: string): Journal {
  check(
    object(value) &&
      value.version === 1 &&
      typeof value.token === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.token) &&
      validName(value.target) &&
      nameKey(value.target) === nameKey(active),
    'INVALID_JOURNAL',
    '恢复记录与当前存档不匹配。'
  )
  const incoming = parseManifest(value.incoming)
  const previous = value.previous === null ? null : parseManifest(value.previous)
  check(
    !previous || (previous.reason === 'protection' && previous.saveName === value.target),
    'INVALID_JOURNAL',
    '自动保护副本记录无效。'
  )
  return { version: 1, token: value.token, target: value.target, incoming, previous }
}

function member(record: Manifest | null, ext: Suffix) {
  return record?.members.find(item => suffix(item.fileName) === ext)
}

// All renames that touch game files stay on the game volume. The journal contains
// names and checksums only. No client or on-disk JSON can supply a path.
function locations(options: VaultOptions, journal: Journal) {
  const staging = join(options.saveDir, '.vault-restore-' + journal.token)
  const plans = suffixes.map(ext => {
    const from = member(journal.previous, ext)
    const to = member(journal.incoming, ext)
    const fileName = from?.fileName ?? journal.target + ext
    return {
      from,
      to,
      fileName,
      live: join(options.saveDir, fileName),
      retired: join(staging, 'old' + ext),
      prepared: join(staging, 'new' + ext)
    }
  })
  return { staging, plans }
}

async function cleanup(staging: string, files: Staged) {
  await discardStaged(files)
  await rmdir(staging).catch(() => {})
}

async function match(path: string, expected: BackupMember) {
  const info = await stat(path)
  regular(info)
  integrity(info.size === BigInt(expected.bytes) && (await digest(path)) === expected.sha256)
  await assertFile(path, stamp(info))
  return stamp(info)
}

async function assertLive(
  options: VaultOptions,
  target: string,
  expected: BackupMember[],
  signal?: AbortSignal
) {
  checkAbort(signal)
  const before = await group(options.saveDir, target)
  if (expected.length === 0) {
    unchanged(!before)
    return undefined
  }
  unchanged(
    before?.save.members.length === expected.length &&
      expected.every(item => before.save.members.includes(item.fileName))
  )
  await verifyMembers(options.saveDir, expected, signal)
  unchanged((await group(options.saveDir, target))?.fingerprint === before?.fingerprint)
  return before?.fingerprint
}

async function finish(options: VaultOptions, staging: string, files: Staged, markerStamp: string) {
  await syncDirectory(staging)
  await syncDirectory(options.saveDir)
  await discardStaged(new Map([[marker(options), markerStamp]]), true)
  // The marker removal commits the result. Never attempt to roll back after it.
  await syncDirectory(options.workDir).catch(() => {})
  await cleanup(staging, files)
}

async function rollback(options: VaultOptions, journal: Journal, probe: Stopped, markerStamp: string) {
  const { staging, plans } = locations(options, journal)
  await assertFile(marker(options), markerStamp)
  await directory(staging)
  await requireStopped(probe)
  const moves: [string, string][] = []
  const files: Staged = new Map()
  const checked: Staged = new Map()
  for (const { live, retired, prepared, from, to } of plans) {
    if (to && (await stat(prepared))) {
      // Recovery can run in another process, so a name alone is insufficient.
      files.set(prepared, await match(prepared, to))
    }
    const old = await stat(retired)
    if (from && !old) {
      // Untouched, or already put back by a previous recovery attempt.
      checked.set(live, await match(live, from))
      continue
    }
    if (old) {
      integrity(!!from)
      checked.set(retired, await match(retired, from!))
    }
    if (await stat(live)) {
      // Never overwrite or remove files written by another process after a crash.
      integrity(!!to && !(await stat(prepared)))
      checked.set(live, await match(live, to!))
      moves.push([live, prepared])
    }
    if (old) moves.push([retired, live])
  }
  // Check all three positions before the first move. A changed sidecar must
  // block recovery without touching the other members.
  await requireStopped(probe)
  await assertFile(marker(options), markerStamp)
  for (const [file, fingerprint] of checked) await assertFile(file, fingerprint)
  for (const [from, to] of moves) {
    unchanged(!(await stat(to)))
    await assertFile(from, checked.get(from)!)
    await rename(from, to)
    if (plans.some(plan => plan.prepared === to)) await remember(files, to)
  }
  await assertLive(options, journal.target, journal.previous?.members ?? [])
  await finish(options, staging, files, markerStamp)
}

export async function recoverRestore(options: VaultOptions, probe: Stopped) {
  const info = await stat(marker(options))
  if (!info) return false
  regular(info)
  const journal = parseJournal(await readJson(marker(options)), options.activeSave)
  await rollback(options, journal, probe, stamp(info))
  return true
}

export async function replaceSet(
  options: VaultOptions,
  source: Manifest,
  protection: Manifest | null,
  probe: Stopped,
  signal?: AbortSignal
) {
  checkAbort(signal)
  requireSidecar(protection?.members.map(item => item.fileName) ?? [], source)
  const journal: Journal = {
    version: 1,
    token: randomUUID(),
    target: protection?.saveName ?? options.activeSave,
    incoming: source,
    previous: protection
  }
  const { staging, plans } = locations(options, journal)
  await mkdir(staging, { mode: 0o700 })
  let markerStamp: string | undefined
  const files: Staged = new Map()
  try {
    const installed: BackupMember[] = []
    for (const plan of plans) {
      if (!plan.to) continue
      await copy(join(options.backupDir, source.id, plan.to.fileName), plan.prepared, plan.to, signal, files)
      installed.push({ ...plan.to, fileName: plan.fileName })
    }
    await validateFiles(
      options,
      plans.filter(plan => plan.to).map(plan => plan.prepared),
      signal
    )
    await syncDirectory(staging)
    await syncDirectory(options.saveDir)
    const start = await assertLive(options, journal.target, protection?.members ?? [], signal)
    await requireStopped(probe, signal)
    unchanged((await group(options.saveDir, journal.target))?.fingerprint === start)
    for (const [file, fingerprint] of files) await assertFile(file, fingerprint)
    checkAbort(signal)
    // From the first journal write through commit or rollback, cancellation
    // must not interrupt the group or release the application's operation lock.
    markerStamp = await writeJson(marker(options), journal)
    for (const plan of plans) {
      if (plan.from) {
        const info = await stat(plan.live)
        regular(info)
        unchanged(!(await stat(plan.retired)))
        await rename(plan.live, plan.retired)
        await remember(files, plan.retired)
      }
      if (plan.to) {
        unchanged(!(await stat(plan.live)))
        await rename(plan.prepared, plan.live)
        files.delete(plan.prepared)
      }
    }
    const live = await assertLive(options, journal.target, installed)
    await requireStopped(probe)
    unchanged((await group(options.saveDir, journal.target))?.fingerprint === live)
    await finish(options, staging, files, markerStamp)
  } catch (error) {
    if (markerStamp) {
      try {
        await rollback(options, journal, probe, markerStamp)
      } catch {
        throw new VaultError(
          'RECOVERY_REQUIRED',
          '恢复未完成。请保持停服，检查磁盘和文件占用后重试故障恢复。'
        )
      }
    } else if (!(await stat(marker(options)))) {
      await cleanup(staging, files)
    }
    throw error
  }
}
