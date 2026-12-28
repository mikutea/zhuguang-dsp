import { get } from 'node:http'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { version } from '../../shared/contracts.js'
import { communityRelease } from '../../shared/site.js'
import type { Config } from '../config.js'
import { compareVersions } from './stable.js'
import { safe } from '../addons/files.js'
import {
  inspectSlot,
  loadSelection,
  saveSelection,
  toVersion,
  workingDir,
  type Selection,
  type Slot
} from './slots.js'

type Channel = 'managed' | 'portable'
type Boot = { selection: Selection; channel: Channel; recovery: boolean }
export interface Runtime extends Boot {
  active: boolean
  onActive?: () => Promise<void>
  switchTo: (target: Slot | null) => void
}
type End = { target: Slot | null } | null
class InterruptedPanel extends Error {}

export function releaseChannel(config: Config, root: string) {
  if (
    !communityRelease ||
    !isMainThread ||
    config.mode !== 'windows' ||
    !existsSync(join(root, 'release-manifest.json'))
  )
    return null
  return existsSync(join(root, 'runtime', 'node.exe')) ? 'portable' : 'managed'
}

export function panelWorker(close: () => Promise<void>): Runtime | undefined {
  const port = parentPort
  if (isMainThread || !port) return
  let ending = false
  async function end(next: End) {
    if (ending) return
    ending = true
    try {
      await close()
      port!.postMessage({ type: 'closed', next })
    } catch {
      process.exitCode = 1
    } finally {
      port!.close()
    }
  }
  port.on('message', event => {
    if (event === 'shutdown') void end(null)
  })
  return { ...(workerData as Boot), active: false, switchTo: target => void end({ target }) }
}

export function workerListening(runtime: Runtime, enable: () => void) {
  const port = parentPort!
  port.on('message', event => {
    if (event !== 'activate' || runtime.active) return
    runtime.active = true
    enable()
  })
  port.postMessage({ type: 'listening', version })
}

async function check(config: Config, expected: string) {
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    get(
      {
        hostname: '127.0.0.1',
        port: config.port,
        path: '/healthz',
        agent: false,
        headers: {
          Host: config.publicOrigin ? new URL(config.publicOrigin).host : '127.0.0.1:' + config.port
        },
        signal: AbortSignal.timeout(5000)
      },
      response => {
        const chunks: Buffer[] = []
        let total = 0
        response.on('error', reject)
        response.on('data', (data: Buffer) => {
          if ((total += data.length) > 4096) return response.destroy(new Error('控制台响应异常。'))
          chunks.push(data)
        })
        response.on('end', () => {
          if (response.statusCode !== 200) reject(new Error('控制台未就绪。'))
          else resolve(Buffer.concat(chunks))
        })
      }
    ).once('error', reject)
  })
  const health = JSON.parse(bytes.toString('utf8'))
  if (health.ready !== true || health.version !== expected) throw new Error('控制台未就绪。')
}

// Retain the original Windows task and PID. Exactly one worker holds the port,
// journal and host lock. A failed trial cannot advance the durable selection.
export async function supervise(config: Config, file: string, root: string, channel: Channel) {
  const area = await workingDir(config.dataDir)
  const mutex = new DatabaseSync(await safe(area, 'supervisor.sqlite'))
  let current: Worker | undefined
  let stopping = false
  const stop = () => {
    stopping = true
    current?.postMessage('shutdown')
  }
  const run = async (boot: Boot, commit: boolean) => {
    const ref = boot.selection.active
    const entry = ref ? (await inspectSlot(area, ref)).entry : join(root, 'dist', 'server', 'index.js')
    if (stopping) return null
    return new Promise<End>((resolve, reject) => {
      const worker = (current = new Worker(entry, {
        workerData: boot,
        argv: ['--config', file],
        execArgv: []
      }))
      let committed = false,
        closed = false,
        probing = false,
        failed = false
      let next: End = null
      const fail = () => {
        if (failed) return
        failed = true
        if (!committed) void worker.terminate()
      }
      const timer = setTimeout(fail, 90_000)
      worker.on('message', async message => {
        if (message.type === 'closed') {
          closed = true
          next = message.next
          return
        }
        if (message.type !== 'listening' || probing || failed || stopping) return
        probing = true
        try {
          if (message.version !== toVersion(ref)) throw new Error('版本不匹配。')
          await check(config, message.version)
          if (failed || stopping || closed) return
          clearTimeout(timer)
          if (commit) await saveSelection(area, boot.selection)
          committed = true
          worker.postMessage('activate')
        } catch {
          fail()
        }
      })
      worker.once('error', fail)
      worker.once('exit', code => {
        clearTimeout(timer)
        current = undefined
        if (stopping) return resolve(null)
        if (committed && closed && code === 0) return resolve(next)
        reject(committed ? new InterruptedPanel('面板服务意外退出。') : new Error('新面板未通过启动检查。'))
      })
    })
  }
  try {
    mutex.exec('BEGIN EXCLUSIVE')
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    const saved = await loadSelection(area)
    let good: Selection = saved
    let choice: Selection = saved
    let recovery = false
    let trial = false
    while (!stopping) {
      let end: End
      try {
        end = await run({ selection: choice, channel, recovery }, trial || recovery)
      } catch (error) {
        // Only a failed startup is eligible for automatic fallback. Never relaunch
        // a live process that went down in the middle of an operator's task.
        if (recovery || error instanceof InterruptedPanel || (!trial && !choice.active)) throw error
        const previous = trial ? good.active : choice.previous
        choice = {
          base: version,
          active: previous,
          previous: trial ? good.previous : null,
          failed: toVersion(choice.active)
        }
        recovery = true
        trial = false
        continue
      }
      if (!end || stopping) break
      good = choice
      const target = end.target
      const rollback =
        JSON.stringify(target) === JSON.stringify(good.previous) &&
        compareVersions(toVersion(target), toVersion(good.active)) < 0
      if (!rollback && (!target || compareVersions(target.version, toVersion(good.active)) <= 0))
        throw new Error('未选择有效的新版本。')
      choice = { base: version, active: target, previous: good.active, failed: null }
      trial = true
      recovery = false
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    mutex.close()
  }
}
