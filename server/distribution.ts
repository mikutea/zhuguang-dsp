import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { lstat, rm } from 'node:fs/promises'
import { z } from 'zod'
import type { PublicLauncher } from '../shared/portal.js'
import type { LauncherChannel } from '../shared/launcher.js'
import type { Control } from './control.js'
import { bindSiteProgram } from './siteArchive.js'
import { compareVersions, decode, displayVersion, stableVersion, verifyAsset, verifyStable } from './upgrades/stable.js'
import { room } from './upgrades/slots.js'
import { Problem } from './config.js'
import { readBytes } from './host/io.js'
import { verifyPlugin, BepInEx, type PackageRecord } from './addons/catalog.js'
import { payload } from './addons/loader.js'
import { unzip, zip } from './addons/archive.js'
import {
  atomic,
  read,
  safe,
  sha,
  checksum,
  version,
  packageId,
  safeName,
  reservedPlugin,
  key,
  parseJSON
} from './addons/files.js'

const limit = 96 * 1024 ** 2
const maxCache = 192 * 1024 ** 2
const siteProgram = z.strictObject({
  kind: z.literal('zhuguang-local-program-v1'),
  origin: z.string(),
  version: stableVersion,
  displayVersion: displayVersion.optional(),
  sha256: checksum,
  size: z.number().int().positive().max(maxCache)
})
const programProof = z.strictObject({ payload: z.string(), signature: z.string() })
const programFile = 'active-program.json'
const channelFile = 'default-channel.json'
type ChannelChoice = LauncherChannel | 'follow'
const channelPreference = z.strictObject({
  kind: z.literal('zhuguang-default-channel-v1'),
  origin: z.string(),
  defaultChannel: z.enum(['stable', 'beta'])
})
function verifiedPointer(bytes: Buffer, signing: KeyObject) {
  const proof = programProof.parse(parseJSON(bytes))
  const raw = decode(proof.payload)
  if (!verify('sha256', raw, { key: createPublicKey(signing), dsaEncoding: 'ieee-p1363' },
      decode(proof.signature))) unavailable()
  return parseJSON(raw)
}
export const launcherMeta = z.strictObject({
  version: stableVersion,
  displayVersion: stableVersion.optional(),
  size: z
    .number()
    .int()
    .positive()
    .max(192 * 1024 ** 2),
  sha256: checksum,
  catalog: checksum
})
export const launcherCatalog = z.strictObject({
  direct: checksum,
  directVersion: version.optional(),
  entry: z.strictObject({ sha256: checksum, version }).optional(),
  entries: z
    .array(
      z.strictObject({
        id: packageId,
        version,
        archive: checksum,
        patches: z
          .array(z.strictObject({ name: z.string().regex(/^[a-zA-Z0-9_.-]+\.dll$/), sha256: checksum }))
          .max(8),
        variants: z
          .array(
            z.strictObject({
              path: z.string().min(1).max(204),
              original: checksum,
              hash: checksum,
              keep: z.boolean()
            })
          )
          .max(100)
      })
    )
    .max(256)
})
type Overrides = z.infer<typeof launcherCatalog>
type FileSpec = { path: string; size: number; sha256: string; previous: string[]; alternatives: string[] }
export type Packet = { id: string; version: string; sha256: string; size: number; files: FileSpec[] }
type Prepared = {
  generation: number
  identifier: string
  packages: Packet[]
  blobs: Map<string, Buffer>
  expires: number
}
function unavailable(): never {
  throw new Problem(503, 'UNAVAILABLE', '启动器尚未就绪，请房主核对发行包、受信清单和服务端模组。')
}
const directPath = 'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll'
const validated = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn()
  } catch {
    unavailable()
  }
}
async function fixed(root: string, name: string, max: number, digest?: string) {
  const { bytes: data } = await readBytes(await safe(root, name), max)
  if (!data.length || (digest && sha(data) !== digest)) unavailable()
  return data
}

