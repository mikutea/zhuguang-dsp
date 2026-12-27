import path from 'node:path'
import { z } from 'zod'
import type { Addon } from '../../shared/addons.js'
import { assertLocalVolume } from '../config.js'
import { clientFiles } from '../distribution.js'
import { unzip } from './archive.js'
import {
  Api, approvedCatalog, BepInEx, catalog, manifest, Nebula, packageSources, requirement, verifyPlugin, type PackageRecord
} from './catalog.js'
import {
  checksum, dependency, entries, fail, key, PackageError, packageId, parseJSON, read,
  reservedPlugin, safe, safeName, sha, version
} from './files.js'
import { exportProblems, virtualAddon } from './inventory.js'
import { binary, payload } from './loader.js'
import { checkPluginPaths, checkRequirements, localPackagePath, writeExclusive } from './stage.js'

const help = [
  '仅检查新服双端基础包。使用本机独立目录，ZIP 命名为 Owner-Name-X.Y.Z.zip。',
  'node dist/server/addons/bootstrap.js check --repo DIR [--template FILE.json | --review FILE.json]',
  'node dist/server/addons/bootstrap.js lock --repo DIR --review FILE.json --out FILE.json --confirm SHA256',
  '首次先运行 check。--template 另存未核验模板。请独立核实发布者、版本、直接依赖、适用端和原包摘要。',
  '所有路径均为本机绝对路径。清单放在仓库外，已有文件不会覆盖。不会下载、安装或执行任何模组。'
].join('\n')
const community = 'dyson-sphere-program'
const maxCatalog = 4 * 1024 ** 2
const maxZip = 80 * 1024 ** 2

// A drive letter can be a mapped share. Check each distinct volume once before
// reading a file in these local operator commands, without changing server I/O.
export function checkBootstrapVolumes(paths: string[]) {
  if (process.platform !== 'win32') return
  const roots = new Set<string>()
  for (const file of paths) {
    if (!/^[a-z]:[\\/]/i.test(file)) fail('仅接受本机绝对路径。')
    roots.add(file[0].toUpperCase() + ':\\')
  }
  for (const root of roots) {
    try {
      assertLocalVolume(root)
    } catch {
      fail('请使用本机固定磁盘，不能使用映射盘或无法确认类型的卷。')
    }
  }
}
const review = z.strictObject({
  status: z.literal('reviewed'),
  community: z.literal(community),
  scope: z.literal('both'),
  candidates: z.array(z.strictObject({
    id: packageId, version, sha256: checksum, dependencies: z.array(dependency).max(100)
  })).min(3).max(500)
})
type Candidate = z.infer<typeof review>['candidates'][number]
const encode = (data: unknown) => {
  const bytes = Buffer.from(JSON.stringify(data, null, 2) + '\n')
  if (bytes.length > maxCatalog) fail('清单超过 4 MiB。')
  return bytes
}

// The review file has no "packages" key, even after the operator fills it in.
// Neither it nor an inspection report can be consumed as an installation source.
async function reviewed(file: string) {
  const bytes = await read(file, maxCatalog)
  if (!bytes) fail('未找到独立核验记录。')
  try {
    return review.parse(parseJSON(bytes)).candidates
  } catch {
    fail('核验记录无效。请逐包核实双端用途、身份、版本、依赖和独立 SHA-256，再将 status 改为 reviewed。')
  }
}

async function external(repo: string, value: string, output: boolean) {
  const name = path.basename(value)
  const dir = await localPackagePath(path.dirname(value), 'repo')
  if (key(dir + path.sep).startsWith(key(repo + path.sep)) || !safeName(name) ||
      !/\.json$/i.test(name) || [approvedCatalog, 'catalog.json', 'dsp-mod-lock.json',
        '.dyson-control-packages.json', 'release.json'].includes(key(name)))
    fail('请在仓库和游戏目录外指定独立的 JSON 文件。')
  const file = await safe(dir, name)
  return output ? file : localPackagePath(file, 'json')
}

async function archives(repo: string) {
  const names = await entries(repo)
  if (names.some(name => ['catalog.json', approvedCatalog].includes(key(name))))
    fail('新服起步须使用独立仓库，不能与已有生效清单混用。已有仓库请用 stage。')
  const files = names.filter(name => /\.zip$/i.test(name))
  if (files.length > 500) fail('一次最多核验 500 个 ZIP。')
  return files
}

async function observedDependencies(bytes: Buffer) {
  const data = (await unzip(bytes)).get('manifest.json')
  if (!data || data.length > 256 * 1024) fail('缺少有效的 manifest.json。')
  return manifest.parse(parseJSON(data)).dependencies
}

