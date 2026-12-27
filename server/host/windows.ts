import { lstat, statfs } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Host, HostMetrics, HostSave } from '../../shared/host.js'
import { request } from './actions.js'
import { check, HostError, iso, missing, plainDirectory } from './io.js'
import { readLogs } from './logs.js'
import { ProbeReadError, type Probe, type Reading, type WindowsOptions } from './probe.js'
import { bridgeKey, ready, type Identity } from './protocol.js'
import { confirmPause } from './paused.js'
import { snapshot, unavailable } from './snapshot.js'

function same(a: Identity | null, b: Identity | null): boolean {
  return !!a && !!b && a.started === b.started && a.pid === b.pid
}

export function rates(last: Reading | null, reading: Reading | null) {
  const delta: Pick<
    HostMetrics,
    'cpuPercent' | 'networkReceiveBytesPerSecond' | 'networkSendBytesPerSecond'
  > = { cpuPercent: null, networkReceiveBytesPerSecond: null, networkSendBytesPerSecond: null }
  if (!last || !reading || reading.at <= last.at || reading.at - last.at > 300_000) return delta
  const elapsed = reading.at - last.at
  const p = reading.proc
  if (last.proc && p && same(last.proc, p) && last.cores === reading.cores && p.cpuMs >= last.proc.cpuMs) {
    delta.cpuPercent = Math.min(
      100,
      Math.round((1000 * (p.cpuMs - last.proc.cpuMs)) / elapsed / reading.cores) / 10
    )
  }
  if (!reading.network?.length || !last.network?.length || last.network.length !== reading.network.length)
    return delta
  const previous = new Map(last.network.map(item => [item.id, item]))
  let rx = 0
  let tx = 0
  for (const item of reading.network) {
    const prior = previous.get(item.id)
    if (!prior || item.rx < prior.rx || item.tx < prior.tx) return delta
    rx += item.rx - prior.rx
    tx += item.tx - prior.tx
    previous.delete(item.id)
  }
  if (!previous.size) {
    delta.networkReceiveBytesPerSecond = Math.round((1000 * rx) / elapsed)
    delta.networkSendBytesPerSecond = Math.round((1000 * tx) / elapsed)
  }
  return delta
}

async function protect<T>(fn: () => Promise<T>, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
    return await fn()
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof HostError) throw error
    throw new HostError('无法核对宿主文件或 Bridge 回执，请检查配置、权限与游戏状态后再操作。')
  }
}

