import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import type { Addon } from '../shared/addons.js'
import { clientRecipe } from '../shared/preflight.js'
import { preflightDocument } from '../web/src/preflightDocument.js'
import { compareProfile, parseManifest, readProfile } from '../web/src/preflightRuntime.js'
import { buildProfile, unzip, zip } from './addons/archive.js'

const game = '0.10.35.29659'
function mod(id: string, version: string, changes: Partial<Addon> = {}): Addon {
  return {
    id,
    version,
    side: 'both',
    enabled: true,
    managed: true,
    name: 'PRIVATE-METADATA',
    dependencies: [],
    issues: [],
    locked: null,
    protected: false,
    ...changes
  }
}
const mods = [
  mod('xiaoye97-BepInEx', '5.4.17'),
  mod('nebula-NebulaMultiplayerMod', '0.9.27'),
  mod('nebula-NebulaMultiplayerModApi', '2.1.0'),
  mod('Some-Client', '1.2.3', { side: 'client' }),
  mod('DysonControlBridge.dll', '1.0.0', { side: 'server', managed: false }),
  mod('Server-Private', '9.8.7', { side: 'server' }),
  mod('Unused-Disabled', '1.2.3', { enabled: false })
]
const recipe = clientRecipe({ mods, issues: [] }, game)!

test('preflight mirrors an actual export.r2x, including client-only packages and excluding inactive and server components', async () => {
  const zip = await buildProfile(mods)
  const manifest = (await unzip(zip)).get('export.r2x')!.toString()
  const local = parseManifest(manifest)
  assert.equal(recipe.mods.length, 4)
  assert.deepEqual(
    recipe.mods,
    local.map(({ id, version }) => ({ id, version }))
  )
  assert.deepEqual(compareProfile(recipe, { mods: local, direct: 'unknown' }, ' v' + game), {
    matched: 4,
    differences: [],
    game: 'match'
  })
  assert.equal(clientRecipe({ mods, issues: ['blocked'] }, game), null)
  assert.equal(clientRecipe({ mods: [], issues: [] }, game), null)
  for (const bad of [
    mod('Unclear-Side', '1.2.3', { side: 'unknown' }),
    mod('Unknown-Source', '1.2.3', { managed: false }),
    mod('Unknown-Version', '1.2.3', { version: null }),
    mod('SOME-client', '1.2.3'),
    mod('dyson-control', '1.2.3'),
    mod('Bad-Id</script>', '1.2.3'),
    mod('Bad-Version', '1.2.3<script>')
  ])
    assert.equal(clientRecipe({ mods: [...mods, bad], issues: [] }, game), null)
})

const yaml = `- manifestVersion: 1
  name: 'xiaoye97-BepInEx'
  authorName: xiaoye97
  description: >
    Arbitrary text that is not a mod.
  versionNumber:
    major: 5
    minor: 4
    patch: 11
  enabled: true
  dependencies:
    - Extra-Dependency-1.2.3
- name: nebula-NebulaMultiplayerMod
  versionNumber: "0.9.27"
  enabled: false
- name: Some-Client
  version: 1.2.3
  enabled: true
- name: Other-Extra
  version: 4.5.6
  enabled: true`

test('r2modman YAML skips metadata and gives concrete differences with no false game match', () => {
  const profile = {
    mods: parseManifest('\uFEFF' + yaml.replaceAll('\n', '\r\n')),
    direct: 'missing' as const
  }
  const report = compareProfile(recipe, profile, '0.10.35.29658')
  assert.equal(report.matched, 1)
  assert.equal(report.game, 'different')
  assert.deepEqual(Object.fromEntries(report.differences.map(d => [d.mod.id, d.kind])), {
    'xiaoye97-BepInEx': '版本冲突',
    'nebula-NebulaMultiplayerMod': '禁用',
    'nebula-NebulaMultiplayerModApi': '缺失',
    'Other-Extra': '多余项'
  })
  assert.equal(compareProfile(recipe, profile, '').game, 'unknown')
  assert.equal(compareProfile(recipe, profile, 'garbage').game, 'invalid')
  assert.equal(compareProfile({ ...recipe, game: null }, profile, game).game, 'unknown')
  assert.deepEqual(
    parseManifest('- name: Some-Client\n  version: {major: 1, minor: 2, patch: 3}\n  enabled: true # active'),
    [{ id: 'Some-Client', version: '1.2.3', enabled: true }]
  )
  assert.equal(parseManifest('- name: Some-Client\n  version: 1.2.3\n  enabled: "true"')[0].enabled, null)
  assert.deepEqual(
    parseManifest(`profileName: Default
mods:
  - name: Some-Client
    version:
      major: 1
      minor: 2
      patch: 3
    enabled: true`),
    [{ id: 'Some-Client', version: '1.2.3', enabled: true }]
  )
})

