import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'
import { execFile } from 'node:child_process'
import { buildServer } from './api.js'
import { demoConfig, readConfig } from './config.js'
import { defaults } from '../shared/site.js'
import { releaseChannel, supervise, panelWorker, workerListening } from './upgrades/runtime.js'
import { Control } from './control.js'

const { values: args } = parseArgs({
  options: {
    demo: { type: 'boolean' },
    config: { type: 'string' },
    port: { type: 'string' },
    'demo-data': { type: 'string' },
    open: { type: 'boolean' }
  }
})
function showPreview(port: number) {
  const address = 'http://127.0.0.1:' + port + defaults.consolePath
  if (process.platform === 'win32' && process.env.SystemRoot)
    execFile(join(process.env.SystemRoot, 'explorer.exe'), [address], { windowsHide: true }, () => {})
  console.log('浏览器地址 ' + address)
}
async function main() {
  if (args.demo && args.config) throw new Error('不能将演示开关与实际配置同时使用。')
  if (!args.demo && (args.port || args['demo-data'] || args.open))
    throw new Error('非演示模式请使用私有配置指定端口和目录。')
  const config = args.demo
    ? demoConfig(
        args['demo-data'] ?? join(process.env.LOCALAPPDATA || homedir(), 'Dyson-Control-Next', 'Demo-v1'),
        Number(args.port ?? 13026)
      )
    : readConfig(resolve(args.config ?? 'control.config.json'))
  const web = fileURLToPath(new URL('../web/', import.meta.url))
  const built = existsSync(join(web, 'assets'))
  if (!built && !args.demo) throw new Error('找不到前端产物，请先构建完整的控制台。')
  if (args.open && !args['demo-data']) {
    const current = await fetch('http://127.0.0.1:' + config.port + '/api/session', {
      signal: AbortSignal.timeout(1200),
      redirect: 'error'
    })
      .then(r => r.json())
      .catch(() => null)
    if (current?.data?.mode === 'demo') {
      showPreview(config.port)
      return
    }
  }
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const channel = releaseChannel(config, root)
  if (channel) return supervise(config, resolve(args.config ?? 'control.config.json'), root, channel)
  const runtime = panelWorker(async () => close())
  let close: () => Promise<void>
  const control = await Control.open(config, undefined, !runtime)
  try {
    const app = await buildServer(control, built ? web : undefined, runtime)
    close = () => app.close()
    const url = await app.listen({ host: '127.0.0.1', port: config.port })
    if (runtime) workerListening(runtime, () => {
      control.startMonitoring()
      void runtime.onActive?.().catch(() => console.error('无法启动系统更新检查。'))
    })
    if (args.open) showPreview(config.port)
    console.log(
      'Dyson Control · ' +
        (args.demo ? '隔离演示' : 'Windows') +
        ' · ' +
        (config.publicOrigin ? '回环监听已启动，请从配置的 HTTPS 管理入口登录' : url + (config.web ?? defaults).consolePath) +
        (built ? '' : '（仅 API，界面请运行 npm run dev:web）')
    )
    const end = () => {
      void app.close().catch(() => {
        process.exitCode = 1
      })
    }
    if (!runtime) {
      process.once('SIGINT', end)
      process.once('SIGTERM', end)
    }
  } catch (err) {
    await control.close()
    throw err
  }
}
main().catch(err => {
  console.error(
    err.code === 'EADDRINUSE'
      ? '端口已被占用，请使用其他端口。'
      : err.code === 'ENOENT'
        ? '找不到配置或必要文件。请先完成初始化，或运行 npm run demo。'
        : err.message
  )
  process.exitCode = 1
})
