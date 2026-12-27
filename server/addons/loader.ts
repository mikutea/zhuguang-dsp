import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import type { Addon } from '../../shared/addons.js'
import { BepInEx, verifiedPayload, type PackageRecord } from './catalog.js'
import {
  checksum,
  entries,
  fail,
  installedPackages,
  key,
  loaderTarget,
  parseJSON,
  read,
  safe,
  sha,
  stat,
  version,
  type AddonOptions
} from './files.js'
import type { Edit, HistoryEntry, State } from './history.js'
import { assertDependencies, find } from './inventory.js'

const core = 'BepInEx/core/BepInEx.dll'
const preloader = 'BepInEx/core/BepInEx.Preloader.dll'
const ini = 'doorstop_config.ini'
const required = [core, preloader, 'winhttp.dll', ini]
const entry = z
  .object({
    package: z.string().optional(),
    id: z.string().optional(),
    version: version,
    managedLoaderFiles: z
      .array(
        z
          .object({
            target: z.string().refine(n => n !== installedPackages && n !== ini && loaderTarget(n)),
            sha256: checksum
          })
          .strict()
      )
      .max(96)
      .optional()
  })
  .passthrough()
const installed = z
  .object({
    schema: z.literal(1).optional(),
    packages: z.array(entry).max(500)
  })
  .passthrough()

