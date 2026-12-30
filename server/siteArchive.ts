import { createPublicKey } from 'node:crypto'
import { isIP } from 'node:net'
import { unzip, zip } from './addons/archive.js'
import { fail, sha } from './addons/files.js'
import { displayVersion, stableVersion } from './upgrades/stable.js'

const MiB = 1024 ** 2
const exe = 'Zhuguang.exe'
const template = 'site-template.json'
const invalidTemplate = '通用站点启动器的文件、版本或程序摘要不匹配。'
const required = [
  exe, template, '先读我.txt', 'LICENSE.txt', 'licenses/UnityDoorstop.md', 'licenses/Earth.md',
  ...['react', 'react-dom', 'scheduler', 'lucide-react', 'Microsoft.Web.WebView2-LICENSE',
    'Microsoft.Web.WebView2-NOTICE', 'Microsoft.NETCore.App.Runtime.win-x64-LICENSE',
    'Microsoft.NETCore.App.Runtime.win-x64-THIRD-PARTY-NOTICES',
    'Microsoft.WindowsDesktop.App.Runtime.win-x64-LICENSE'].map(name => 'licenses/' + name + '.txt')
]

// The signed author manifest authenticates the generic ZIP. This marker prevents
// confusing a different product, legacy pinned build or release with a template.
export function siteTemplate(image: Buffer, version: string, buildVersion?: string) {
  const legacy = buildVersion === undefined
  if (!legacy && !displayVersion.safeParse(version).success)
    fail('启动器对外版本格式无效。')
  if (!stableVersion.safeParse(legacy ? version : buildVersion).success)
    fail(legacy ? '启动器版本必须包含三段 0 到 65534 之间的整数。' : '启动器构建号必须包含三段 0 到 65534 之间的整数。')
  if (!image?.length || image.length > 256 * MiB) fail('站点启动器程序大小异常。')
  return Buffer.from(JSON.stringify({
    schema: legacy ? 1 : 2, kind: 'zhuguang-site-win-x64', version, buildVersion, sha256: sha(image)
  }) + '\n')
}

async function inspectSiteProgram(generic: Buffer, version: string) {
  if (!generic.length || generic.length > 192 * MiB) fail('站点启动器归档大小异常。')
  const files = await unzip(generic, 272 * MiB)
  const marker = files.get(template)
  if (!marker || marker.length > 512 || files.size !== required.length ||
      required.some(name => !files.get(name)?.length))
    fail(invalidTemplate)
  // Read only the build number. Reconstruct the entire canonical marker from
  // the expected public version and actual image, including the schema and LF.
  let buildVersion: unknown
  try {
    buildVersion = JSON.parse(marker.toString('utf8'))?.buildVersion
  } catch {
    fail(invalidTemplate)
  }
  if (buildVersion !== undefined && typeof buildVersion !== 'string') fail(invalidTemplate)
  if (!marker.equals(siteTemplate(files.get(exe)!, version, buildVersion))) fail(invalidTemplate)
  return { files, buildVersion: buildVersion ?? version }
}

export async function inspectSiteArchive(generic: Buffer, version: string) {
  return (await inspectSiteProgram(generic, version)).files
}

function siteIdentity(origin: string, publicKey: string) {
  try {
    const site = new URL(origin)
    if (site.origin !== origin || site.protocol !== 'https:' || site.port === '0' ||
        !site.hostname.includes('.') || site.hostname.length > 253 || isIP(site.hostname) ||
        !site.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)))
      throw Error()
    if (typeof publicKey !== 'string' || publicKey.length > 256) throw Error()
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
        key.export({ format: 'der', type: 'spki' }).toString('base64url') !== publicKey)
      throw Error()
  } catch {
    fail('请核对本站的规范 HTTPS 域名和 P-256 分发公钥。')
  }
  // Only these public fields cross the boundary, even if the issuer has extra properties.
  return { origin, publicKey }
}

// Call only with the authenticated author artifact. The existing site signs
// offers for the *resulting* archive, including the new binding.
export async function bindSiteProgram(
  generic: Buffer,
  identity: { origin: string; publicKey: string },
  version: string
): Promise<{ archive: Buffer; buildVersion: string }> {
  const site = siteIdentity(identity.origin, identity.publicKey)
  const { files, buildVersion } = await inspectSiteProgram(generic, version)
  const binding = { schema: 1, version: buildVersion, ...site }
  files.set('site.json', Buffer.from(JSON.stringify(binding) + '\n'))
  const archive = await zip(Object.fromEntries(files))
  if (archive.length > 192 * MiB) fail('本站启动器归档大小超限。')
  return { archive, buildVersion }
}

export async function bindSiteArchive(
  generic: Buffer,
  identity: { origin: string; publicKey: string },
  version: string
): Promise<Buffer> {
  return (await bindSiteProgram(generic, identity, version)).archive
}
