import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import type {
  Host,
  HostLog,
  HostMetrics,
  HostPlayer,
  HostPlayerEvent,
  HostSample
} from '../../shared/host.js'
import { check, iso, missing, plainDirectory, publish, readText } from './io.js'

const save = '_lastexit_'
const files = ['dsv', 'server', 'moddsv'].map(ext => save + '.' + ext)
const marker = '.dyson-fixture-v1.json'
const label = 'DYSON ISOLATED SIMULATION V1'
const minute = 60_000
const members = [
  ['星海', 'Aurora III'],
  ['Nova', 'Aurora IV'],
  ['北辰', 'Helios II'],
  ['小满', 'Aurora I']
] as const
const versions = { game: '0.10.35.29659', nebula: '0.9.27', bepinex: '5.4.17', bridge: '1.0.0-demo' }
const schema = z.object({
  label: z.literal(label),
  session: z.uuid(),
  started: z.number().int().positive().nullable(),
  saved: z.number().int().positive(),
  online: z
    .array(
      z
        .number()
        .int()
        .min(0)
        .max(members.length - 1)
    )
    .max(members.length),
  events: z
    .array(
      z.object({
        sessionId: z.uuid(),
        sequence: z.number().int().positive(),
        type: z.enum(['join', 'leave', 'firstObserved']),
        playerId: z.string(),
        name: z.string(),
        occurredAt: z.iso.datetime()
      })
    )
    .max(256),
  logs: z
    .array(
      z.object({ time: z.iso.datetime(), level: z.enum(['info', 'warning', 'error']), message: z.string() })
    )
    .max(300)
})
type World = z.infer<typeof schema>

function log(world: World, ms: number, message: string, level: HostLog['level'] = 'info') {
  world.logs.unshift({ time: iso(ms), message, level })
  world.logs.length = Math.min(300, world.logs.length)
}

function record(world: World, slot: number, type: HostPlayerEvent['type'], ms: number) {
  const last = world.events.at(-1)
  const sessionId = world.session
  const name = members[slot]![0]
  world.events.push({
    sessionId,
    sequence: last?.sessionId === sessionId ? last.sequence + 1 : 1,
    type,
    name,
    occurredAt: iso(ms),
    playerId: sessionId + ':player-' + String(slot + 1).padStart(6, '0')
  })
  if (world.events.length > 256) world.events.shift()
  log(world, ms, name + (type === 'leave' ? ' 离开了星团' : ' 已连接至星团'))
}

function initial(now: number): World {
  const started = now - (78 * 60 + 42) * minute
  const world: World = {
    label,
    session: randomUUID(),
    started,
    saved: now - 4 * minute,
    online: [0, 1, 2],
    events: [],
    logs: []
  }
  log(world, started, '隔离演示实例已启动，载入 _lastexit_')
  log(world, started + 7_000, 'Nebula 与 Bridge 就绪，已载入 64 颗恒星')
  record(world, 0, 'join', now - 128 * minute)
  record(world, 3, 'join', now - 117 * minute)
  record(world, 1, 'join', now - 82 * minute)
  record(world, 3, 'leave', now - 54 * minute)
  record(world, 2, 'join', now - 45 * minute)
  log(world, now - 9 * minute, '物流站同步等待时间较长，已自动恢复', 'warning')
  log(world, world.saved, '模拟存档已保存，三个文件已写入')
  return world
}

function roster(world: World, at: number): HostPlayer[] {
  const joined = world.events.filter(item => item.sessionId === world.session && item.type === 'join')
  return world.online.flatMap(slot => {
    const [name, planet] = members[slot]!
    const found = joined.find(event => event.name === name)
    return found && Date.parse(found.occurredAt) <= at
      ? [{ id: found.playerId, name, planet, connectedAt: found.occurredAt }]
      : []
  })
}

function trend(at: number, running: boolean, count: number): HostMetrics {
  const t = at / 1000
  const wave = (dur: number) => Math.sin((t * Math.PI * 2) / dur)
  const activity = 0.45 * wave(5900) + 0.28 * wave(1520) + 0.18 * wave(109) + 0.09 * wave(29)
  const load = Math.max(0, wave(1190) - 0.91) * 6 + Math.max(0, wave(723) - 0.94) * 4
  const decimal = (n: number) => Math.round(n * 10) / 10
  const gib = 1024 ** 3
  return {
    cpuPercent: running ? decimal(23.2 + 1.8 * count + 5 * activity + 1.5 * wave(173)) : null,
    memoryBytes: running
      ? Math.round((6.29 + count * 0.17 + activity * 0.21 + 0.06 * wave(190)) * gib)
      : null,
    totalMemoryBytes: 32 * gib,
    diskFreeBytes: Math.round(168.6 * gib),
    networkReceiveBytesPerSecond: Math.round(9500 + count * (8500 + 2800 * wave(93))),
    networkSendBytesPerSecond: Math.round(13600 + count * (38500 + 14200 * wave(121))),
    ups: running && count ? decimal(59.9 - 1.4 * load + 0.1 * wave(137)) : null,
    // Distinct synthetic samples let the demo exercise both graph series.
    tps: running && count ? decimal(57.3 - 1.7 * load + 0.24 * wave(191)) : null
  }
}

