// Build only from the operator's reviewed client lock, Direct archive and
// explicit additions. Never scan a game installation, player profile or vault.
import { generateKeyPairSync, verify } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { Api, BepInEx, Nebula, catalog } from '../../server/addons/catalog.ts'
import { clientArchive, unzip } from '../../server/addons/archive.ts'
import { checksum, fail, key, packageId, parseJSON, read, safeName, sha, version } from '../../server/addons/files.ts'
import { exportProblems } from '../../server/addons/inventory.ts'
import { binary } from '../../server/addons/loader.ts'
import { stableVersion } from '../../server/upgrades/stable.ts'
import { Distribution } from '../../server/distribution.ts'

const MiB = 1024 ** 2
const inputPath = z.string().min(1).max(1024).refine(path => !path.includes('\0'))
const digest = checksum.transform(key)
const fields = z.object({
  publicOrigin: z.string(),
  packagesDir: inputPath,
  lockFile: inputPath,
  directZip: inputPath,
  directSha256: digest
})
const dll = { file: inputPath, sha256: digest }
const extras = z.strictObject({
  directVersion: version.optional(),
  // The lock can contain additional author-approved or server-only packages.
  // When specified, select exact lock filenames, never infer "latest".
  packages: z.array(z.string().refine(safeName)).min(3).max(500).optional(),
  entry: z.strictObject({ ...dll, version }).optional(),
  entries: z.array(z.strictObject({
    id: packageId,
    version,
    archive: digest,
    patches: z.array(z.strictObject(dll)).max(8).default([]),
    variants: z.array(z.strictObject({
      path: z.string().min(1).max(204),
      original: digest,
      hash: digest,
      keep: z.boolean()
    })).max(100).default([])
  })).max(256).default([])
})

export function checkedOrigin(origin) {
  let site
  try { site = new URL(origin) } catch { fail('publicOrigin 必须是完整的 HTTPS 来源。') }
  if (site.origin !== origin || site.protocol !== 'https:' || site.port === '0' ||
      !site.hostname.includes('.') || site.hostname.length > 253 || isIP(site.hostname) ||
      !site.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)))
    fail('publicOrigin 需用规范小写 HTTPS 域名，可带非默认端口，不带路径、凭据或末尾斜杠。')
  return origin
}

async function settings(schema, path) {
  const data = await read(path, MiB)
  if (!data?.length) fail('找不到构建配置或规则。')
  let parsed
  try { parsed = parseJSON(data) } catch { fail('构建配置或规则不是有效 JSON。') }
  const result = schema.safeParse(parsed)
  if (!result.success)
    fail('检查配置或规则字段 ' + result.error.issues.map(i => i.path.join('.') || '根对象').join('、'))
  return result.data
}

function select(locked, requested) {
  const selected = requested ? requested.map(name => {
    const matches = locked.filter(p => p.file === name)
    if (matches.length !== 1) fail('指定的客户端归档未在锁文件中唯一登记。')
    return matches[0]
  }) : locked
  if (new Set(selected.map(p => key(p.id))).size !== selected.length ||
      ![BepInEx, Nebula, Api].every(id => selected.some(p => p.id === id)))
    fail('客户端清单需各含一份 BepInEx、Nebula 和 API，每个包只能选一个版本。')
  const mods = selected.map(p => ({ ...p, side: 'both', enabled: true, managed: true, locked: null }))
  const problems = exportProblems(mods)
  if (problems.length) fail(problems.join('，'))
  return { selected, mods }
}

// A checksum approves particular bytes, but a previously approved build may
// belong to another site or use the pre-sites directory. Check the literals
// emitted by game/Build.ps1 without executing the plug-in. This is a packaging
// consistency check, never a substitute for the reviewed digest or signature.
export function checkEntryBuild(data, origin, version) {
  const slot = sha(Buffer.from(origin)).slice(0, 24)
  const literals = ['ZhuguangLauncher', 'sites', slot, 'entry.ref', origin]
  if (!literals.every(value => data.includes(Buffer.from(value, 'utf16le'))))
    fail('入服插件与当前站点的设备目录不匹配，请用本站地址重新编译 ZhuguangEntry.dll。')
  if (!hasPlugin(data, 'net.zhuguang.entry', 'Zhuguang Entry', version))
    fail('清单中的入服插件版本与 ZhuguangEntry.dll 不一致。')
}

