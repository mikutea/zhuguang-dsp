import { hashPassword } from './auth.js'
import { prepareStarter } from './addons/starter.js'
import { doctor } from './doctor.js'
import { setup, setupHelp } from './setup.js'
import { readConfig } from './config.js'
import { adoptSettings } from './adopt.js'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const starterHelp = 'starter --config 配置绝对路径 [--apply [--download]]'
async function starter(args: string[]) {
  const [name,file,...options] = args
  if (name !== '--config' || !file || !isAbsolute(file) ||
      !['','--apply','--apply --download'].includes(options.join(' '))) throw new Error(starterHelp)
  const apply = options.includes('--apply')
  const config = readConfig(file,true)
  const preview = await prepareStarter(config)
  if (!apply) {
    console.log('仅预览，不写入文件、不连接网络。请将原包放在私有配置旁的 Packages 文件夹。')
    for (const pkg of preview.packages)
      console.log((pkg.status === 'verified' ? '已校验  ' : '待补齐  ') + pkg.file)
    console.log('缺少 ' + preview.missing + ' 个包。锁清单 SHA-256  ' + preview.lockSha256)
    return
  }
  const result = await prepareStarter(config,{
    apply:true, offline:!options.includes('--download'), onProgress:message => console.log(message)
  })
  console.log('已校验 ' + result.packages.length + ' 个基础包，补下载 ' + result.downloaded + ' 个。')
  console.log('已生成锁清单。未写入游戏或存档。请打开控制台，前往模组页预览安装。')
}
async function main() {
  const [, , command, path = 'control.config.json', output, data, ...extra] = process.argv
  if (command === 'help' || command === '--help') {
    console.log(
      [setupHelp, starterHelp, 'doctor 配置绝对路径 [--build 构建记录绝对路径] [--json]', 'init [新配置路径]', 'adopt 旧配置 新配置 新数据目录', 'validate [配置路径]', 'hash'].join('\n')
    )
    return
  }
  if (command === 'starter') return starter(process.argv.slice(3))
  if (command === 'doctor') return doctor(process.argv.slice(3))
  if (command === 'setup') {
    const pass = process.env.DYSON_NEW_PASSWORD
    delete process.env.DYSON_NEW_PASSWORD
    const result = await setup(process.argv.slice(3), pass,
      process.stdin.isTTY === true && process.stdout.isTTY === true)
    console.log(result.applied ? '已初始化全新目录及私有配置。' : '仅预览，尚未写入。确认后加 --apply 执行。')
    console.log(result.plan.join('\n'))
    if (result.generated) console.log('管理员密码仅显示一次，请妥善保存\n'+result.generated)
    return
  }
  if (extra.length || (command !== 'adopt' && output !== undefined))
    throw new Error('参数数量有误，请运行 help。')
  if (command === 'validate' || command === 'validate-local') {
    readConfig(path,command==='validate-local')
    console.log('配置与目录校验通过。未连接或启动游戏。')
  } else if (command === 'init' || command === 'adopt') {
    if (command === 'adopt' && (!output || !data || ![path, output, data].every(isAbsolute)))
      throw new Error('接入参数须依次为旧配置、新配置、已创建的空数据库目录，均使用绝对路径。')
    const secret = process.env.DYSON_NEW_PASSWORD || randomBytes(24).toString('base64url')
    const passwordHash = await hashPassword(secret)
    const templateFile = fileURLToPath(
      new URL(
        import.meta.url.endsWith('.ts')
          ? '../control.config.example.json'
          : '../../control.config.example.json',
        import.meta.url
      )
    )
    const template =
      command === 'adopt'
        ? adoptSettings(path, output!, data!, passwordHash)
        : { ...JSON.parse(readFileSync(templateFile, 'utf8').replace(/^\uFEFF/, '')), passwordHash }
    const secured = {
      adminUsername: 'admin',
      ...template,
      authenticatorKey: randomBytes(32).toString('base64url')
    }
    writeFileSync(resolve(output ?? path), JSON.stringify(secured, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600
    })
    console.log('已创建私有配置。请配置路径与访问入口并保护文件权限。')
    if (command === 'adopt')
      console.log(
        '保留旧版游戏路径，未复制旧密码、任务和记录。请核对端口、模组目录和锁清单，手工确认种子、备份计划与自动恢复。未启动任何服务。'
      )
    if (!process.env.DYSON_NEW_PASSWORD) console.log('新管理员密码仅在此显示一次，请妥善保存\n' + secret)
  } else if (command === 'hash') {
    if (!process.env.DYSON_NEW_PASSWORD) throw new Error('请先通过临时环境变量 DYSON_NEW_PASSWORD 提供密码。')
    console.log(await hashPassword(process.env.DYSON_NEW_PASSWORD))
  } else throw new Error('请运行 help 查看可用命令。')
}
main().catch(e => {
  console.error(
    e.code === 'EEXIST'
      ? '已存在配置，未覆盖。'
      : e.code
        ? '找不到所需文件，或当前账户无权读写。'
        : e instanceof SyntaxError
          ? '配置不是合法 JSON。'
          : e.message
  )
  process.exitCode = 1
})
