import { z } from 'zod'
import type { AddonOffer } from '../../shared/addons.js'
import { unzip } from './archive.js'
import {
  checksum,
  dependency,
  fail,
  key,
  packageId,
  parseJSON,
  read,
  reservedPlugin,
  safe,
  serverComponent,
  sha,
  stat,
  version,
  type AddonOptions
} from './files.js'

export const BepInEx = 'xiaoye97-BepInEx'
export const Nebula = 'nebula-NebulaMultiplayerMod'
export const Api = 'nebula-NebulaMultiplayerModApi'
export const essential = (id: string) => [BepInEx, Nebula, Api].some(p => key(id) === key(p))
export const manifest = z.object({
  name: z.string().regex(/^[A-Za-z0-9_]{1,96}$/),
  version_number: version,
  dependencies: z.array(dependency).max(100).default([])
})
const record = z
  .object({
    id: packageId,
    name: manifest.shape.name,
    version,
    namespace: z.string().optional(),
    sha256: checksum,
    file: z.string(),
    dependencies: z.array(dependency).max(100)
  })
  .refine(
    item =>
      item.file === item.id + '-' + item.version + '.zip' &&
      item.name === item.id.split('-')[1] &&
      (item.namespace === undefined || item.namespace === item.id.split('-')[0]) &&
      !reservedPlugin(item.id)
  )
export type PackageRecord = z.infer<typeof record>
const catalogFile = z.object({
  community: z.literal('dyson-sphere-program').optional(),
  packages: z.array(record).max(500)
})
export const approvedCatalog = 'approved-authors.json'
export function compare(a: string, b: string) {
  const aa = a.split('.'),
    bb = b.split('.')
  for (let index = 0; index < 3; index++) {
    const diff = Number(aa[index]) - Number(bb[index])
    if (diff) return diff
  }
  return 0
}
export function requirement(dep: string) {
  const pos = dep.lastIndexOf('-')
  return { id: dep.slice(0, pos), min: dep.slice(pos + 1) }
}
export async function catalog(file: string) {
  if (!file) return []
  const bytes = await read(file, 4 * 1024 ** 2)
  if (!bytes) return []
  try {
    return catalogFile.parse(parseJSON(bytes)).packages
  } catch {
    fail('模组校验清单无效，请检查包身份、版本、文件名和依赖。')
  }
}

export async function packageSources(options: AddonOptions) {
  const extra = await safe(options.packagesDir, 'catalog.json')
  const bundled = options.demo ? [] : await catalog(options.lockFile)
  // A deployment lock may describe a repacked, localized build. Only the
  // separately reviewed repository can supply a pristine upstream reference.
  const approvals = await catalog(await safe(options.packagesDir, approvedCatalog))
  const originals = [...(await catalog(extra)), ...approvals]
  const unique = new Map<string, PackageRecord>()
  for (const pkg of [...bundled, ...originals]) {
    const id = key(pkg.file)
    const other = unique.get(id)
    if (other && key(other.sha256) !== key(pkg.sha256)) fail('同一包版本有多个校验值，请核实。')
    if (
      other &&
      (other.id !== pkg.id || [...other.dependencies].sort().join() !== [...pkg.dependencies].sort().join())
    )
      fail('同一包版本的作者、名称或依赖记录冲突。')
    unique.set(id, pkg)
  }
  return { packages: [...unique.values()], originals, approvals }
}

export async function localPackages(options: AddonOptions) {
  return (await packageSources(options)).packages
}

// A standard Thunderstore manifest does not identify its publisher. When a package
// does declare an identity, do not accept a conflict with the pinned record.
const archiveManifest = manifest.extend({
  dependencies: z.array(dependency).max(100),
  namespace: z.string().optional(),
  owner: z.string().optional(),
  author: z.string().optional(),
  full_name: z.string().optional()
})

export async function verifiedPayload(dir: string, pkg: PackageRecord, supplied?: Buffer) {
  const bytes = supplied ?? (await read(await safe(dir, pkg.file), 80 * 1024 ** 2))
  if (!bytes || bytes.length > 80 * 1024 ** 2 || sha(bytes) !== key(pkg.sha256))
    fail('本地 ZIP 缺失或 SHA-256 校验失败。')
  const files = await unzip(bytes)
  const raw = files.get('manifest.json')
  if (!raw || raw.length > 256 * 1024) fail('缺少有效的插件清单。')
  const result = archiveManifest.safeParse(parseJSON(raw))
  if (
    !result.success ||
    result.data.name !== pkg.name ||
    result.data.version_number !== pkg.version ||
    [result.data.namespace, result.data.owner, result.data.author].some(
      s => s !== undefined && s !== pkg.id.split('-')[0]
    ) ||
    (result.data.full_name !== undefined &&
      ![pkg.id, pkg.id + '-' + pkg.version].includes(result.data.full_name)) ||
    [...result.data.dependencies].sort().join() !== [...pkg.dependencies].sort().join()
  ) {
    fail('插件包的身份、版本或依赖与校验清单不一致。')
  }
  return files
}