test('text, JSON and missing enabled flags are distinguished; impossible or duplicate data cannot pass', () => {
  const listed = parseManifest('abc-X-1.2.3\nb_Y-Test@1.2.0 false\nz-Mod 2.3.4')
  assert.deepEqual(
    listed.map(m => m.enabled),
    [true, false, true]
  )
  assert.deepEqual(parseManifest('["abc-X-1.2.3"]'), [listed[0]])
  const local = parseManifest('[{"id":"abc-X","version":"1.2.3"}]')
  const report = compareProfile({ mods: [listed[0]], game }, { mods: local, direct: 'unknown' }, game)
  assert.equal(report.matched, 0)
  assert.deepEqual(
    report.differences.map(d => d.kind),
    ['待确认']
  )
  for (const input of [
    '',
    '[]',
    '{"mods":[]}',
    '{"mods": [}',
    'bad',
    '\u0000',
    '<img src=x onerror=alert(0)>',
    'abc-X-1.2.3\nABC-x-1.2.3',
    'abc-X-1.2.3\nABC-x-1.2.4',
    'a-b-1.2.3\nbroken',
    '{"mods":[],"mods":["abc-X-1.2.3"]}',
    '[{"name":"abc-X","version":"1.2.3","enabled":false,"enabled":true}]',
    '[{"name":"abc-X","version":{"major":1,"minor":2},"enabled":true}]',
    '[{"name":"abc-X","version":{"major":1,"minor":2,"patch":3,"beta":1},"enabled":true}]',
    '[{"name":"abc-X","version":"1.2.3","versionNumber":"1.2.4"}]',
    yaml + '\n  enabled: false',
    yaml + '\n- name: Invalid-Record',
    'a'.repeat(1024 * 1024 + 1),
    '- name: abc-X\n  version: 1.2.3\n  enabled: true\n  description: ' + ' '.repeat(9000),
    '大'.repeat(350000),
    'x-a-1.2.3\n'.repeat(513)
  ])
    assert.throws(() => parseManifest(input))
})

test('directory reads only the root manifest; path, nonzero size, ambiguity and read limits protect direct status', async () => {
  const reads: string[] = []
  function local(path: string, text: string, size?: number) {
    const file = new File([text], path.split('/').pop()!)
    const arrayBuffer = file.arrayBuffer.bind(file)
    Object.defineProperties(file, {
      webkitRelativePath: { value: 'Synthetic/' + path },
      arrayBuffer: {
        value: () => {
          reads.push(path)
          return arrayBuffer()
        }
      },
      ...(size === undefined ? {} : { size: { value: size } })
    })
    return file
  }
  const manifest = local('mods.yml', yaml)
  const plugin = 'BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll'
  const dll = local(plugin, 'synthetic')
  assert.equal(
    (
      await readProfile(
        [manifest, dll, local('BepInEx/config/nebula.cfg', 'private'), local('nested/mods.yml', 'other')],
        true
      )
    ).direct,
    'present'
  )
  assert.equal((await readProfile([manifest], true)).direct, 'missing')
  assert.equal((await readProfile([manifest], false)).direct, 'unknown')
  assert.equal((await readProfile([manifest, local(plugin, '')], true)).direct, 'invalid')
  assert.equal((await readProfile([manifest, local('other/' + plugin, 'wrong')], true)).direct, 'invalid')
  assert.equal((await readProfile([manifest, dll, dll], true)).direct, 'invalid')
  await assert.rejects(readProfile([manifest, local('export.r2x', '')], true), /多个/)
  await assert.rejects(readProfile([local('nested/mods.yml', yaml)], true), /根目录/)
  await assert.rejects(readProfile([dll], false), /文本清单/)
  await assert.rejects(readProfile([local('oversized.json', '', 1024 ** 2 + 1)], false), /1 MiB/)
  await assert.rejects(readProfile(Array(10001).fill(manifest), true), /文件超过/)
  assert.deepEqual(reads, Array(6).fill('mods.yml'))
})

