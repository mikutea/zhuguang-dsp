import { createPrivateKey, createPublicKey } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { defaults } from '../shared/site.js'
import { clientArchive, unzip } from './addons/archive.js'
import { verifiedCatalogMods } from './addons/bootstrap.js'
import { parseJSON, sha } from './addons/files.js'
import { assertFixedPaths, readConfig } from './config.js'
import { launcherCatalog, launcherMeta } from './distribution.js'
import { plainDirectory, readBytes } from './host/io.js'
import { legacySerialFor } from './upgrades/stable.js'

type Level = 'ok' | 'todo' | 'off' | 'error' | 'info'
export interface Finding { check: string; level: Level; detail: string }
const exists = async (file: string) => lstat(file).catch(e => {
  if (e.code !== 'ENOENT') throw e
  return undefined
})
async function ordinary(file: string, length?: number) {
  try { await plainDirectory(dirname(file)) }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e }
  const s = await exists(file)
  return !!s && s.isFile() && s.nlink === 1 && (length === undefined ? s.size > 0 : s.size === length)
}
async function bytes(file: string, max: number, digest?: string) {
  await plainDirectory(dirname(file))
  const b = (await readBytes(file,max)).bytes
  if (!b.length || (digest && sha(b) !== digest)) throw Error()
  return b
}

