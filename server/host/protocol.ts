import { createHmac, timingSafeEqual } from 'node:crypto'
import { dirname, join } from 'node:path'
import { check, plainDirectory, readText } from './io.js'

/** Wire field order is part of the signed Bridge protocol. */
const formats = {
  heartbeat: ['pluginVersion', 'processId', 'startedAtUnixMs', 'writtenAtUnixMs', 'state'],
  versions: ['processId', 'writtenAtUnixMs', 'game', 'nebula', 'bepinex', 'bridge'],
  players: [
    'sessionId',
    'writtenAtUnixMs',
    'sequence',
    'state',
    'truncated',
    'playerCount',
    'playersJsonB64'
  ],
  'player-events': [
    'sessionId',
    'processId',
    'writtenAtUnixMs',
    'firstSequence',
    'lastSequence',
    'eventCount',
    'eventsJsonB64'
  ],
  'player-actions': ['sessionId', 'processId', 'writtenAtUnixMs', 'state'],
  'player-latency': ['sessionId', 'processId', 'writtenAtUnixMs', 'samplesJsonB64'],
  metrics: ['sessionId', 'processId', 'writtenAtUnixMs', 'state', 'ups', 'tps', 'gameTick'],
  receipt: [
    'requestId',
    'action',
    'state',
    'startedAtUnixMs',
    'finishedAtUnixMs',
    'saveName',
    'saveTimeBefore',
    'saveTimeAfter',
    'dsvBytes',
    'dsvWriteTimeUtcTicks',
    'serverBytes',
    'serverWriteTimeUtcTicks',
    'moddsvBytes',
    'moddsvWriteTimeUtcTicks',
    'dsvChanged',
    'serverChanged',
    'moddsvChanged',
    'errorCode'
  ],
  action: ['requestId', 'action', 'state', 'startedAtUnixMs', 'finishedAtUnixMs', 'errorCode'],
  'player-action-receipt': [
    'requestId',
    'action',
    'sessionId',
    'sessionPlayerId',
    'state',
    'startedAtUnixMs',
    'finishedAtUnixMs',
    'errorCode'
  ],
  request: ['requestId', 'createdAtUnixMs', 'expiresAtUnixMs', 'action', 'nonce'],
  'player-action': [
    'requestId',
    'createdAtUnixMs',
    'expiresAtUnixMs',
    'action',
    'sessionId',
    'sessionPlayerId',
    'nonce'
  ]
} as const

type Kind = keyof typeof formats
const readLimits: Partial<Record<Kind, number>> = {
  'player-events': 196_608,
  players: 65_536,
  'player-latency': 16_384
}

export type Row<K extends Kind> = Record<(typeof formats)[K][number], string>
export interface BridgePaths {
  bridgeDirectory: string
  bridgeSecretFile: string
  saveDirectory: string
}
export interface Identity {
  pid: number
  started: number
}
// Unity takes this timestamp at the beginning of Update, before reading the queue.
export const bridgeSkewMs = 5_000

function wire(kind: Kind) {
  return 'DYSON_CONTROL_' + kind.toUpperCase().replaceAll('-', '_') + (kind === 'receipt' ? '_V3' : '_V1')
}

function mac(secret: string, values: string[]) {
  return createHmac('sha256', secret).update(values.join('\n')).digest()
}

export function serialize(kind: 'request' | 'player-action', fields: Record<string, string>, secret: string) {
  const keys = ['protocol', ...formats[kind]]
  const values = [wire(kind), ...formats[kind].map(key => fields[key]!)]
  check(values.every(v => v && !/[\0\r\n]/u.test(v)))
  return (
    keys.map((key, i) => key + '=' + values[i]).join('\n') +
    '\nhmac=' +
    mac(secret, values).toString('hex') +
    '\n'
  )
}

export async function signed<K extends Kind>(
  dir: string,
  kind: K,
  secret: string,
  name: string = kind
): Promise<Row<K>> {
  const text = await readText(join(dir, name), readLimits[kind] ?? 8192)
  const keys: string[] = ['protocol', ...formats[kind], 'hmac']
  const lines = text.replaceAll('\r\n', '\n').replace(/\n$/u, '').split('\n')
  check(lines.length === keys.length && !/[\0\r\ufeff]/u.test(lines.join('')))
  const values = lines.map((line, i) => {
    const prefix = keys[i] + '='
    check(line.startsWith(prefix) && line.length > prefix.length)
    return line.slice(prefix.length)
  })
  const digest = values.pop()!
  check(values[0] === wire(kind) && /^[a-f0-9]{64}$/u.test(digest))
  check(timingSafeEqual(Buffer.from(digest, 'hex'), mac(secret, values)), 'Bridge 签名无效。')
  return Object.fromEntries(formats[kind].map((key, i) => [key, values[i + 1]])) as Row<K>
}

export async function bridgeKey(paths: BridgePaths) {
  await Promise.all([plainDirectory(paths.bridgeDirectory), plainDirectory(dirname(paths.bridgeSecretFile))])
  const secret = (await readText(paths.bridgeSecretFile, 2048)).trim()
  check(secret.length >= 32 && secret.length <= 512 && !/[\r\n\0]/u.test(secret), 'Bridge 密钥格式无效。')
  return secret
}

export function integer(value: string) {
  check(/^(0|[1-9]\d*)$/u.test(value) && Number.isSafeInteger(Number(value)))
  return Number(value)
}

export function fresh(row: { writtenAtUnixMs: string; processId?: string }, identity: Identity) {
  const written = integer(row.writtenAtUnixMs)
  const age = Date.now() - written
  check(written >= identity.started && age >= -bridgeSkewMs && age <= 10_000, 'Bridge 采样已过期。')
  if (row.processId !== undefined) check(integer(row.processId) === identity.pid, '游戏进程已变更。')
}

export async function ready(paths: BridgePaths, identity: Identity, secret: string) {
  const beat = await signed(paths.bridgeDirectory, 'heartbeat', secret)
  fresh(beat, identity)
  check(
    beat.state === 'ready' && integer(beat.startedAtUnixMs) === identity.started,
    '游戏尚未就绪或进程已变更。'
  )
}
