import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { hashPassword } from './auth.js'
import { parseSettings, readConfig } from './config.js'
import { plainDirectory } from './host/io.js'

export const setupHelp = [
  'setup --home 新私有目录 --game 游戏目录 --saves 存档目录 --name 服务器名称 --address 玩家连接地址',
  '      [--origin https://play.example.com] [--console /] [--join /join] [--device-gate]',
  '      [--port 13026] [--admin admin] [--task Dyson-Game-Start] [--seed 八位种子] [--apply]',
  '默认只预览。使用绝对路径，新私有目录的上级须已存在。不会启动程序、建立游戏任务或改动存档。'
].join('\n')
const string = { type: 'string' } as const, flag = { type: 'boolean' } as const
function options(args: string[]) {
  try {
    const { values, tokens } = parseArgs({ args, tokens: true, options: {
      home: string, game: string, saves: string, name: string, address: string, origin: string,
      console: string, join: string, port: string, admin: string, task: string, seed: string,
      'device-gate': flag, apply: flag
    } })
    const names = tokens.flatMap(t => t.kind === 'option' ? [t.name] : [])
    if (new Set(names).size !== names.length || !values.home || !values.game || !values.saves ||
        !values.name || !values.address || (values.port !== undefined && !/^[1-9]\d{3,4}$/.test(values.port))) throw Error()
    return { ...values, home: values.home, game: values.game, saves: values.saves }
  } catch { throw new Error(setupHelp) }
}

function local(path: string) {
  const bad = '请使用本地规范绝对路径，禁止根目录、相对段、网络目录和特殊文件名。'
  if (!isAbsolute(path) || path === parse(path).root || path !== resolve(path) ||
      /^[\\/]{2}/.test(path) || /[\u0000-\u001f]/.test(path)) throw new Error(bad)
  if (process.platform === 'win32' && (!/^[a-z]:\\/i.test(path) || path.length > 195 ||
    /[:*?"<>|/%]/.test(path.slice(3)) || path.slice(3).split('\\')
      .some(p => /[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)))) throw new Error(bad)
}
function contains(a: string, b: string) {
  const diff = relative(a, b)
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep)
}

// All arguments are data in a restricted environment. No command is formed from operator input.
// Create the private folder under a random name with its ACL in place, then move it on the
// same volume. Directory.Move refuses an existing destination even if it is an empty folder.
const protect = String.raw`
$ErrorActionPreference='Stop'
foreach($volume in $env:DSP_VOLUMES.Split('|')){
  $drive=[IO.DriveInfo]::new($volume)
  if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') {throw 'volume'}
}
if ($env:DSP_NEW_HOME) {
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true,$false)
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  foreach($s in @($sid,'S-1-5-18','S-1-5-32-544')){
    $who=[Security.Principal.SecurityIdentifier]::new($s)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      $who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  }
  $parent=[IO.Path]::GetDirectoryName($env:DSP_NEW_HOME)
  $tmp=[IO.Path]::Combine($parent, [Guid]::NewGuid().ToString('N'))
  $null=[IO.Directory]::CreateDirectory($tmp,$acl)
  try {
    if(![IO.Directory]::GetAccessControl($tmp).AreAccessRulesProtected){throw 'acl'}
    [IO.Directory]::Move($tmp,$env:DSP_NEW_HOME)
  } catch {
    [IO.Directory]::Delete($tmp,$false)
    throw
  }
}
`
function privateHome(paths: string[], create: boolean) {
  if (process.platform !== 'win32') {
    if (create) mkdirSync(paths[0], { mode: 0o700 })
    return
  }
  if (!process.env.SystemRoot) throw Error('找不到 Windows 系统目录。')
  const root = process.env.SystemRoot
  try {
    execFileSync(join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', protect], {
        windowsHide: true, timeout: 15000, stdio: 'ignore',
        env: { SystemRoot: root, WINDIR: root, DSP_NEW_HOME: create ? paths[0] : '',
          DSP_VOLUMES: [...new Set(paths.map(p => parse(p).root))].join('|') }
      })
  } catch { throw Error('请使用可写的本机固定 NTFS 卷、全新目录，并检查当前账户权限。') }
}
const source = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../' : '../../',import.meta.url))

