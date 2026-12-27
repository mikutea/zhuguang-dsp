import { z } from 'zod'
import type { Addon, AddonSide } from '../../shared/addons.js'
import {
  Api,
  BepInEx,
  Nebula,
  compare,
  essential,
  localPackages,
  manifest,
  requirement,
  type PackageRecord
} from './catalog.js'
import {
  entries,
  fail,
  key,
  packageId,
  parseJSON,
  read,
  reservedPlugin,
  safe,
  safeName,
  serverComponent,
  stat,
  version,
  type AddonOptions
} from './files.js'
import type { State } from './history.js'
import { bridgeDirectory, recognize } from './recognize.js'

export const identification = (id: string, v: string) => key(id + '@' + v)
const fixedSide = (id: string, v: string | null, state: State) =>
  essential(id) ? 'both' : (v && state.sides[identification(id, v)]) || 'unknown'
const installed = z.object({
  packages: z.array(
    z
      .object({
        id: z.string().optional(),
        package: z.string().optional(),
        version: z.string()
      })
      .passthrough()
  )
})
async function loaderVersion(root: string) {
  for (const file of [
    await safe(root, 'BepInEx', '.dyson-control-packages.json'),
    await safe(root, 'dsp-mod-lock.json')
  ]) {
    const bytes = await read(file, 4 * 1024 ** 2)
    if (!bytes) continue
    const records = installed.safeParse(parseJSON(bytes))
    if (!records.success) fail('安装记录损坏，无法确认 BepInEx 版本。')
    const hits = records.data.packages.filter(p => key(p.id ?? p.package ?? '') === key(BepInEx))
    if (hits.length > 1) fail('BepInEx 安装记录重复。')
    if (hits.length) return version.parse(hits[0]!.version)
  }
  return null
}

export function find(mods: Addon[], id: string) {
  return mods.find(m => key(m.id) === key(id))
}
export function virtualAddon(pkg: PackageRecord, state: State): Addon {
  return {
    id: pkg.id,
    name: pkg.name,
    version: pkg.version,
    enabled: true,
    side: fixedSide(pkg.id, pkg.version, state),
    managed: true,
    protected: essential(pkg.id),
    dependencies: pkg.dependencies,
    locked: state.pins[key(pkg.id)] ?? null,
    issues: []
  }
}
function unknown(id: string, enabled: boolean, bridge = false): Addon {
  return {
    id,
    name: bridge ? (key(id) === 'zhuguangaccess' ? '逐光准入服务' : 'Dyson Control Bridge') : id,
    version: null,
    locked: null,
    enabled,
    managed: false,
    protected: true,
    side: bridge ? 'server' : 'unknown',
    dependencies: [],
    issues: bridge ? [] : ['未取得可核实的插件身份或版本，仅供查看。']
  }
}
async function carriesDll(dir: string, depth = 0): Promise<boolean> {
  if (depth > 10) fail('模组目录嵌套过深。')
  let found = false
  for (const name of await entries(dir)) {
    const file = await safe(dir, name)
    if (serverComponent(name)) fail('模组目录包含服务端组件，不能作为普通插件管理。')
    const s = await stat(file)
    if (s?.isDirectory()) found = (await carriesDll(file, depth + 1)) || found
    else if (s?.size && /\.dll$/i.test(name)) found = true
  }
  return found
}
export async function plugin(
  dir: string,
  id: string,
  enabled: boolean,
  state: State,
  opts: AddonOptions,
  packages?: () => Promise<PackageRecord[]>
): Promise<Addon> {
  if (reservedPlugin(id)) return unknown(id, enabled, await bridgeDirectory(dir, id))
  if (!packageId.safeParse(id).success || key(id) === key(BepInEx)) return unknown(id, enabled)
  const bytes = await read(await safe(dir, 'manifest.json'), 256 * 1024)
  if (!bytes) {
    const matched = await recognize(opts, id, dir, packages)
    if (!matched) return unknown(id, enabled)
    return { ...virtualAddon(matched, state), enabled, verifiedFrom: 'archive' }
  }
  let parsed
  try {
    parsed = manifest.safeParse(parseJSON(bytes))
  } catch {
    return unknown(id, enabled)
  }
  if (!parsed.success || key(parsed.data.name) !== key(id.split('-')[1]!) || !(await carriesDll(dir))) {
    return unknown(id, enabled)
  }
  const { name, version_number: v, dependencies } = parsed.data
  return {
    id,
    name,
    version: v,
    enabled,
    dependencies,
    managed: true,
    protected: essential(id),
    side: fixedSide(id, v, state),
    locked: state.pins[key(id)] ?? null,
    issues: []
  }
}

export function dependencyProblems(m: Addon, mods: Addon[], client = false) {
  const result: string[] = []
  if (!m.enabled || (client && m.side === 'server')) return result
  for (const dep of m.dependencies) {
    const { id, min } = requirement(dep)
    const actual = find(mods, id)
    if (!actual?.enabled || !actual.managed || !actual.version || (client && actual.side === 'server')) {
      result.push((client ? '客户端' : '') + '缺少依赖 ' + id + ' ≥ ' + min)
    } else if (compare(actual.version, min) < 0) result.push(id + ' 需要至少 ' + min)
  }
  return result
}

