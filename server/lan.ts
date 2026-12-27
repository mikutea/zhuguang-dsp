import { createHmac } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { lanAddress } from '../shared/lan.js'
import { zip } from './addons/archive.js'
import { checkCore } from './addons/bootstrap.js'
import { Api, BepInEx, compare, Nebula, requirement, verifyPlugin } from './addons/catalog.js'
import { entries, key, safe, sha, stat } from './addons/files.js'
import { payload } from './addons/loader.js'
import { checkPluginPaths, checkRequirements } from './addons/stage.js'
import { Problem } from './config.js'
import type { Control } from './control.js'
import { clientFiles, packet, type Packet } from './distribution.js'
import { plainDirectory, readBytes } from './host/io.js'

const active = new WeakSet<Control>()
const MiB = 1024 ** 2
const limit = 192 * MiB
const incompatible = /zhuguang[-_. ]*(?:access|entry|direct)/i
const changed = '打包期间设置或模组已变化，请刷新后重新确认。'
const oversized = '局域网包过大，请精简双端模组后重试。'

function refuse(message: string, status = 409): never {
  throw new Problem(status, 'LAN', message)
}

function identity(control: Control) {
  const { config, db, queue } = control
  if (config.mode !== 'windows') refuse('演示环境不能生成局域网联机包。', 403)
  if (config.publicOrigin || config.web?.playerPath !== null || config.directZip || config.directSha256)
    refuse('仅限未启用公网站点、直连分发和个人验证的局域网服务器。')
  if (!queue.healthy || queue.busy || db.policy.locked) refuse('请先完成维护任务并解除恢复保护。')
  const { id, value } = db.settings
  const address = lanAddress(value.address)
  if (!address) refuse('请先在设置中填写房主的局域网 IPv4 地址，可附加游戏端口。')
  const name = value.name.trim()
  if (!name || name.length > 36 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name))
    refuse('请先核对服务器名称。')
  const master = Buffer.from(config.authenticatorKey ?? '', 'base64url')
  try {
    if (master.length !== 32 || master.toString('base64url') !== config.authenticatorKey)
      refuse('局域网包需要带有独立密钥的新建配置。请勿覆盖现有验证密钥。')
    // Neither the address nor the display name identifies a world on another LAN.
    const worldId = createHmac('sha256', master).update('dyson/lan-world/v1').digest('hex').slice(0, 32)
    return { id, name, address, worldId, revision: control.addons.distributionRevision() }
  } finally {
    master.fill(0)
  }
}

async function checkFolders({ config }: Control) {
  const { gameDir, packagesDir, dataDir } = config
  for (const dir of [gameDir, packagesDir, dataDir]) {
    if (!isAbsolute(dir) || /^[\\/]{2}/.test(dir)) refuse('请使用本机独立的游戏、模组和数据目录。')
    await plainDirectory(dir)
  }
  const loader = await safe(gameDir, 'BepInEx')
  const plugins = await safe(loader, 'plugins')
  await plainDirectory(plugins)
  await plainDirectory(await safe(loader, 'core'))
  if (await stat(await safe(dataDir, 'game-entry')) || await stat(await safe(dataDir, 'launcher-release')) ||
      (await entries(plugins)).some(n => incompatible.test(n)))
    refuse('检测到个人验证、直连组件或已有的线上发行目录，不能生成局域网包。')
  for (const folder of ['patchers', 'monomod']) {
    const dir = await safe(loader, folder)
    for (const name of await entries(dir)) {
      if (!/^(?:readme|license|changelog)(?:\.txt|\.md)?$/i.test(name) ||
          !(await stat(await safe(dir, name)))?.isFile())
        refuse('检测到额外预加载组件。局域网包不支持未经单独核准的补丁。')
    }
  }
}

async function fingerprint(path: string) {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n) refuse(changed)
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

