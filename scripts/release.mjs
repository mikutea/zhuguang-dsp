import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buffer } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { ZipFile } from 'yazl'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const { values } = parseArgs({ options: { out: { type: 'string' } } })
const output = resolve(values.out || join(root, '_artifacts'))
const hash = data => createHash('sha256').update(data).digest('hex')
const files = new Map()
const trusted = [
  'package.json',
  'package-lock.json',
  'LICENSE',
  'Demo.cmd',
  'Setup.cmd',
  'Start.cmd',
  'Starter.cmd',
  'docs/portable.md',
  'control.config.example.json',
  'README.md',
  'docs/images/console.webp',
  'docs/images/cover.webp',
  'docs/images/lan.webp',
  'docs/images/launcher.webp',
  'docs/images/link-ai.webp',
  'docs/images/link-host.webp',
  'docs/images/link-player.webp',
  'docs/images/setup.webp',
  'docs/images/lan-export.webp',
  'docs/images/starlight.png',
  'docs/windows.md',
  'docs/host.md',
  'docs/updates.md',
  'docs/vault.md',
  'docs/addons.md',
  'docs/contact.md',
  'docs/self-host.md',
  'docs/ai-deploy.md',
  'docs/quick-start.md',
  'docs/lan-player.md',
  'docs/lan-owner.md',
  'docs/preflight.md',
  'docs/self-host-game.md',
  'docs/self-host-mods.md',
  'docs/self-host-launcher.md',
  'docs/launcher.md',
  'docs/entry.md',
  'docs/mod-follow.md',
  'docs/steam.md',
  'docs/operations.md',
  'docs/validation.md',
  'docs/earth-credits.md',
  'docs/doorstop-credits.md',
  'scripts/windows/manage.ps1',
  'scripts/windows/open.ps1',
  'scripts/windows/ai-deploy.ps1',
  'scripts/windows/setup.ps1',
  'scripts/windows/setup-core.ps1',
  'scripts/windows/setup-ui.ps1',
  'scripts/windows/release.ps1',
  'scripts/windows/startup.ps1',
  'scripts/windows/test-local.ps1'
]
const privateMarkers = [
  /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/,
  /[A-Z]:[\\/]+Users[\\/]+(?!Public\b)[^\\/\s]+/i,
  /scrypt-v1:[a-z0-9_-]{22}:[a-z0-9_-]{43}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{32,}|github_pat_[A-Za-z0-9_]{50,})\b/,
  /(?:[A-Za-z]:[\\/]+|\\\\[^\\]+\\[^\\]+\\)Projects[\\/]+Game[\\/]+Dyson/i,
  /(?:https?|wss?):\/\/[^\s/]+:[^@\s/]+@/
]
async function load(file) {
  const path = join(root, file)
  const stat = await lstat(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > 48 * 1024 ** 2)
    throw Error('拒绝异常文件 ' + file)
  return readFile(path)
}
function add(file, bytes) {
  if (files.has(file)) throw Error('文件名重复 ' + file)
  // The verified Windows release uses CRLF for the launcher and stand-alone license.
  // A Git source archive can supply LF for one or both, regardless of the check-out.
  if (file.endsWith('.cmd') || file === 'LICENSE') {
    bytes = Buffer.from(bytes.toString('utf8').replace(/\r?\n/g, '\n'))
  }
  if (file.endsWith('.webp')) {
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP')
      throw Error('WebP 图片格式异常 ' + file)
  } else if (!file.endsWith('.png')) {
    const text = bytes.toString('utf8')
    if (text.includes('\0') || privateMarkers.some(rule => rule.test(text)))
      throw Error('请检查发布内容是否包含本机数据 ' + file)
  }
  files.set(file, bytes)
}
async function walk(subdir) {
  const dir = join(root, subdir)
  const info = await lstat(dir)
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('目录异常 ' + subdir)
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = subdir + '/' + item.name
    if (!/^[\w-][\w.-]*$/.test(item.name) || item.isSymbolicLink()) throw Error('未知路径 ' + file)
    if (item.isDirectory()) {
      await walk(file)
      continue
    }
    if (file.startsWith('dist/web/')) {
      if (
        !/^dist\/web\/(?:index\.html|assets\/foundry-[\w-]{8}\.png|assets\/orbit-(?:sky|world|giant|terrain|works|nebula|crew|lan)-[\w-]{8}\.webp|orbit\.(?:png|svg)|sunrise(?:-square|-portrait|-wide)?\.webp|earth-(?:clouds|lights)\.webp|assets\/[\w-]+-[\w-]{8}\.(?:js|css))$/.test(
          file
        )
      )
        throw Error('前端目录含意外文件 ' + file)
    } else {
      if (!/^dist\/(?:server|shared)\/(?:[\w-]+\/)*[\w-]+\.js$/.test(file))
        throw Error('后端目录含意外文件 ' + file)
      const source = join(root, file.slice(5, -3) + '.ts')
      if (!(await lstat(source)).isFile()) throw Error('编译产物缺少对应源码 ' + file)
    }
    add(file, await load(file))
  }
}
for (const name of trusted) add(name, await load(name))
for (const dir of ['dist/server', 'dist/shared', 'dist/web']) await walk(dir)
for (const name of [
  'dist/server/index.js',
  'dist/server/cli.js',
  'dist/server/host/check.js',
  'dist/server/addons/stage.js',
  'dist/server/addons/bootstrap.js',
  'dist/server/addons/direct.js',
  'dist/server/lan.js',
  'dist/server/upgrades/stable.js',
  'dist/server/upgrades/service.js',
  'dist/server/upgrades/runtime.js',
  'dist/server/upgrades/slots.js',
  'dist/server/upgrades/github.js',
  'dist/server/siteArchive.js',
  'dist/server/addons/starter.js',
  'dist/server/setup.js',
  'dist/server/doctor.js',
  'dist/shared/contracts.js',
  'dist/web/index.html',
  'dist/web/orbit.png',
  'dist/web/orbit.svg',
  'dist/web/sunrise.webp',
  'dist/web/sunrise-square.webp',
  'dist/web/sunrise-portrait.webp',
  'dist/web/sunrise-wide.webp',
  'dist/web/earth-lights.webp',
  'dist/web/earth-clouds.webp'
])
  if (!files.has(name)) throw Error('缺少发布文件 ' + name)
