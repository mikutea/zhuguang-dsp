import { dirname } from 'node:path'
import type { HostLog } from '../../shared/host.js'
import { iso, plainDirectory, readBytes } from './io.js'

const secret =
  /pass(?:word|wd|phrase)?\b|secret|credential|token|cookie|authorization|auth\s*[:=]|bearer|(?:private|api|auth|player|access|bridge)[_. -]?key|hmac|口令|密码|密钥|令牌|(?:join|connect)\s+wss?:/iu
const fullTime = /^\[?(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d(?:[.,]\d{1,7})?)(Z|[+-]\d\d:?\d\d)?\]?(?:\s+|$)/u

export function sanitize(message: string) {
  const text = message.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '')
  if (secret.test(text)) return '已隐藏可能含有凭证的日志行'
  return text
    .slice(0, 4096)
    .replace(/(?:[A-Z]:[\\/]|\\\\|\/(?:home|users|var|etc|srv)\/).*/giu, '[路径]')
    .replace(/(?:https?|wss?|ftp):\/\/\S+|\b[^\s@]+@[^\s@]+\b/giu, '[地址]')
    .replace(
      /(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?|\[?(?:[a-f0-9]{0,4}:){2,7}[a-f0-9]{0,4}(?:%\w+)?\]?(?::\d+)?/giu,
      '[地址]'
    )
    .replace(
      /\b(?:[\w-]+\.)+(?:com|cn|net|org|top|xyz|io|lan|local|me|cloud|cc|site|fun|dev|app|gg|online)\b(?::\d+)?/giu,
      '[域名]'
    )
    .replace(/\b(?:[a-z0-9+/_-]{30,}={0,2}|\d{15,})\b/giu, '[标识]')
    .slice(0, 2048)
}

export function parseLog(raw: string): HostLog {
  const line = raw.replace(/\0/gu, '').trim()
  const match = fullTime.exec(line)
  let time: string | null = null
  if (match) {
    const day = match[1]!
    const value = Date.parse(day + 'T' + match[2]!.replace(',', '.') + (match[3] ?? ''))
    const midnight = Date.parse(day + 'T00:00:00Z')
    if (Number.isFinite(value) && Number.isFinite(midnight) && iso(midnight).startsWith(day))
      time = iso(value)
  }
  const body = time ? line.slice(match![0].length) : line
  const level = /\b(?:error|fatal|exception|critical)\b|错误|异常/iu.test(body)
    ? 'error'
    : /\bwarn(?:ing)?\b|警告/iu.test(body)
      ? 'warning'
      : 'info'
  return { time, level, message: sanitize(body) }
}

export async function readLogs(path: string): Promise<HostLog[]> {
  try {
    await plainDirectory(dirname(path))
    const { bytes, offset } = await readBytes(path, 512 * 1024, true)
    const lines = bytes.toString('utf8').replace(/\0/gu, '').split(/\r?\n/u)
    if (offset) lines.shift()
    return lines
      .filter(line => line.trim())
      .slice(-500)
      .reverse()
      .map(parseLog)
  } catch {
    throw new Error('无法读取游戏日志，请核对日志文件与读取权限。')
  }
}
