import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { SteamAction, SteamSnapshot } from '../../shared/steam.js'
import { entries, fail, folder, safe, stat, PackageError } from '../addons/files.js'
import { audit, baseline, currentBuild, enumerate, target } from './content.js'
import { Ledger, changeId, pending, timeline, type State } from './ledger.js'
import {
  acf,
  app,
  buildId,
  invoke,
  overlaps,
  validateClient,
  type Report,
  type SteamOptions,
  type Stopped
} from './valve.js'

export type { SteamOptions } from './valve.js'
export const steamActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pin'), locked: z.boolean() }).strict(),
  z.object({ type: z.literal('install'), build: buildId }).strict(),
  z.object({ type: z.enum(['rollback', 'recover']), id: changeId }).strict()
])
const initial = '240001',
  next = '240002'
const interrupted = '有未完成的 Steam 文件写入，请保持停服并在版本记录中恢复。'

function message(error: unknown) {
  if (error instanceof PackageError) return error.message
  return 'Steam 操作未完成，请检查配置、目录权限、授权和可用空间。'
}
async function guarded<T>(action: () => Promise<T>) {
  try {
    return await action()
  } catch (err) {
    fail(message(err))
  }
}

/** The fixtures are plain text. No Steam account or executable is touched in this mode. */
async function demoFiles(root: string, build: string) {
  const sample = new Map([
    ['DSPGAME.exe', 'DEMO ONLY ' + build],
    ['UnityPlayer.dll', 'DEMO ONLY'],
    ['DSPGAME_Data/globalgamemanagers', 'DEMO ONLY ' + build],
    [acf, '"AppState"\n{\n"appid" "' + app + '"\n"StateFlags" "4"\n"buildid" "' + build + '"\n}\n']
  ])
  if (build === next) sample.set('DSPGAME_Data/Managed/Demo.txt', 'Only present in the later fixture.')
  for (const [rel, text] of sample) await writeFile(await target(root, rel, true), text, { flag: 'wx' })
}

export class Steam {
  private readonly opts: SteamOptions
  private readonly ledger: Ledger
  private busy = false

  constructor(opts: SteamOptions) {
    this.opts = opts
    this.ledger = new Ledger(opts.dataDir, opts.gameDir)
  }
  async init() {
    return guarded(async () => {
      const { gameDir, dataDir, demo } = this.opts
      if (overlaps(gameDir, this.ledger.store)) fail('Steam 更新目录必须独立于游戏目录。')
      if (!demo && !(await stat(gameDir))) fail('游戏目录不存在。')
      if (demo) await folder(gameDir)
      await folder(dataDir, 'steam')
      if (overlaps(await realpath(gameDir), await realpath(this.ledger.store)))
        fail('游戏目录与更新目录重叠。')
      if (demo) {
        const marker = await safe(this.ledger.store, 'demo-initialized')
        if (!(await stat(marker))) {
          const allowed = new Set([
            'BepInEx',
            '.dyson-addons',
            'dsp-mod-lock.json',
            'winhttp.dll',
            'doorstop_config.ini'
          ])
          if ((await entries(gameDir)).some(n => !allowed.has(n)))
            fail('Steam 示例只能在空的演示游戏目录初始化。')
          await demoFiles(gameDir, initial)
          await writeFile(marker, 'Demo only.\n', { flag: 'wx' })
        }
      }
      await this.ledger.init()
    })
  }
  async assertReady() {
    return guarded(async () => {
      if (pending(await this.ledger.read())) fail(interrupted)
    })
  }
  private async exclusively<T>(action: () => Promise<T>) {
    if (this.busy) fail('Steam 任务正在执行，请稍后重试。')
    this.busy = true
    try {
      return await guarded(action)
    } finally {
      this.busy = false
    }
  }
  async snapshot(): Promise<SteamSnapshot> {
    return guarded(async () => {
      const state = await this.ledger.read()
      let installed = null,
        issue = null
      let available = this.opts.demo || (!!this.opts.steam && process.platform === 'win32')
      if (!this.opts.demo && this.opts.steam) {
        try {
          validateClient(this.opts.steam)
        } catch {
          available = false
        }
      }
      try {
        installed = await currentBuild(this.opts.gameDir)
      } catch (error) {
        issue = message(error)
      }
      if (pending(state)) issue = interrupted
      else if (installed && state.locked && state.locked !== installed)
        issue = '当前构建与锁定的构建不符，请先核实。'
      else if (!available && !issue) issue = '尚未配置已授权的 Windows SteamCMD，可查看现有安装。'
      return {
        installed,
        available,
        issue,
        latest: state.latest,
        locked: state.locked,
        checkedAt: state.checkedAt,
        changes: timeline(state)
      }
    })
  }