for (const layer of ['foundry', 'orbit-lan']) {
  const assets = [...files.keys()].filter(path => path.startsWith('dist/web/assets/' + layer + '-'))
  const source = 'web/src/' + layer + (layer === 'foundry' ? '.png' : '.webp')
  if (assets.length !== 1 || !files.get(assets[0]).equals(await load(source)))
    throw Error('请核对控制台图层 ' + layer)
}
const pkg = JSON.parse(files.get('package.json'))
const lock = JSON.parse(files.get('package-lock.json'))
const { version } = await import('../dist/shared/contracts.js')
const { spki } = await import('../dist/server/upgrades/stable.js')
if (spki !== JSON.parse(await load('shared/update-key.json')).spki)
  throw Error('控制台与局域网启动器的更新验签公钥不一致。')
const { communityRelease } = await import('../dist/shared/site.js')
if (communityRelease !== true) throw Error('发布通道与构建目标不匹配。')
if (
  pkg.name !== 'dyson-control' ||
  pkg.version !== version ||
  lock.version !== version ||
  lock.packages[''].version !== version ||
  !/^\d+\.\d+\.\d+(?:-[a-z0-9]+(?:\.[a-z0-9]+)*)?$/i.test(version)
)
  throw Error('应用和锁清单版本不一致。')
if (!version.includes('-')) {
  for (const project of ['launcher/lan/Lan.csproj', 'launcher/host/Launcher.csproj']) {
    const source = (await load(project)).toString('utf8')
    const versions = [...source.matchAll(/<Version>([^<]*)<\/Version>/g)]
    if (versions.length !== 1 || versions[0][1] !== version)
      throw Error('请统一正式版的控制台与启动器版本 ' + project)
  }
  const links = new Set(
    [...files.get('README.md').toString('utf8').matchAll(/href="[^"]*\/releases\/download\/([^"]+)"/g)]
      .map(match => match[1])
  )
  const expected = ['Zhuguang-Host-' + version + '-win-x64.zip', 'Zhuguang-LAN-' + version + '-win-x64.zip', 'SHA256SUMS.txt']
  if (links.size !== expected.length || expected.some(file => !links.has('v' + version + '/' + file)))
    throw Error('请更新 README 中的正式版下载地址和文件名。')
}
const example = JSON.parse(files.get('control.config.example.json'))
if (
  example.passwordHash !== 'GENERATE_USING_CLI' ||
  example.directZip || example.defaults.restart !== false || example.defaults.backupMinutes !== 0 ||
  example.defaults.seed !== '' || example.web?.playerPath !== null ||
  example.web?.consolePath !== '/' || example.directSha256 ||
  example.publicOrigin ||
  example.defaults.address !== 'dyson.example.com'
)
  throw Error('请恢复未配置的示例。')
const notices = [
  '# 前端第三方许可',
  '本发行包中的界面使用以下库。其余运行依赖由 npm 按锁文件安装，许可保存在各自的软件包中。'
]
for (const key of ['react', 'react-dom', 'scheduler', 'lucide-react', 'qrcode.react']) {
  const name = 'node_modules/' + key
  notices.push(
    '## ' + key + ' ' + lock.packages[name].version,
    (await load(name + '/LICENSE')).toString('utf8').trimEnd()
  )
}
add('docs/licenses.md', Buffer.from(notices.join('\n\n') + '\n'))
const sorted = () => [...files.keys()].sort()
const manifest = {
  schema: 1,
  name: pkg.name,
  version,
  files: sorted().map(path => {
    const bytes = files.get(path)
    return { path, bytes: bytes.length, sha256: hash(bytes) }
  })
}
add('release-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'))
const zip = new ZipFile()
const packed = buffer(zip.outputStream)
zip.on('error', err => zip.outputStream.destroy(err))
for (const name of sorted())
  zip.addBuffer(files.get(name), name, {
    mode: 0o100644,
    mtime: new Date(2000, 0, 1),
    forceDosTimestamp: true
  })
zip.end()
const bytes = await packed
const filename = 'dyson-control-' + version + '-windows.zip'
const sha = hash(bytes)
await mkdir(output, { recursive: true })
if ((await lstat(output)).isSymbolicLink()) throw Error('输出目录不能是链接。')
async function publish(name, data) {
  const path = join(output, name)
  try {
    await writeFile(path, data, { flag: 'wx' })
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
    const previous = await lstat(path)
    if (!previous.isFile() || previous.isSymbolicLink() || hash(await readFile(path)) !== hash(data))
      throw Error('同名发布物已存在且内容不同。请提升版本号或选择新输出目录。')
  }
}
await publish(filename, bytes)
await publish(filename + '.sha256', sha + '  ' + filename + '\n')
console.log(JSON.stringify({ filename, sha256: sha, bytes: bytes.length, members: files.size }))