/** The only test seam is a local process observation. All Bridge I/O still goes through the wire protocol. */
export function createWindows(options: WindowsOptions, probe: Probe): Host {
  let previous: Reading | null = null
  let lastSave: { identity: Identity; value: HostSave } | null = null
  let protectedPid: Identity | null = null

  async function inspect(start = false, signal?: AbortSignal, checkTask?: boolean) {
    await plainDirectory(options.saveDirectory)
    const demo = await lstat(join(options.saveDirectory, '.dyson-fixture-v1.json')).catch(error => {
      if (!missing(error)) throw error
      return null
    })
    check(!demo, 'Windows 宿主拒绝使用演示存档目录。')
    return probe(start, signal, checkTask)
  }

  async function requireProcess(signal?: AbortSignal) {
    const { proc } = await inspect(false, signal)
    check(proc, '游戏当前未运行。')
    return proc
  }

  return {
    async sample(signal) {
      signal?.throwIfAborted()
      const obs = await inspect(false, signal).catch(() => null)
      signal?.throwIfAborted()
      const p = obs?.proc ?? null
      const bridge = obs ? await snapshot(options, p) : unavailable()
      const disk = obs ? await statfs(options.saveDirectory).catch(() => null) : null
      // The existing launcher waits for DSPGAME.exe. There can be no game process
      // briefly while the task is starting or cleaning up after a graceful quit.
      const transitioning = !p && (obs?.taskBusy || obs?.legacyRestore)
      const players = obs && !p && !transitioning ? [] : bridge.players
      const start =
        !!obs?.taskReady &&
        obs.taskManaged &&
        !transitioning &&
        obs.steamSession &&
        obs.bridgeBound &&
        !p &&
        (await bridgeKey(options).then(
          () => true,
          () => false
        ))
      const confirmed = same(p, lastSave?.identity ?? null) ? lastSave?.value : null
      const delta = rates(previous, obs)
      signal?.throwIfAborted()
      if (!obs || !previous || obs.at > previous.at) previous = obs
      return {
        source: 'windows',
        sampledAt: iso(obs?.at ?? Date.now()),
        state: !obs || transitioning ? 'unknown' : p ? 'running' : 'stopped',
        pid: p?.pid ?? null,
        bridgeReady: bridge.bridgeReady,
        uptimeSeconds: p && obs ? Math.max(0, Math.floor((obs.at - p.started) / 1000)) : null,
        currentSave: confirmed?.saveName ?? p?.save ?? null,
        lastSavedAt: confirmed?.savedAt ?? null,
        players,
        playerCount: players?.length ?? null,
        events: bridge.events,
        versions: bridge.versions,
        metrics: {
          ...delta,
          memoryBytes: p?.memory ?? null,
          totalMemoryBytes: totalmem(),
          diskFreeBytes: disk ? disk.bavail * disk.bsize : null,
          ups: bridge.ups,
          tps: bridge.tps
        },
        capabilities: {
          start,
          save: bridge.bridgeReady,
          stop: bridge.bridgeReady,
          playerActions: bridge.canKick
        }
      }
    },
    async pauseEvidence(since, after, signal) {
      // Wait for a genuinely new pair of signed publications after the file comparison.
      if (after !== null) await delay(2400, undefined, { signal })
      const state = await inspect(false, signal)
      if (!state.proc || state.proc.save !== '_lastexit_' || state.legacyRestore) return null
      return confirmPause(options, state.proc, since, after, signal)
    },
    logs: () => readLogs(options.logFile),
    assertRestartable: signal =>
      protect(async () => {
        const { proc, taskManaged, steamSession, bridgeBound, legacyRestore } = await inspect(
          false,
          signal,
          true
        )
        check(
          proc && taskManaged && !legacyRestore,
          '无法核实当前实例的受管启动任务、启动存档或读取权限，已取消停服。'
        )
        check(steamSession, '未核实游戏账户同一会话的 Steam 客户端，已取消停服。')
        check(bridgeBound, '无法核对已安装的 Bridge 与当前存档和控制目录，已取消停服。')
        await ready(options, proc, await bridgeKey(options))
      }, signal),
    start: signal =>
      protect(async () => {
        const first = await inspect(false, signal)
        if (first.proc) {
          await ready(options, first.proc, await bridgeKey(options))
          return
        }
        check(
          first.taskReady &&
            first.taskManaged &&
            !first.taskBusy &&
            first.steamSession &&
            first.bridgeBound &&
            !first.legacyRestore,
          '未找到与当前游戏和存档匹配且 Steam 会话就绪的受管启动任务。'
        )
        await bridgeKey(options)
        protectedPid = null
        await inspect(true, signal)
        const until = performance.now() + 600_000
        let candidate: Identity | null = null
        while (performance.now() < until) {
          const { proc } = await inspect(false, signal)
          check(!candidate || same(candidate, proc), '启动中的进程已退出或被替换，请检查游戏日志。')
          if (proc) {
            candidate = proc
            const ok = await bridgeKey(options)
              .then(key => ready(options, proc, key))
              .then(
                () => true,
                () => false
              )
            if (ok) return
          }
          await delay(1800, undefined, { signal })
        }
        throw new HostError('启动后未收到该进程的就绪心跳，请核对 Steam 会话、Bridge 和游戏日志。')
      }, signal),
    save: signal =>
      protect(async () => {
        protectedPid = null
        const proc = await requireProcess(signal)
        const value = await request(options, proc, 'save', undefined, signal)
        check(value && same(proc, await requireProcess(signal)), '保存后实例发生变化，请核对实际存档。')
        lastSave = { identity: proc, value }
        protectedPid = proc
        return { ...value, members: [...value.members] }
      }, signal),
    stop: signal =>
      protect(async () => {
        const { proc } = await inspect(false, signal)
        check(proc, '退出请求发出前游戏已停止，未取得签名回执。')
        check(same(protectedPid, proc), '请先保存当前实例并保留备份，再请求退出。')
        protectedPid = null
        await request(options, proc, 'stop', undefined, signal)
        const until = performance.now() + 90_000
        // The stop receipt is authenticated. Retry one failed read during exit,
        // never the stop command. A missing reading cannot prove a safe exit.
        let interrupted = false
        while (performance.now() < until) {
          let next: Reading
          try {
            next = await inspect(false, signal)
          } catch (error) {
            signal?.throwIfAborted()
            if (!(error instanceof ProbeReadError)) throw error
            if (interrupted)
              throw new HostError('游戏已确认退出请求，但仍无法核实进程。请刷新状态后核对，勿重复停服。')
            interrupted = true
            await delay(1100, undefined, { signal })
            continue
          }
          if (!next.proc && !next.taskBusy) {
            check(!interrupted || (next.taskManaged && !next.legacyRestore),
              '游戏已确认退出请求，但无法核实启动任务的收尾状态。请刷新状态后核对。')
            return
          }
          check(!next.proc || same(proc, next.proc), '退出后检测到其他游戏实例，请人工核对状态。')
          await delay(1100, undefined, { signal })
        }
        throw new HostError('游戏已确认退出请求，但进程或启动任务仍未结束，未强制终止。')
      }, signal),
    kick: (id, signal) =>
      protect(async () => {
        const proc = await requireProcess(signal)
        await request(options, proc, 'kick-player', id, signal)
        check(same(proc, await requireProcess(signal)), '游戏进程已改变，无法确认本次断开。')
      }, signal)
  }
}