function sample(world: World, now: number): HostSample {
  const running = world.started !== null
  const players = running ? roster(world, now) : []
  return {
    source: 'demo',
    sampledAt: iso(now),
    state: running ? 'running' : 'stopped',
    pid: running ? 1000 + Number.parseInt(world.session.slice(0, 4), 16) : null,
    bridgeReady: running,
    uptimeSeconds: world.started === null ? null : Math.max(0, Math.floor((now - world.started) / 1000)),
    currentSave: save,
    lastSavedAt: iso(world.saved),
    playerCount: players.length,
    players,
    events: structuredClone(world.events),
    versions: running ? { ...versions } : { game: null, nebula: null, bepinex: null, bridge: null },
    metrics: trend(now, running, players.length),
    capabilities: { start: !running, save: running, stop: running, playerActions: running }
  }
}

/** Seed trend charts only in demo databases. Never seed fake join/leave events. */
export function demoHistory(now = Date.now(), count = 120, intervalMs = 30_000): HostSample[] {
  check(Number.isInteger(count) && count >= 0 && count <= 20_000 && intervalMs >= 1, '演示曲线参数无效。')
  const world = initial(now)
  world.started = now - Math.max((78 * 60 + 42) * minute, count * intervalMs)
  return Array.from({ length: count }, (_, i) => {
    const at = now - (count - i) * intervalMs
    const point = sample(world, at)
    const online = world.events
      .filter(event => Date.parse(event.occurredAt) <= at)
      .reduce((sum, event) => sum + (event.type === 'leave' ? -1 : 1), 0)
    return {
      ...point,
      lastSavedAt: iso(at - (at % (60 * minute))),
      events: null,
      players: null,
      playerCount: online,
      metrics: trend(at, true, online)
    }
  })
}

function contents(name: string, world: World) {
  return [label, name, world.saved, world.session, ...world.online].join('\n') + '\n'
}

async function demoGeneration(paths: readonly string[]) {
  const problem = '仅可恢复同一批完整的演示存档。'
  check(paths.length === 2 || paths.length === 3, problem)
  const present = new Set<string>()
  let generation: string | null = null
  let saved = 0
  for (const file of paths) {
    const suffix = extname(file).toLowerCase()
    check(isAbsolute(file) && files.includes(save + suffix) && !present.has(suffix), problem)
    present.add(suffix)
    await plainDirectory(dirname(file))
    const text = await readText(file, 4096)
    check(text.endsWith('\n'), problem)
    const [banner, name, stamp, uuid, ...slots] = text.slice(0, -1).split('\n')
    check(banner === label && name === save + suffix && stamp && /^[1-9]\d{0,14}$/u.test(stamp), problem)
    saved = Number(stamp)
    check(
      z.uuid().safeParse(uuid).success &&
        slots.length <= members.length &&
        new Set(slots).size === slots.length &&
        slots.every(slot => /^[0-3]$/u.test(slot)),
      problem
    )
    const revision = [stamp, uuid, ...slots].join('\n')
    check(generation === null || generation === revision, problem)
    generation = revision
  }
  check(present.has('.dsv') && present.has('.server'), problem)
  return saved
}

export async function validateDemoRestore(files: readonly string[]): Promise<void> {
  await demoGeneration(files)
}

async function ensureDemoFolder(path: string): Promise<void> {
  try {
    await plainDirectory(path)
  } catch (error) {
    if (!missing(error) || path === dirname(path)) throw error
    await ensureDemoFolder(dirname(path))
    await mkdir(path)
    await plainDirectory(path)
  }
}

