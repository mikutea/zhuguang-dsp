import { isAbsolute } from 'node:path'
import type { Host, HostOptions } from '../../shared/host.js'
import { createDemo } from './demo.js'
import { check } from './io.js'
import { windowsProbe } from './probe.js'
import { createWindows } from './windows.js'

export { demoHistory, ensureDemoRoot, validateDemoRestore } from './demo.js'

export async function createHost(options: HostOptions): Promise<Host> {
  if (options.mode === 'demo') {
    check(
      Object.keys(options).every(key => key === 'mode' || key === 'saveDirectory'),
      '演示模式不能配置真实宿主路径。'
    )
    return createDemo(options.saveDirectory)
  }
  check(options.mode === 'windows', '未指定有效的宿主模式。')
  for (const path of [
    options.root,
    options.saveDirectory,
    options.logFile,
    options.bridgeDirectory,
    options.bridgeSecretFile
  ]) {
    check(
      typeof path === 'string' && isAbsolute(path) && !/[\x00-\x1f]/u.test(path),
      'Windows 宿主路径必须是绝对路径。'
    )
  }
  const config = { ...options }
  return createWindows(config, windowsProbe(config))
}
