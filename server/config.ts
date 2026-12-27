import { readFileSync, realpathSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { installedSite } from '../shared/site.js'
import { HostError } from './host/io.js'
import { PackageError } from './addons/files.js'
import { VaultError } from './vault/files.js'
import type { HostOptions, Settings } from '../shared/contracts.js'

const label = z
  .string()
  .trim()
  .min(1)
  .max(36)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const address = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine(s => {
    if (!/^(?:(?:wss?):\/\/)?(?:[a-z\d][a-z\d.-]*|\[[a-f\d:]+\])(?::\d{1,5})?$/i.test(s)) return false
    try {
      const uri = new URL(s.includes('://') ? s : 'wss://' + s)
      return uri.port !== '0' && !uri.hostname.includes('..') && !uri.hostname.endsWith('.')
    } catch {
      return false
    }
  })
export const settingsSchema = z.strictObject({
  name: label,
  address,
  seed: z.string().regex(/^(?:\d{8})?$/),
  backupMinutes: z
    .number()
    .int()
    .min(0)
    .max(10080)
    .refine(v => v === 0 || v >= 5),
  keep: z.number().int().min(1).max(500),
  lowDiskGB: z.number().int().min(1).max(10240),
  lowUps: z.number().int().min(1).max(240),
  restart: z.boolean()
})
const port = z.number().int().min(1024).max(65535)
const path = z
  .string()
  .min(1)
  .refine(v => isAbsolute(v) && !v.includes('\0'))
const pagePath = z.string().regex(/^\/(?:[a-z][a-z0-9_-]{0,39})?$/)
  .refine(value => !['/assets', '/api', '/healthz', '/socket'].includes(value))
export const webSchema = z.strictObject({
  consolePath: pagePath,
  playerPath: pagePath.nullable(),
  publicName: label.optional()
}).refine(site => site.consolePath !== site.playerPath, '管理入口和玩家入口不可相同。')
const schema = z.strictObject({
  web: webSchema.optional(),
  authorChecks: z.boolean().optional(),
  mode: z.literal('windows'),
  port,
  publicOrigin: z
    .string()
    .optional()
    .refine(s => {
      if (s === undefined) return true
      try {
        const u = new URL(s)
        return u.protocol === 'https:' && u.origin === s
      } catch {
        return false
      }
    }),
  adminUsername: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]{1,48}$/)
    .optional(),
  authenticatorKey: z
    .string()
    .regex(/^[\w-]{43}$/)
    .optional(),
  passwordHash: z.string().regex(/^scrypt-v1:[\w-]{22}:[\w-]{43}$/),
  dataDir: path,
  backupDir: path,
  packagesDir: path,
  lockFile: path,
  directZip: path.optional(),
  directSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  steam: z
    .strictObject({ executable: path, accountName: z.string().regex(/^[a-zA-Z0-9_]{1,64}$/) })
    .optional(),
  game: z.strictObject({
    root: path,
    saveDirectory: path,
    logFile: path,
    bridgeDirectory: path,
    bridgeSecretFile: path,
    startTaskName: z.string().regex(/^[\w .-]{1,120}$/)
  }),
  defaults: settingsSchema
})
export interface Config {
  port: number
  mode: 'demo' | 'windows'
  publicOrigin?: string
  web?: z.infer<typeof webSchema>
  authorChecks?: boolean
  adminUsername?: string
  authenticatorKey?: string
  passwordHash?: string
  dataDir: string
  backupDir: string
  gameDir: string
  packagesDir: string
  lockFile: string
  directZip?: string
  directSha256?: string
  defaults: Settings
  host: HostOptions
  steam?: { executable: string; accountName: string }
}
export function demoConfig(dataDir: string, httpPort = 13026): Config {
  const base = resolve(dataDir)
  return {
    mode: 'demo',
    port: port.parse(httpPort),
    dataDir: base,
    backupDir: resolve(base, 'archives'),
    gameDir: resolve(base, 'fixture'),
    packagesDir: resolve(base, 'packages'),
    lockFile: resolve(base, 'example-lock.json'),
    defaults: {
      name: '银河工坊',
      address: 'dyson.example.com',
      seed: '12345678',
      backupMinutes: 60,
      keep: 20,
      lowDiskGB: 5,
      lowUps: 30,
      restart: false
    },
    host: { mode: 'demo', saveDirectory: resolve(base, 'world') }
  }
}
const overlaps = (a: string, b: string) => {
  const diff = relative(a, b)
  return diff === '' || (!isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep))
}
export function assertLocalVolume(directory: string) {
  const reject = () => {
    throw new Error('数据库须放在服务主机的本地固定磁盘。')
  }
  if (/^[\\/]{2}/.test(directory)) reject()
  const canonical = realpathSync.native(directory)
  if (/^[\\/]{2}/.test(canonical)) reject()
  if (process.platform !== 'win32') return
  if (!process.env.SystemRoot || !/^[a-z]:\\/i.test(canonical)) reject()
  try {
    const ps = resolve(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const type = execFileSync(
      ps,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::Write([int][IO.DriveInfo]::new($env:DYSON_CHECK_VOLUME).DriveType)'
      ],
      {
        windowsHide: true,
        timeout: 10_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, DYSON_CHECK_VOLUME: canonical.slice(0, 3) }
      }
    ).trim()
    if (type !== '3') reject()
  } catch {
    reject()
  }
}
export function parseSettings(input: unknown) {
  const parsed = schema.safeParse(input)
  if (!parsed.success)
    throw new Error('请检查配置字段 ' + parsed.error.issues.map(i => i.path.join('.') || '根对象').join('、'))
  return parsed.data
}
// Preflight all supplied roots before following any path. Legacy operators may
// still opt into network storage outside the self-host wizard and diagnostics.
export function assertFixedPaths(paths: string[]) {
  if (paths.some(p => !isAbsolute(p) || /^[\\/]{2}/.test(p) || p.includes('\0')))
    throw new Error('只接受本机固定磁盘上的绝对路径。')
  if (process.platform !== 'win32') return
  if (!process.env.SystemRoot || paths.some(p => !/^[a-z]:[\\/]/i.test(p) || /[:*?"<>|]/.test(p.slice(3))))
    throw new Error('需要本机盘符路径。')
  const letters = [...new Set(paths.map(p => p[0]!.toUpperCase()))].join('')
  const ps = resolve(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  try {
    execFileSync(ps, ['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop';foreach($d in $env:DYSON_FIXED_DRIVES.ToCharArray()){if([IO.DriveInfo]::new([string]$d).DriveType -ne 'Fixed'){exit 1}}"
    ], {windowsHide:true, timeout:10000, stdio:'ignore', env:{...process.env, DYSON_FIXED_DRIVES:letters}})
  } catch { throw new Error('请确认所选目录均位于本机固定磁盘。') }
  for (const p of paths) {
    const absolute = resolve(p)
    if (absolute !== p || p.includes('/')) throw new Error('请使用规范的本机绝对路径。')
    let cursor = p.slice(0,3)
    for (const segment of p.slice(3).split('\\')) {
      if (!segment || /[ .]$/.test(segment)) throw new Error('请检查目录名称。')
      cursor = resolve(cursor,segment)
      const entry = lstatSync(cursor,{throwIfNoEntry:false})
      if (!entry) break
      if (entry.isSymbolicLink()) throw new Error('本机目录不允许链接。')
    }
  }
}
export function readConfig(file: string, fixedPathsOnly = false): Config {
  if (fixedPathsOnly) assertFixedPaths([file])
  const input = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  const { game, ...rest } = parseSettings(input)
  if (fixedPathsOnly) assertFixedPaths([
    rest.dataDir, rest.backupDir, rest.packagesDir, rest.lockFile, game.root, game.saveDirectory,
    game.logFile, game.bridgeDirectory, game.bridgeSecretFile,
    ...(rest.directZip ? [rest.directZip] : []), ...(rest.steam ? [rest.steam.executable] : [])
  ])
  if (!!rest.directSha256 !== !!rest.directZip) throw new Error('请同时设置直连 ZIP 和校验值，或同时省略。')
  if (/^[\\/]{2}/.test(rest.dataDir)) throw new Error('数据库须放在服务主机本地卷。')
  const roots = [
    rest.dataDir,
    rest.backupDir,
    game.saveDirectory,
    game.root,
    game.bridgeDirectory,
    rest.packagesDir
  ].map(v => {
    const stat = lstatSync(v, { throwIfNoEntry: false })
    if (!stat?.isDirectory() || stat.isSymbolicLink())
      throw new Error('请先创建并核对所有数据目录，不允许使用链接。')
    return realpathSync.native(v)
  })
  for (const [i, a] of roots.entries())
    for (const b of roots.slice(i + 1)) {
      if (overlaps(a, b) || overlaps(b, a))
        throw new Error('数据、游戏、存档、备份、模组包和桥接目录必须独立。')
    }
  assertLocalVolume(rest.dataDir)
  return { ...rest, web: rest.web ?? installedSite, gameDir: game.root, host: { mode: 'windows', ...game } }
}
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}
export function safeMessage(err: unknown) {
  // Only explicitly authored operator messages can enter the journal or API.
  if (
    err instanceof Problem ||
    err instanceof HostError ||
    err instanceof VaultError ||
    err instanceof PackageError
  ) {
    if (
      !/(?:[A-Z]:[\\/]|\\\\|file:|\/(?:etc|home|tmp)\/|(?:password|token|secret|密码|口令|密钥)\s*[:=：])/i.test(
        err.message
      )
    )
      return err.message.slice(0, 380)
  }
  return '操作未完成，请检查文件权限、可用空间及游戏连接后重试。'
}