export async function setup(args: string[], pass?: string, interactive = false) {
  const o = options(args)
  const { home, game, saves, origin } = o
  const dirs = [home,game,saves]
  dirs.forEach(local)
  if (process.platform === 'win32' && (game.length > 183 || home.length > 177))
    throw Error('为 Bridge 工作目录预留空间，游戏路径最长 183 字符，私有目录最长 177 字符。')
  if (process.platform === 'win32' && /[;$,]/.test(game))
    throw Error('请勿在游戏目录中使用分号、美元符号或逗号，避免影响 Bridge 编译。')
  if (o.join !== undefined && !origin) throw Error('开启玩家入口前请配置 HTTPS 来源。')
  if (o['device-gate'] && !origin) throw Error('启用个人验证前请配置 HTTPS 来源。')
  if (origin && (!/^https:\/\/[a-z0-9.-]+(?::[1-9]\d{0,4})?$/.test(origin) ||
      !origin.includes('.') || /^[0-9.]+$/.test(origin.slice(8).split(':')[0]) ||
      origin.slice(8).split(':')[0].split('.').some(p=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))))
    throw Error('请使用小写的 HTTPS 域名和可选非默认端口，不含路径。')
  if (o.task !== undefined && (!/^[a-z0-9_.-][a-z0-9_. -]{0,119}$/i.test(o.task) ||
    /[. ]$/.test(o.task) || /^Dyson Control Next$/i.test(o.task))) throw Error('请使用独立的游戏任务名。')
  await Promise.all([dirname(home),game,saves].map(plainDirectory))
  if (lstatSync(home,{throwIfNoEntry:false})) throw Error('目标私有目录已存在，不会覆盖或接管。')
  const roots = [join(realpathSync.native(dirname(home)), parse(home).base),
    realpathSync.native(game), realpathSync.native(saves),realpathSync.native(source)]
  for (const [index, a] of roots.entries()) {
    if (roots.slice(index + 1).some(b => contains(a,b)||contains(b,a)))
      throw Error('私有目录、程序、游戏和存档必须互相独立。')
  }
  const config = parseSettings({
    mode:'windows', port:Number(o.port ?? '13026'), publicOrigin:origin, authorChecks:!!origin,
    web: {consolePath:o.console ?? '/', playerPath:o.join ?? null, publicName:o.name},
    adminUsername: o.admin ?? 'admin',
    passwordHash:'scrypt-v1:'+'-'.repeat(22)+':'+'-'.repeat(43),
    dataDir: join(home,'Data'), backupDir:join(home,'Backups'), packagesDir:join(home,'Packages'),
    lockFile:join(home,'mod-lock.json'),
    game:{root:game,saveDirectory:saves,logFile:join(home,'Logs','game.log'),
      bridgeDirectory:join(home,'Bridge'),bridgeSecretFile:join(home,'Private','bridge.key'),
      startTaskName:o.task ?? 'Dyson-Game-Start'},
    defaults:{name:o.name,address:o.address,seed:o.seed ?? '',backupMinutes:0,keep:20,
      lowDiskGB:5,lowUps:30,restart:false}
  })
  if (origin && new URL(origin).hostname !== config.defaults.address.toLowerCase())
    throw Error('自建直连要求玩家连接地址与 HTTPS 来源使用同一纯域名。端口仅填在来源中。')
  const plan = [
    '创建受限私有目录、配置、数据库目录、备份目录、Bridge、日志和模组仓库。',
    '管理端仅监听回环端口 ' + config.port + '，自动备份及自动重启初始关闭。',
    origin ? '启用作者更新自动检查，不会自动安装。' : '关闭作者更新自动检查。仅在手动选择下载或在线检查时访问模组来源。',
    o.join ? '启用玩家申请和下载入口，需另行配置反向代理与启动器。' : '关闭公开申请和下载。',
    o['device-gate'] ? '准备独立入服密钥，须配套安装 Access 和 Entry 后再开服。' : '未启用游戏层个人验证，启动器邀请不会单独限制进房。'
  ]
  if (!o.apply) {
    privateHome(dirs, false)
    return {plan, applied:false}
  }
  if (!pass && !interactive) throw Error('请使用交互终端或通过 DYSON_NEW_PASSWORD 临时提供密码。')
  const password = pass || randomBytes(24).toString('base64url')
  const secured = { ...config, passwordHash: await hashPassword(password),
    authenticatorKey:randomBytes(32).toString('base64url') }
  privateHome(dirs, true)
  await plainDirectory(home)
  for (const path of [config.dataDir, config.backupDir, config.packagesDir,
    config.game.bridgeDirectory,dirname(config.game.logFile)]) mkdirSync(path,{mode:0o700})
  if (o['device-gate']) {
    const gate = join(config.dataDir,'game-entry')
    mkdirSync(gate,{mode:0o700})
    writeFileSync(join(gate,'broker.key'), randomBytes(32),{flag:'wx',mode:0o600})
  }
  const path = join(home,'control.config.json')
  writeFileSync(path, JSON.stringify(secured,null,2)+'\n',{flag:'wx',mode:0o600})
  readConfig(path)
  return {plan, applied:true, generated:pass ? undefined : password}
}
