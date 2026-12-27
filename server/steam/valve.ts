import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { fail, safe, stat } from '../addons/files.js'

export const app = '1366540'
export const acf = 'steamapps/appmanifest_' + app + '.acf'
export const buildId = z.string().regex(/^[1-9]\d{0,17}$/)
export interface SteamClient {
  executable: string
  accountName: string
}
export interface SteamOptions {
  dataDir: string
  gameDir: string
  demo: boolean
  steam?: SteamClient
}
export type Stopped = () => Promise<boolean>
export type Report = (message: string) => void
interface Branch {
  [name: string]: string | Branch
}

function malformed(): never {
  fail('Steam 元数据不完整或含有歧义，请重新检查。')
}

/** Read the requested KeyValues root only. SteamCMD adds status lines around app_info_print. */
function values(input: string, root: 'AppState' | typeof app): Branch {
  const content = input.replace(/^\uFEFF/, '')
  const marker = new RegExp('^[\\t ]*"' + root + '"\\s*\\{', 'gmi')
  const found = [...content.matchAll(marker)]
  if (found.length !== 1) malformed()
  const first = found[0]!
  if (root === 'AppState' && content.slice(0, first.index).trim()) malformed()
  let offset = first.index! + first[0].length
  let tokens = 0
  function skip() {
    while (offset < content.length) {
      if (/\s/.test(content[offset]!)) {
        offset++
        continue
      }
      if (content.startsWith('//', offset)) {
        const next = content.indexOf('\n', offset)
        offset = next < 0 ? content.length : next + 1
        continue
      }
      break
    }
  }
  function quoted() {
    if (content[offset++] !== '"') malformed()
    let value = ''
    while (offset < content.length) {
      const ch = content[offset++]!
      if (ch === '"') return value
      if (ch === '\\') value += content[offset++] ?? ''
      else value += ch
      if (value.length > 262144) malformed()
    }
    return malformed()
  }
  function branch(depth: number): Branch {
    if (depth > 36) malformed()
    const node: Branch = Object.create(null)
    for (;;) {
      skip()
      if (content[offset] === '}') {
        offset++
        return node
      }
      if (++tokens > 150000) malformed()
      const name = quoted().toLowerCase()
      if (Object.hasOwn(node, name)) malformed()
      skip()
      if (content[offset] === '{') {
        offset++
        node[name] = branch(depth + 1)
      } else node[name] = quoted()
    }
  }
  const result = branch(0)
  if (root === 'AppState' && content.slice(offset).trim()) malformed()
  return result
}
function build(value: unknown) {
  const parsed = buildId.safeParse(value)
  if (!parsed.success) malformed()
  return parsed.data
}
export function installedBuild(input: string) {
  const state = values(input, 'AppState')
  if (state.appid !== app || state.stateflags !== '4')
    fail('Steam 游戏标识或安装状态不匹配，需完整安装戴森球计划。')
  return build(state.buildid)
}

function branchOf(value: Branch | string | undefined): Branch {
  if (!value || typeof value !== 'object') malformed()
  return value
}
const authError =
  /(?:password\s*[:?]|(?:user ?name|login|account ?name)\s*[:?]\s*$|enter\b[^\r\n]{0,30}password|steam\s*guard|two.factor|mobile\s+authenticat|confirm\s+(?:this\s+)?login|login (?:failure|failed)|failed to log|logged (?:out|in elsewhere)|invalid login|access denied|account logon denied|not logged on|no subscription|登录失败|验证码|请输入密码)/im
const authHelp = 'SteamCMD 需要已有授权，请在服务器上另行完成官方登录后重试。'
export function checkOutput(output: string, exitCode: number | null, mode: 'check' | 'install') {
  if (authError.test(output)) fail(authHelp)
  if (exitCode !== 0 || /(?:^|\r|\n)\s*(?:ERROR[!:]|Failed to|FAILED\b)/i.test(output)) {
    fail('SteamCMD 未成功完成操作，请检查授权、网络及本机空间。')
  }
  if (mode === 'install') {
    if (!/^\s*Success! App '1366540' fully installed\.\s*$/m.test(output))
      fail('未收到 SteamCMD 的完整安装回执。')
    return null
  }
  const data = values(output, app)
  if (data.appid !== undefined && data.appid !== app) malformed()
  const depots = branchOf(data.depots)
  const branches = branchOf(depots.branches)
  return build(branchOf(branches.public).buildid)
}

export function overlaps(a: string, b: string) {
  const under = (base: string, target: string) => {
    const diff = path.relative(base, target)
    return diff === '' || (!path.isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + path.sep))
  }
  return under(a, b) || under(b, a)
}
export function validateClient(input: SteamClient) {
  if (
    !path.isAbsolute(input.executable) ||
    /^[/\\]{2}/.test(input.executable) ||
    path.basename(input.executable).toLowerCase() !== 'steamcmd.exe' ||
    !/^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(input.accountName) ||
    /^anonymous$/i.test(input.accountName)
  ) {
    fail('请配置本机官方 SteamCMD 路径及已授权的账号名。')
  }
}

export async function invoke(opts: SteamOptions, stage: string | null, signal?: AbortSignal) {
  if (opts.demo || !opts.steam || process.platform !== 'win32') fail('没有配置 Windows SteamCMD 更新渠道。')
  const { executable, accountName } = opts.steam
  validateClient(opts.steam)
  const cwd = path.dirname(executable)
  const exe = await stat(await safe(cwd, 'steamcmd.exe'))
  if (!exe?.isFile() || !exe.size) fail('SteamCMD 程序不存在。')
  if (!(await stat(await safe(cwd, 'config', 'config.vdf')))?.isFile()) fail(authHelp)
  const steamDir = await realpath(cwd)
  if (
    overlaps(steamDir, await realpath(opts.gameDir)) ||
    overlaps(steamDir, await realpath(path.join(opts.dataDir, 'steam')))
  ) {
    fail('SteamCMD、游戏和更新目录必须分离。')
  }
  const args = stage
    ? ['+force_install_dir', stage, '+login', accountName, '+app_update', app, 'validate', '+quit']
    : ['+login', accountName, '+app_info_update', '1', '+app_info_print', app, '+quit']
  signal?.throwIfAborted()
  const deadline = AbortSignal.timeout(stage ? 15 * 60_000 : 90_000)
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
  // No shell or credential input. Never persist the raw transcript, including the account name.
  return new Promise<string | null>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = '',
      failure = ''
    const cancel = (message: string) => {
      if (failure) return
      failure = message
      child.kill()
    }
    const abort = () => cancel('SteamCMD 运行超时或操作被取消。')
    stop.addEventListener('abort', abort, { once: true })
    if (stop.aborted) abort()
    const capture = (chunk: Buffer) => {
      if (failure) return
      const text = chunk.toString('utf8')
      if (authError.test(output.slice(-256) + text)) return cancel(authHelp)
      if (output.length + text.length > 16 * 1024 ** 2) return cancel('SteamCMD 响应超出允许范围。')
      output += text
    }
    child.stdout.on('data', capture)
    child.stderr.on('data', capture)
    child.once('error', () => {
      stop.removeEventListener('abort', abort)
      reject(new Error('SteamCMD 无法启动，请核对可执行文件及本机权限。'))
    })
    child.once('close', code => {
      stop.removeEventListener('abort', abort)
      if (failure) return reject(new Error(failure))
      try {
        resolve(checkOutput(output, code, stage ? 'install' : 'check'))
      } catch (error) {
        reject(error)
      }
    })
  })
}
