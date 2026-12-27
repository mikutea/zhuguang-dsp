import { constants, copyFile, link, mkdtemp, open, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import {
  approvedCatalog,
  BepInEx,
  catalog,
  requirement,
  sourceUrl,
  verifyPlugin,
  type PackageRecord
} from './catalog.js'
import {
  checksum,
  dependency,
  entries,
  fail,
  key,
  packageId,
  PackageError,
  read,
  reservedPlugin,
  safe,
  safeName,
  sha,
  stat,
  version
} from './files.js'
import { payload as verifyLoader } from './loader.js'

const limit = 80 * 1024 ** 2
const help = [
  '在主机停止控制台后运行，仓库须为已存在的本机专用目录。所有路径使用绝对路径。',
  'node dist/server/addons/stage.js fetch  --repo DIR --id Owner-Name --version X.Y.Z [--lock FILE.json]',
  'node dist/server/addons/stage.js import --repo DIR --id Owner-Name --version X.Y.Z [--lock FILE.json] --file FILE.zip',
  'node dist/server/addons/stage.js review --repo DIR --id Owner-Name --version X.Y.Z [--lock FILE.json] --file FILE.zip --sha256 HEX --deps Author-Dependency-X.Y.Z,Other-Name-X.Y.Z',
  '无依赖时指定 --deps none。review 只写待审记录，请独立核实发布者、摘要和依赖后将 package 条目合入 catalog.json，再执行 import。'
].join('\n')

function options([mode, ...args]: string[]) {
  if (mode !== 'fetch' && mode !== 'import' && mode !== 'review') fail(help)
  const required = ['--repo', '--id', '--version']
  if (mode !== 'fetch') required.push('--file')
  if (mode === 'review') required.push('--sha256', '--deps')
  const flags = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i]!,
      value = args[i + 1]
    if (
      (!required.includes(name) && name !== '--lock') ||
      flags.has(name) ||
      !value ||
      value.startsWith('--')
    )
      fail(help)
    flags.set(name, value)
  }
  if (required.some(flag => !flags.has(flag))) fail(help)
  const id = flags.get('--id')!,
    release = flags.get('--version')!
  if (!packageId.safeParse(id).success || reservedPlugin(id) || !version.safeParse(release).success) {
    fail('请给出准确的 Owner-Name 和 X.Y.Z 版本，不能指定管理桥接组件。')
  }
  return { mode, flags, id, release }
}

async function local(value: string, kind: 'repo' | 'zip' | 'json') {
  if (
    !path.isAbsolute(value) ||
    /^[\\/]{2}/.test(value) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value))
  ) {
    fail('仅接受本机绝对路径。')
  }
  const root = path.parse(value).root,
    parts = value
      .slice(root.length)
      .split(/[\\/]+/)
      .filter(Boolean)
  if (!parts.length || !parts.every(safeName)) fail('路径无效，请检查文件名与目录。')
  const file = await safe(root, ...parts)
  const info = await stat(file)
  if (kind === 'repo') {
    if (!info?.isDirectory()) fail('请先创建本机专用仓库目录。')
    for (let dir = file; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (
        /^(?:BepInEx|DSPGAME_Data|\.dyson-addons)$/i.test(path.basename(dir)) ||
        (await stat(path.join(dir, 'DSPGAME.exe'))) ||
        (await stat(path.join(dir, 'DSPGAME_Data'))) ||
        (await stat(path.join(dir, 'BepInEx')))
      )
        fail('仓库不可设在游戏目录内。')
    }
  } else if (!info?.isFile() || key(path.extname(file)) !== '.' + kind) {
    fail('请指定已存在的本机 .' + kind + ' 文件。')
  }
  return file
}

export { local as localPackagePath }

