import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { HostSave } from '../../shared/host.js'
import { check, HostError, iso, missing, plainDirectory, publish, readText } from './io.js'
import {
  bridgeKey,
  bridgeSkewMs,
  integer,
  ready,
  serialize,
  signed,
  type BridgePaths,
  type Identity,
  type Row
} from './protocol.js'
import { snapshot } from './snapshot.js'

const names = ['dsv', 'server', 'moddsv'] as const
const saveName = '_lastexit_'
const requestTimeout = '等待游戏签名回执超时，结果未确认。请先核对游戏状态，勿重复执行。'

async function evidence(root: string) {
  await plainDirectory(root)
  return Promise.all(
    names.map(async ext => {
      const path = join(root, saveName + '.' + ext)
      try {
        const item = await lstat(path, { bigint: true })
        check(item.isFile() && item.nlink === 1n, '存档包含链接或异常文件。')
        return { bytes: item.size, ticks: item.mtimeNs / 100n + 621355968000000000n }
      } catch (error) {
        if (missing(error)) return { bytes: -1n, ticks: -1n }
        throw error
      }
    })
  )
}

async function verifySave(
  paths: BridgePaths,
  before: Awaited<ReturnType<typeof evidence>>,
  row: Row<'receipt'>
): Promise<HostSave> {
  check(
    row.saveName === saveName &&
      /^-?\d{1,19}$/u.test(row.saveTimeBefore) &&
      /^\d{1,19}$/u.test(row.saveTimeAfter) &&
      BigInt(row.saveTimeAfter) > BigInt(row.saveTimeBefore),
    '游戏保存计数没有推进。'
  )
  const now = await evidence(paths.saveDirectory)
  const members: string[] = []
  for (const [i, ext] of names.entries()) {
    const original = before[i]!
    const current = now[i]!
    const optional = ext === 'moddsv' && original.bytes === -1n && current.bytes === -1n
    const matches =
      current.bytes.toString() === row[`${ext}Bytes`] &&
      current.ticks.toString() === row[`${ext}WriteTimeUtcTicks`]
    check(matches && row[`${ext}Changed`] === String(!optional), '存档组与游戏签名回执不符。')
    if (optional) continue
    check(
      current.bytes > 0n && (original.bytes !== current.bytes || original.ticks !== current.ticks),
      '存档组缺件、为空或没有更新。'
    )
    members.push(saveName + '.' + ext)
  }
  return { saveName, members, savedAt: iso(integer(row.finishedAtUnixMs)) }
}

export async function request(
  paths: BridgePaths,
  proc: Identity,
  action: 'save' | 'stop' | 'kick-player',
  playerId?: string,
  signal?: AbortSignal
): Promise<HostSave | null> {
  signal?.throwIfAborted()
  const kick = action === 'kick-player'
  const kind = kick ? 'player-action-receipt' : action === 'save' ? 'receipt' : 'action'
  const requests = join(paths.bridgeDirectory, kick ? 'player-requests' : 'requests')
  const responses = join(paths.bridgeDirectory, kick ? 'player-responses' : 'receipts')
  await Promise.all([plainDirectory(requests), plainDirectory(responses)])
  const secret = await bridgeKey(paths)
  const target: Record<string, string> = {}
  if (kick) {
    const status = await snapshot(paths, proc)
    check(
      status.canKick && playerId && status.players?.some(player => player.id === playerId),
      '未核实目标连接或断开能力，已取消。请刷新玩家名单。'
    )
    const parts = playerId.split(':')
    target.sessionId = parts[0]!
    target.sessionPlayerId = parts[1]!
  }
  const before = action === 'save' ? await evidence(paths.saveDirectory) : null
  await ready(paths, proc, secret)
  const requestId = randomUUID()
  const created = Date.now()
  // Bridge caps an in-flight save or disconnect at min(30s, expires - claimed).
  // A short claim window would also shorten the actual operation deadline.
  const timeout = action === 'stop' ? 15_000 : 45_000
  const expires = created + timeout
  const payload = serialize(
    kick ? 'player-action' : 'request',
    {
      requestId,
      createdAtUnixMs: String(created),
      expiresAtUnixMs: String(expires),
      action,
      ...target,
      nonce: randomBytes(16).toString('hex')
    },
    secret
  )
  const pending = join(requests, requestId + '.request')
  const deadline = performance.now() + timeout
  await publish(pending, payload, signal)
  try {
    while (performance.now() < deadline) {
      signal?.throwIfAborted()
      let row
      try {
        await plainDirectory(responses)
        row = await signed(responses, kind, secret, requestId + '.receipt')
      } catch (error) {
        if (!missing(error)) throw error
        await delay(180, undefined, { signal })
        continue
      }
      const start = integer(row.startedAtUnixMs)
      const end = integer(row.finishedAtUnixMs)
      check(
        row.requestId === requestId &&
          row.action === action &&
          start >= created - bridgeSkewMs &&
          start <= expires &&
          end >= start &&
          end <= Date.now() + bridgeSkewMs,
        '回执与本次操作或有效时间不符。'
      )
      if (kick) {
        const receipt = row as Row<'player-action-receipt'>
        check(
          receipt.sessionId === target.sessionId && receipt.sessionPlayerId === target.sessionPlayerId,
          '断开回执对应其他连接。'
        )
      }
      const reason = /^[A-Z0-9_]{1,64}$/u.test(row.errorCode) ? row.errorCode : 'UNKNOWN'
      check(
        row.state === 'succeeded' && row.errorCode === 'NONE',
        '游戏未确认操作成功，返回 ' + reason + '。'
      )
      return before ? await verifySave(paths, before, row as Row<'receipt'>) : null
    }
    throw new HostError(requestTimeout)
  } catch (error) {
    // Only withdraw our unchanged, still-unclaimed file. A claimed action is never replayed.
    try {
      await plainDirectory(requests)
      if ((await readText(pending, 4096)) === payload) await unlink(pending)
    } catch {
      /* An already claimed request belongs to the game. */
    }
    throw error
  }
}