// These relative paths are consumed by the Windows bridge and entry builds.
// Check the expected managed DLL headers without loading any assembly.
export function checkCore(id: string, files: Map<string, Buffer>) {
  const required = id === Nebula
    ? ['NebulaModel.dll', 'NebulaNetwork.dll', 'NebulaWorld.dll', 'NebulaPatcher.dll', 'websocket-sharp.dll']
    : id === Api ? ['NebulaAPI.dll'] : []
  for (const name of required) {
    const data = files.get(name)
    if (!data) fail('缺少核心程序集 ' + name + '，请核对包版本和目录结构。')
    binary(name, data, false)
  }
}

async function inspect(repo: string, files: string[], expected?: Candidate[]) {
  const pins = new Map(expected?.map(p => [p.id, p]))
  if (expected && (pins.size !== expected.length || pins.size !== files.length))
    fail('ZIP 与核验记录须逐一对应，请检查遗漏、多余项和重复版本。')
  const records: PackageRecord[] = []
  const ids = new Set<string>()
  const dlls = new Set(['zhuguangdirect.dll', 'zhuguangentry.dll'])
  for (const file of files) {
    const stem = file.slice(0, -4)
    if (!file.endsWith('.zip') || !safeName(file) || !dependency.safeParse(stem).success)
      fail('请将每个原始 ZIP 按准确的 Owner-Name-X.Y.Z.zip 命名。')
    const { id, min: v } = requirement(stem)
    const normalized = key(id)
    if (reservedPlugin(id) || normalized === 'zhuguang-direct') fail('请将管理桥接和直连组件移出模组仓库。')
    if (ids.has(normalized)) fail(id + ' 出现多个版本或重复身份。')
    ids.add(normalized)
    const canonical = [BepInEx, Nebula, Api].find(core => key(core) === normalized)
    if (canonical && canonical !== id) fail('核心包名称大小写须精确匹配 ' + canonical + '。')
    const pin = pins.get(id)
    if (expected && pin?.version !== v) fail(file + ' 与已核验的作者、包名或版本不符。')
    try {
      const bytes = await read(await safe(repo, file), maxZip)
      if (!bytes || bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) fail('ZIP 文件头无效。')
      const digest = sha(bytes)
      if (pin && digest !== key(pin.sha256)) fail('原始 ZIP 与独立 SHA-256 不匹配。')
      const [namespace, name] = id.split('-')
      const pkg: PackageRecord = {
        id, namespace, name, version: v, file, sha256: digest,
        dependencies: [...(pin?.dependencies ?? await observedDependencies(bytes))].sort()
      }
      checkRequirements(pkg)
      const raw = id === BepInEx
        ? await payload({ packagesDir: repo, demo: false }, pkg)
        : await verifyPlugin(repo, pkg, bytes)
      if (id !== BepInEx) checkPluginPaths(raw)
      checkCore(id, raw)
      let client: Map<string, Buffer>
      try {
        client = clientFiles(pkg, raw)
      } catch {
        fail('不符合启动器允许的客户端文件范围。')
      }
      for (const path of client.keys()) {
        if (!/\.dll$/i.test(path)) continue
        const dll = key(path.split('/').at(-1)!)
        if (dlls.has(dll)) fail('存在与其他包或直连组件同名的 DLL。')
        dlls.add(dll)
      }
      records.push(pkg)
    } catch (error) {
      fail(file + ' ' + (error instanceof PackageError ? error.message : '清单或包内容无法核实。'))
    }
  }
  const state = { pins: {}, sides: {}, changes: [], pending: null }
  const mods: Addon[] = records.map(pkg => ({ ...virtualAddon(pkg, state), side: 'both' }))
  const issues = exportProblems(mods)
  if (issues.length) fail(issues.join('\n'))
  return { records, mods }
}

/** Check the entire new repository against supplied pins, before publishing a
 * lock or using one. Never infer trust from the archives being inspected. */
export async function verifyBaseline(directory: string, expected: PackageRecord[]): Promise<Addon[]> {
  const repo = await localPackagePath(directory, 'repo')
  return (await inspect(repo, await archives(repo), expected)).mods
}

/** Recheck a finalized, single-version, dual-side baseline before making a profile. */
export async function verifiedBootstrapMods(directory: string, lockFile: string): Promise<Addon[]> {
  const repo = await localPackagePath(directory, 'repo')
  const locked = await catalog(await external(repo, lockFile, false))
  return verifyBaseline(repo, locked)
}

