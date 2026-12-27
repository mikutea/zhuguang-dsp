import type { Host, HostSample, PauseEvidence } from '../shared/contracts.js'
import type { Journal, Policy } from './journal.js'
import type { Vault } from './vault/index.js'

const active = '_lastexit_'

function fresh(frame: PauseEvidence | null, pid: number, after: number) {
  const now = Date.now()
  return (
    !!frame &&
    frame.pid === pid &&
    /^[0-9a-f]{64}$/u.test(frame.fingerprint) &&
    [frame.rosterAt, frame.metricsAt].every(
      t => Number.isSafeInteger(t) && t > after && t <= now + 5000 && t >= now - 5000
    )
  )
}

/** Only called from a timer job inside the single game-operation queue.
 * Missing or conflicting evidence always falls back to a real save and verified backup. */
export async function unchangedIdleWorld(
  db: Journal,
  host: Host,
  sample: HostSample,
  vault: Vault,
  signal: AbortSignal
): Promise<Policy['idleCheck'] | null> {
  signal.throwIfAborted()
  try {
    const p = db.policy
    const copyAt = p.lastBackup
    const pid = sample.pid
    if (
      !host.pauseEvidence ||
      !pid ||
      !copyAt ||
      p.locked ||
      p.backupError ||
      p.cleanupError ||
      sample.state !== 'running' ||
      !sample.bridgeReady ||
      !sample.capabilities.save ||
      sample.currentSave !== active ||
      sample.playerCount !== 0 ||
      sample.players?.length !== 0 ||
      !sample.events ||
      sample.metrics.ups !== null ||
      sample.metrics.tps !== null ||
      !Number.isFinite(Date.parse(sample.sampledAt)) ||
      Math.abs(Date.now() - Date.parse(sample.sampledAt)) > 45_000
    )
      return null
    const started = db.timerStarted(copyAt)
    const previous = p.idleCheck?.copyAt === copyAt ? p.idleCheck : null
    const since = Date.parse(previous?.checkedAt ?? copyAt)
    if (
      started === null ||
      since < Date.parse(copyAt) ||
      sample.events.some(e => !(Date.parse(e.occurredAt) < started - 5000)) ||
      !db.emptySince(since)
    )
      return null

    const first = await host.pauseEvidence(started, null, signal)
    if (!first || !fresh(first, pid, started) || (previous && first.fingerprint !== previous.fingerprint))
      return null

    // An imported or manual snapshot with the same timestamp is not a timer receipt.
    const candidates = (await vault.listBackups()).filter(
      b => b.reason === 'scheduled' && b.saveName === active && b.createdAt === copyAt
    )
    const copy = candidates[0]
    if (
      !copy ||
      candidates.length !== 1 ||
      copy.status === 'invalid' ||
      (previous && previous.copyId !== copy.id)
    )
      return null

    // A player can join or a save can change during the comparison. Check both sources again.
    const confirm = host.pauseEvidence.bind(host)
    let confirmed = false
    const match = await vault.matchesScheduled(copy.id, copyAt, signal, async () => {
      const after = Math.max(Date.now(), first.rosterAt, first.metricsAt)
      const second = await confirm(started, after, signal)
      confirmed = !!second && fresh(second, pid, after) && second.fingerprint === first.fingerprint
      return confirmed
    })
    const current = db.policy
    if (
      !match ||
      !confirmed ||
      current.lastBackup !== copyAt ||
      current.locked ||
      current.backupError ||
      current.cleanupError ||
      !db.emptySince(since)
    )
      return null
    return { copyAt, copyId: copy.id, fingerprint: first.fingerprint, checkedAt: new Date().toISOString() }
  } catch {
    return null
  } finally {
    signal.throwIfAborted()
  }
}
