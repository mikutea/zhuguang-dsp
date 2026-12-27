import { BepInEx, localPackages, verifiedPayload, verifyPlugin, type PackageRecord } from './catalog.js'
import { entries, key, loaderTarget, read, safe, sha, stat, type AddonOptions } from './files.js'

export const optional = /^(?:.*\/)?(?:icon\.png|(?:readme|license|changelog)(?:\.txt|\.md)?|[^/]+\.pdb)$/i

/** Examine only files accounted for by a verified package. An unknown file blocks ownership of the whole directory. */
async function matches(dir: string, expected: Map<string, Buffer>, prefix = ''): Promise<boolean> {
  const found = new Set<string>()
  const directories = new Set<string>()
  for (const name of expected.keys()) {
    const parts = name.split('/')
    for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/'))
  }
  async function walk(current: string, relative: string) {
    for (const name of await entries(current)) {
      const path = relative + name
      const location = await safe(current, name)
      const item = await stat(location)
      if (item?.isDirectory()) {
        if (!directories.has(path) || !(await walk(location, path + '/'))) return false
      } else {
        const data = expected.get(path)
        if (!data || item?.size !== data.length) return false
        const bytes = await read(location, data.length)
        if (!bytes || sha(bytes) !== sha(data)) return false
        found.add(path)
      }
    }
    return true
  }
  if (!(await walk(dir, prefix))) return false
  return [...expected.keys()].every(p => optional.test(p) || found.has(p))
}

/** No probing of the existing loader's configuration, plugin tree, passwords or game state. */
async function matchesLoader(opts: AddonOptions, candidate: PackageRecord) {
  if (candidate.id !== BepInEx || candidate.dependencies.length || !candidate.version.startsWith('5.'))
    return false
  const zip = await verifiedPayload(opts.packagesDir, candidate)
  const core = new Map<string, Buffer>()
  for (const [name, data] of zip) {
    if (!name.startsWith('BepInExPack/BepInEx/core/')) continue
    const rel = name.slice('BepInExPack/'.length)
    if (!loaderTarget(rel)) return false
    core.set(rel, data)
  }
  if (!core.has('BepInEx/core/BepInEx.dll') || !core.has('BepInEx/core/BepInEx.Preloader.dll')) return false
  const dll = zip.get('BepInExPack/winhttp.dll')
  if (!dll?.length) return false
  const installed = await read(await safe(opts.gameDir, 'winhttp.dll'), dll.length)
  return (
    !!installed &&
    sha(installed) === sha(dll) &&
    matches(await safe(opts.gameDir, 'BepInEx', 'core'), core, 'BepInEx/core/')
  )
}

/** Unlike a legacy adoption, the Starter install must still have its original manifest. */
export async function matchesStarterInstall(opts: AddonOptions, pkg: PackageRecord) {
  if (pkg.id === BepInEx) return matchesLoader(opts, pkg)
  if (await stat(await safe(opts.gameDir, 'BepInEx', 'patchers', pkg.id))) return false
  const dir = await safe(opts.gameDir, 'BepInEx', 'plugins', pkg.id)
  return matches(dir, await verifyPlugin(opts.packagesDir, pkg))
}

/** Do not accept the package lock by itself. Require one exact contents match, with no guess between versions. */
export async function recognize(
  opts: AddonOptions,
  id: string,
  dir?: string,
  packages = () => localPackages(opts)
): Promise<PackageRecord | null> {
  const candidates = (await packages()).filter(p => p.id === id)
  let matched: PackageRecord | null = null
  for (const pkg of candidates) {
    let same = false
    try {
      if (dir) {
        const files = await verifyPlugin(opts.packagesDir, pkg)
        files.delete('manifest.json')
        same = await matches(dir, files)
      } else same = await matchesLoader(opts, pkg)
    } catch {
      // A missing, unsafe or altered package cannot identify the installation.
      continue
    }
    if (!same) continue
    if (matched) return null
    matched = pkg
  }
  return matched
}

export async function bridgeDirectory(dir: string, name: string) {
  if (!['dyson-control', 'dysoncontrolbridge', 'zhuguangaccess'].includes(key(name))) return false
  const component = key(name) === 'zhuguangaccess' ? 'zhuguangaccess' : 'dysoncontrolbridge'
  const members = await entries(dir)
  if (!members.some(file => key(file) === component + '.dll')) return false
  for (const file of members) {
    if (!['.dll', '.pdb', '.xml'].some(ext => key(file) === component + ext)) return false
    const info = await stat(await safe(dir, file))
    if (!info?.isFile() || info.size === 0) return false
  }
  return true
}
