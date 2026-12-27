import { createHmac, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AddonAction, ConfigField, ConfigView } from '../../shared/addons.js'
import { entries, fail, key, read, safe, safeName, sha } from './files.js'

const hidden =
  /pass(?:word|wd|phrase)?|(?:pw|pwd|pin|otp)\b|token|secret|credential|key|certificat|auth|webhook|bridge|api[ _-]?url|user(?:name|id)?|nickname|discord.?id|email|ngrok|lastip|host(?:name|port)|address|ip(?:v[46])?\b|endpoint|access|session|private|login|logout|directory|path|proxy|admin|verification|invite.?code|密码|密钥|口令|验证码|邀请码|令牌|地址|私钥|凭据|路径|密碼|金鑰/i
// A browser may compare opaque revisions but never sees a digest of the private source file.
const revisionKey = randomBytes(32)
export const configName = z
  .string()
  .regex(/^[a-z0-9_][a-z0-9_.-]{0,128}\.cfg$/i)
  .refine(n => safeName(n) && !hidden.test(n) && !/^BepInEx\.cfg$/i.test(n))
export const edits = z
  .array(
    z
      .object({
        section: z.string().max(128),
        key: z.string().min(1).max(128),
        value: z
          .string()
          .max(256)
          .regex(/^[^\x00-\x1f\x7f\u2028\u2029]*$/)
      })
      .strict()
  )
  .min(1)
  .max(128)
const decimal = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i
const integer = /^-?\d+$/
const flag = /^(?:true|false)$/i
const label = /^[\p{L}\p{N} _().-]{1,80}$/u

function validate(field: ConfigField, proposed: string) {
  const value = proposed.trim()
  if (field.options.length && !field.options.includes(value)) fail('此设置需要从可选值中选择。')
  if (field.type === 'boolean' && !flag.test(value)) fail('布尔值应为 true 或 false。')
  if (field.type === 'integer' || field.type === 'number') {
    const n = Number(value)
    if (
      !decimal.test(value) ||
      !Number.isFinite(n) ||
      (field.type === 'integer' && (!integer.test(value) || !Number.isSafeInteger(n))) ||
      (field.min !== null && n < field.min) ||
      (field.max !== null && n > field.max)
    ) {
      fail('数值类型或范围不正确。')
    }
  }
  return value
}

export async function listConfigs(gameDir: string) {
  const dir = await safe(gameDir, 'BepInEx', 'config')
  const names: string[] = []
  for (const name of await entries(dir)) {
    if (configName.safeParse(name).success) {
      await safe(dir, name)
      names.push(name)
    }
  }
  return names
}

/** Expose typed values only. No free-form strings, raw text, or comments leave this module. */
export async function parseConfig(gameDir: string, file: string) {
  if (!configName.safeParse(file).success) fail('无法编辑此配置。')
  const source = await safe(gameDir, 'BepInEx', 'config', file)
  const raw = await read(source, 512 * 1024)
  if (!raw) fail('配置不存在。')
  const bytes = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
  const lines = bytes.split(/(\r\n|\r|\n)/)
  const fields: ConfigField[] = []
  const locations = new Map<string, number>()
  const nameFor = (section: string, property: string) => key(JSON.stringify([section, property]))
  let section = '',
    comment = '',
    hiddenCount = 0
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i]!.replace(/^\uFEFF/, '').trim()
    if (line.startsWith('#') || line.startsWith(';')) {
      comment += '\n' + line
      continue
    }
    if (line.startsWith('[') && line.endsWith(']')) section = line.slice(1, -1).trim()
    const assignment = /^([^=]+?)\s*=\s*(.*)$/.exec(line)
    const info = comment
    comment = ''
    if (!assignment || line.startsWith('[')) continue
    const property = assignment[1]!.trim(),
      value = assignment[2]!.trim()
    const id = nameFor(section, property)
    if (locations.has(id)) fail('配置含重复字段，无法安全修改。')
    locations.set(id, i)
    if (hidden.test(section + ' ' + property) || !label.test(property) || (section && !label.test(section))) {
      hiddenCount++
      continue
    }
    const declared = /Setting type:\s*([a-z0-9]+)/i.exec(info)?.[1]?.toLowerCase()
    const options =
      /Acceptable values:\s*([^\r\n]+)/i
        .exec(info)?.[1]
        ?.split(',')
        .map(x => x.trim()) ?? []
    const limits = /Acceptable value range:\s*From\s+(\S+)\s+to\s+(\S+)/i.exec(info)
    const kind =
      declared === 'single' || declared === 'double' || declared === 'decimal'
        ? 'number'
        : flag.test(value)
          ? 'boolean'
          : integer.test(value)
            ? 'integer'
            : decimal.test(value)
              ? 'number'
              : 'string'
    const field: ConfigField = {
      key: property,
      section,
      value,
      type: kind,
      options,
      min: limits ? Number(limits[1]) : null,
      max: limits ? Number(limits[2]) : null
    }
    if (
      (kind === 'string' && !options.includes(value)) ||
      options.some(o => !label.test(o)) ||
      (limits && (!Number.isFinite(field.min) || !Number.isFinite(field.max))) ||
      (declared === 'string' && !options.length) ||
      value.length > 80
    ) {
      hiddenCount++
      continue
    }
    try {
      validate(field, value)
    } catch {
      hiddenCount++
      continue
    }
    fields.push(field)
  }
  const digest = sha(raw)
  const revision = createHmac('sha256', revisionKey).update(file).update('\0').update(raw).digest('hex')
  const view: ConfigView = { file, revision, fields, hidden: hiddenCount }
  function update(action: Extract<AddonAction, { type: 'config' }>) {
    if (action.revision !== view.revision) fail('配置已更改，请重新打开后核对。')
    const used = new Set<string>()
    for (const change of action.changes) {
      const field = fields.find(f => f.key === change.key && f.section === change.section)
      const id = nameFor(change.section, change.key),
        index = locations.get(id)
      if (!field || used.has(id) || index === undefined) fail('不允许编辑隐藏、重复或未知字段。')
      used.add(id)
      const value = validate(field, change.value)
      lines[index] = lines[index]!.replace(/^([^=]+=\s*).*$/, (_, prefix: string) => prefix + value)
    }
    const result = Buffer.from(lines.join(''))
    if (sha(result) === digest) fail('没有发生配置更改。')
    return result
  }
  return { view, update, digest }
}
