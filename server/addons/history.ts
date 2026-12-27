import { randomUUID } from 'node:crypto'
import { cp, rename } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { AddonChange } from '../../shared/addons.js'
import { configName } from './config.js'
import { demoSides } from './demo.js'
import { verifyStartup } from './loader.js'
import {
  atomic,
  checksum,
  fail,
  folder,
  key,
  loaderTarget,
  packageId,
  parseJSON,
  read,
  reservedPlugin,
  safe,
  sha,
  stat,
  treeHash,
  version,
  type AddonOptions
} from './files.js'

const zone = z.enum(['plugins', 'inactive', 'config', 'loader'])
// Older receipts have only the installed tree digest. The upstream ZIP digest
// deliberately stays separate: a merged installation is not an author archive.
const upstream = z.object({ version, sha256: checksum })
const point = z.object({ where: zone, hash: checksum, upstream: upstream.optional() }).nullable()
const row = z.object({ target: z.string(), before: point, after: point }).refine(o => {
  const sides = [o.before, o.after].filter(Boolean)
  if (sides.some(s => s?.where === 'loader')) {
    return sides.every(s => s?.where === 'loader') && loaderTarget(o.target)
  }
  return sides.some(s => s?.where === 'config')
    ? o.before?.where === 'config' && o.after?.where === 'config' && configName.safeParse(o.target).success
    : sides.length > 0 && packageId.safeParse(o.target).success && !reservedPlugin(o.target)
})
const entry = z
  .object({
    id: z.string().uuid(),
    at: z.string(),
    summary: z.string(),
    target: z.string(),
    files: z.array(row).max(100),
    loader: z.object({ from: version.nullable(), to: version.nullable() }).optional()
  })
  .refine(r =>
    r.loader
      ? r.files.length > 0 && r.files.every(f => loaderTarget(f.target))
      : r.files.every(f => !loaderTarget(f.target))
  )
export const sides = z.enum(['both', 'client', 'server'])
const stateDoc = z.object({
  pins: z.record(z.string(), version),
  sides: z.record(z.string(), sides),
  changes: z.array(entry),
  loaderTouched: z.boolean().optional(),
  pending: entry.nullable()
})
type Location = z.infer<typeof zone>
type Point = z.infer<typeof point>
export type HistoryEntry = z.infer<typeof entry>
export type State = z.infer<typeof stateDoc>
export interface Edit {
  target: string
  from: Location | null
  to: Location | null
  expected?: string
  upstreamBefore?: z.infer<typeof upstream>
  upstreamAfter?: z.infer<typeof upstream>
  create?: (stage: string) => Promise<void>
}
export function installedSource(state: State, target: string) {
  for (const change of state.changes) {
    const row = change.files.find(file => key(file.target) === key(target))
    if (row) return row.after?.upstream
  }
  return undefined
}
const record = (target: string, summary: string): HistoryEntry => ({
  id: randomUUID(),
  at: new Date().toISOString(),
  target,
  summary,
  files: []
})
export function publicHistory(state: State): AddonChange[] {
  const touched = new Set<string>()
  const result: AddonChange[] = []
  for (const e of [state.pending, ...state.changes]) {
    if (!e || result.length === 80) continue
    const { id, at, target, summary } = e
    const restorable = e.files.length > 0 && e.files.every(f => !touched.has(key(f.target)))
    for (const f of e.files) touched.add(key(f.target))
    result.push({
      id,
      at,
      target,
      summary: state.pending === e ? '上次操作中断，恢复原文件' : summary,
      restorable
    })
  }
  return result
}

export class History {
  private readonly game: string
  private readonly dir: string
  private readonly stopped: () => Promise<boolean>
  private readonly demo: boolean
  constructor(opts: AddonOptions) {
    this.game = opts.gameDir
    this.dir = path.join(opts.dataDir, 'addons')
    this.stopped = opts.isStopped ?? (async () => opts.demo)
    this.demo = opts.demo
  }

