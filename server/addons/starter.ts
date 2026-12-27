import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Addon, StarterTarget } from '../../shared/addons.js'
import type { Config } from '../config.js'
import { checkBootstrapVolumes, verifyBaseline } from './bootstrap.js'
import { BepInEx, verifiedPayload, verifyPlugin, type PackageRecord } from './catalog.js'
import { entries, fail, installedPackages, key, PackageError, read, safe, sha, stat, type AddonOptions } from './files.js'
import { installedSource, type State } from './history.js'
import { matchesStarterInstall } from './recognize.js'
import { checkPluginPaths, download, localPackagePath, writeExclusive } from './stage.js'

// The eight original public Thunderstore archives in the reviewed Nebula 0.9.27
// dependency closure. No floating versions, caller-supplied URLs or bundle data.
// Dependency strings retain the minimum declared in the upstream manifest.
const preset = [
  ['CommonAPI-DSPModSave', '1.2.2',
    '89f7e2aba66b633da3bb5bc28a64c71fd4538f6edd427919264281661ca8b8b0',
    ['xiaoye97-BepInEx-5.4.11']],
  ['PhantomGamers-IlLine', '1.0.0',
    'b10a7cf714c5fe60d50d77e0636a7bef3ad1283879265d5befbbb97a07a523fe',
    ['xiaoye97-BepInEx-5.4.11']],
  ['nebula-NebulaMultiplayerMod', '0.9.27',
    '8a225f43ac20c4b8332e9f6495397466bd5ec16700288689edffcd3d859c1a04',
    [
      'PhantomGamers-IlLine-1.0.0',
      'nebula-NebulaMultiplayerModApi-2.1.0',
      'starfi5h-BulletTime-1.6.0',
      'starfi5h-ErrorAnalyzer-1.3.3',
      'starfi5h-NebulaCompatibilityAssist-0.5.1',
      'xiaoye97-BepInEx-5.4.17'
    ]],
  ['nebula-NebulaMultiplayerModApi', '2.1.0',
    'e3e7849c616798ef45bd2b50938bafe632e8fda10c5d2da4ebd7bbbe7e83bba0',
    ['xiaoye97-BepInEx-5.4.17']],
  ['starfi5h-BulletTime', '1.6.0',
    'c6ac9fa0064620d0d895a6c1fdc373cc60f96f0d58568068af0b4f699325eb8a',
    [
      'nebula-NebulaMultiplayerModApi-2.1.0',
      'xiaoye97-BepInEx-5.4.17'
    ]],
  ['starfi5h-ErrorAnalyzer', '1.3.3',
    'b05c0b94375772c90c8464a1b5108a189a4c62b5bb49415431c7c7e26d77e144',
    ['xiaoye97-BepInEx-5.4.17']],
  ['starfi5h-NebulaCompatibilityAssist', '0.5.1',
    'a7b7cc545843f813b9920a22fe75f63a137e1c32c6cadeec11990e1d3f7c5604',
    [
      'CommonAPI-DSPModSave-1.2.2',
      'nebula-NebulaMultiplayerMod-0.9.20',
      'xiaoye97-BepInEx-5.4.17'
    ]],
  ['xiaoye97-BepInEx', '5.4.17',
    'ea24d1c33fa63be98768d65057a79002a77a5fb20dab3c7e072cbd3044a1b9fe',
    []]
] as const

type Options = {
  apply?: boolean
  offline?: boolean
  signal?: AbortSignal
  onProgress?: (message: string) => void
}
type Status = 'verified' | 'missing' | 'downloaded'
const lockName = 'mod-lock.json'
const maxZip = 80 * 1024 ** 2
const changed = '准备期间仓库已变化，已停止操作。请检查已保留的文件后重新预览。'

function records(): PackageRecord[] {
  return preset.map(([id, version, sha256, dependencies]) => {
    const [namespace, name] = id.split('-')
    return { id, namespace, name, version, file: id + '-' + version + '.zip', sha256, dependencies: [...dependencies] }
  })
}

const encodeLock = (packages: PackageRecord[]) =>
  Buffer.from(JSON.stringify({ community: 'dyson-sphere-program', packages }, null, 2) + '\n')

/** Only offer the shortcut on a complete, unmodified Starter installation. A
 * matching manifest or release number alone does not identify installed bytes. */
export async function starterSides(opts: AddonOptions, mods: Addon[], state: State): Promise<StarterTarget[]> {
  if (opts.demo || state.pending) return []
  const packages = records()
  const targets: StarterTarget[] = []
  const loader = state.changes.find(c => c.loader)
  const receipt = loader?.files.find(f => f.target === installedPackages)?.after
  if (!receipt) return []
  for (const pkg of packages) {
    const mod = mods.find(m => m.id === pkg.id)
    if (!mod?.enabled || !mod.managed || mod.version !== pkg.version ||
        (mod.locked && mod.locked !== pkg.version)) return []
    if (pkg.id === BepInEx) {
      if (loader?.loader?.to !== pkg.version) return []
    } else {
      const source = installedSource(state, pkg.id)
      if (source?.version !== pkg.version || source.sha256 !== pkg.sha256) return []
    }
    if (mod.side === 'unknown') targets.push({ id: pkg.id, version: pkg.version })
  }
  // Skip all archive and tree comparisons once the owner has made their choices.
  if (!targets.length) return []
  try {
    if (!(await read(opts.lockFile))?.equals(encodeLock(packages))) return []
    const installed = await read(await safe(opts.gameDir, ...installedPackages.split('/')))
    if (!installed || sha(installed) !== receipt.hash) return []
    for (const pkg of packages) if (!(await matchesStarterInstall(opts, pkg))) return []
  } catch {
    // A failed optional verification must not take away manual management.
    return []
  }
  return targets
}

