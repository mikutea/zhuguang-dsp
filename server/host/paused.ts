import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PauseEvidence } from '../../shared/host.js'
import { check, plainDirectory, readBytes } from './io.js'
import type { WindowsOptions } from './probe.js'
import { bridgeSkewMs, type Identity } from './protocol.js'
import { snapshot } from './snapshot.js'

// Check only the last lifecycle markers. Do not retain or log the text: it can include credentials.
async function markers(path: string, limit: number, pattern: RegExp, started: number, since: number) {
  await plainDirectory(dirname(path))
  const before = await lstat(path, { bigint: true })
  const time = Number(before.mtimeMs)
  check(time >= started && time <= since)
  const { bytes, offset } = await readBytes(path, limit, true)
  const after = await lstat(path, { bigint: true })
  check(
    after.isFile() &&
      after.nlink === 1n &&
      before.dev === after.dev &&
      before.ino === after.ino &&
      before.mtimeNs === after.mtimeNs &&
      before.size === after.size &&
      before.ctimeNs === after.ctimeNs
  )
  const lines = bytes
    .toString('utf8')
    .replace(/^\uFEFF/u, '')
    .split(/\r?\n/u)
  if (offset) lines.shift()
  return lines.map(line => line.trim()).filter(line => pattern.test(line))
}

export async function confirmPause(
  options: WindowsOptions,
  proc: Identity,
  since: number,
  after: number | null,
  signal?: AbortSignal
): Promise<PauseEvidence | null> {
  signal?.throwIfAborted()
  const cutoff = since - bridgeSkewMs
  if (!Number.isSafeInteger(cutoff) || proc.started >= cutoff) return null
  const bep = join(options.root, 'BepInEx')
  const [engine, plugin, configured] = await Promise.all([
    markers(options.logFile, 2 ** 20, /^GameMain\.[a-z]+\(/iu, proc.started, cutoff),
    markers(join(bep, 'LogOutput.log'), 2 ** 20, /AutoPauseEnabled\s*:/iu, proc.started, cutoff),
    markers(join(bep, 'config', 'nebula.cfg'), 256 * 1024, /^AutoPauseEnabled\s*=/iu, 0, cutoff)
  ])
  // The dedicated server calls Pause at world start. Nebula temporarily lets the
  // simulation run while players are present, so Pause alone is insufficient.
  if (
    engine.at(-1) !== 'GameMain.Pause()' ||
    !engine.slice(0, -1).includes('GameMain.Begin()') ||
    !/^\[Info\s*:\s*NebulaMultiplayerMod\]\s*>>\s*AutoPauseEnabled:\s*True$/u.test(plugin.at(-1) ?? '') ||
    configured.length !== 1 ||
    !/^AutoPauseEnabled\s*=\s*true$/iu.test(configured[0]!)
  )
    return null

  const current = await snapshot(options, proc)
  const frame = current.idleFrame
  if (
    !frame ||
    !current.bridgeReady ||
    current.players?.length !== 0 ||
    !current.events ||
    current.events.some(event => Date.parse(event.occurredAt) >= cutoff)
  )
    return null
  const now = Date.now()
  for (const t of [frame.metricsAt, frame.rosterAt]) {
    if (t > now + bridgeSkewMs || now - t > 5000 || (after !== null && t <= after)) return null
  }
  signal?.throwIfAborted()
  // The roster sequence changes every publication; only the event cursor signals activity.
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        proc.pid,
        proc.started,
        frame.rosterSession,
        frame.metricsSession,
        current.events.at(-1)?.sequence ?? 0
      ])
    )
    .digest('hex')
  return { pid: proc.pid, fingerprint, metricsAt: frame.metricsAt, rosterAt: frame.rosterAt }
}