function verifyBoot(data: Buffer) {
  if (!data.length || data.length > 65536) fail('Doorstop 配置文件大小异常。')
  const sections = new Map<string, string>()
  for (const raw of new TextDecoder('utf8', { fatal: true }).decode(data).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^[;#]/.test(line) || /^\[[a-z0-9_]+\]$/i.test(line)) continue
    const pair = /^([a-z0-9_]+)\s*=\s*(.*)$/i.exec(line)
    if (!pair) fail('无法确认 Doorstop 启动配置。')
    const name = key(pair[1]!).replaceAll('_', '')
    const value = pair[2]!.trim()
    if (sections.has(name)) fail('Doorstop 配置包含重复项。')
    sections.set(name, value)
    if (name !== 'targetassembly' && value && !/^(?:true|false|0|1)$/i.test(value)) {
      fail('Doorstop 包含其他加载路径或无法核实的选项，请先人工确认。')
    }
  }
  const target = (sections.get('targetassembly') ?? '').replaceAll('\\', '/').replace(/^\.\//, '')
  if (key(target) !== key(preloader) || !/^(?:true|1)$/i.test(sections.get('enabled') ?? '')) {
    fail('Doorstop 未启用或者没有指向本机 BepInEx 预加载器。')
  }
}

/** Handle text placeholders only in explicit demo mode. No library is loaded or executed. */
export function binary(name: string, data: Buffer, demo: boolean) {
  if (demo && data.subarray(0, 9).toString() === 'DEMO ONLY') return
  const invalid = () => fail('运行库文件类型或 Windows 架构与目标不符。')
  if (data.length < 128 || data.readUInt16LE(0) !== 0x5a4d) invalid()
  const pe = data.readUInt32LE(0x3c)
  if (
    pe + 24 + 240 > data.length ||
    data.readUInt32LE(pe) !== 0x4550 ||
    !(data.readUInt16LE(pe + 22) & 0x2000)
  )
    invalid()
  const machine = data.readUInt16LE(pe + 4),
    header = pe + 24,
    magic = data.readUInt16LE(header)
  if (name === 'winhttp.dll') {
    if (machine !== 0x8664 || magic !== 0x20b) invalid()
  } else {
    if (!((machine === 0x14c && magic === 0x10b) || (machine === 0x8664 && magic === 0x20b))) invalid()
    if (data.readUInt32LE(header + (magic === 0x10b ? 96 : 112) + 14 * 8) === 0) invalid()
  }
}

async function localFile(root: string, target: string) {
  if (!loaderTarget(target)) fail('目标不是受支持的运行库文件。')
  return read(await safe(root, ...target.split('/')), 64 * 1024 ** 2)
}
export async function verifyStartup(root: string, demo: boolean) {
  if (await stat(await safe(root, 'version.dll'))) fail('存在其他引导组件，无法确认启动方式。')
  for (const target of required) {
    const bytes = await localFile(root, target)
    if (!bytes) fail('运行库启动文件不完整，需先核对引导配置。')
    if (target === ini) verifyBoot(bytes)
    else binary(target, bytes, demo)
  }
}

export function checkLoaderChange(mods: Addon[], state: State, target: string | null) {
  const current = find(mods, BepInEx)
  if (state.pins[key(BepInEx)] && state.pins[key(BepInEx)] !== target) fail('BepInEx 已锁定，请先解锁。')
  const rest = mods.filter(m => m !== current)
  if (target === null) {
    if (rest.some(m => m.enabled)) fail('仍有插件依赖运行库，无法回退到未安装的状态。')
    return
  }
  const replacement: Addon = {
    id: BepInEx,
    name: 'BepInEx',
    version: target,
    enabled: true,
    side: 'both',
    dependencies: [],
    managed: true,
    protected: true,
    issues: [],
    locked: null
  }
  assertDependencies(mods, [...rest, replacement], state)
}

export async function payload(opts: Pick<AddonOptions, 'packagesDir' | 'demo'>, pkg: PackageRecord) {
  if (
    pkg.id !== BepInEx ||
    pkg.name !== 'BepInEx' ||
    !pkg.version.startsWith('5.') ||
    pkg.dependencies.length
  ) {
    fail('此通道只支持已核实的 xiaoye97 BepInEx 5 运行库包。')
  }
  const zip = await verifiedPayload(opts.packagesDir, pkg)
  const files = new Map<string, Buffer>()
  for (const [name, bytes] of zip) {
    if (/^(?:manifest\.json|icon\.png|(?:readme|changelog|license)(?:\.md|\.txt)?)$/i.test(name)) continue
    if (!name.startsWith('BepInExPack/')) fail('运行库未使用 BepInExPack 包目录。')
    const target = name.slice('BepInExPack/'.length)
    if (
      /^(?:BepInEx\/config\/BepInEx\.cfg|(?:BepInEx\/(?:patchers|plugins|monomod)\/)?(?:README|LICENSE|CHANGELOG)(?:\.txt|\.md)?)$/i.test(
        target
      )
    )
      continue
    if (!loaderTarget(target) || target === installedPackages || !bytes.length)
      fail('运行库包包含非核心文件或未知安装路径。')
    if (target === ini) verifyBoot(bytes)
    if (/\.dll$/i.test(target)) binary(target, bytes, opts.demo)
    files.set(target, bytes)
  }
  if (required.some(n => !files.has(n))) fail('运行库包需要完整的核心、预加载器、引导 DLL 和配置。')
  return files
}

export async function prepareLoader(opts: AddonOptions, pkg: PackageRecord, mods: Addon[], state: State) {
  const current = find(mods, BepInEx)
  const from = current?.version ?? null
  if (current && (!current.managed || !from)) fail('请先核实当前 BepInEx 的实际安装版本。')
  if (pkg.version === from) fail('已经安装该版本。')
  if (!opts.demo && !opts.isStopped) fail('未接入独立停服检查，拒绝修改运行库。')
  if (!opts.demo && !(await stat(await safe(opts.gameDir, 'DSPGAME.exe')))?.isFile())
    fail('游戏根目录缺少启动文件。')
  checkLoaderChange(mods, state, pkg.version)
  if (from) await verifyStartup(opts.gameDir, opts.demo)
  else if (
    (await entries(await safe(opts.gameDir, 'BepInEx', 'core'))).length ||
    (await stat(await safe(opts.gameDir, 'version.dll'))) ||
    (await localFile(opts.gameDir, 'winhttp.dll')) ||
    (await localFile(opts.gameDir, ini))
  ) {
    fail('已有未登记的加载器文件，请先确认安装来源。')
  }

  const paths = await payload(opts, pkg)
  const old = await localFile(opts.gameDir, installedPackages)
  const doc = installed.parse(old ? parseJSON(old) : { schema: 1, packages: [] })
  const mine = (p: z.infer<typeof entry>) => key(p.package ?? p.id ?? '') === key(BepInEx)
  const ours = doc.packages.filter(mine)
  if (ours.length > 1 || (ours[0] && ours[0].version !== from)) fail('运行库安装记录冲突。')

  const previous = ours[0]?.managedLoaderFiles ?? []
  for (const record of previous) {
    const actual = await localFile(opts.gameDir, record.target)
    if (!actual || sha(actual) !== record.sha256) fail('上次更新后核心文件发生外部变化，请先核查。')
  }
  const owned = [...paths]
    .filter(([name]) => name !== ini)
    .map(([target, data]) => ({ target, sha256: sha(data) }))
  const record = {
    ...doc,
    schema: 1,
    updatedAt: new Date().toISOString(),
    packages: [
      ...doc.packages.filter(p => !mine(p)),
      {
        package: BepInEx,
        version: pkg.version,
        sha256: key(pkg.sha256),
        managedLoaderFiles: owned
      }
    ]
  }
  const edits: Edit[] = []
  for (const obsolete of previous) {
    if (!owned.some(item => key(item.target) === key(obsolete.target))) {
      edits.push({ target: obsolete.target, from: 'loader', to: null, expected: obsolete.sha256 })
    }
  }
  paths.set(installedPackages, Buffer.from(JSON.stringify(record, null, 2) + '\n'))
  for (const [target, data] of paths) {
    const existing = await localFile(opts.gameDir, target)
    if (target === ini && existing) continue // Preserve the server's actual startup choices.
    if (existing?.equals(data)) continue
    edits.push({
      target,
      from: existing ? 'loader' : null,
      to: 'loader',
      expected: existing ? sha(existing) : undefined,
      create: async destination => writeFile(destination, data, { flag: 'wx', mode: 0o600 })
    })
  }
  if (edits.length > 100) fail('运行库文件数量超出单次变更限制。')
  const loader: HistoryEntry['loader'] = { from, to: pkg.version }
  return { edits, loader }
}