async function select(
  repo: string,
  lock: string | undefined,
  opts: ReturnType<typeof options>
): Promise<PackageRecord> {
  const { id, release, mode, flags } = opts
  const file = id + '-' + release + '.zip'
  const known = [
    ...(await catalog(await safe(repo, 'catalog.json'))),
    ...(await catalog(await safe(repo, approvedCatalog))),
    ...(await catalog(lock ?? ''))
  ].filter(item => key(item.id) === key(id) && item.version === release)
  if (known.some(item => item.id !== id)) fail('包作者或名称的大小写与清单不符。')
  let pkg = known[0]
  if (mode === 'review') {
    if (pkg) fail('清单已有该版本，请按原记录导入。')
    const digest = flags.get('--sha256')!,
      deps = flags.get('--deps')!
    if (!checksum.safeParse(digest).success) fail('请指定独立核实的 64 位 SHA-256。')
    pkg = {
      id,
      name: id.split('-')[1]!,
      version: release,
      file,
      sha256: key(digest),
      dependencies: deps === 'none' ? [] : deps.split(',').sort()
    }
  } else {
    if (!pkg) fail('受信清单没有该包的精确版本。新包请先执行 review。')
    const chosen = pkg
    if (
      known.some(
        other =>
          key(other.sha256) !== key(chosen.sha256) ||
          [...other.dependencies].sort().join() !== [...chosen.dependencies].sort().join()
      )
    ) {
      fail('清单对同一版本的摘要或依赖记录冲突。')
    }
  }
  checkRequirements(pkg)
  return pkg
}

export function checkRequirements(pkg: Pick<PackageRecord, 'id' | 'dependencies'>) {
  const names = new Set<string>([key(pkg.id)])
  if (pkg.dependencies.length > 100) fail('依赖数量超出安全限制。')
  for (const dep of pkg.dependencies) {
    const name = key(requirement(dep).id)
    if (!dependency.safeParse(dep).success || reservedPlugin(name) || names.has(name)) {
      fail('依赖必须是唯一的 Owner-Name-X.Y.Z，不能包含自身或管理桥接组件。')
    }
    names.add(name)
  }
}

export async function download(
  pkg: Pick<PackageRecord, 'id' | 'name' | 'version' | 'file'>,
  signal?: AbortSignal,
  expectedSize?: number
) {
  const source = sourceUrl(pkg)
  const cdns = ['gcdn', 'ccdn', 'cdn'].flatMap(host =>
    ['', 'live/'].map(
      prefix => 'https://' + host + '.thunderstore.io/' + prefix + 'repository/packages/' + pkg.file
    )
  )
  const request: RequestInit = {
    method: 'GET',
    signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
    redirect: 'manual',
    credentials: 'omit',
    headers: { 'accept-encoding': 'identity' }
  }
  try {
    let response = await fetch(source, request)
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || !cdns.includes(location))
        fail('上游重定向不符合固定的下载地址，请独立核实后使用 import。')
      response = await fetch(location, request)
    }
    const length = response.headers.get('content-length')
    const encoding = response.headers.get('content-encoding')
    if (
      response.status !== 200 ||
      !response.body ||
      response.redirected ||
      (encoding && key(encoding) !== 'identity') ||
      response.headers.has('content-range') ||
      (length !== null &&
        (!/^\d+$/.test(length) ||
          Number(length) > limit ||
          (expectedSize !== undefined && Number(length) !== expectedSize)))
    ) {
      await response.body?.cancel()
      fail('下载响应无效或超过 80 MiB，请稍后重试或改用本机导入。')
    }
    const chunks: Buffer[] = []
    const reader = response.body.getReader()
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > limit || (expectedSize !== undefined && size > expectedSize)) {
          await reader.cancel()
          fail('下载内容超过 80 MiB 或目录标明的大小。')
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      reader.releaseLock()
    }
    if ((length !== null && size !== Number(length)) || (expectedSize !== undefined && size !== expectedSize))
      fail('下载不完整，请稍后重试。')
    return Buffer.concat(chunks, size)
  } catch (error) {
    if (error instanceof PackageError) throw error
    fail('Thunderstore 下载中断或超时，请稍后重试。')
  }
}

async function verify(dir: string, pkg: PackageRecord) {
  if (key(pkg.id) === key(BepInEx)) {
    await verifyLoader({ packagesDir: dir, demo: false }, pkg)
    return
  }
  checkPluginPaths(await verifyPlugin(dir, pkg))
}
export function checkPluginPaths(plugin: Map<string, Buffer>) {
  const paths = new Set([...plugin.keys()].map(key))
  for (const member of paths) {
    const parts = member.split('/')
    if (
      /^(?:bepinex\/)?(?:plugins|core|patchers|config|monomod)\//.test(member) ||
      /(?:^|\/)(?:\.dyson-addons|\.git|\.ssh|\.aws|\.env[^/]*)(?:\/|$)/.test(member) ||
      /(?:^|\/)(?:doorstop_config\.ini|winhttp\.dll|dspgame\.exe|\.dyson-control-packages\.json)$/.test(
        member
      ) ||
      /\.(?:lnk|url|hta|reg|js|jse|vbe|psm1|psd1|wsf|wsh|p12|p8|ppk|kdbx|dsv|server|moddsv)$/.test(member) ||
      parts.some((_, i) => i > 0 && paths.has(parts.slice(0, i).join('/')))
    ) {
      fail('插件含有受保护路径、可执行脚本或冲突的文件名。')
    }
  }
}