// Narrower than server installation: no server directory, profile, player data,
// config, scripts or game-root bootstrap files ever enter the player endpoint.
export function clientFiles(pkg: PackageRecord, raw: Map<string, Buffer>) {
  const out = new Map<string, Buffer>()
  if (reservedPlugin(pkg.id) || !packageId.safeParse(pkg.id).success) unavailable()
  const isCore = key(pkg.id) === key(BepInEx)
  for (const [name, bytes] of raw) {
    if (isCore && !name.startsWith('BepInEx/core/')) continue
    if (!isCore && /^(?:icon\.png|discord_game_sdk\.(?:bundle|dll\.lib|dylib|so))$/i.test(name)) continue
    if (
      name.split('/').some(n => !safeName(n) || n.startsWith('.')) ||
      /bridge|zhuguang-?(?:access|entry)|winhttp\.dll|doorstop|(?:^|\/)(?:player\.key|console\.log)|\.(?:dll\.old|env|key|dsv|server|moddsv|cfg|ps1|exe|bat|cmd|vbs|htm|html|js|sh|ini)$/i.test(
        name
      )
    )
      unavailable()
    if (
      !/(?:\.(?:dll|dll\.mdb|pdb|xml|md|txt|license|json)|(?:^|\/)(?:nebulabundle|commonapi|license))$/i.test(
        name
      )
    )
      unavailable()
    const path = isCore ? name : 'BepInEx/plugins/' + pkg.id + '/' + name
    if (!bytes.length && !/\.dll$/i.test(name)) continue
    if (!bytes.length || path.length > 220 || out.has(path)) unavailable()
    out.set(path, bytes)
  }
  if (![...out.keys()].some(v => v.endsWith('.dll'))) unavailable()
  return out
}

export function packet(
  id: string,
  v: string,
  items: Map<string, Buffer>,
  variants: Overrides['entries'][number]['variants']
) {
  const ordered = [...items].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const files = ordered.map(([path, bytes]) => {
    const sha256 = sha(bytes)
    const matching = variants.filter(a => a.path === path)
    if (matching.some(a => a.original !== sha256)) unavailable()
    return {
      path,
      sha256,
      size: bytes.length,
      previous: matching.filter(a => !a.keep).map(a => a.hash),
      alternatives: matching.filter(a => a.keep).map(a => a.hash)
    }
  })
  if (variants.some(v => !items.has(v.path))) unavailable()
  return zip(Object.fromEntries(ordered)).then(bytes => {
    if (bytes.length > limit) unavailable()
    return { item: { id, version: v, files, sha256: sha(bytes), size: bytes.length }, bytes }
  })
}

export class Distribution {
  private cached?: Prepared
  private building?: Promise<Prepared>
  private archive?: { identity: string; bytes: Promise<Buffer> }
  constructor(private readonly control: Control) {}