export async function verifyPlugin(dir: string, pkg: PackageRecord, supplied?: Buffer) {
  if (key(pkg.id) === key(BepInEx) || reservedPlugin(pkg.id)) fail('基础组件不能通过普通插件安装。')
  const files = await verifiedPayload(dir, pkg, supplied)
  const plugin = new Map<string, Buffer>()
  let hasDll = false
  for (const [name, data] of files) {
    if (
      /^(?:BepInEx\/)?(?:core|patchers|config|monomod)\//i.test(name) ||
      serverComponent(name) ||
      /\.key$|\.pem$|\.pfx$|\.cfg$|(?:^|\/)\.env|(?:^|\/)winhttp\.dll$|\.(?:bat|cmd|vbs|com|exe|ps1|msi|scr)$/i.test(
        name
      )
    ) {
      fail('这个包包含受保护文件或需要专门的安装方式。')
    }
    const rel = name.replace(/^(?:BepInEx\/)?plugins\//i, '')
    if (plugin.has(key(rel)) || [...plugin.keys()].some(n => key(n) === key(rel))) fail('ZIP 内含重复目标。')
    if (/\.dll$/i.test(rel) && data.length > 0) hasDll = true
    plugin.set(rel, data)
  }
  if (!hasDll) fail('此包没有可安装的插件 DLL。')
  return plugin
}
export const localOffer = (pkg: PackageRecord, reason: string | null): AddonOffer => ({
  id: pkg.id,
  name: pkg.name,
  version: pkg.version,
  dependencies: pkg.dependencies,
  sha256: key(pkg.sha256),
  source: 'local',
  installable: reason === null,
  reason
})

export interface Publication {
  offer: AddonOffer
  /** Only a complete, active DSP listing qualifies for an automatic download. */
  file: { size: number; uuid: string } | null
}
export function sourceUrl(pkg: Pick<PackageRecord, 'id' | 'name' | 'version'>) {
  const owner = pkg.id.split('-')[0]!
  return 'https://thunderstore.io/package/download/' + owner + '/' + pkg.name + '/' + pkg.version + '/'
}
export class PluginCatalog {
  private verified = new Map<string, string>()
  private upstream?: { at: number; publications: Publication[] }
  private reading?: Promise<Publication[]>

  async check(dir: string, pkg: PackageRecord) {
    if (key(pkg.id) === key(BepInEx)) return '需先单独核对并更新 BepInEx。'
    try {
      const file = await safe(dir, pkg.file)
      const s = await stat(file)
      if (!s) return '等待将匹配的 ZIP 放入本地仓库。'
      const stamp = [s.size, s.ctimeMs, s.mtimeMs, pkg.sha256, ...pkg.dependencies].join(':')
      if (this.verified.get(file) !== stamp) {
        await verifyPlugin(dir, pkg)
        this.verified.set(file, stamp)
      }
      return null
    } catch {
      return '校验或包结构检查未通过。'
    }
  }

  async discover(query: string) {
    const needle = query.toLowerCase().trim()
    if (!needle || needle.length > 100) fail('请填写不超过 100 个字符的模组名称。')
    return (await this.releases()).filter(o => key(o.id).includes(needle)).slice(0, 50)
  }

  async releases() {
    return (await this.publications()).map(p => p.offer)
  }

  async publications(signal?: AbortSignal) {
    if (this.upstream && Date.now() - this.upstream.at < 600_000) return this.upstream.publications
    this.reading ??= this.fetchIndex(signal).finally(() => {
      this.reading = undefined
    })
    return this.reading
  }

  private async fetchIndex(signal?: AbortSignal) {
    try {
      const response = await fetch('https://thunderstore.io/c/dyson-sphere-program/api/v1/package/', {
        signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
        redirect: 'error',
        credentials: 'omit'
      })
      if (
        response.status !== 200 ||
        response.redirected ||
        !response.body ||
        response.headers.has('content-range')
      ) {
        await response.body?.cancel()
        fail('无法加载目录。')
      }
      const chunks: Buffer[] = []
      const reader = response.body.getReader()
      let n = 0
      while (true) {
        const result = await reader.read()
        if (result.done) break
        if ((n += result.value.byteLength) > 48 * 1024 ** 2) {
          await reader.cancel()
          fail('远程目录过大。')
        }
        chunks.push(Buffer.from(result.value))
      }
      const data = parseJSON(Buffer.concat(chunks))
      if (!Array.isArray(data)) fail('远程目录格式异常。')
      const releases = new Map<string, Publication>()
      for (const item of data) {
        if (
          item?.is_deprecated ||
          item?.is_nsfw ||
          item?.has_nsfw_content ||
          !packageId.safeParse(item?.full_name).success
        )
          continue
        const id: string = item.full_name
        const [owner, name] = id.split('-')
        if (!Array.isArray(item.versions) || (item.owner !== undefined && item.owner !== owner)) continue
        for (const release of item.versions) {
          if (release?.is_active !== undefined && release.is_active !== true) continue
          const parsed = manifest.safeParse(release)
          if (!parsed.success || parsed.data.name !== name) continue
          const { version_number: version, dependencies } = parsed.data
          if (release.full_name !== undefined && release.full_name !== id + '-' + version) continue
          const previous = releases.get(id)
          if (previous && compare(previous.offer.version, version) >= 0) {
            if (previous.offer.version === version) previous.file = null
            continue
          }
          const offer: AddonOffer = {
            id,
            name,
            version,
            dependencies,
            source: 'thunderstore',
            sha256: null,
            installable: false,
            reason: '仅供发现。已安装模组可在「作者更新」查看下载和审核状态。'
          }
          const complete =
            item.name === name &&
            item.owner === owner &&
            item.is_deprecated === false &&
            release.is_active === true &&
            release.full_name === id + '-' + version &&
            release.download_url === sourceUrl(offer) &&
            Array.isArray(release.dependencies) &&
            Number.isSafeInteger(release.file_size) &&
            release.file_size > 0 &&
            z.string().uuid().safeParse(release.uuid4).success &&
            !reservedPlugin(id)
          releases.set(id, {
            offer,
            file: complete ? { size: release.file_size, uuid: release.uuid4 } : null
          })
        }
      }
      const publications = [...releases.values()]
      this.upstream = { publications, at: Date.now() }
      return publications
    } catch {
      fail('Thunderstore 目录暂不可用，请稍后重试。本地仓库仍可使用。')
    }
  }
}