// Read-only. Do not open the DB, ask the game to save, send requests or invoke the scheduled task.
// A pass is evidence of static prerequisites only. Never echo paths, file contents or operator input.
export async function diagnose(file: string, build?: string) {
  const rows: Finding[] = []
  const note = (check:string,level:Level,detail:string) => {rows.push({check,level,detail})}
  let config: ReturnType<typeof readConfig>
  try {
    assertFixedPaths(build ? [file,build] : [file])
    if (!(await ordinary(file))) throw Error()
    config = readConfig(file,true)
    note('config','ok','配置格式、本机数据卷和目录分离检查通过。')
  } catch {
    note('config','error','请用配置文件的本机绝对路径，执行 validate 并核对文件权限和目录。')
    return rows
  }
  const { host, publicOrigin, web, dataDir, packagesDir, lockFile, directZip, directSha256 } = config
  if (host.mode !== 'windows') throw Error()
  if (!config.authenticatorKey) note('2fa','todo','缺少双重验证保护密钥，请先按安全说明配置。')
  note('origin', publicOrigin ? 'ok' : 'off',publicOrigin
    ? '已指定 HTTPS 来源，请在反向代理核对 Host 和证书。' : '仅限本机管理，未配置 HTTPS 发行来源。')
  if (publicOrigin && directZip && new URL(publicOrigin).hostname !== config.defaults.address.toLowerCase())
    note('address','todo','直连插件按发行域名工作。请核对默认地址、已保存的连接设置及客户端构建来源。')
  const player = (web ?? defaults).playerPath
  note('player',!player?'off':publicOrigin?'ok':'todo',!player?'已关闭公开申请与下载。':
    publicOrigin?'已设置玩家入口。':'玩家入口需要先配置 HTTPS 来源。')
  async function needs(check: string, paths: [string,number?][], ok: string, action: string) {
    try {
      for (const [p,n] of paths) if (!await ordinary(p,n)) {note(check,'todo',action);return}
      note(check,'ok',ok)
    } catch { note(check,'error',action) }
  }
  await needs('game', ['DSPGAME.exe','winhttp.dll','doorstop_config.ini','BepInEx/core/BepInEx.dll',
    'BepInEx/plugins/nebula-NebulaMultiplayerMod/NebulaNetwork.dll',
    'BepInEx/plugins/nebula-NebulaMultiplayerModApi/NebulaAPI.dll'].map(path=>[join(host.root,path)]),
    '发现游戏、引导程序与联机模组。','核对专服副本的游戏文件和 Nebula 安装目录。')
  const saved = (ext:string) => join(host.saveDirectory,'_lastexit_.'+ext)
  await needs('saves',[[saved('dsv')],[saved('server')]],'发现非空的存档对，仍须离线核实两份来自同次保存。',
    '请核实同一次保存的 _lastexit_.dsv 和 .server，禁止补空文件。')
  try {
    if (await exists(saved('moddsv'))) await needs('extra',[[saved('moddsv')]],
      '另有模组存档，请连同存档对一起保护。','请核实模组存档可读并来自同一批次。')
  } catch { note('extra','error','请核实模组存档权限。') }
  await needs('bridge',[[join(host.root,'BepInEx','plugins','dyson-control','DysonControlBridge.dll')],
    [host.bridgeSecretFile]], '发现 Bridge 和密钥文件，另运行宿主检查核实任务与绑定。',
    '按自建指南构建和预览 Bridge 安装，不要覆盖原任务。')
  let direct: string | undefined
  try {
    const mods = await verifiedCatalogMods(packagesDir,lockFile)
    note('packages','ok','已校验锁文件和 ' + mods.length + ' 项基线模组的版本、依赖与摘要。当前启用项请在模组页核对。')
    if (directZip && directSha256) {
      try {
        const zip = await clientArchive(mods,{file:directZip,sha256:directSha256})
        const dll = (await unzip(zip.bytes,12*1024**2)).get('BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll')
        if (!dll) throw Error()
        direct = sha(dll)
        note('direct','ok','直连包和档案校验通过。')
      } catch { note('direct','error','请核实直连包摘要和档案与锁文件是否一致。') }
    } else note('direct',publicOrigin?'todo':'off','未配直连包。分发启动器时须设置文件和摘要。')
  } catch { note('packages','todo','先在本机核验原版 ZIP 并生成锁文件。已有仓库请核对包版本、依赖和摘要。') }

  const release = join(dataDir,'launcher-release')
  let gate: boolean | undefined
  try {
    if (!await exists(release) && !build) {
      note('launcher',publicOrigin?'todo':'off','未安装启动器发行包。')
    } else {
      if (!publicOrigin) throw Error()
      const get = (name:string, size:number,digest?:string)=>bytes(join(release,name),size,digest)
      const m = launcherMeta.parse(parseJSON(await get('release.json',4096)))
      const rules = launcherCatalog.parse(parseJSON(await get('catalog.json',1024**2,m.catalog)))
      gate = !!rules.entry
      if (rules.entry) await get(rules.entry.sha256+'.dll',1024**2,rules.entry.sha256)
      for (const item of rules.entries)
        for (const patch of item.patches) await get(patch.sha256+'.dll',16*1024**2,patch.sha256)
      const key = createPrivateKey({key:await get('signing.key',2048),format:'der',type:'pkcs8'})
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
         !direct || direct !== rules.direct || (await get('launcher.zip',m.size,m.sha256)).length !== m.size) throw Error()
      note('launcher','ok','已校验启动器 ZIP、目录清单、附加组件和签名密钥格式。')
      if (build) {
        const info = parseJSON(await bytes(build,4096)) as Record<string,unknown>
        const pin = sha(createPublicKey(key).export({type:'spki',format:'der'}))
        const matches = 'legacySerial' in info
          ? !('buildVersion' in info) && info.legacySerial === legacySerialFor(m.version)
          : (info.buildVersion ?? info.version) === m.version
        if (info.pin !== pin || info.origin !== publicOrigin || info.version !== (m.displayVersion ?? m.version) ||
            !matches || info.sha256 !== m.sha256)
          note('build','error','本次发布记录与来源、版本、包摘要或签名公钥不符。')
        else note('build','ok','构建记录与站点来源、版本、摘要和签名公钥相符。')
      } else note('build','info','提供 --build 指向受信任的 build.json 可核对构建时的站点和公钥。')
    }
  } catch { note('launcher','error','检查来源、直连包、发行目录、签名密钥与构建记录。') }
  try {
    const directory = join(dataDir,'game-entry')
    const broker = !!await exists(directory)
    const access = join(host.root,'BepInEx','plugins','ZhuguangAccess','ZhuguangAccess.dll')
    const plugin = !!await exists(access)
    if (!broker && !gate && !plugin) note('gate','off','未发现个人入服验证。邀请只控制客户端分发，不能单独拦截游戏连接。')
    else if (!broker || !gate || !publicOrigin || !await ordinary(join(directory,'broker.key'),32) ||
      !await ordinary(access))
      note('gate','error','Access、Entry、HTTPS 来源和独立验证密钥须成套启用。请先停止对外开放。')
    else note('gate','ok','发现个人验证配套文件。开服前还需确认在线握手和拒绝未绑定设备的效果。')
  } catch { note('gate','error','个人验证目录或组件不可读取。') }
  return rows
}

export async function doctor(args:string[]) {
  const [config,...rest] = args
  if (!config || config.startsWith('-') || new Set(rest).size !== rest.length) throw Error('doctor 参数无效。')
  const json = rest.includes('--json')
  const options = rest.filter(a=>a !== '--json')
  if (options.length && (options.length !== 2 || options[0] !== '--build')) throw Error('doctor 参数无效。')
  const rows = await diagnose(config,options[1])
  const complete = rows.every(r=>r.level !== 'error' && r.level !== 'todo')
  if (json) console.log(JSON.stringify({scope:'static',complete,rows}))
  else {
    for (const row of rows) console.log('['+row.level+'] '+row.check+'  '+row.detail)
    console.log('仅检查本地配置和文件。未启动游戏，未检查真实连接、任务或存档内容。')
  }
  if (!complete) process.exitCode = 2
}