  // A launcher repair must still work when the mod catalog or live game is unavailable.
  private async launcherRelease(requested: ChannelChoice = 'follow') {
    const { dataDir, mode, publicOrigin } = this.control.config
    if (
      mode !== 'windows' ||
      !publicOrigin ||
      !publicOrigin.startsWith('https://') ||
      new URL(publicOrigin).origin !== publicOrigin
    )
      unavailable()
    const dir = await safe(dataDir, 'launcher-release')
    const launch = launcherMeta.parse(parseJSON(await fixed(dir, 'release.json', 4096)))
    const signing = createPrivateKey({
      key: await fixed(dir, 'signing.key', 2048),
      format: 'der',
      type: 'pkcs8'
    })
    if (signing.asymmetricKeyType !== 'ec' || signing.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
      unavailable()
    const publicKey = createPublicKey(signing).export({ type: 'spki', format: 'der' }).toString('base64url')
    // Only the program moves. The operator's original catalog stays authoritative.
    let archiveName = 'launcher.zip'
    const preference = await read(await safe(dir, channelFile), 4096)
    const route = preference ? channelPreference.parse(verifiedPointer(preference, signing)) : null
    if (route && route.origin !== publicOrigin) unavailable()
    const defaultChannel = route?.defaultChannel ?? 'stable'
    const selected = requested === 'follow' ? defaultChannel : requested
    let label = launch.displayVersion ?? launch.version
    const active = await read(await safe(dir, programFile), 4096)
    if (active) {
      const program = siteProgram.parse(verifiedPointer(active, signing))
      if (program.origin !== publicOrigin) unavailable()
      const stable = stableVersion.parse(program.displayVersion ?? program.version)
      if (compareVersions(stable, label) > 0) {
        if (compareVersions(program.version, launch.version) <= 0) unavailable()
        label = stable
        launch.version = program.version
        launch.sha256 = program.sha256
        launch.size = program.size
        archiveName = 'program-' + program.sha256 + '.zip'
      }
    }
    // Both channels use the same catalog, issuer and admission service. A newer stable supersedes a beta.
    if (selected === 'beta') {
      const candidate = await read(await safe(dir, 'beta-program.json'), 4096)
      if (candidate) {
        const beta = siteProgram.parse(verifiedPointer(candidate, signing))
        if (beta.origin !== publicOrigin || !beta.displayVersion || !beta.displayVersion.includes('-beta.')) unavailable()
        if (compareVersions(beta.displayVersion, label) > 0) {
          if (compareVersions(beta.version, launch.version) <= 0) unavailable()
          label = beta.displayVersion
          launch.version = beta.version
          launch.sha256 = beta.sha256
          launch.size = beta.size
          archiveName = 'program-' + beta.sha256 + '.zip'
        }
      }
    }
    const file = await lstat(await safe(dir, archiveName), { bigint: true })
    if (!file.isFile() || file.nlink !== 1n || file.size !== BigInt(launch.size)) unavailable()
    const stamp = [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':')
    const identity = JSON.stringify([dir, publicOrigin, publicKey, launch.version, label, launch.sha256, stamp, defaultChannel])
    return { dir, origin: publicOrigin, launch, label, requested, defaultChannel, signing, publicKey, identity, archiveName, active }
  }
  private async release(requested: ChannelChoice = 'follow') {
    const r = await this.launcherRelease(requested)
    const data = await fixed(r.dir, 'catalog.json', 1024 ** 2, r.launch.catalog)
    const catalog = launcherCatalog.parse(parseJSON(data))
    return { ...r, catalog }
  }
  private async verifiedArchive(r: Awaited<ReturnType<Distribution['launcherRelease']>>) {
    // Pin one verified snapshot for all concurrent downloads. Never reopen the
    // path to serve bytes after hashing, and reject a rollout during that read.
    if (this.archive?.identity === r.identity) return this.archive.bytes
    const bytes = fixed(r.dir, r.archiveName, r.launch.size, r.launch.sha256).then(async data => {
      if (data.length !== r.launch.size || (await this.launcherRelease(r.requested)).identity !== r.identity)
        unavailable()
      return data
    })
    this.archive = { identity: r.identity, bytes }
    try {
      return await bytes
    } catch (error) {
      if (this.archive?.bytes === bytes) this.archive = undefined
      throw error
    }
  }
  private async compile(
    dir: string,
    catalog: Overrides,
    generation: number,
    identifier: string,
    selected: PackageRecord[],
    preview?: { replacement: PackageRecord; sourceDir: string; direct: Buffer }
  ) {
    const packages: Packet[] = [],
      blobs = new Map<string, Buffer>(),
      dlls = new Set<string>()
    let total = 0
    const add = ({ item, bytes }: { item: Packet; bytes: Buffer }) => {
      for (const f of item.files) {
        if (!/\.dll$/i.test(f.path)) continue
        const name = key(f.path.split('/').at(-1)!)
        if (dlls.has(name)) unavailable()
        dlls.add(name)
      }
      total += bytes.length
      if (total > maxCache || blobs.has(item.sha256)) unavailable()
      packages.push(item)
      blobs.set(item.sha256, bytes)
    }
    const { packagesDir } = this.control.config
    for (const pkg of selected) {
      const rule = catalog.entries.find(x => key(x.id) === key(pkg.id) && x.version === pkg.version)
      if (rule && rule.archive !== key(pkg.sha256)) unavailable()
      // The two custom packages have separate, version-specific preloaders.
      if (!rule && ['jhosef-essentials', 'commonapi-commonapi'].includes(key(pkg.id))) unavailable()
      const repo = preview && preview.replacement.sha256 === pkg.sha256 && preview.replacement.id === pkg.id
        ? preview.sourceDir : packagesDir
      const raw =
        key(pkg.id) === key(BepInEx)
          ? await payload({ demo: false, packagesDir }, pkg)
          : await verifyPlugin(repo, pkg)
      const items = clientFiles(pkg, raw)
      for (const patch of rule?.patches ?? []) {
        if (!safeName(patch.name) || /bridge|zhuguang-?(?:access|entry)|winhttp|doorstop/i.test(patch.name)) unavailable()
        const path = 'BepInEx/patchers/' + pkg.id + '/' + patch.name
        if (items.has(path)) unavailable()
        items.set(path, await fixed(dir, patch.sha256 + '.dll', 16 * 1024 ** 2, patch.sha256))
      }
      add(await packet(pkg.id, pkg.version, items, rule?.variants ?? []))
    }
    const outer = await unzip(preview?.direct ?? (await this.control.addons.download('direct')).bytes, 12 * 1024 ** 2)
    const direct = outer.get(directPath)
    if (!direct || sha(direct) !== catalog.direct) unavailable()
    add(await packet('Zhuguang-Direct', catalog.directVersion ?? '1.0.0', new Map([[directPath, direct]]), []))
    if (catalog.entry) {
      const { sha256, version } = catalog.entry
      const dll = await fixed(dir, sha256 + '.dll', 1024 ** 2, sha256)
      add(await packet('Zhuguang-Entry', version,
        new Map([['BepInEx/plugins/Zhuguang-Entry/ZhuguangEntry.dll', dll]]), []))
    }
    // A review holds the add-on writer's lock. Do not re-enter the inventory
    // or let a speculative packet reach the live manifest or download cache.
    const compiled = { generation, identifier, packages, blobs, expires: Date.now() + 10 * 60_000 }
    if (preview) return compiled
    if (this.control.addons.distributionRevision() !== generation) unavailable()
    this.cached = compiled
    return compiled
  }

  async review(replacement: PackageRecord, sourceDir: string, selected: PackageRecord[], direct: Buffer) {
    try {
      const r = await this.release()
      const rules = r.catalog.entries.filter(rule => key(rule.id) === key(replacement.id))
      const current = rules.find(rule => rule.version === replacement.version)
      if (rules.some(rule => rule.patches.length || rule.variants.length) &&
          (!current || (!current.patches.length && !current.variants.length))) unavailable()
      if (!selected.some(p => p.id === replacement.id && p.version === replacement.version &&
        p.sha256 === replacement.sha256)) unavailable()
      await this.compile(r.dir, r.catalog, 0, '', selected, { replacement, sourceDir, direct })
    } catch {
      throw new Problem(409, 'CLIENT_PACKAGE', '客户端发行包复核未通过，已阻止双端更新。请核对补丁、汉化和预加载器。')
    }
  }
  private async prepare(r: Awaited<ReturnType<Distribution['release']>>) {
    if (this.building) await this.building
    const { generation, selected } = await this.control.addons.clientSources()
    const identifier = sha(JSON.stringify([generation, r.launch.catalog, selected]))
    if (this.cached?.identifier === identifier && this.cached.expires > Date.now()) return this.cached
    if (this.building) {
      const prior = await this.building
      if (prior.identifier === identifier && this.control.addons.distributionRevision() === generation)
        return prior
      unavailable()
    }
    const building = this.compile(r.dir, r.catalog, generation, identifier, selected)
    this.building = building
    try {
      return await building
    } finally {
      this.building = undefined
    }
  }
  async status() {
    return validated(async () => {
      const r = await this.release()
      const { packages } = await this.prepare(r)
      return {
        origin: r.origin,
        requiresEntry: !!r.catalog.entry,
        publicKey: r.publicKey,
        size: r.launch.size,
        version: r.label,
        sha256: r.launch.sha256,
        count: packages.length - 1 - (r.catalog.entry ? 1 : 0)
      }
    })
  }
  async launcher() {
    return validated(async () => this.verifiedArchive(await this.release()))
  }
  async channels() {
    return validated(async () => {
      const stable = await this.launcherRelease('stable')
      const beta = await this.launcherRelease('beta')
      return { defaultChannel: stable.defaultChannel, stable: stable.label, beta: beta.label === stable.label ? null : beta.label }
    })
  }
  private changingChannel = false
  async setDefaultChannel(next: LauncherChannel, expected: LauncherChannel, guard: () => void) {
    const conflict = () => new Problem(409, 'CHANNEL', '启动器通道或版本已变化，请刷新后重试。')
    if (this.changingChannel) throw conflict()
    this.changingChannel = true
    try {
      const before = await validated(() => this.launcherRelease(next))
      if (before.defaultChannel !== expected) throw conflict()
      if (next === expected) return
      if (next === 'beta' && !before.label.includes('-beta.'))
        throw new Problem(409, 'CHANNEL', '本站还没有可用的 Beta 版本。')
      await validated(() => this.verifiedArchive(before))
      const pointer = await safe(before.dir, channelFile)
      const prior = await read(pointer, 4096)
      const choice = channelPreference.parse({ kind: 'zhuguang-default-channel-v1', origin: before.origin, defaultChannel: next })
      const fresh = signed(choice, before.signing)
      if ((await this.launcherRelease(next)).identity !== before.identity) throw conflict()
      guard()
      await atomic(pointer, fresh)
      try {
        const after = await this.launcherRelease()
        if (after.defaultChannel !== next || after.launch.sha256 !== before.launch.sha256 || after.publicKey !== before.publicKey)
          throw conflict()
        await this.verifiedArchive(after)
      } catch (err) {
        if ((await read(pointer, 4096))?.equals(fresh)) {
          if (prior) await atomic(pointer, prior)
          else await rm(pointer)
        }
        throw err
      }
    } finally {
      this.changingChannel = false
    }
  }
  private async currentLauncher(hash?: string, requested: ChannelChoice = 'follow') {
    const r = await validated(() => this.launcherRelease(requested))
    if (hash !== undefined && hash !== r.launch.sha256)
      throw new Problem(409, 'REFRESH', '启动器版本已变化，请重新检查更新。')
    const archive = await validated(() => this.verifiedArchive(r))
    return { r, archive }
  }
  async publicLauncher(hash?: string) {
    const { r, archive } = await this.currentLauncher(hash)
    const { size, sha256 } = r.launch
    const info: PublicLauncher = { version: r.label, size, sha256 }
    return { info, archive }
  }
  // A claim checks the pinned release, never the live inventory or the game directory.
  // Repair and launcher updates remain independent of an incomplete installation.
  async admissionIssuer() {
    const { r } = await this.currentLauncher()
    return validated(async () => {
      const rules = launcherCatalog.parse(parseJSON(await fixed(r.dir, 'catalog.json', 1024 ** 2, r.launch.catalog)))
      const entry = rules.entry
      if (entry) await fixed(r.dir, entry.sha256 + '.dll', 1024 ** 2, entry.sha256)
      return { origin: r.origin, publicKey: r.publicKey, requiresEntry: !!entry }
    })
  }
  async programVersion() {
    if (this.control.config.mode !== 'windows' || !this.control.config.publicOrigin) return null
    return (await this.release('stable')).label
  }
  async publishProgram(proof: Buffer, generic: Buffer, reserve: () => Promise<() => void>) {
    const release = verifyStable(proof)
    verifyAsset(release.assets.site, generic)
    const before = await this.release('stable')
    if (compareVersions(release.version, before.label) <= 0)
      throw new Problem(409, 'UPDATE', '站点已是相同或更高版本。')
    const issuer = await this.admissionIssuer()
    if (issuer.origin !== before.origin || issuer.publicKey !== before.publicKey) unavailable()
    const { archive: bytes, buildVersion } = await bindSiteProgram(generic, issuer, release.version)
    // A user may have installed either channel, even if the host now defaults to stable.
    const checkBuild = async (site: typeof before) => {
      const builds = [site.launch.version]
      if (site.active) builds.push(siteProgram.parse(verifiedPointer(site.active, site.signing)).version)
      const candidate = await read(await safe(site.dir, 'beta-program.json'), 4096)
      if (candidate) {
        const beta = siteProgram.parse(verifiedPointer(candidate, site.signing))
        if (beta.origin !== site.origin || !beta.displayVersion?.includes('-beta.')) unavailable()
        if (compareVersions(release.version, beta.displayVersion) <= 0)
          throw new Problem(409, 'UPDATE', '本站已有更高版本的 Beta，请先核对发布顺序。')
        builds.push(beta.version)
      }
      if (builds.some(v => compareVersions(buildVersion, v) <= 0))
        throw new Problem(409, 'UPDATE', '新构建号必须高于本站已发布的所有启动器构建号。')
    }
    await checkBuild(before)
    const program = siteProgram.parse({
      kind: 'zhuguang-local-program-v1', version: buildVersion, displayVersion: release.version, origin: issuer.origin,
      sha256: sha(bytes), size: bytes.length
    })
    const pointer = await safe(before.dir, programFile)
    const fresh = signed(program, before.signing)
    const target = await safe(before.dir, 'program-' + program.sha256 + '.zip')
    await room(before.dir, bytes.length)
    const releaseLock = await reserve()
    try {
      await atomic(target, bytes)
      const snapshot = await fixed(before.dir, 'program-' + program.sha256 + '.zip', bytes.length, program.sha256)
      if (snapshot.length !== bytes.length) unavailable()
      const current = await this.release('stable')
      if (current.identity !== before.identity || current.launch.catalog !== before.launch.catalog) unavailable()
      await checkBuild(current)
      await atomic(pointer, fresh)
      try {
        const after = await this.launcherRelease('stable')
        if (after.launch.sha256 !== program.sha256 || after.publicKey !== before.publicKey ||
            after.launch.version !== buildVersion || after.label !== release.version) unavailable()
        await this.verifiedArchive(after)
      } catch (err) {
        if ((await read(pointer, 4096))?.equals(fresh)) {
          if (before.active) await atomic(pointer, before.active)
          else await rm(pointer)
        }
        throw err
      }
    } finally {
      releaseLock()
    }
    // The original first-install ZIP stays intact, as do local invite and key files.
    if (before.archiveName !== 'launcher.zip' && before.launch.sha256 !== program.sha256) {
      try {
        await fixed(before.dir, before.archiveName, before.launch.size, before.launch.sha256)
        await rm(await safe(before.dir, before.archiveName))
      } catch { /* Preserve files that have been changed by the operator. */ }
    }
  }
  async launcherUpdate(hash?: string, channel?: ChannelChoice) {
    const { r, archive } = await this.currentLauncher(hash, channel)
    if (hash !== undefined) return archive
    return validated(async () => {
      const { version, sha256, size } = r.launch
      const issuedAt = Math.floor(Date.now() / 1000)
      const offer = signed(
        {
          schema: 1,
          kind: 'zhuguang-launcher-win-x64',
          origin: r.origin,
          version,
          sha256,
          size,
          issuedAt,
          expiresAt: issuedAt + 300
        },
        r.signing
      )
      // Existing launchers strictly parse the inner release and persist it for offline verification.
      if (channel === undefined) return offer
      return signed({ schema: 1, kind: 'zhuguang-channel-v1', channel, defaultChannel: r.defaultChannel,
        displayVersion: r.label, offer: programProof.parse(parseJSON(offer)) }, r.signing)
    })
  }
  async manifest() {
    return validated(async () => {
      const r = await this.release()
      const { packages } = await this.prepare(r)
      const game = this.control.snapshot().host.versions.game ?? ''
      const issuedAt = Math.floor(Date.now() / 1000)
      return signed({ schema: 1, issuedAt, expiresAt: issuedAt + 300, game, packages }, r.signing)
    })
  }
  async package(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Problem(404, 'PACKAGE', '请重新同步。')
    const prepared = this.cached
    if (
      !prepared ||
      prepared.expires < Date.now() ||
      this.control.addons.distributionRevision() !== prepared.generation ||
      !prepared.blobs.has(hash)
    )
      throw new Problem(409, 'REFRESH', '清单已变化，请重新同步。')
    return prepared.blobs.get(hash)!
  }
}
function signed(payload: object, signing: KeyObject) {
  const bytes = Buffer.from(JSON.stringify(payload))
  if (bytes.length > 2 * 1024 ** 2) unavailable()
  const signature = sign('sha256', bytes, { key: signing, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  return Buffer.from(JSON.stringify({ payload: bytes.toString('base64url'), signature }))
}
