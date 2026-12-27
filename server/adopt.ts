import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { z } from 'zod'
import { assertLocalVolume, settingsSchema } from './config.js'

const location = z
  .string()
  .min(1)
  .refine(p => isAbsolute(p) && !/[\x00-\x1f]/.test(p))
// An allowlist deliberately omits login details, previous state, jobs and extra
// service settings. An administrator reviews the result before the first start.
const previous = z.object({
  mode: z.literal('windows'),
  port: z.number().int().positive(),
  game: z.object({
    root: location,
    saveDirectory: location,
    backupDirectory: location,
    logFile: location,
    bridgeDirectory: location,
    bridgeSecretFile: location,
    startTaskName: z.string().regex(/^[\w .-]{1,120}$/),
    serverName: z.string(),
    address: z.string()
  })
})

function contains(parent: string, item: string) {
  const sub = relative(parent, item)
  return !sub || (!isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep))
}

export function adoptSettings(file: string, out: string, data: string, passwordHash: string) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024)
    throw new Error('请输入普通的旧版配置文件。')
  let input: unknown
  try {
    input = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('旧版配置不是合法 JSON。')
  }
  const parsed = previous.safeParse(input)
  if (!parsed.success) throw new Error('仅支持含游戏路径、名称和地址的旧版 Windows 配置。')
  const { serverName, address, backupDirectory, ...game } = parsed.data.game
  const dataDir = resolve(data)
  const local = lstatSync(dataDir)
  if (!local.isDirectory() || local.isSymbolicLink())
    throw new Error('请先创建独立的本机数据目录，不可用目录联接。')
  assertLocalVolume(dataDir)
  if (readdirSync(dataDir).length) throw new Error('接入必须使用新的空数据库目录，旧面板数据保持原状。')
  const base = dirname(game.root)
  const packagesDir = join(base, 'packages')
  if (
    [game.root, game.saveDirectory, game.bridgeDirectory, backupDirectory, packagesDir].some(
      folder => contains(folder, out) || contains(folder, dataDir) || contains(dataDir, folder)
    ) ||
    contains(dataDir, file) ||
    contains(dataDir, out)
  )
    throw new Error('配置、数据库与游戏各目录须分开存放。')
  const defaults = settingsSchema.safeParse({
    name: serverName,
    address,
    seed: '',
    backupMinutes: 0,
    keep: 20,
    lowDiskGB: 5,
    lowUps: 30,
    restart: false
  })
  if (!defaults.success) throw new Error('旧版服务器名称或联机地址无法导入，请改用 init 后手工填写。')
  return {
    mode: 'windows',
    port: parsed.data.port === 13026 ? 13027 : 13026,
    passwordHash,
    dataDir,
    backupDir: backupDirectory,
    packagesDir,
    lockFile: join(base, 'config', 'mod-lock.json'),
    game,
    defaults: defaults.data
  }
}
