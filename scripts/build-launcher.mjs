// Author template builds never read operator settings. For pinned builds only
// the site origin and public SPKI fingerprint are passed to MSBuild.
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
  'node --import tsx scripts/build-launcher.mjs generic --version <x.y.z[-beta.N]> --bepinex <zip> --out <new-dir> [--offline]',
  'node scripts/build-launcher.mjs keygen <private-dir>/signing.key',
  'node scripts/build-launcher.mjs fingerprint <private-dir>/signing.key',
  'node scripts/build-launcher.mjs public-key <private-dir>/signing.key',
  'node --import tsx scripts/build-launcher.mjs check --config <json> [--rules <json>]',
  'node --import tsx scripts/build-launcher.mjs stage --config <json> --manifest <zhuguang-stable.json> --site <Site.zip> --key-dir <private-dir> --pin <sha256> --out <new-dir> [--rules <json>]',
  '  Separate machine: replace --key-dir <private-dir> with --public-key <public-spki>.',
  'node --import tsx scripts/build-launcher.mjs build --config <json> --version <x.y.z> --pin <sha256> --out <new-dir> [--rules <json>] [--bepinex <zip>] [--offline]',
  'node --import tsx scripts/build-launcher.mjs verify --config <json> --out <built-dir> --pin <sha256> [--rules <json>] [same --manifest, --site and public key options as stage]'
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
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' })
  return command === 'public-key' ? spki.toString('base64url') : hash(spki)
}

// Keep the operator's key in the built-ins-only process, including for local
// staging. The process preparing catalog files receives only a public SPKI.
function publisher(options) {
  const folder = options['key-dir']
  let spki = options['public-key']
  requireThat(!!folder !== !!spki, '请指定本站签名目录或单独提供分发公钥，两者选一。')
  if (folder) {
    const child = spawnSync(process.execPath, [import.meta.filename, 'public-key', join(folder, 'signing.key')], {
      windowsHide: true, shell: false, encoding: 'utf8', timeout: 15000
    })
    requireThat(!child.error && child.status === 0, '无法读取本站分发公钥，请核对签名目录和权限。')
    spki = child.stdout.trim()
  }
  requireThat(spki.length <= 256 && hash(Buffer.from(spki, 'base64url')) === options.pin,
    '本站公钥与指定指纹不一致。')
  return spki
}

async function signedSite(options, origin, read) {
  const { maxEnvelope, verifyStable, verifyAsset } = await import('../server/upgrades/stable.ts')
  const { bindSiteProgram } = await import('../server/siteArchive.ts')
  requireThat(options.manifest && options.site, '请提供已签名的稳定版清单和同版 Site 通用 ZIP。')
  let release, bytes
  try {
    release = verifyStable(await read(resolve(options.manifest), maxEnvelope))
    const asset = release.assets.site
    if (basename(options.site) !== asset.name) throw Error()
    bytes = await read(resolve(options.site), asset.size)
    verifyAsset(asset, bytes)
  } catch {
    throw new BuildError('发布清单签名、版本或 Site 通用 ZIP 未通过校验。请保留原始文件名并核对来源。')
  }
  const identity = { origin, publicKey: publisher(options) }
  return { version: release.version, ...await bindSiteProgram(bytes, identity, release.version) }
}

function run(program, args, env = {}) {
  const result = spawnSync(program, args, {
    cwd: repo, windowsHide: true, stdio: 'inherit', shell: false,
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
      DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', ...env }
  })
  requireThat(!result.error && result.status === 0, basename(program) + ' 执行失败。请检查前面的诊断信息。')
}

function inspectExe(path, version, buildVersion, allowLegacy = false) {
  // Read PE version resources without running the player executable.
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  run(ps, ['-NoProfile', '-NonInteractive', '-Command', [
    '$ErrorActionPreference="Stop"',
    '$v=[Diagnostics.FileVersionInfo]::GetVersionInfo($env:ZG_IMAGE)',
    'if ($v.OriginalFilename -cne "Zhuguang.dll" -or $v.ProductName -cne "逐光启动器" -or $v.ProductVersion.Split("+")[0] -cne $env:ZG_BUILD) { exit 1 }',
    'if ($env:ZG_VERSION -cne $env:ZG_BUILD -and $v.ProductVersion -cne ($env:ZG_BUILD+"+"+$env:ZG_VERSION)) { exit 1 }',
    'if ($v.FileVersion -cne ($env:ZG_VERSION.Split("-")[0]+".0") -and !($env:ZG_LEGACY -eq "1" -and $v.FileVersion -ceq ($env:ZG_BUILD+".0"))) { exit 1 }'
  ].join(';')], { ZG_IMAGE: path, ZG_VERSION: version, ZG_BUILD: buildVersion, ZG_LEGACY: allowLegacy ? '1' : '0' })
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
    '-p:Version=' + options.version, '-p:ProtocolVersion=' + options.buildVersion,
    '-p:TrustedOrigin=' + (inputs?.origin ?? ''), '-p:UpdateKeySHA256=' + (options.pin ?? ''),
    '-p:LauncherDist=' + dist, '--artifacts-path', join(dist, 'artifacts'), '-o', output, ...extra])
  const exe = join(output, 'Zhuguang.exe')
  inspectExe(exe, options.version, options.buildVersion)
  const info = await lstat(exe)
  requireThat(info.isFile() && info.size > 0 && info.size <= 256 * MiB, '单文件程序超过启动器更新限制。')
  const image = await readFile(exe)
  const files = { 'Zhuguang.exe': image, ...await notices(dist) }
  if (!inputs) {
    const { siteTemplate } = await import('../server/siteArchive.ts')
    files['site-template.json'] = siteTemplate(image, options.version, options.buildVersion)
  }
  return zip(files)
}