  async init(demo: boolean) {
    if (!(await stat(await safe(this.dir, 'history.json')))) {
      await this.write({ sides: demo ? demoSides() : {}, pins: {}, pending: null, changes: [] })
    }
    await this.state()
  }
  async state() {
    const bytes = await read(await safe(this.dir, 'history.json'), 32 * 1024 ** 2)
    if (!bytes) fail('找不到模组变更记录。')
    try {
      return stateDoc.parse(parseJSON(bytes))
    } catch {
      fail('模组记录无法读取，请从私有数据备份恢复。')
    }
  }
  private async write(state: State) {
    await atomic(await safe(this.dir, 'history.json'), JSON.stringify(stateDoc.parse(state)))
  }
  async note(state: State, target: string, summary: string) {
    state.changes.unshift(record(target, summary))
    await this.write(state)
    return summary
  }

  async ready() {
    const state = await this.state()
    if (state.pending) fail('有未完成的模组写入，请先恢复原文件。')
    const last = state.changes.find(c => c.loader)
    if (last || state.loaderTouched) {
      if (last && !last.loader?.to) fail('已回退到未安装 BepInEx 的状态，请先重新安装运行库。')
      await verifyStartup(this.game, this.demo)
      for (const file of last?.files ?? []) await this.check(file.target, file.after)
    }
  }

  async file(where: Location, target: string) {
    if (where === 'loader') {
      if (!loaderTarget(target)) fail('运行库目标超出允许范围。')
      return safe(this.game, ...target.split('/'))
    }
    if (where === 'inactive') return safe(this.game, '.dyson-addons', 'inactive', target)
    return safe(this.game, 'BepInEx', where, target)
  }
  async root(where: Location, target: string) {
    if (where === 'loader') {
      if (!loaderTarget(target)) fail('运行库目标超出允许范围。')
      return folder(this.game, ...target.split('/').slice(0, -1))
    }
    if (where === 'inactive') return folder(this.game, '.dyson-addons', 'inactive')
    return folder(this.game, 'BepInEx', where)
  }
  private async digest(file: string, where: Location) {
    if (where !== 'config' && where !== 'loader') return treeHash(file)
    const raw = await read(file, where === 'loader' ? 64 * 1024 ** 2 : 2 ** 20)
    if (!raw) fail('待变更文件不存在。')
    return sha(raw)
  }
  private async check(target: string, expected: Point) {
    const places: Location[] = loaderTarget(target)
      ? ['loader']
      : expected?.where === 'config'
        ? ['config']
        : ['plugins', 'inactive']
    for (const where of places) {
      const file = await this.file(where, target)
      if (where === expected?.where) {
        if (!(await stat(file)) || (await this.digest(file, where)) !== expected.hash) {
          fail('文件已被其他操作修改，请刷新后复核。')
        }
      } else if (await stat(file)) fail('目标位置有冲突，请检查活动和已停用目录。')
    }
  }
  private async artifact(id: string, part: 'old' | 'new' | 'aborted', index: number) {
    const root = await folder(this.game, '.dyson-addons', 'history', id, part)
    return safe(root, String(index))
  }
  async transact(
    state: State,
    target: string,
    summary: string,
    edits: Edit[],
    loader?: HistoryEntry['loader']
  ) {
    if (state.pending) fail('请先恢复上次中断的模组操作。')
    const change = record(target, summary)
    if (loader) change.loader = loader
    if (!edits.length || edits.length > 100 || new Set(edits.map(o => key(o.target))).size !== edits.length) {
      fail('模组变更计划为空、重复或过大。')
    }
    for (const [i, edit] of edits.entries()) {
      const from = edit.from ? await this.file(edit.from, edit.target) : null
      const before: Point =
        edit.from && from
          ? {
              where: edit.from,
              hash: await this.digest(from, edit.from),
              upstream: edit.upstreamBefore ?? installedSource(state, edit.target)
            }
          : null
      if (edit.expected && before?.hash !== edit.expected) fail('配置或模组已改变，请刷新后重试。')
      const stage = await this.artifact(change.id, 'new', i)
      let after: Point = null
      if (edit.to) {
        await this.root(edit.to, edit.target)
        if (edit.create) await edit.create(stage)
        else if (from) await cp(from, stage, { recursive: true, force: false, errorOnExist: true })
        else fail('安装内容缺失。')
        after = {
          where: edit.to,
          hash: await this.digest(stage, edit.to),
          upstream: edit.upstreamAfter ?? (edit.create ? undefined : before?.upstream)
        }
      }
      await this.check(edit.target, before)
      change.files.push({ target: edit.target, before, after })
    }

    // A stop or power loss leaves a durable, explicit undo operation. Never replay on boot.
    if (loader) {
      if (!(await this.stopped())) fail('无法确认停服，已取消运行库替换。')
      state.loaderTouched = true
    } else if (!this.demo && !(await this.stopped())) {
      fail('未确认游戏停止，已取消模组变更。')
    }
    await this.write({ ...state, pending: change })
    try {
      for (const [i, f] of change.files.entries()) {
        await this.check(f.target, f.before)
        if (f.before) {
          const original = await this.artifact(change.id, 'old', i)
          await rename(await this.file(f.before.where, f.target), original)
          if (f.before.upstream && (await this.digest(original, f.before.where)) !== f.before.hash) {
            fail('原模组在备份期间有变化，请先核对并恢复原文件。')
          }
        }
        if (f.after)
          await rename(await this.artifact(change.id, 'new', i), await this.file(f.after.where, f.target))
        await this.check(f.target, f.after)
      }
      if (loader?.to) await verifyStartup(this.game, this.demo)
      await this.write({ ...state, changes: [change, ...state.changes] })
    } catch (error) {
      try {
        await this.recover({ ...state, pending: change })
      } catch {
        fail('写入未完成，原文件已保护。请保持停服并在变更记录中恢复。')
      }
      throw error
    }
    return summary
  }

