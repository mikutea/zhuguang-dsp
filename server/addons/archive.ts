import { crc32 } from 'node:zlib'
import * as yauzl from 'yauzl'
import * as yazl from 'yazl'
import { z } from 'zod'
import { clientRecipe } from '../../shared/preflight.js'
import type { Addon, ClientArchive } from '../../shared/addons.js'
import {
  checksum,
  fail,
  key,
  packageId,
  parseJSON,
  read,
  reservedPlugin,
  safeName,
  sha,
  PackageError
} from './files.js'

export function zip(files: Record<string, string | Buffer>) {
  return new Promise<Buffer>((resolve, reject) => {
    const writer = new yazl.ZipFile()
    const chunks: Buffer[] = []
    writer.on('error', reject)
    writer.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    writer.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
    writer.outputStream.on('error', reject)
    for (const [name, body] of Object.entries(files)) {
      writer.addBuffer(Buffer.from(body), name, { mtime: new Date('2000-01-01T00:00:00Z'), mode: 0o100644 })
    }
    writer.end()
  })
}

export function unzip(data: Buffer, max = 128 * 1024 ** 2, maxEntries = 1800) {
  return new Promise<Map<string, Buffer>>((resolve, reject) => {
    const files = new Map<string, Buffer>()
    const names = new Set<string>()
    let size = 0
    yauzl.fromBuffer(
      data,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, reader) => {
        if (error) return reject(new PackageError('无法读取 ZIP。'))
        const stop = () => {
          reader.close()
          reject(new PackageError('ZIP 路径、校验或解压大小异常。'))
        }
        if (reader.entryCount > maxEntries) return stop()
        reader.on('error', stop)
        reader.once('end', () => {
          reader.close()
          resolve(files)
        })
        reader.on('entry', (entry: yauzl.Entry) => {
          const name = entry.fileName
          const type = (entry.externalFileAttributes >>> 16) & 0xf000
          const directory = name.endsWith('/')
          const parts = name.replace(/\/$/, '').split('/')
          const identity = key(parts.join('/'))
          if (
            (size += entry.uncompressedSize) > max ||
            entry.isEncrypted() ||
            (type !== 0 && type !== (directory ? 0x4000 : 0x8000)) ||
            (entry.externalFileAttributes & 0x400) !== 0 ||
            parts.some(n => !safeName(n)) ||
            name.length > 260 ||
            parts.length > 14 ||
            names.has(identity)
          )
            return stop()
          names.add(identity)
          if (directory) {
            if (entry.uncompressedSize) return stop()
            return reader.readEntry()
          }
          reader.openReadStream(entry, (err, stream) => {
            if (err) return stop()
            const chunks: Buffer[] = []
            let received = 0
            stream.on('error', stop)
            stream.on('data', (chunk: Buffer) => {
              received += chunk.length
              if (received > entry.uncompressedSize) return stream.destroy(new Error('ZIP 条目长度异常。'))
              chunks.push(chunk)
            })
            stream.once('end', () => {
              const content = Buffer.concat(chunks)
              if (received !== entry.uncompressedSize || crc32(content) !== entry.crc32) return stop()
              files.set(name, content)
              reader.readEntry()
            })
          })
        })
        reader.readEntry()
      }
    )
  })
}

const sem = z.number().int().min(0).max(99999999)
const profile = z
  .object({
    profileName: z.string().min(1).max(96).refine(safeName),
    mods: z
      .array(
        z
          .object({
            name: packageId,
            version: z.object({ major: sem, minor: sem, patch: sem }).strict(),
            enabled: z.literal(true)
          })
          .strict()
      )
      .min(1)
      .max(512)
  })
  .strict()

type Profile = z.infer<typeof profile>
const profileName = 'Dyson-Zhuguang'
const innerName = profileName + '.r2z'
const manifestName = 'export.r2x'
const configPath = 'config/nebula.cfg'
const readme = '先读我.txt'
const byName = (a: { name: string }, b: { name: string }) => key(a.name).localeCompare(key(b.name), 'en')

function clientManifest(mods: Addon[]) {
  const recipe = clientRecipe({ mods, issues: [] }, null)
  if (!recipe) fail('客户端模组身份、适用端或清单数量异常，请先核对模组。')
  const entries = recipe.mods.map(m => {
    const [major, minor, patch] = m.version.split('.').map(Number)
    return { name: m.id, version: { major, minor, patch }, enabled: true }
  })
  return profile.parse({ profileName, mods: entries.sort(byName) })
}

function encodeProfile(content: Profile, cfg?: Buffer) {
  const files: Record<string, string | Buffer> = { [manifestName]: JSON.stringify(content, null, 2) }
  if (cfg) files[configPath] = cfg
  return zip(files)
}

export function buildProfile(mods: Addon[]) {
  return encodeProfile(clientManifest(mods))
}

const allowedLogin = /^(?:Nickname|ServerPassword|LastClientPassword|NgrokAuthtoken|RemoteAccessPassword)$/i
const allowedFlag =
  /^(?:EnableUPnpOrPmpSupport|EnableNgrok|RememberLastIP|RememberLastClientPassword|RemoteAccessEnabled|ShowLobbyHints|EnableDiscordRPC)$/i
