import path from 'node:path'
import { buildProfile, clientArchive, zip } from './archive.js'
import { checkBootstrapVolumes, verifiedBootstrapMods } from './bootstrap.js'
import { checksum, fail, key, PackageError, read, safe, safeName, sha, stat } from './files.js'
import { binary } from './loader.js'
import { localPackagePath, writeExclusive } from './stage.js'

const name = 'ZhuguangDirect.dll'
const help = [
  '在独立本机目录准备首份直连模板，输入和输出均使用绝对路径。',
  'node dist/server/addons/direct.js --repo DIR --lock FILE.json --dll PATH/ZhuguangDirect.dll --sha256 HEX --out NEW.zip',
  '--sha256 指已独立核实的直连 DLL 摘要。仅新建 ZIP，不改配置、游戏或原文件。'
].join('\n')

function options(args: string[]) {
  const required = ['--repo', '--lock', '--dll', '--sha256', '--out']
  const flags = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], value = args[i + 1]
    if (!required.includes(flag) || flags.has(flag) || !value || value.startsWith('--')) fail(help)
    flags.set(flag, value)
  }
  if (flags.size !== required.length) fail(help)
  const expected = flags.get('--sha256')!
  if (!checksum.safeParse(expected).success) fail('请提供独立核实的 64 位直连 DLL SHA-256。')
  return {
    repo: flags.get('--repo')!, lock: flags.get('--lock')!, dll: flags.get('--dll')!,
    expected: key(expected), out: flags.get('--out')!
  }
}

/** Only the explicitly reviewed DLL and a freshly verified profile can enter this archive. */
export async function direct(args: string[]) {
  const opts = options(args)
  checkBootstrapVolumes([opts.repo, opts.lock, opts.dll, opts.out])
  if (path.basename(opts.dll) !== name) fail('只接受已核实的 ZhuguangDirect.dll。')
  const file = path.basename(opts.out)
  if (!safeName(file) || !/^.+\.zip$/i.test(file)) fail('请指定新的直连 ZIP 文件名。')
  const repo = await localPackagePath(opts.repo, 'repo')
  const source = await localPackagePath(path.dirname(opts.dll), 'repo')
  const folder = await localPackagePath(path.dirname(opts.out), 'repo')
  if ([source, folder].some(dir => key(dir + path.sep).startsWith(key(repo + path.sep))))
    fail('直连插件和输出位置须在模组仓库外。')
  const destination = await safe(folder, file)
  if (await stat(destination)) fail('直连包已存在，未覆盖。')

  const limit = 12 * 1024 ** 2
  const dll = await read(await safe(source, name), limit)
  if (!dll || sha(dll) !== opts.expected) fail('直连 DLL 不存在或 SHA-256 不匹配。')
  binary(name, dll, false)
  const mods = await verifiedBootstrapMods(repo, opts.lock)
  const profile = await buildProfile(mods)
  if (dll.length + profile.length > limit) fail('直连包解压后不能超过 12 MiB。')
  const bytes = await zip({
    'Dyson-Zhuguang.r2z': profile,
    'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll': dll
  })
  const digest = sha(bytes)
  await writeExclusive(folder, file, bytes)
  const result = await clientArchive(mods, { file: destination, sha256: digest })
  if (!result.bytes.equals(bytes)) fail('直连模板复核不一致，请勿启用。')
  return { directZip: destination, directSha256: digest, count: result.archive.count, size: bytes.length }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') console.log(help)
  else try {
    const result = await direct(args)
    console.log('已新建并复核直连 ZIP，内含 ' + result.count + ' 项模组的档案和一个直连插件。')
    console.log('请在私有配置中将 directZip 设为 --out 的绝对路径，directSha256 填以下整包摘要。')
    console.log(result.directSha256)
  } catch (error) {
    console.error(error instanceof PackageError ? error.message : '出包失败，请核对本机路径和权限，勿启用未复核的输出。')
    process.exitCode = 1
  }
}