  async recover(state: State) {
    const change = state.pending
    if (!change) fail('没有待恢复的中断操作。')
    if ((change.loader || !this.demo) && !(await this.stopped())) fail('需要先确认游戏停止，才能恢复文件。')
    for (const [i, f] of [...change.files.entries()].reverse()) {
      const old = await this.artifact(change.id, 'old', i)
      if (f.before) {
        if (!(await stat(old))) {
          await this.check(f.target, f.before)
          continue
        }
        if ((await this.digest(old, f.before.where)) !== f.before.hash) fail('原文件副本校验失败。')
      }
      if (f.after) {
        const live = await this.file(f.after.where, f.target)
        if (await stat(live)) {
          await this.check(f.target, f.after)
          await rename(live, await this.artifact(change.id, 'aborted', i))
        }
      }
      if (f.before) {
        const dst = await this.file(f.before.where, f.target)
        if (await stat(dst)) fail('原文件位置被占用，停止恢复。')
        await rename(old, dst)
      }
      await this.check(f.target, f.before)
    }
    return this.note({ ...state, pending: null }, change.target, '已撤销未完成的写入，原文件校验通过。')
  }
  async inverse(change: HistoryEntry): Promise<Edit[]> {
    const result: Edit[] = []
    for (const [i, f] of change.files.entries()) {
      await this.check(f.target, f.after)
      const edit: Edit = { target: f.target, from: f.after?.where ?? null, to: f.before?.where ?? null }
      if (f.after) edit.expected = f.after.hash
      if (f.before) {
        const original = await this.artifact(change.id, 'old', i)
        const before = f.before
        edit.upstreamAfter = before.upstream
        if (!(await stat(original)) || (await this.digest(original, before.where)) !== before.hash)
          fail('恢复副本缺失或校验失败。')
        edit.create = async destination => {
          await cp(original, destination, { recursive: true, force: false, errorOnExist: true })
          if ((await this.digest(destination, before.where)) !== before.hash) fail('恢复副本与原记录不符。')
        }
      }
      result.push(edit)
    }
    return result
  }
  async original(change: HistoryEntry, index: number) {
    return this.artifact(change.id, 'old', index)
  }
}