function checkConnection(bytes: Buffer) {
  if (bytes.length > 8192) fail('直连配置文件过大。')
  for (const raw of bytes.toString('utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^\[[\w .-]+\]$/.test(line)) continue
    const m = /^(\w+)\s*=\s*([^\r\n]*)$/.exec(line)
    if (m) {
      const name = m[1]!,
        value = m[2]!.trim()
      if (allowedLogin.test(name) && value === '') continue
      if (allowedFlag.test(name) && /^(?:true|false)$/i.test(value)) continue
      if (/^HostPort$/i.test(name) && /^\d{1,5}$/.test(value)) continue
      if (/^LastIP$/i.test(name) && /^(?:wss?:\/\/)?[\w.\-:[\]]{0,253}$/i.test(value)) continue
    }
    fail('直连配置包含未允许的字段或非空凭据。')
  }
}

async function directContents(bytes: Buffer) {
  const files = await unzip(bytes, 12 * 1024 ** 2)
  const names = [innerName, 'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll', 'ZhuguangDirect.cs', readme]
  if (
    [...files.keys()].some(n => !names.includes(n)) ||
    !files.has(names[0]!) ||
    !files.get(names[1]!)?.length
  ) {
    fail('直连包成员与逐光分发格式不符。')
  }
  for (const name of names.slice(2)) {
    const text = files.get(name)?.toString('utf8') ?? ''
    if (
      /DysonControlBridge|player\.key|-----BEGIN [\w ]*PRIVATE KEY|(?:password|secret|api[_-]?key|authtoken|密码|密钥)\s*[:=：]\s*["']?[^\s"';,]{3,}/i.test(
        text
      )
    ) {
      fail('直连包说明或源码含有受保护信息。')
    }
  }
  const inner = await unzip(files.get(innerName)!, 2 ** 20)
  if ([...inner.keys()].some(n => n !== manifestName && n !== configPath)) fail('配置包包含额外文件。')
  const cfg = inner.get(configPath)
  if (cfg) checkConnection(cfg)
  const manifest = inner.get(manifestName)
  if (!manifest) fail('找不到档案清单。')
  const doc = profile.parse(parseJSON(manifest))
  if (doc.mods.some(m => reservedPlugin(m.name))) fail('客户端禁止携带服务端桥接组件。')
  if (new Set(doc.mods.map(m => key(m.name))).size !== doc.mods.length) fail('直连包的模组清单包含重复项目。')
  doc.mods.sort(byName)
  return { files, cfg, doc }
}

function versionLines(doc: Profile) {
  return doc.mods.map(({ name, version: v }) => name + '   ' + [v.major, v.minor, v.patch].join('.'))
}

// The approved Zhuguang instructions contain a mod count and a table. Keep the
// manual DLL row, its digest, the join instructions, BOM and line endings.
function syncNotes(data: Buffer, prior: Profile, next: Profile) {
  const text = data.toString('utf8')
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const heading = lines.findIndex(line => line.trim() === '版本清单')
  if (heading !== -1) {
    const start = lines.findIndex(
      (line, i) => i > heading && /^[\w]+-[\w]+\s+\d+\.\d+\.\d+$/.test(line.trim())
    )
    const expected = new Set(versionLines(prior))
    if (start < 0) fail('直连包说明中的版本清单无法核对。')
    for (const row of lines.slice(start, start + prior.mods.length)) {
      if (!expected.delete(row.trim().replace(/\s+/g, '   '))) fail('直连包说明与原始模组清单不一致。')
    }
    if (expected.size) fail('直连包说明中的版本清单不完整。')
    lines.splice(start, prior.mods.length, ...versionLines(next))
  }
  const updated = lines
    .join(newline)
    .replace(/(\d+)(?=\s*个模组)/g, count =>
      Number(count) === prior.mods.length ? String(next.mods.length) : count
    )
  return text === updated ? data : Buffer.from(updated)
}

async function directDownload(file: string, expected: string | undefined, target: Profile) {
  if (!expected || !checksum.safeParse(expected).success) fail('请配置可信直连包的 SHA-256。')
  // Authenticate, inspect and derive from one bounded byte buffer. A generated
  // download is never written back or promoted to a trusted template.
  const source = await read(file, 16 * 1024 ** 2)
  if (!source) fail('客户端包不存在。')
  if (key(expected) !== sha(source)) fail('直连包校验值与配置不符。')
  const { files, cfg, doc } = await directContents(source)
  if (JSON.stringify(doc.mods) === JSON.stringify(target.mods)) return source
  files.set(innerName, await encodeProfile(target, cfg))
  const notes = files.get(readme)
  if (notes) files.set(readme, syncNotes(notes, doc, target))
  const output = await zip(Object.fromEntries(files))
  const verified = await directContents(output)
  if (JSON.stringify(verified.doc.mods) !== JSON.stringify(target.mods)) fail('直连包更新后清单核对失败。')
  return output
}

export async function clientArchive(mods: Addon[], direct?: { file: string; sha256?: string }) {
  const target = clientManifest(mods)
  const bytes = direct
    ? await directDownload(direct.file, direct.sha256, target)
    : await encodeProfile(target)
  const archive: ClientArchive = {
    name: direct ? profileName + '.zip' : innerName,
    size: bytes.length,
    sha256: sha(bytes),
    createdAt: null,
    count: target.mods.length,
    stale: false
  }
  return { archive, bytes }
}