// BepInPlugin stores these short ASCII strings with one-byte lengths.
function hasPlugin(data, id, name, version) {
  const plugin = Buffer.concat([
    Buffer.from([1, 0]),
    ...[id, name, version].flatMap(s => [Buffer.from([s.length]), Buffer.from(s)]),
    Buffer.from([0, 0])
  ])
  return data.includes(plugin)
}

// The optional pair carries the same binding in both assemblies. Check the
// actual bytes before signing, never put a LAN endpoint in site.json or rules.
function routeBinding(data, origin) {
  const prefix = Buffer.from('zhuguang-lan-', 'utf16le')
  const label = 'zhuguang-lan-v1:' + sha(Buffer.from(origin)).slice(0, 24) + ':'
  let binding
  for (let i = data.indexOf(prefix); i >= 0; i = data.indexOf(prefix, i + prefix.length)) {
    const value = data.toString('utf16le', i, i + (label.length + 65) * 2)
    if (!value.startsWith(label) || !/^[a-f0-9]{64}!$/u.test(value.slice(label.length)) ||
        (binding && binding !== value))
      fail('内网直连标识无效或不属于当前站点，请重新构建配套插件。')
    binding = value
  }
  return binding
}

export function checkRoutePair(direct, entry, origin, directVersion) {
  const one = routeBinding(direct, origin)
  const two = entry && routeBinding(entry, origin)
  if (one !== two)
    fail('内网直连需要同一站点、同一线路的 Direct 和 Entry 插件，请一起编译并分发。')
  if (!one) return directVersion
  if ((directVersion && directVersion !== '1.1.0') ||
      !hasPlugin(direct, 'org.zhuguang.dsp.direct', 'Zhuguang Direct', '1.1.0') ||
      !['1.1.0', '1.1.1'].some(v => hasPlugin(entry, 'net.zhuguang.entry', 'Zhuguang Entry', v)))
    fail('内网直连插件和清单版本不一致，请核对 Direct 和 Entry 的版本。')
  return '1.1.0'
}

export async function prepare(configPath, rulesPath) {
  const config = await settings(fields, configPath)
  const origin = checkedOrigin(config.publicOrigin)
  const base = dirname(resolve(configPath))
  const packagesDir = resolve(base, config.packagesDir)
  const rules = rulesPath ? await settings(extras, rulesPath) : extras.parse({})
  const { selected, mods } = select(await catalog(resolve(base, config.lockFile)), rules.packages)
  const direct = await clientArchive(mods, {
    file: resolve(base, config.directZip), sha256: config.directSha256
  })
  const path = 'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll'
  const plugin = (await unzip(direct.bytes, 12 * MiB)).get(path)
  binary(path, plugin, false)
  const assets = new Map()
  const catalogDoc = { direct: sha(plugin), entries: [] }

  async function include(addition, limit) {
    const name = basename(addition.file)
    if (!safeName(name) || !/^[a-zA-Z0-9_.-]+\.dll$/.test(name)) fail('需指定独立的 DLL 文件。')
    const data = await read(resolve(dirname(resolve(rulesPath)), addition.file), limit)
    if (!data?.length || sha(data) !== addition.sha256) fail('附加 DLL 缺失或校验失败。')
    binary(name, data, false)
    assets.set(addition.sha256 + '.dll', data)
    return name
  }
  if (rules.entry) {
    if (await include(rules.entry, MiB) !== 'ZhuguangEntry.dll')
      fail('设备验证仅接受核准的 ZhuguangEntry.dll。')
    checkEntryBuild(assets.get(rules.entry.sha256 + '.dll'), origin, rules.entry.version)
    catalogDoc.entry = { version: rules.entry.version, sha256: rules.entry.sha256 }
  }
  const directVersion = checkRoutePair(plugin, rules.entry && assets.get(rules.entry.sha256 + '.dll'),
    origin, rules.directVersion)
  if (directVersion) catalogDoc.directVersion = directVersion
  for (const { id, version, archive, patches, variants } of rules.entries) {
    const pkg = selected.find(p => p.id === id && p.version === version)
    if (!pkg || key(pkg.sha256) !== archive || catalogDoc.entries.some(e => e.id === id))
      fail('附加规则必须唯一匹配已选归档的身份、版本和 SHA-256。')
    const row = { id, version, archive, patches: [], variants }
    for (const patch of patches) {
      const name = await include(patch, 16 * MiB)
      if (row.patches.some(p => key(p.name) === key(name))) fail('预加载器文件名重复。')
      row.patches.push({ name, sha256: patch.sha256 })
    }
    const seen = new Set()
    for (const { path, original, hash } of variants) {
      if (!path.startsWith('BepInEx/plugins/' + id + '/') || original === hash || seen.has(path + ':' + hash))
        fail('汉化规则必须指向本模组内的不同版本，且不可重复。')
      seen.add(path + ':' + hash)
    }
    if (!patches.length && !variants.length) fail('附加规则不得为空。')
    catalogDoc.entries.push(row)
  }
  for (const p of selected) {
    if (['jhosef-essentials', 'commonapi-commonapi'].includes(key(p.id)) &&
        !catalogDoc.entries.find(e => e.id === p.id)?.patches.length)
      fail('所选模组需要单独审核预加载器，须在规则中提供对应版本和 DLL 摘要。')
  }
  const content = Buffer.from(JSON.stringify(catalogDoc, null, 2) + '\n')
  if (content.length > MiB) fail('启动器清单超过 1 MiB。')
  assets.set('catalog.json', content)
  return {
    origin, packagesDir, selected, direct, assets, catalogHash: sha(content),
    bepInEx: join(packagesDir, selected.find(p => p.id === BepInEx).file)
  }
}

