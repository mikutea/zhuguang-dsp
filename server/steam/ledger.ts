import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { SteamChange } from '../../shared/steam.js'
import { atomic, checksum, fail, folder, parseJSON, read, safe, sha, stat } from '../addons/files.js'
import {
  audit,
  copyVerified,
  differences,
  digest,
  inspect,
  inventoryDoc,
  replace,
  verify,
  type Inventory
} from './content.js'
import { buildId, type Report, type Stopped } from './valve.js'

export const changeId = z.string().regex(/^steam-update-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
const changeDoc = z.object({
  id: changeId,
  at: z.string().datetime(),
  type: z.enum(['install', 'rollback']),
  state: z.enum(['pending', 'installed', 'rolled-back', 'reverted', 'failed']),
  from: buildId,
  to: buildId,
  count: z.number().int().positive(),
  digest: checksum,
  manifestHash: checksum,
  restores: changeId.nullable()
})
const stateDoc = z
  .object({
    locked: buildId.nullable(),
    latest: buildId.nullable(),
    checkedAt: z.string().datetime().nullable(),
    active: changeId.nullable(),
    changes: z.array(changeDoc)
  })
  .refine(s => {
    const pending = s.changes.filter(c => c.state === 'pending')
    if (pending.length > 1 || (pending.length && pending[0] !== s.changes[0])) return false
    if (new Set(s.changes.map(c => c.id)).size !== s.changes.length) return false
    return (
      !s.active ||
      s.changes.some(c => c.id === s.active && (c.state === 'installed' || c.state === 'reverted'))
    )
  })
const fileDoc = z.object({ id: changeId, before: inventoryDoc, after: inventoryDoc })
export type State = z.infer<typeof stateDoc>
type Change = z.infer<typeof changeDoc>
const formatError = 'Steam 变更记录无法核实，请保留备份并检查私有更新目录。'
export const pending = (state: State) => state.changes.find(c => c.state === 'pending')

export function timeline(state: State): SteamChange[] {
  const blocked = !!pending(state)
  return state.changes.slice(0, 50).map(c => ({
    id: c.id,
    at: c.at,
    type: c.type,
    state: c.state,
    from: c.from,
    to: c.to,
    count: c.count,
    digest: c.digest,
    restorable: !blocked && state.active === c.id && c.type === 'install' && c.state === 'installed'
  }))
}

export class Ledger {
  readonly store: string
  private readonly root: string
  constructor(dataDir: string, gameDir: string) {
    this.store = path.join(dataDir, 'steam')
    this.root = gameDir
  }
  async init() {
    if (!(await stat(await safe(this.store, 'state.json')))) {
      if (await stat(await safe(this.store, 'history'))) fail(formatError)
      await this.save({ locked: null, latest: null, checkedAt: null, active: null, changes: [] })
    }
    await this.read()
  }
  async read() {
    const bytes = await read(await safe(this.store, 'state.json'), 16 * 1024 ** 2)
    if (!bytes) fail(formatError)
    try {
      return stateDoc.parse(parseJSON(bytes))
    } catch {
      fail(formatError)
    }
  }
  async save(state: State) {
    const bytes = JSON.stringify(stateDoc.parse(state))
    if (Buffer.byteLength(bytes) > 16 * 1024 ** 2) fail('Steam 变更记录容量不足，请先归档。')
    await atomic(await safe(this.store, 'state.json'), bytes)
  }
  async backup(id: string) {
    return safe(this.store, 'history', changeId.parse(id), 'original')
  }
  async manifest(row: Change) {
    const file = await safe(this.store, 'history', row.id, 'manifest.json')
    const data = await read(file, 128 * 1024 ** 2)
    if (!data || sha(data) !== row.manifestHash) fail(formatError)
    try {
      const parsed = fileDoc.parse(parseJSON(data))
      if (
        parsed.id !== row.id ||
        parsed.before.build !== row.from ||
        parsed.after.build !== row.to ||
        digest(parsed.after) !== row.digest ||
        differences(parsed.before, parsed.after).length !== row.count
      )
        fail(formatError)
      return parsed
    } catch {
      fail(formatError)
    }
  }
  async active(state: State) {
    const current = state.changes.find(c => c.id === state.active)
    return current ? (await this.manifest(current)).after : null
  }
  async rollbackPlan(state: State, id: string, signal?: AbortSignal) {
    const source = state.changes.find(c => c.id === id)
    if (!source || !timeline(state).some(r => r.id === id && r.restorable))
      fail('仅能回退当前生效的最近一次 Steam 更新。')
    if (state.locked && state.locked !== source.from) fail('要回退到的构建与版本锁不符，请先解锁。')
    const { before, after } = await this.manifest(source)
    await audit(this.root, after, signal)
    const originals = await this.backup(id)
    for (const delta of differences(before, after)) {
      if (delta.before) await verify(originals, delta.before, signal)
      if (!delta.after && (await inspect(this.root, delta.name, signal)))
        fail('已移除的旧文件位置又被占用，已取消回退。')
    }
    return { before: after, after: before, source: originals, restores: id }
  }

  async recoveryPlan(state: State, id: string) {
    const row = pending(state)
    if (!row || id !== row.id) fail('未找到需要恢复的 Steam 变更。')
    const { before, after } = await this.manifest(row)
    const originals = await this.backup(id)
    const plan = []
    for (const delta of differences(after, before)) {
      if (delta.after) await verify(originals, delta.after)
      const actual = await inspect(this.root, delta.name)
      if (actual?.hash === delta.after?.hash) continue
      if (actual?.hash !== delta.before?.hash) fail('中断后文件已被外部更改，请保持停服并检查副本。')
      plan.push(delta)
    }
    return { row, before, originals, plan }
  }
  async recover(state: State, id: string, stopped: Stopped) {
    const { row, before, originals, plan } = await this.recoveryPlan(state, id)
    if (!(await stopped())) fail('服务器没有停止，不能恢复文件。')
    for (const delta of plan) await replace(this.root, originals, delta)
    await audit(this.root, before)
    row.state = 'failed'
    await this.save(state)
    return '已撤销中断的 Steam 变更，原构建 ' + before.build + ' 校验通过。'
  }

  async promote(
    state: State,
    plan: { before: Inventory; after: Inventory; source: string; restores: string | null },
    stopped: Stopped,
    progress: Report,
    signal?: AbortSignal
  ) {
    const { before, after, source, restores } = plan
    const changes = differences(before, after)
    if (!changes.length) fail('当前文件已是目标版本。')
    if (!(await stopped())) fail('未确认停服，已取消替换。')
    signal?.throwIfAborted()
    const id = 'steam-update-' + randomUUID()
    const history = await folder(this.store, 'history')
    const dir = await safe(history, id)
    await mkdir(dir, { mode: 0o700 })
    const originals = await folder(dir, 'original')
    progress('保存并核验更新前的 ' + changes.length + ' 项文件差异')
    for (const delta of changes) {
      signal?.throwIfAborted()
      if (delta.before) await copyVerified(this.root, originals, delta.before, signal)
      if (delta.after) await verify(source, delta.after, signal)
    }
    const bytes = JSON.stringify(fileDoc.parse({ id, before, after }))
    if (Buffer.byteLength(bytes) > 128 * 1024 ** 2) fail('更新清单过大。')
    await atomic(await safe(dir, 'manifest.json'), bytes)
    const row: Change = {
      id,
      at: new Date().toISOString(),
      type: restores ? 'rollback' : 'install',
      state: 'pending',
      from: before.build,
      to: after.build,
      count: changes.length,
      digest: digest(after),
      manifestHash: sha(bytes),
      restores
    }
    await this.manifest(row)
    await audit(this.root, before, signal)
    if (!(await stopped())) fail('保护副本已保留，游戏已恢复运行，未替换任何文件。')
    signal?.throwIfAborted()
    state.changes.unshift(row)
    await this.save(state)
    try {
      progress('已核实保护副本，正在替换 Steam 游戏文件')
      for (const [index, delta] of changes.entries()) {
        await replace(this.root, source, delta, signal)
        if (index + 1 === Math.floor(changes.length / 2)) {
          progress('已替换 ' + (index + 1) + ' / ' + changes.length + ' 个游戏文件')
        }
      }
      progress('逐项复核目标版本和文件校验值')
      await audit(this.root, after, signal)
      if (restores) state.changes.find(c => c.id === restores)!.state = 'rolled-back'
      state.active = id
      row.state = restores ? 'reverted' : 'installed'
      await this.save(state)
    } catch {
      try {
        // Reload the durable pending record. A newly changed pin cannot block emergency restoration.
        await this.recover(await this.read(), id, stopped)
      } catch {
        fail('Steam 文件写入未完成，自动恢复受阻。请保持停服并从历史恢复。')
      }
      fail('Steam 文件替换未完成，已恢复并核对原构建。')
    }
    return (restores ? '已回退到 Steam 构建 ' : '已安装 Steam 构建 ') + after.build + '，校验通过。'
  }
}