/** Call before opening SQLite or constructing any storage service in demo mode. */
export async function ensureDemoRoot(directory: string): Promise<void> {
  const root = resolve(directory)
  check(isAbsolute(directory) && dirname(root) !== root, '演示根目录须独立并使用绝对路径。')
  const stamp = '.dyson-demo-root-v1'
  await ensureDemoFolder(root)
  const names = await readdir(root)
  const owner = join(root, stamp)
  const problem = '演示模式拒绝接管已有目录，请指定新的空目录。'
  if (!names.length) {
    await writeFile(owner, label + '\n', { flag: 'wx', mode: 0o600 })
    return
  }
  check(names.includes(stamp) && (await readText(owner, 128)) === label + '\n', problem)
  const walk = [root]
  while (walk.length) {
    const dir = walk.pop()!
    for (const name of dir === root ? names : await readdir(dir)) {
      if (dir === root)
        check(
          !/^(?:DSPGAME\.exe|DSPGAME_Data|BepInEx|steamapps)$|\.(?:dsv|server|moddsv)$/iu.test(name),
          problem
        )
      const child = join(dir, name)
      const stat = await lstat(child)
      check(!stat.isSymbolicLink() && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)), problem)
      if (stat.isDirectory()) walk.push(child)
    }
  }
}

export async function createDemo(directory: string): Promise<Host> {
  check(directory?.trim(), '请指定空的演示存档目录。')
  const folder = resolve(directory)
  await ensureDemoFolder(folder)
  const stateFile = join(folder, marker)
  const entries = await readdir(folder)
  let world: World
  if (entries.length === 0) {
    world = initial(Date.now())
    for (const name of files) {
      await writeFile(join(folder, name), contents(name, world), { flag: 'wx', mode: 0o600 })
    }
    await writeFile(stateFile, JSON.stringify(world), { flag: 'wx', mode: 0o600 })
  } else {
    check(entries.includes(marker), '演示模式拒绝接管非空目录，请指定独立目录。')
    world = schema.parse(JSON.parse(await readText(stateFile, 512 * 1024)))
  }

  async function verify() {
    await plainDirectory(folder)
    const before = await lstat(stateFile)
    check(before.isFile() && before.nlink === 1, '演示标记异常。')
    const paths = files.map(name => join(folder, name))
    const third = await lstat(paths[2]!).catch(error => {
      if (!missing(error)) throw error
      return null
    })
    return demoGeneration(third ? paths : paths.slice(0, 2))
  }
  await verify()

  async function commit(
    change: (next: World, now: number) => void,
    signal?: AbortSignal,
    writeSaves = false
  ) {
    signal?.throwIfAborted()
    const loaded = await verify()
    const next = structuredClone(world)
    next.saved = loaded
    change(next, Date.now())
    signal?.throwIfAborted()
    if (writeSaves) {
      for (const name of files) await publish(join(folder, name), contents(name, next))
    }
    await publish(stateFile, JSON.stringify(next))
    world = next
  }

  return {
    async sample(signal) {
      signal?.throwIfAborted()
      return sample(world, Date.now())
    },
    async logs() {
      const rows: HostLog[] = structuredClone(world.logs)
      const at = Math.floor(Date.now() / minute) * minute
      if (world.started && at > world.started) {
        rows.push({
          time: iso(at),
          level: 'info',
          message: '模拟心跳正常，当前在线 ' + world.online.length + ' 人'
        })
      }
      return rows.sort((a, b) => (b.time ?? '').localeCompare(a.time ?? ''))
    },
    async save(signal) {
      await commit(
        (next, now) => {
          check(next.started, '服务器已停止，无法保存。')
          next.saved = Math.max(now, next.saved + 1)
          log(next, now, '已保存模拟存档，三个文件已写入')
        },
        signal,
        true
      )
      return { saveName: save, savedAt: iso(world.saved), members: [...files] }
    },
    async start(signal) {
      if (world.started !== null) return
      await commit((next, now) => {
        next.started = now
        next.session = randomUUID()
        log(next, now, '已载入演示存档，Bridge 就绪')
        next.online = [0, 1]
        for (const slot of next.online) record(next, slot, 'join', now)
      }, signal)
    },
    async stop(signal) {
      if (world.started === null) return
      await commit((next, now) => {
        for (const slot of next.online) record(next, slot, 'leave', now)
        next.online = []
        next.started = null
        log(next, now, '隔离演示实例已正常退出')
      }, signal)
    },
    async kick(id, signal) {
      await commit((next, now) => {
        const player = roster(next, now).find(p => p.id === id)
        check(player, '目标连接已失效，请刷新在线名单。')
        const slot = members.findIndex(([name]) => name === player.name)
        next.online = next.online.filter(item => item !== slot)
        record(next, slot, 'leave', now)
      }, signal)
    }
  }
}