export function releaseFiles(inputs, versionText, archive, buildVersion = versionText) {
  if (!stableVersion.safeParse(versionText).success || !stableVersion.safeParse(buildVersion).success)
    fail('正式版版本号和内部构建号都必须包含三段 0 到 65534 之间的整数。')
  if (!archive.length || archive.length > 192 * MiB) fail('启动器归档大小超限。')
  const meta = { version: buildVersion, ...buildVersion !== versionText && { displayVersion: versionText },
    size: archive.length, sha256: sha(archive), catalog: inputs.catalogHash }
  return new Map([...inputs.assets, ['launcher.zip', archive],
    ['release.json', Buffer.from(JSON.stringify(meta, null, 2) + '\n')]])
}

export async function writeRelease(root, files) {
  const dir = join(root, 'launcher-release')
  await mkdir(dir, { mode: 0o700 })
  for (const [name, bytes] of files) {
    if (!/^(?:catalog\.json|launcher\.zip|release\.json|[0-9a-f]{64}\.dll)$/.test(name))
      fail('发行目录出现未允许的文件名。')
    await writeFile(join(dir, name), bytes, { flag: 'wx', mode: 0o600 })
  }
}

// This service has no game, HTTP listener, database or real signing material.
export function previewDistribution(inputs, scratch) {
  const { origin, packagesDir, selected, direct } = inputs
  return new Distribution({
    config: { mode: 'windows', publicOrigin: origin, packagesDir, dataDir: scratch },
    addons: {
      clientSources: async () => ({ selected, generation: 1 }),
      distributionRevision: () => 1,
      download: async () => direct
    },
    snapshot: () => ({ host: { versions: {} } })
  })
}

// Run the actual server's approval and packaging path entirely in scratch space.
export async function verifyFeed(inputs, files, scratch) {
  const { origin, selected } = inputs
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  await writeRelease(scratch, files)
  await writeFile(join(scratch, 'launcher-release', 'signing.key'),
    privateKey.export({ type: 'pkcs8', format: 'der' }), { flag: 'wx', mode: 0o600 })
  const service = previewDistribution(inputs, scratch)
  const signed = data => {
    const { payload, signature } = parseJSON(data)
    const raw = Buffer.from(payload, 'base64url')
    if (!verify('sha256', raw, { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
      fail('模拟签名验证失败。')
    return parseJSON(raw)
  }
  const offer = signed(await service.launcherUpdate())
  const meta = parseJSON(files.get('release.json'))
  const route = signed(await service.launcherUpdate(undefined, 'stable'))
  if (offer.origin !== origin || offer.sha256 !== sha(files.get('launcher.zip')) ||
      offer.version !== meta.version || route.displayVersion !== (meta.displayVersion ?? meta.version) ||
      signed(Buffer.from(JSON.stringify(route.offer))).version !== meta.version ||
      !files.get('launcher.zip').equals(await service.launcherUpdate(offer.sha256)))
    fail('启动器更新与发行文件不一致。')
  const { packages } = signed(await service.manifest())
  const expected = selected.length + (parseJSON(files.get('catalog.json')).entry ? 2 : 1)
  if (packages.length !== expected) fail('客户端包数量与预期不符。')
  for (const pkg of packages) {
    const bytes = await service.package(pkg.sha256)
    if (sha(bytes) !== pkg.sha256 || bytes.length !== pkg.size) fail('分发包校验失败。')
  }
  return packages
}