function layout(config: Config) {
  const { dataDir, packagesDir, lockFile } = config
  const home = dirname(dataDir)
  if (config.mode !== 'windows' || !isAbsolute(home) || home !== resolve(home) ||
      dirname(home) === home || dataDir !== join(home, 'Data') ||
      packagesDir !== join(home, 'Packages') || lockFile !== join(home, lockName))
    fail('请使用新建向导生成的本机目录，Data、Packages 与 mod-lock.json 须同级。')
  checkBootstrapVolumes([home])
  return { home, repo: packagesDir, dataDir }
}

async function validateArchive(repo: string, pkg: PackageRecord, bytes: Buffer | null) {
  if (!bytes || bytes.length > maxZip || sha(bytes) !== pkg.sha256)
    fail(pkg.file + ' 的 SHA-256 不符。请保留原件，在仓库外核对作者和版本后重试。')
  if (pkg.id === BepInEx) await verifiedPayload(repo, pkg, bytes)
  else checkPluginPaths(await verifyPlugin(repo, pkg, bytes))
}

async function prepare(config: Config, options: Options) {
  const { home, repo, dataDir } = layout(config)
  const { signal, onProgress } = options
  const applied = options.apply === true
  const packages = records()
  const lock = encodeLock(packages)
  const lockSha256 = sha(lock)
  const check = () => {
    if (signal?.aborted) fail('已取消准备，已经核验的文件会保留。')
  }
  // Only the exact canonical filenames are legal here. Even an inactive
  // catalog or extra version belongs to the incremental workflow instead.
  async function inventory(expected?: Set<string>) {
    check()
    await localPackagePath(home, 'repo')
    await localPackagePath(dataDir, 'repo')
    await localPackagePath(repo, 'repo')
    if ((await entries(home)).some(n => key(n) === lockName))
      fail('已有 mod-lock.json，未覆盖。请核对现有清单，增补版本时使用单包流程。')
    const names = await entries(repo)
    for (const name of names) {
      if (!packages.some(p => p.file === name))
        fail('Packages 含有预设以外的文件或目录。请保留原仓库并使用独立的新服目录。')
      if (!(await stat(await safe(repo, name)))?.isFile()) fail(name + ' 必须是独立普通文件。')
    }
    if (expected && (expected.size !== names.length || names.some(n => !expected.has(n)))) fail(changed)
    return new Set(names)
  }

  const present = await inventory()
  const status = new Map<string, Status>()
  for (const pkg of packages) {
    check()
    if (present.has(pkg.file)) {
      onProgress?.('正在核验 ' + pkg.file)
      await validateArchive(repo, pkg, await read(await safe(repo, pkg.file), maxZip))
      status.set(pkg.file, 'verified')
    } else status.set(pkg.file, 'missing')
  }
  const missing = packages.filter(pkg => !present.has(pkg.file))
  if (applied && missing.length && options.offline !== false)
    fail('本机缺少以下原包，未联网。请补齐后重试或明确选择下载缺项。\n' +
      missing.map(p => p.file).join('\n'))

  if (applied && options.offline === false) {
    for (const pkg of missing) {
      onProgress?.('正在从 Thunderstore 获取 ' + pkg.file)
      await inventory(present)
      check()
      let bytes: Buffer
      try {
        bytes = await download(pkg, signal)
      } catch {
        check()
        fail(pkg.file + ' 下载中断或响应不符合要求。已核验的原包会保留，可重试或改用本地文件。')
      }
      check()
      await validateArchive(repo, pkg, bytes)
      await inventory(present)
      check()
      await writeExclusive(repo, pkg.file, bytes)
      present.add(pkg.file)
      status.set(pkg.file, 'downloaded')
    }
  }
  if (applied && present.size !== packages.length) fail(changed)
  if (present.size === packages.length) {
    onProgress?.('正在复核全部原包、核心组件和依赖。')
    // Run the same strict new-repository checks as a manually reviewed
    // bootstrap. A candidate cannot supply or overwrite its own trusted pin.
    await verifyBaseline(repo, packages)
    await inventory(present)
    check()
    if (applied) await writeExclusive(home, lockName, lock)
  }
  const items = packages.map(({ id, version, file, sha256, dependencies }) =>
    ({ id, version, file, sha256, dependencies, status: status.get(file)! }))
  return {
    applied, packages: items, lockSha256,
    missing: items.filter(p => p.status === 'missing').length,
    downloaded: items.filter(p => p.status === 'downloaded').length
  }
}

/** Preview by default. Only apply:true and offline:false together allow networking. */
export async function prepareStarter(config: Config, options: Options = {}) {
  try {
    return await prepare(config, options)
  } catch (error) {
    if (error instanceof PackageError) throw error
    fail('无法准备基础模组，请确认本机目录、受限权限与可用空间。已有文件不会被覆盖。')
  }
}