/** Read-only diagnostics for an established repository. Check the same catalog
 * conflicts as the server, but inspect only the locked baseline. A staged or
 * approved update is not evidence that it is installed or intended for clients. */
export async function verifiedCatalogMods(directory: string, lockFile: string): Promise<Addon[]> {
  const repo = await localPackagePath(directory, 'repo')
  const lock = await localPackagePath(lockFile, 'json')
  await packageSources({ packagesDir: repo, lockFile: lock, demo: false, gameDir: '', dataDir: '' })
  const locked = await catalog(lock)
  return (await inspect(repo, locked.map(pkg => pkg.file), locked)).mods
}

function options([mode, ...args]: string[]) {
  if (mode !== 'check' && mode !== 'lock') fail(help)
  const flags = new Map<string, string>()
  const allowed = ['--repo', '--review', ...(mode === 'check' ? ['--template'] : ['--out', '--confirm'])]
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1]
    if (!allowed.includes(name) || flags.has(name) || !value || value.startsWith('--')) fail(help)
    flags.set(name, value)
  }
  if (!flags.has('--repo') || (flags.has('--template') && flags.has('--review')) ||
      (mode === 'lock' && (flags.size !== allowed.length || !checksum.safeParse(flags.get('--confirm')).success)))
    fail(help)
  return { mode, flags }
}

export async function bootstrap(args: string[]) {
  const { mode, flags } = options(args)
  checkBootstrapVolumes([...flags].filter(([name]) => name !== '--confirm').map(([, value]) => value))
  const repo = await localPackagePath(flags.get('--repo')!, 'repo')
  const file = flags.get('--review')
  const reviewFile = file ? await external(repo, file, false) : undefined
  const expected = reviewFile ? await reviewed(reviewFile) : undefined
  const { records } = await inspect(repo, await archives(repo), expected)
  const warnings: string[] = []
  // The server can accept other reviewed 5.x builds. The launcher's independent
  // bootstrap component has a narrower allowlist in scripts/prepare-launcher.py.
  if (records.find(p => p.id === BepInEx)?.sha256 !== 'ea24d1c33fa63be98768d65057a79002a77a5fb20dab3c7e072cbd3044a1b9fe')
    warnings.push('此 BepInEx ZIP 不能直接提供当前启动器构建所需的引导组件。请另行核对构建要求。')
  for (const pkg of records)
    if (['jhosef-essentials', 'commonapi-commonapi'].includes(key(pkg.id)))
      warnings.push(pkg.id + ' 还需要单独核准启动器的预加载器规则。')
  const template = flags.get('--template')
  let digest: string | undefined
  if (template) {
    const target = await external(repo, template, true)
    const candidates = records.map(({ id, version, dependencies }) => ({ id, version, sha256: '', dependencies }))
    await writeExclusive(path.dirname(target), path.basename(target),
      encode({ status: 'unverified', community, scope: 'both', candidates }))
  } else if (reviewFile) {
    const bytes = encode({ community, packages: records })
    digest = sha(bytes)
    if (mode === 'lock') {
      if (key(flags.get('--confirm')!) !== digest) fail('确认摘要与当前拟生成的锁文件不同，请重新 check。')
      const target = await external(repo, flags.get('--out')!, true)
      if (JSON.stringify(await reviewed(reviewFile)) !== JSON.stringify(expected) ||
          JSON.stringify(await archives(repo)) !== JSON.stringify(records.map(pkg => pkg.file)))
        fail('核验记录或仓库在检查期间发生变化，请重新 check。')
      await writeExclusive(path.dirname(target), path.basename(target), bytes)
    }
  }
  return { candidates: records, warnings, digest, written: template ? 'template' : mode === 'lock' ? 'lock' : null }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') console.log(help)
  else try {
    const report = await bootstrap(args)
    for (const item of report.candidates)
      console.log(item.file + '\n  实测 SHA-256 ' + item.sha256 + '\n  直接依赖 ' + (item.dependencies.join('，') || '无'))
    for (const warning of report.warnings) console.log('注意　' + warning)
    if (report.digest)
      console.log((report.written ? '已新建锁文件' : '复核通过，拟生成锁文件') + ' SHA-256 ' + report.digest)
    else
      console.log((report.written ? '已新建未核验模板。' : '只读预检完成。') + '实测值不能证明发布者身份，请独立核验。')
    console.log('未安装或执行模组。仍须核对游戏版本、双端适用性并实测加入和重连。')
  } catch (error) {
    console.error(error instanceof PackageError ? error.message : '核验失败，请检查本机目录、文件权限及清单。')
    process.exitCode = 1
  }
}
