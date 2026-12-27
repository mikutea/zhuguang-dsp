import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { Config } from './config.js'

// Process-scoped ownership on the game host. Nothing is written to a save
// folder, and a killed process leaves no stale PID or lockfile to clear.
function keys(dir: string): string[] {
  let base = resolve(dir)
  const missing: string[] = []
  while (!statSync(base, { throwIfNoEntry: false }) && base !== dirname(base)) {
    missing.unshift(basename(base))
    base = dirname(base)
  }
  const real = resolve(realpathSync.native(base), ...missing)
  const keys = [process.platform === 'win32' ? real.toLowerCase() : real]
  if (!missing.length) {
    // Also catch two different mount names for one existing directory.
    const info = statSync(base, { bigint: true })
    if (info.dev && info.ino) keys.push('directory:' + info.dev + ':' + info.ino)
  }
  return keys.map(key => createHash('sha256').update(key).digest('hex').slice(0, 40))
}

function claim(id: string) {
  const name = 'dyson-control-' + id
  const path =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + name
      : process.platform === 'linux'
        ? '\0' + name
        : join(tmpdir(), name)
  return new Promise<Server>((resolve, reject) => {
    const server = createServer(socket => socket.destroy())
    server.once('error', () => reject(new Error('游戏或存档目录已由另一个面板使用，或本机无法建立互斥。')))
    server.listen({ path, exclusive: true }, () => {
      server.unref()
      resolve(server)
    })
  })
}

export async function acquireTargets(config: Config) {
  const held: Server[] = []
  const release = async () => {
    const all = held.splice(0)
    await Promise.all(all.map(s => new Promise<void>(done => s.close(() => done()))))
  }
  try {
    const targets = [config.gameDir, config.host.saveDirectory, config.backupDir]
    for (const id of new Set(targets.flatMap(keys).sort())) held.push(await claim(id))
    return release
  } catch (error) {
    await release()
    throw error
  }
}