  private async latest(signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (this.opts.demo) return next
    const result = await invoke(this.opts, null, signal)
    if (!result) fail('Steam 公共分支构建号不可用。')
    return result
  }
  async check(signal?: AbortSignal) {
    return this.exclusively(async () => {
      const state = await this.ledger.read()
      if (pending(state)) fail(interrupted)
      await currentBuild(this.opts.gameDir)
      const latest = await this.latest(signal)
      await this.ledger.save({ ...state, latest, checkedAt: new Date().toISOString() })
      return this.snapshot()
    })
  }
  private async select(state: State, requested: string, signal?: AbortSignal) {
    if (pending(state)) fail(interrupted)
    const installed = await currentBuild(this.opts.gameDir)
    if (state.locked && (requested !== state.locked || installed !== state.locked))
      fail('Steam 构建已锁定，请先核实并解锁。')
    if (requested === installed) fail('当前已经是所选构建。')
    if (requested !== state.latest) fail('请先检查 Steam 公共分支并选择刚发现的构建。')
    const current = await this.ledger.active(state)
    if (current) await audit(this.opts.gameDir, current, signal)
    if (requested !== (await this.latest(signal))) fail('Steam 公共分支已变化，请重新检查。')
    return { installed, current }
  }
  async validate(input: SteamAction, signal?: AbortSignal): Promise<void> {
    await this.exclusively(async () => {
      const action = steamActionSchema.parse(input)
      const state = await this.ledger.read()
      if (pending(state) && action.type !== 'recover') fail(interrupted)
      signal?.throwIfAborted()
      switch (action.type) {
        case 'pin':
          await currentBuild(this.opts.gameDir)
          break
        case 'install':
          await this.select(state, action.build, signal)
          break
        case 'rollback':
          await this.ledger.rollbackPlan(state, action.id, signal)
          break
        case 'recover':
          await this.ledger.recoveryPlan(state, action.id)
          break
      }
    })
  }

  async run(input: SteamAction, isStopped: Stopped, progress: Report, signal?: AbortSignal): Promise<string> {
    return this.exclusively(async () => {
      const action = steamActionSchema.parse(input)
      const state = await this.ledger.read()
      signal?.throwIfAborted()
      if (pending(state) && action.type !== 'recover') fail(interrupted)
      if (action.type === 'pin') {
        const installed = await currentBuild(this.opts.gameDir)
        await this.ledger.save({ ...state, locked: action.locked ? installed : null })
        return action.locked ? '已锁定 Steam 构建 ' + installed + '。' : '已解除 Steam 构建锁。'
      }
      if (!(await isStopped())) fail('需要确认游戏已经停止。')
      if (action.type === 'recover') return this.ledger.recover(state, action.id, isStopped)
      if (action.type === 'rollback') {
        progress('核对当前构建及回退副本')
        const inverse = await this.ledger.rollbackPlan(state, action.id, signal)
        return this.ledger.promote(state, inverse, isStopped, progress, signal)
      }
      if (action.type !== 'install') fail('不支持该操作。')
      progress('重新核对公共分支、构建号与版本锁')
      const { installed, current } = await this.select(state, action.build, signal)
      const root = await folder(this.ledger.store, 'staging')
      const stage = await mkdtemp(path.join(root, 'app-'))
      let verified = false
      try {
        if (this.opts.demo) {
          progress('准备独立演示文件，不调用 SteamCMD')
          await demoFiles(stage, next)
        } else {
          progress('通过 SteamCMD 在独立目录下载并验证游戏')
          await invoke(this.opts, stage, signal)
        }
        progress('校验暂存安装清单与文件，逐项检查受保护目录')
        const after = await enumerate(stage, action.build, signal)
        verified = true
        const before = await baseline(this.opts.gameDir, after, current, signal)
        if (before.build !== installed) fail('下载期间原安装已变化，未替换文件。')
        return await this.ledger.promote(
          state,
          { before, after, source: stage, restores: null },
          isStopped,
          progress,
          signal
        )
      } finally {
        // Only the verified, unique staging tree created by this call is disposable.
        if (verified && path.dirname(stage) === root && /^app-[a-zA-Z0-9]{6}$/.test(path.basename(stage))) {
          await guardedCleanup(root, stage)
        }
      }
    })
  }
}

async function guardedCleanup(root: string, stage: string) {
  try {
    if (!(await stat(stage))?.isDirectory() || path.dirname(await realpath(stage)) !== (await realpath(root)))
      return
    await rm(stage, { recursive: true, force: true, maxRetries: 2 })
  } catch {
    // A held file must not undo or disguise an already committed update.
  }
}