async function build(command, args, scratch, sequence) {
  const string = { type: 'string' }
  const publishOptions = { version: string, bepinex: string, offline: { type: 'boolean' } }
  const { read, stat, parseJSON } = await import('../server/addons/files.ts')
  const { zip, unzip } = await import('../server/addons/archive.ts')
  if (command === 'generic') {
    const { values } = parseArgs({ args, options: { out: string, ...publishOptions } })
    requireThat(values.out && values.bepinex && values.version, usage)
    const out = await privateDestination(values.out)
    requireThat(!await stat(out), '输出目录已存在，请使用新目录。')
    const { inspectSiteArchive } = await import('../server/siteArchive.ts')
    const { withLauncherBuild } = await import('./launcher-build.mjs')
    return withLauncherBuild(sequence, values.version, async (buildVersion, commit) => {
      const archive = await publish(null, { ...values, buildVersion }, join(scratch, 'dist'), zip)
      const files = await inspectSiteArchive(archive, values.version)
      requireThat(parseJSON(files.get('site-template.json')).buildVersion === buildVersion, '模板构建号不匹配。')
      const name = 'Zhuguang-Site-' + values.version + '-win-x64.zip'
      await commit()
      await mkdir(out, { mode: 0o700 })
      await writeFile(join(out, name), archive, { flag: 'wx', mode: 0o600 })
      console.log(name + ' · SHA-256 ' + hash(archive))
    })
  }
  const siteOptions = { manifest: string, site: string, 'public-key': string, 'key-dir': string }
  const { values } = parseArgs({ args, options: {
    config: string, rules: string,
    ...command !== 'check' && { out: string, pin: string },
    ...['stage', 'verify'].includes(command) && siteOptions,
    ...command === 'build' && publishOptions
  } })
  requireThat(values.config && (command === 'check' || (values.out && /^[a-f0-9]{64}$/.test(values.pin))) &&
    (command !== 'build' || values.version), usage)
  const { prepare, releaseFiles, verifyFeed, writeRelease } = await import('../launcher/catalog/prepare.mjs')
  const { legacyBuildVersion, legacySerialFor } = await import('../server/upgrades/stable.ts')
  const out = command !== 'check' && await privateDestination(values.out)
  const writes = command === 'build' || command === 'stage'
  if (writes) requireThat(!await stat(out), '输出目录已存在，请使用新目录。')
  if (command === 'stage') {
    const { dataDir } = parseJSON(await read(values.config, MiB))
    if (dataDir != null) {
      const base = resolve(dirname(resolve(values.config)), dataDir)
      requireThat(!await stat(join(base, 'launcher-release')) && !await stat(join(base, 'launcher-access', 'invites.sqlite')),
        '此站点已有发行目录或邀请库。请使用控制台的系统更新，保留原签名身份。')
    }
    requireThat(!out.split(sep).some(name => /^launcher-(release|access)$/i.test(name)),
      '请将首次发行暂存在独立目录，勿写入站点数据。')
  }
  const inputs = await prepare(values.config, values.rules)
  const template = command === 'stage' || Object.keys(siteOptions).some(key => key in values)
    ? await signedSite(values, inputs.origin, read) : null
  if (command === 'build') {
    const { withLauncherBuild } = await import('./launcher-build.mjs')
    return withLauncherBuild(sequence, values.version, finish)
  }
  return finish(template?.buildVersion ?? '0.0.0')

  async function finish(buildVersion, commit) {
    let version = values.version ?? '0.0.0'
    let archive = Buffer.from('offline catalog check only')
    if (command === 'stage') {
      version = template.version
      archive = template.archive
    } else if (command === 'build') {
      releaseFiles(inputs, version, archive, buildVersion) // Validate before invoking any build tool.
      archive = await publish(inputs, { ...values, buildVersion }, join(scratch, 'dist'), zip)
    } else if (command === 'verify') {
      requireThat((await stat(out))?.isDirectory(), '暂存目录不存在。')
      const record = JSON.parse(await read(join(out, 'build.json'), 4096))
      const dir = join(out, 'launcher-release')
      requireThat((await stat(dir))?.isDirectory(), '暂存发行目录不存在。')
      archive = await read(join(dir, 'launcher.zip'), 192 * MiB)
      requireThat(archive && record.sha256 === hash(archive) && record.pin === values.pin &&
        record.origin === inputs.origin, '站点、签名公钥指纹或发行包与构建记录不匹配。')
      version = record.version
      requireThat(!('legacySerial' in record && 'buildVersion' in record), '重复的旧协议记录。')
      buildVersion = 'legacySerial' in record ? legacyBuildVersion(record.legacySerial) : record.buildVersion ?? version
      requireThat((record.kind === 'site') === !!template && (!template ||
        (version === template.version && buildVersion === template.buildVersion && template.archive.equals(archive))),
      '请使用首次暂存时的签名清单、原始 Site ZIP 和本站公钥复验。')
      const expected = releaseFiles(inputs, version, archive, buildVersion)
      requireThat((await readdir(dir)).length === expected.size, '暂存目录内文件数量异常，不应含私钥。')
      for (const [name, bytes] of expected)
        requireThat(bytes.equals(await read(join(dir, name), bytes.length)), '暂存发行文件与配置或清单不一致。')
    }
    const files = releaseFiles(inputs, version, archive, buildVersion)
    // The template path already authenticated the whole author archive and
    // checked its version, image hash and complete member list before binding.
    if (command !== 'check' && !template) {
      const members = await unzip(archive, 272 * MiB)
      const exe = members.get('Zhuguang.exe')
      requireThat(exe?.length && exe.length <= 256 * MiB && members.size <= 100 &&
        members.has('先读我.txt') && members.has('LICENSE.txt') &&
        [...members.keys()].every(name => ['Zhuguang.exe', '先读我.txt', 'LICENSE.txt'].includes(name) ||
          /^licenses\/[A-Za-z0-9_.-]+\.(?:txt|md)$/.test(name)), '玩家 ZIP 的成员或大小异常。')
      const image = join(scratch, 'Zhuguang.exe')
      await writeFile(image, exe, { flag: 'wx' })
      inspectExe(image, version, buildVersion, command === 'verify')
    }
    const packages = await verifyFeed(inputs, files, scratch)
    console.log('已核对客户端分发与更新签名，共 ' + packages.length + ' 个客户端包。')
    if (writes) {
      if (commit) await commit()
      await mkdir(out, { mode: 0o700 })
      await writeRelease(out, files)
      const record = { origin: inputs.origin, version, ...buildVersion !== version && { legacySerial: legacySerialFor(buildVersion) },
        pin: values.pin, sha256: hash(archive),
        ...template && { kind: 'site' } }
      await writeFile(join(out, 'build.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      console.log('已生成不含私钥的 launcher-release 暂存目录。仅 launcher.zip 面向玩家。')
    }
    if (command !== 'check') console.log('launcher.zip SHA-256 ' + hash(archive))
  }
}

export async function main([command, ...args], sequence = join(repo, 'launcher/build-sequence.json')) {
  if (!command || command === '--help') return console.log(usage)
  if (command === 'keygen' || command === 'fingerprint' || command === 'public-key') {
    requireThat(args.length === 1, usage)
    return console.log(await signingKey(command, args[0]))
  }
  requireThat(['build', 'stage', 'verify', 'check', 'generic'].includes(command), usage)
  const scratch = await mkdtemp(join(tmpdir(), 'zhuguang-build-'))
  try {
    await build(command, args, scratch, sequence)
  } finally {
    requireThat(dirname(scratch) === resolve(tmpdir()) && /^zhuguang-build-[a-z0-9]{6}$/i.test(basename(scratch)),
      '临时目录路径异常，请人工检查。')
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 })
  }
}

if (import.meta.main) main(process.argv.slice(2)).catch(error => {
  const safe = error instanceof BuildError || ['PackageError', 'Problem'].includes(error.constructor?.name)
  console.error(safe ? error.message : error.code === 'EEXIST' ? '目标已存在，未覆盖。'
    : '未完成。请检查参数、文件权限和工具依赖。错误类型 ' + (error.code ?? error.name))
  process.exitCode = 1
})