export function exportProblems(mods: Addon[]) {
  const issues: string[] = []
  for (const id of [BepInEx, Nebula, Api]) {
    const m = find(mods, id)
    if (!m?.enabled || !m.managed || !m.version) issues.push('缺少可确认的基础组件 ' + id)
  }
  for (const m of mods.filter(m => m.enabled)) {
    if (m.locked && m.locked !== m.version) issues.push(m.name + ' 的安装版本与版本锁不符。')
    if (m.side === 'server') continue
    if (m.side === 'unknown' || !m.version || !m.managed) issues.push(m.name + ' 的版本或适用端待确认。')
    for (const issue of dependencyProblems(m, mods, true)) issues.push(m.name + ' ' + issue)
  }
  return [...new Set(issues)]
}

export async function inventory(opts: AddonOptions, state: State, lookup = () => localPackages(opts)) {
  // Legacy installations can lack many manifests. Open the catalogs once per
  // inventory while still verifying each candidate archive and live tree.
  let reading: Promise<PackageRecord[]> | undefined
  const packages = () => (reading ??= lookup())
  const root = opts.gameDir
  const mods: Addon[] = []
  const loader = await stat(await safe(root, 'BepInEx', 'core', 'BepInEx.dll'))
  if (loader?.isFile() && loader.size > 0) {
    const recorded = await loaderVersion(root)
    const v = recorded ?? (await recognize(opts, BepInEx, undefined, packages))?.version ?? null
    mods.push({
      id: BepInEx,
      name: 'BepInEx',
      enabled: true,
      version: v,
      side: 'both',
      managed: !!v,
      ...(!recorded && v ? { verifiedFrom: 'archive' as const } : {}),
      dependencies: [],
      locked: state.pins[key(BepInEx)] ?? null,
      protected: true,
      issues: v ? [] : ['检测到运行库，尚无可核实的安装版本。']
    })
  }
  for (const [rootDir, enabled] of [
    [await safe(root, 'BepInEx', 'plugins'), true],
    [await safe(root, '.dyson-addons', 'inactive'), false]
  ] as const) {
    for (const name of await entries(rootDir)) {
      if (!safeName(name)) fail('插件目录中有不安全的文件名。')
      const dir = await safe(rootDir, name)
      if (find(mods, name)) fail('活动与停用位置包含重复模组，请核对。')
      const item = await stat(dir)
      if (item?.isDirectory()) mods.push(await plugin(dir, name, enabled, state, opts, packages))
      else if (/\.dll$/i.test(name))
        mods.push(unknown(name, enabled, key(name) === 'dysoncontrolbridge.dll' && !!item?.size))
    }
  }
  for (const m of mods) {
    if (m.enabled && m.managed && m.side === 'unknown') m.issues.push('请核对作者说明并确认适用端。')
    if (m.locked && m.locked !== m.version) m.issues.push('磁盘版本与版本锁不符。')
    m.issues.push(...dependencyProblems(m, mods))
  }
  return mods
}
export function assertDependencies(before: Addon[], after: Addon[], state: State) {
  for (const m of before) {
    const updated = find(after, m.id)
    if (m.protected && m.managed && m.enabled && !updated?.enabled) fail('不可停用或移除基础组件。')
    if (m.locked && updated?.version !== m.locked) fail(m.id + ' 已锁定，请先解锁。')
  }
  for (const m of after) {
    const v = state.pins[key(m.id)]
    if (v && m.version !== v) fail(m.id + ' 与版本锁冲突。')
    const old = find(before, m.id)
    const previous = old?.version === m.version && old?.enabled ? dependencyProblems(old, before) : []
    const problems = dependencyProblems(m, after).filter(p => !previous.includes(p))
    if (problems.length) fail(m.id + ' ' + problems.join('，'))
  }
}
export function sideFor(id: string, v: string, side: AddonSide, state: State) {
  if (essential(id) && side !== 'both') fail('Nebula、API 与 BepInEx 必须两端安装。')
  state.sides[identification(id, v)] = side
}

export function resolveInstall(root: PackageRecord, packages: PackageRecord[], mods: Addon[], state: State) {
  const plan = new Map<string, PackageRecord>()
  const pending = [root]
  while (pending.length) {
    const pkg = pending.shift()!
    const current = find(mods, pkg.id)
    const previous = plan.get(key(pkg.id))
    if (previous && compare(previous.version, pkg.version) >= 0) continue
    if (key(pkg.id) === key(BepInEx) || reservedPlugin(pkg.id)) fail('不能通过插件仓库替换运行库或桥接组件。')
    if (current && (!current.managed || !current.enabled || current.id !== pkg.id))
      fail(pkg.id + ' 已停用或安装身份不明，请先核对。')
    if (current?.version === pkg.version) fail('已经安装该版本。')
    if (plan.size >= 100) fail('依赖项数量超限。')
    plan.set(key(pkg.id), pkg)
    for (const dep of pkg.dependencies) {
      const { id, min } = requirement(dep)
      const installed = find(mods, id)
      const target = plan.get(key(id))
      if (target && compare(target.version, min) >= 0) continue
      if (
        !target &&
        installed?.enabled &&
        installed.managed &&
        installed.version &&
        compare(installed.version, min) >= 0
      )
        continue
      if (key(id) === key(root.id)) fail('本次选择的版本无法满足反向依赖。')
      const chosen = packages
        .filter(
          p =>
            key(p.id) === key(id) &&
            compare(p.version, min) >= 0 &&
            (!state.pins[key(id)] || state.pins[key(id)] === p.version)
        )
        .sort((a, b) => compare(a.version, b.version))[0]
      if (!chosen) fail('缺少可安装依赖 ' + id + ' ≥ ' + min)
      pending.push(chosen)
    }
  }
  const after = mods
    .filter(m => !plan.has(key(m.id)))
    .concat([...plan.values()].map(p => virtualAddon(p, state)))
  assertDependencies(mods, after, state)
  return [...plan.values()]
}
