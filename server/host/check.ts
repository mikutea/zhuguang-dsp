import { isAbsolute } from 'node:path'
import { readConfig } from '../config.js'
import { check } from './io.js'
import { windowsProbe } from './probe.js'
import { bridgeKey } from './protocol.js'
import { createWindows } from './windows.js'

async function inspectConnection() {
  const [flag, path, ...extra] = process.argv.slice(2)
  check(flag === '--config' && path && isAbsolute(path) && !extra.length)
  const config = readConfig(path)
  const options = config.host
  check(options.mode === 'windows')
  const probe = windowsProbe(options, true)
  let taskManaged = false
  let steamSession = false
  let bridgeBound = false
  let legacyRestore = false
  const readOnlyHost = createWindows(options, async start => {
    check(!start)
    const result = await probe(false)
    taskManaged = result.taskManaged === true
    steamSession = result.steamSession === true
    bridgeBound = result.bridgeBound === true
    legacyRestore = result.legacyRestore === true
    return result
  })
  const status = await readOnlyHost.sample()
  const keyReadable = await bridgeKey(options).then(
    () => true,
    () => false
  )
  const matched =
    keyReadable &&
    taskManaged &&
    steamSession &&
    bridgeBound &&
    !legacyRestore &&
    (status.state === 'stopped'
      ? status.capabilities.start
      : status.state === 'running' && status.bridgeReady)
  // Never emit paths, IDs, roster, credentials or command lines.
  console.log(
    JSON.stringify({
      checked: matched,
      state: status.state,
      taskManaged,
      steamSession,
      keyReadable,
      bridgeBound,
      legacyRestore,
      heartbeat: status.state === 'stopped' ? 'pending' : status.bridgeReady ? 'ready' : 'unavailable',
      runtimeVersions: status.versions.game !== null,
      roster: status.bridgeReady && status.players !== null,
      telemetry: status.metrics.ups !== null,
      disconnect: status.capabilities.playerActions
    })
  )
  if (!matched) process.exitCode = 2
}

inspectConnection().catch(() => {
  console.error('无法核对宿主。请检查 Windows 运行环境、私有配置和本机权限。')
  process.exitCode = 1
})
