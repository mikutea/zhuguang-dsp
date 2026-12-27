// Private operator CLI. Only the public SPKI fingerprint is passed to MSBuild.
// The key commands use Node built-ins and never load server or build dependencies.
import { spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const repo = resolve(import.meta.dirname, '..')
const MiB = 1024 ** 2
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const usage = [
  'node scripts/build-launcher.mjs keygen <private-dir>/signing.key',
  'node scripts/build-launcher.mjs fingerprint <private-dir>/signing.key',
  'node --import tsx scripts/build-launcher.mjs check --config <json> [--rules <json>]',
  'node --import tsx scripts/build-launcher.mjs build --config <json> --version <x.y.z> --pin <sha256> --out <new-dir> [--rules <json>] [--bepinex <zip>] [--offline]',
  'node --import tsx scripts/build-launcher.mjs verify --config <json> --out <built-dir> --pin <sha256> [--rules <json>]'
].join('\n')

class BuildError extends Error {}
function requireThat(ok, message) {
  if (!ok) throw new BuildError(message)
}

async function privateDestination(file) {
  const path = resolve(file)
  const parent = dirname(path)
  const root = await realpath(parent)
  requireThat(!root.startsWith('\\\\') && relative(parent, root) === '' && (await lstat(root)).isDirectory(),
    '请先创建独立的本地私有目录，不使用目录链接。')
  const sub = relative(repo, path)
  requireThat(isAbsolute(sub) || sub.startsWith('..' + sep) || sub.startsWith('.private' + sep),
    '请选择源码目录之外的私有位置，或仓库忽略的 .private 子目录。')
  return path
}

async function signingKey(command, file) {
  const path = await privateDestination(file)
  requireThat(basename(path) === 'signing.key', '请选择专用的 signing.key 文件。')
  if (command === 'keygen') {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    await writeFile(path, privateKey.export({ format: 'der', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' })
  }
  const info = await lstat(path)
  requireThat(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && info.size <= 2048,
    '签名文件必须为单独的普通文件。')
  const key = createPrivateKey({ key: await readFile(path), format: 'der', type: 'pkcs8' })
  requireThat(key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1',
    '签名私钥必须为 P-256 PKCS#8 DER。')
  return hash(createPublicKey(key).export({ format: 'der', type: 'spki' }))
}

function run(program, args, env = {}) {
  const result = spawnSync(program, args, {
    cwd: repo, windowsHide: true, stdio: 'inherit', shell: false,
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
      DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', ...env }
  })
  requireThat(!result.error && result.status === 0, basename(program) + ' 执行失败。请检查前面的诊断信息。')
}

function inspectExe(path, version) {
  // Read PE version resources without running the player executable.
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  run(ps, ['-NoProfile', '-NonInteractive', '-Command', [
    '$ErrorActionPreference="Stop"',
    '$v=[Diagnostics.FileVersionInfo]::GetVersionInfo($env:ZG_IMAGE)',
    'if ($v.OriginalFilename -cne "Zhuguang.dll" -or $v.ProductName -cne "逐光启动器" -or $v.ProductVersion.Split("+")[0] -cne $env:ZG_VERSION) { exit 1 }'
  ].join(';')], { ZG_IMAGE: path, ZG_VERSION: version })
}

// Include notices from exactly the packages resolved for this publish. Never
// bulk-copy workspace files, a NuGet directory, or a dotnet publish directory.
async function notices(dist) {
  const files = {
    '先读我.txt': await readFile(join(repo, 'launcher/player-guide.txt')),
    'LICENSE.txt': await readFile(join(repo, 'LICENSE')),
    'licenses/UnityDoorstop.md': await readFile(join(repo, 'docs/doorstop-credits.md')),
    'licenses/Earth.md': await readFile(join(repo, 'docs/earth-credits.md'))
  }
  for (const pkg of ['react', 'react-dom', 'scheduler', 'lucide-react'])
    files['licenses/' + pkg + '.txt'] = await readFile(join(repo, 'node_modules', pkg, 'LICENSE'))
  const assets = JSON.parse(await readFile(join(dist, 'artifacts/obj/Launcher/project.assets.json'), 'utf8'))
  const deps = Object.values(assets.project.frameworks).flatMap(f => f.downloadDependencies ?? [])
  async function add(pkg, names) {
    const runtime = deps.find(d => d.name === pkg)?.version.match(/^\[([\d.]+),/)?.[1]
    const folder = runtime ? join(pkg.toLowerCase(), runtime)
      : Object.entries(assets.libraries).find(([id]) => id.startsWith(pkg + '/'))?.[1].path
    requireThat(folder, '无法确认组件许可版本 ' + pkg)
    for (const name of names) {
      let bytes
      for (const root of Object.keys(assets.packageFolders)) {
        try { bytes = await readFile(join(root, folder, name)); break }
        catch (err) { if (err.code !== 'ENOENT') throw err }
      }
      requireThat(bytes?.length && bytes.length < 4 * MiB, '未找到组件许可 ' + pkg)
      files['licenses/' + pkg + '-' + name.split('.')[0] + '.txt'] = bytes
    }
  }
  await add('Microsoft.Web.WebView2', ['LICENSE.txt', 'NOTICE.txt'])
  await add('Microsoft.NETCore.App.Runtime.win-x64', ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT'])
  await add('Microsoft.WindowsDesktop.App.Runtime.win-x64', ['LICENSE'])
  return files
}

async function publish(inputs, options, dist, zip) {
  requireThat(process.platform === 'win32' && process.arch === 'x64', '请在 Windows x64 上构建玩家程序。')
  requireThat(!/[;'$%*]/.test(dist), '临时目录含 MSBuild 特殊字符，请更换 TEMP 目录。')
  await mkdir(dist)
  run('python', ['scripts/prepare-launcher.py', options.bepinex ? resolve(options.bepinex) : inputs.bepInEx,
    '--dist', dist])
  run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'launcher/ui', '--noEmit'])
  run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'launcher/ui/vite.config.ts',
    '--outDir', join(dist, 'launcher')])
  const output = join(dist, 'publish')
  const extra = []
  if (options.offline) {
    const source = join(dist, 'empty-source')
    await mkdir(source)
    extra.push('-p:NuGetAudit=false', '-p:RestoreSources=' + source)
  }
  run('dotnet', ['publish', 'launcher/host/Launcher.csproj', '--disable-build-servers', '-p:UseSharedCompilation=false', '-c', 'Release', '-r', 'win-x64',
    '--self-contained', 'true', '-p:PublishSingleFile=true', '-p:IncludeNativeLibrariesForSelfExtract=true',
    '-p:EnableCompressionInSingleFile=true', '-p:IncludeSourceRevisionInInformationalVersion=false',
    '-p:DebugType=none', '-p:DebugSymbols=false',
    '-p:Version=' + options.version, '-p:TrustedOrigin=' + inputs.origin, '-p:UpdateKeySHA256=' + options.pin,
    '-p:LauncherDist=' + dist, '--artifacts-path', join(dist, 'artifacts'), '-o', output, ...extra])
  const exe = join(output, 'Zhuguang.exe')
  inspectExe(exe, options.version)
  const info = await lstat(exe)
  requireThat(info.isFile() && info.size > 0 && info.size <= 256 * MiB, '单文件程序超过启动器更新限制。')
  return zip({ 'Zhuguang.exe': await readFile(exe), ...await notices(dist) })
}

async function main([command, ...args]) {
  if (!command || command === '--help') return console.log(usage)
  if (command === 'keygen' || command === 'fingerprint') {
    requireThat(args.length === 1, usage)
    return console.log(await signingKey(command, args[0]))
  }
  requireThat(['build', 'verify', 'check'].includes(command), usage)
  const string = { type: 'string' }
  const { values } = parseArgs({ args, options: {
    config: string, rules: string,
    ...command !== 'check' && { out: string, pin: string },
    ...command === 'build' && { version: string, bepinex: string, offline: { type: 'boolean' } }
  } })
  requireThat(values.config && (command === 'check' || (values.out && /^[a-f0-9]{64}$/.test(values.pin))) &&
    (command !== 'build' || values.version), usage)
  const { prepare, releaseFiles, verifyFeed, writeRelease } = await import('../launcher/catalog/prepare.mjs')
  const { read, stat } = await import('../server/addons/files.ts')
  const { zip, unzip } = await import('../server/addons/archive.ts')
  const out = command !== 'check' && await privateDestination(values.out)
  if (command === 'build') requireThat(!await stat(out), '输出目录已存在，请使用新目录。')
  const inputs = await prepare(values.config, values.rules)
  const scratch = await mkdtemp(join(tmpdir(), 'zhuguang-build-'))
  try {
    let version = values.version ?? '0.0.0'
    let archive = Buffer.from('offline catalog check only')
    if (command === 'build') {
      releaseFiles(inputs, version, archive) // Validate before invoking any build tool.
      archive = await publish(inputs, values, join(scratch, 'dist'), zip)
    } else if (command === 'verify') {
      requireThat((await stat(out))?.isDirectory(), '暂存目录不存在。')
      const record = JSON.parse(await read(join(out, 'build.json'), 4096))
      const dir = join(out, 'launcher-release')
      requireThat((await stat(dir))?.isDirectory(), '暂存发行目录不存在。')
      archive = await read(join(dir, 'launcher.zip'), 192 * MiB)
      requireThat(archive && record.sha256 === hash(archive) && record.pin === values.pin &&
        record.origin === inputs.origin, '站点、签名公钥指纹或发行包与构建记录不匹配。')
      version = record.version
      const expected = releaseFiles(inputs, version, archive)
      requireThat((await readdir(dir)).length === expected.size, '暂存目录内文件数量异常，不应含私钥。')
      for (const [name, bytes] of expected)
        requireThat(bytes.equals(await read(join(dir, name), bytes.length)), '暂存发行文件与配置或清单不一致。')
    }
    const files = releaseFiles(inputs, version, archive)
    if (command !== 'check') {
      const members = await unzip(archive, 272 * MiB)
      const exe = members.get('Zhuguang.exe')
      requireThat(exe?.length && exe.length <= 256 * MiB && members.size <= 100 &&
        members.has('先读我.txt') && members.has('LICENSE.txt') &&
        [...members.keys()].every(name => ['Zhuguang.exe', '先读我.txt', 'LICENSE.txt'].includes(name) ||
          /^licenses\/[A-Za-z0-9_.-]+\.(?:txt|md)$/.test(name)), '玩家 ZIP 的成员或大小异常。')
      const image = join(scratch, 'Zhuguang.exe')
      await writeFile(image, exe, { flag: 'wx' })
      inspectExe(image, version)
    }
    const packages = await verifyFeed(inputs, files, scratch)
    console.log('已核对客户端分发与更新签名，共 ' + packages.length + ' 个客户端包。')
    if (command === 'build') {
      await mkdir(out, { mode: 0o700 })
      await writeRelease(out, files)
      const record = { origin: inputs.origin, version, pin: values.pin, sha256: hash(archive) }
      await writeFile(join(out, 'build.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      console.log('已生成不含私钥的 launcher-release 暂存目录。仅 launcher.zip 面向玩家。')
    }
    if (command !== 'check') console.log('launcher.zip SHA-256 ' + hash(archive))
  } finally {
    requireThat(dirname(scratch) === resolve(tmpdir()) && /^zhuguang-build-[a-z0-9]{6}$/i.test(basename(scratch)),
      '临时目录路径异常，请人工检查。')
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 })
  }
}

main(process.argv.slice(2)).catch(error => {
  const safe = error instanceof BuildError || ['PackageError', 'Problem'].includes(error.constructor?.name)
  console.error(safe ? error.message : error.code === 'EEXIST' ? '目标已存在，未覆盖。'
    : '未完成。请检查参数、文件权限和工具依赖。错误类型 ' + (error.code ?? error.name))
  process.exitCode = 1
})