test('standalone document embeds only projected data and the local module, with no external loads', async () => {
  const src = (file: string) => readFile(new URL('../web/src/' + file, import.meta.url), 'utf8')
  const [form, css, runtime] = await Promise.all(
    ['preflightForm.html', 'preflight.css', 'preflightRuntime.js'].map(src)
  )
  const assets = { form, css, runtime }
  const dangerous = '</script><script>alert(1)</script>'
  const safe = clientRecipe({ mods, issues: [] }, dangerous)!
  assert.equal(safe.game, null)
  const enriched = {
    ...safe,
    address: 'SECRET-HOST',
    mods: safe.mods.map(m => ({ ...m, name: 'PRIVATE-METADATA' }))
  }
  const html = preflightDocument(enriched, false, assets)
  assert.match(html, /connect-src 'none'/)
  assert.match(html, /nebula-NebulaMultiplayerMod/)
  assert.doesNotMatch(
    html,
    /SECRET-HOST|PRIVATE-METADATA|Server-Private|Unused-Disabled|DysonControlBridge|https?:\/\/|\/api\/|<script[^>]*\ssrc=|fetch\(|XMLHttpRequest|eval\(|new Function\(|localStorage|sessionStorage/
  )
  assert.ok(html.includes(runtime))
  assert.ok(html.includes(form))
  assert.equal((html.match(/<\/script>/gi) ?? []).length, 1)
  const protectedHTML = preflightDocument({ ...safe, game: dangerous }, false, assets)
  assert.equal((protectedHTML.match(/<\/script>/gi) ?? []).length, 1)
})

test('direct .r2z input reads the public export without expanding or copying private profile settings', async () => {
  const tool = (data: Buffer) => new File([new Uint8Array(data)], 'friend.r2z')
  const profile = await buildProfile(mods)
  const manifest = (await unzip(profile)).get('export.r2x')!
  const complete = await zip({ 'export.r2x': manifest, 'config/nebula.cfg': 'private-fixture' })
  const file = tool(complete)
  const index = complete.readUInt32LE(complete.length - 6)
  const configIndex = complete.indexOf(Buffer.from('config/nebula.cfg'))
  const configStart = configIndex + 'config/nebula.cfg'.length + complete.readUInt16LE(configIndex - 2)
  const slice = file.slice.bind(file)
  const reads: number[][] = []
  file.slice = (from = 0, to = file.size) => {
    reads.push([from, to])
    return slice(from, to)
  }
  file.arrayBuffer = async () => {
    throw new Error('must not read the whole archive')
  }
  const actual = await readProfile([file], false)
  assert.equal(actual.archive, true)
  assert.equal(actual.direct, 'unknown')
  assert.deepEqual(actual.mods, parseManifest(manifest.toString()))
  assert.ok(
    configStart < index &&
      reads.length >= 4 &&
      reads.every(([start, to]) => start! >= index || to! <= configStart)
  )
  assert.deepEqual(await readProfile([tool(profile)], false), actual)
  const changed = Buffer.from(complete)
  changed.writeUInt32LE(0, index + 16)
  changed.writeUInt32LE(0, 14)
  const truncated = complete.subarray(0, -1)
  const duplicate = await zip({ 'export.r2x': manifest, 'EXPORT.R2X': manifest })
  const huge = await zip({ 'export.r2x': ' '.repeat(1024 ** 2 + 1) })
  const empty = await zip({ 'foo/export.r2x': manifest })
  const falseSize = Buffer.from(complete)
  falseSize.writeUInt32LE(1, index + 24)
  falseSize.writeUInt32LE(1, 22)
  for (const bad of [changed, truncated, duplicate, huge, empty, falseSize])
    await assert.rejects(readProfile([tool(bad)], false), /档案包/)
})

test('accepts indentless scalar dependencies emitted by r2modman without treating them as mods', () => {
  const sample = [
    '- manifestVersion: 1',
    '  name: Owner-Test',
    '  dependencies:',
    '  - One-Test-1.0.5',
    '  - Two-Test-1.2.0',
    '  versionNumber:',
    '    major: 1',
    '    minor: 0',
    '    patch: 0',
    '  enabled: true'
  ].join('\n')
  assert.deepEqual(parseManifest(sample), [{ id: 'Owner-Test', version: '1.0.0', enabled: true }])
  assert.throws(() => parseManifest(sample.replace('  - Two-Test-1.2.0', '  - name: Hidden-Package')))
  assert.throws(() => parseManifest(sample + '\n  enabled: false'))
})