async function create(file: string, data: Buffer) {
  const handle = await open(file, 'wx', 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function allowedOutput(repo: string, file: string) {
  const output = await safe(repo, file)
  if ((await entries(repo)).some(name => key(name) === key(file))) fail('仓库已有同名文件，未覆盖。')
  return output
}

async function publish(source: string, destination: string) {
  try {
    // Prefer an atomic no-clobber link. A restricted Windows token or a non-NTFS
    // volume may prohibit links. Native exclusive copy still refuses any existing file.
    try {
      await link(source, destination)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (!['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code)) throw error
      await copyFile(source, destination, constants.COPYFILE_EXCL)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('仓库已有同名文件，未覆盖。')
    fail('发布失败，请检查仓库权限与可用磁盘空间。')
  }
}

/** Never expose a partially written ZIP or replace another writer's archive. */
export async function writeExclusive(root: string, name: string, bytes: Buffer) {
  const destination = await allowedOutput(root, name)
  const temp = await mkdtemp(path.join(root, '.stage-'))
  const file = path.join(temp, name)
  try {
    await create(file, bytes)
    await publish(file, destination)
  } finally {
    await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    await rmdir(temp)
  }
  const stored = await read(destination, limit)
  if (!stored || sha(stored) !== sha(bytes)) fail('ZIP 写入后核验失败，请先检查仓库。')
}

/** Local operator command only. Download URLs and package filenames never come from the caller. */
export async function stage(args: string[]) {
  const opts = options(args)
  const { flags, mode } = opts
  const repo = await local(flags.get('--repo')!, 'repo')
  const lock = flags.has('--lock') ? await local(flags.get('--lock')!, 'json') : undefined
  const pkg = await select(repo, lock, opts)
  const review = mode === 'review'
  const file = review ? pkg.file.replace(/\.zip$/, '.pending.json') : pkg.file
  const destination = await allowedOutput(repo, file)
  if (review) await allowedOutput(repo, pkg.file)
  let bytes: Buffer | null
  if (mode === 'fetch') {
    bytes = await download(pkg)
  } else {
    const source = await local(flags.get('--file')!, 'zip')
    if (key(source).startsWith(key(repo + path.sep))) fail('导入源必须是仓库外的独立 ZIP。')
    bytes = await read(source, limit)
  }
  if (!bytes || bytes.length > limit || sha(bytes) !== key(pkg.sha256))
    fail('ZIP 不存在、超过 80 MiB 或 SHA-256 校验失败。')
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) fail('ZIP 文件头无效。')
  const temp = await mkdtemp(path.join(repo, '.stage-'))
  const archive = path.join(temp, pkg.file),
    output = path.join(temp, file)
  let expected = key(pkg.sha256)
  try {
    await create(archive, bytes)
    await verify(temp, pkg)
    if (review) {
      const pending = {
        status: 'pending',
        community: 'dyson-sphere-program',
        package: { ...pkg, namespace: pkg.id.split('-')[0] }
      }
      const proposal = Buffer.from(JSON.stringify(pending, null, 2) + '\n')
      expected = sha(proposal)
      await create(output, proposal)
    }
    // A catalog change during a slow transfer must not silently change the source of trust.
    if (JSON.stringify(await select(repo, lock, opts)) !== JSON.stringify(pkg))
      fail('校验清单在准备过程中发生变化，请重新执行。')
    await allowedOutput(repo, file)
    await publish(output, destination)
  } finally {
    for (const item of new Set([output, archive])) {
      await unlink(item).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    await rmdir(temp)
  }
  const published = await read(destination, limit)
  if (!published || sha(published) !== expected) fail('发布后校验失败，保留现场，请先核查仓库。')
  return { file, review }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') {
    console.log(help)
  } else {
    try {
      const { file, review } = await stage(args)
      console.log(
        review ? '已生成待审文件 ' + file + '。未更改仓库清单，请人工审核后再导入。' : '已校验并入库 ' + file
      )
    } catch (error) {
      console.error(
        error instanceof PackageError ? error.message : '准备失败，请核实本机路径、文件权限和清单格式。'
      )
      process.exitCode = 1
    }
  }
}