async function pack(control: Control) {
  const start = identity(control)
  await checkFolders(control)
  const { gameDir, packagesDir } = control.config
  const initial = await control.addons.clientSources()
  const { selected, generation } = initial
  if (start.revision !== generation) refuse(changed)
  if (selected.length > 512) refuse(oversized)
  if (![BepInEx, Nebula, Api].every(id => selected.some(p => p.id === id)))
    refuse('请安装并启用 BepInEx、Nebula 和 API。')
  const packages: Packet[] = []
  const blobs: Record<string, Buffer> = {}
  const ids = new Set<string>(), dlls = new Set<string>()
  const inputs = new Map<string, string>()
  let compressed = 0, expanded = 0, count = 0
  for (const pkg of selected) {
    if (control.addons.distributionRevision() !== generation) refuse(changed)
    const id = key(pkg.id)
    if (id.length > 160 || incompatible.test(id) || ids.has(id))
      refuse('检测到冲突的客户端模组，无法生成局域网包。')
    ids.add(id)
    if (['jhosef-essentials', 'commonapi-commonapi'].includes(id))
      refuse('此模组需要单独审核预加载器，暂不支持局域网打包。')
    checkRequirements(pkg)
    // Installed manifests can differ from a pristine archive. Its own declared
    // dependencies must also resolve entirely within the client selection.
    for (const dep of pkg.dependencies) {
      const { id: required, min } = requirement(dep)
      if (!selected.some(p => key(p.id) === key(required) && compare(p.version, min) >= 0))
        refuse('原包所需的客户端依赖不完整，请核对版本及适用端。')
    }
    const archive = await safe(packagesDir, pkg.file)
    inputs.set(archive, await fingerprint(archive))
    const raw = pkg.id === BepInEx
      ? await payload({ packagesDir, demo: false }, pkg)
      : await verifyPlugin(packagesDir, pkg)
    if (pkg.id !== BepInEx) checkPluginPaths(raw)
    checkCore(pkg.id, raw)
    const files = clientFiles(pkg, raw)
    for (const [path, data] of files) {
      if (++count > 30_000 || (expanded += data.length) > 2 * 1024 ** 3) refuse(oversized)
      const parts = path.split('/')
      const leaf = key(parts.at(-1)!)
      if (incompatible.test(path) || parts.some(p => /^(?:config|saves|dspgame_data|dyson-control)$|\.(?:disabled|old)$/i.test(p)) ||
          (leaf.endsWith('.json') && path !== 'BepInEx/plugins/' + pkg.id + '/manifest.json'))
        refuse('模组包含配置、受保护组件或非联机文件。')
      if (!leaf.endsWith('.dll')) continue
      if (dlls.has(leaf)) refuse('检测到重复的 DLL 文件名，请先排除模组冲突。')
      dlls.add(leaf)
      // Compare only approved DLLs. Build strictly from verified archives,
      // never by copying a live tree or reading the player's configuration.
      const installed = await safe(gameDir, ...parts)
      inputs.set(installed, await fingerprint(installed))
      if (!(await readBytes(installed, data.length)).bytes.equals(data))
        refuse('已安装的 DLL 与核准原包不一致，请核对版本和本服补丁。')
    }
    const { item, bytes } = await packet(pkg.id, pkg.version, files, [])
    const file = 'packages/' + item.sha256 + '.zip'
    if (blobs[file] || (compressed += bytes.length) > limit) refuse(oversized)
    blobs[file] = bytes
    packages.push(item)
  }
  const { worldId, name, address } = start
  const manifest = Buffer.from(JSON.stringify({ schema: 1, kind: 'zhuguang-lan', worldId, name, address, packages }))
  if (manifest.length > 2 * MiB || compressed + manifest.length > limit) refuse(oversized)
  const bytes = await zip({ 'manifest.json': manifest, ...blobs })
  if (bytes.length > limit) refuse(oversized)
  await checkFolders(control)
  for (const [path, stamp] of inputs) if (await fingerprint(path) !== stamp) refuse(changed)
  const end = await control.addons.clientSources()
  if (end.generation !== generation || JSON.stringify(end.selected) !== JSON.stringify(selected) ||
      JSON.stringify(identity(control)) !== JSON.stringify(start)) refuse(changed)
  return { name: 'world.zglan' as const, sha256: sha(bytes), bytes, count: packages.length }
}

// Only the authenticated console calls this function. No listeners, files,
// distribution caches, installer state or credentials are created by an export.
export async function buildLanPack(control: Control, confirmed: boolean) {
  if (confirmed !== true) refuse('请确认当前联机地址、模组和分发授权后再生成。', 400)
  if (active.has(control)) refuse('局域网包正在生成，请等待本次操作完成。')
  active.add(control)
  try {
    return await pack(control)
  } catch (error) {
    if (error instanceof Problem && error.code === 'LAN') throw error
    refuse('无法生成局域网包，请核对双端适用性、受信原包、完整安装和文件权限。')
  } finally {
    active.delete(control)
  }
}
