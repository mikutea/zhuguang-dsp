import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { zip } from './archive.js'
import { Api, BepInEx, Nebula, type PackageRecord } from './catalog.js'
import { entries, fail, folder, safe, sha, stat, type AddonOptions } from './files.js'

const base = BepInEx + '-5.4.17',
  oldBase = BepInEx + '-5.4.11'
const api = Api + '-2.1.0'
/** No executable code or live service details in these stand-ins. */
const sample: [string, string, string[]][] = [
  [BepInEx, '5.4.17', []],
  [
    Nebula,
    '0.9.27',
    [
      'PhantomGamers-IlLine-1.0.0',
      base,
      'starfi5h-ErrorAnalyzer-1.3.3',
      api,
      'starfi5h-NebulaCompatibilityAssist-0.5.1',
      'starfi5h-BulletTime-1.6.0'
    ]
  ],
  [Api, '2.1.0', [base]],
  ['PhantomGamers-IlLine', '1.0.0', [oldBase]],
  ['starfi5h-BulletTime', '1.6.0', [base, api]],
  ['starfi5h-ErrorAnalyzer', '1.3.3', [base]],
  ['CommonAPI-DSPModSave', '1.2.2', [oldBase]],
  ['starfi5h-NebulaCompatibilityAssist', '0.5.1', [base, 'CommonAPI-DSPModSave-1.2.2', Nebula + '-0.9.20']],
  ['starfi5h-DeliverySlotsTweaks', '1.5.20', [base]],
  ['appuns-DSPStarMapMemo', '0.0.7', [base, 'CommonAPI-DSPModSave-1.1.4']]
]

export function exampleLoader(version: string): Record<string, string> {
  const payload: Record<string, string> = {
    'manifest.json': JSON.stringify({ name: 'BepInEx', version_number: version, dependencies: [] }),
    'BepInExPack/changelog.txt': 'DEMO ONLY',
    'BepInExPack/doorstop_config.ini': [
      '[UnityDoorstop]',
      'enabled=true',
      'targetAssembly=BepInEx\\core\\BepInEx.Preloader.dll',
      'redirectOutputLog=false',
      'ignoreDisableSwitch=false',
      'dllSearchPathOverride=',
      ''
    ].join('\r\n')
  }
  for (const name of [
    'winhttp.dll',
    'BepInEx/core/BepInEx.dll',
    'BepInEx/core/BepInEx.Preloader.dll',
    'BepInEx/core/0Harmony.dll',
    'BepInEx/core/Mono.Cecil.dll'
  ]) {
    payload['BepInExPack/' + name] = 'DEMO ONLY ' + version + ' ' + name
  }
  return payload
}

export async function seedDemo(opts: AddonOptions) {
  if (!opts.demo) fail('仅可初始化隔离示例。')
  const marker = await safe(opts.dataDir, 'addons', 'demo-initialized')
  if (await stat(marker)) return
  const pluginRoot = await safe(opts.gameDir, 'BepInEx')
  const inventory = await safe(opts.gameDir, 'dsp-mod-lock.json')
  if (
    (await entries(pluginRoot)).length ||
    (await entries(opts.packagesDir)).length ||
    (await stat(inventory)) ||
    (await stat(await safe(opts.gameDir, 'DSPGAME.exe')))
  ) {
    fail('演示模式只会初始化空的游戏和模组仓库目录。')
  }
  await folder(opts.gameDir, 'BepInEx', 'plugins')
  await folder(opts.packagesDir)
  const packages: PackageRecord[] = []
  const write = async (dir: string, name: string, data: string | Buffer) =>
    writeFile(path.join(dir, name), data, { flag: 'wx' })
  const create = async ([id, version, dependencies]: [string, string, string[]], installed: boolean) => {
    const name = id.split('-')[1]!,
      file = id + '-' + version + '.zip'
    const content = 'DEMO ONLY. Non-executable placeholder for ' + id + '-' + version
    const doc = JSON.stringify({ name, version_number: version, dependencies })
    const dlls =
      id === Nebula
        ? ['NebulaPatcher', 'NebulaModel', 'NebulaNetwork', 'NebulaWorld', 'websocket-sharp']
        : id === Api
          ? ['NebulaAPI']
          : [name]
    const files: Record<string, string> =
      id === BepInEx
        ? exampleLoader(version)
        : { 'manifest.json': doc, ...Object.fromEntries(dlls.map(d => [d + '.dll', content])) }
    const archive = await zip(files)
    await write(opts.packagesDir, file, archive)
    const record = {
      id,
      name,
      version,
      file,
      sha256: sha(archive),
      dependencies,
      namespace: id.split('-')[0],
      install:
        id === BepInEx
          ? { type: 'bepinex-pack', sourceDirectory: 'BepInExPack' }
          : { type: 'bepinex-plugin', targetDirectory: id }
    }
    packages.push(record)
    if (installed) {
      for (const [member, data] of Object.entries(files)) {
        if (id === BepInEx && (!member.startsWith('BepInExPack/') || member === 'BepInExPack/changelog.txt'))
          continue
        const parts = id === BepInEx ? member.split('/').slice(1) : ['BepInEx', 'plugins', id, member]
        const target = await folder(opts.gameDir, ...parts.slice(0, -1))
        await write(target, parts.at(-1)!, data)
      }
    }
  }
  for (const spec of sample) await create(spec, true)
  await write(opts.gameDir, 'dsp-mod-lock.json', JSON.stringify({ packages }))
  await create(['Demo-OrbitNotes', '1.0.0', [base]], false)
  await create(['Demo-OrbitNotes', '1.1.0', [base]], false)
  await write(opts.packagesDir, 'catalog.json', JSON.stringify({ packages }))
  const config = await folder(pluginRoot, 'config')
  await write(
    config,
    'nebula.cfg',
    [
      '[Server]',
      '# Setting type: Boolean',
      'AutoPauseEnabled = true',
      'ServerPassword = ',
      'RemoteAccessPassword = ',
      '',
      '[Chat]',
      '# Setting type: Int32',
      '# Acceptable value range: From 1 to 200',
      'MaxMessages = 80',
      '# Setting type: Boolean',
      'ShowChat = true',
      ''
    ].join('\r\n')
  )
  await writeFile(marker, 'Isolated example initialized.\n', { flag: 'wx' })
}
export const demoSides = () =>
  Object.fromEntries(sample.map(([id, v]) => [(id + '@' + v).toLowerCase(), 'both' as const]))
