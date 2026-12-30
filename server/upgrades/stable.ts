import { createHash, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'

// Pinned independently of the hosting account and of each operator's player key.
export const spki =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEyCEHysoL2327cyE_RZfZZU-04n2PvmdVmB80-X_e-L4fLy3bZFatW57fZnu7G6u7Dmgrg1mqgUVm7RFMSiA2cg'
const verifier = createPublicKey({ key: Buffer.from(spki, 'base64url'), format: 'der', type: 'spki' })
export const maxZip = 192 * 1024 ** 2
export const maxEnvelope = 16 * 1024
export const stableVersion = z
  .string()
  .max(17)
  .regex(/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/)
  .refine(v => v.split('.').every(n => Number(n) <= 65534))
// Reversible encoding for old three-part update readers. This is not a release ordering key.
export function legacySerialFor(buildVersion: string) {
  return stableVersion.parse(buildVersion).split('.').reduce((n, part) => n * 65535 + Number(part), 0)
}
export function legacyBuildVersion(serial: number) {
  const n = z.int().min(0).lt(65535 ** 3).parse(serial)
  return [Math.floor(n / 65535 ** 2), Math.floor(n / 65535) % 65535, n % 65535].join('.')
}
// A local installation or site may run a beta. Signed update offers remain stable-only.
export const displayVersion = z
  .string()
  .max(28)
  .refine(value => {
    const [base, beta, extra] = value.split('-beta.', 3)
    return (
      stableVersion.safeParse(base).success &&
      extra === undefined &&
      (beta === undefined || (/^[1-9]\d{0,4}$/.test(beta) && Number(beta) <= 65534))
    )
  })
const asset = z.strictObject({
  name: z.string().max(96),
  size: z.number().int().positive().max(maxZip),
  sha256: z.string().regex(/^[a-f0-9]{64}$/)
})
const release = z.strictObject({
  schema: z.literal(1),
  kind: z.literal('zhuguang-stable-win-x64'),
  version: stableVersion,
  publishedAt: z.number().int().positive(),
  assets: z.strictObject({ host: asset, lan: asset, site: asset })
})
export type StableRelease = z.infer<typeof release>
export type Asset = z.infer<typeof asset>
export type AssetKind = keyof StableRelease['assets']
const envelope = z.strictObject({ payload: z.string(), signature: z.string() })
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function decode(field: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(field)) throw new Error('无效的清单编码。')
  const raw = Buffer.from(field, 'base64url')
  if (raw.toString('base64url') !== field) throw new Error('非规范清单编码。')
  return raw
}
function versionParts(value: string) {
  const [base, beta] = displayVersion.parse(value).split('-beta.')
  // A stable build follows every beta of the same major.minor.patch.
  return [...base.split('.').map(Number), beta === undefined ? 65535 : Number(beta)]
}
export function compareVersions(a: string, b: string) {
  const left = versionParts(a)
  const right = versionParts(b)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2] || left[3] - right[3]
}

const labels = { host: 'Host', lan: 'LAN', site: 'Site' } as const
export function assetName(kind: AssetKind, version: string) {
  return 'Zhuguang-' + labels[kind] + '-' + stableVersion.parse(version) + '-win-x64.zip'
}
export function parseRelease(payload: Buffer) {
  const parsed = release.parse(JSON.parse(utf8.decode(payload)))
  if (parsed.publishedAt > Math.floor(Date.now() / 1000) + 300) throw new Error('请先校对系统时间。')
  for (const key of Object.keys(labels) as AssetKind[]) {
    if (parsed.assets[key].name !== assetName(key, parsed.version)) throw new Error('发布资产与版本不匹配。')
  }
  return parsed
}

export function verifyStable(bytes: Buffer): StableRelease {
  if (!bytes.length || bytes.length > maxEnvelope) throw new Error('稳定版清单大小异常。')
  const fields = envelope.parse(JSON.parse(utf8.decode(bytes)))
  const data = decode(fields.payload)
  const signature = decode(fields.signature)
  if (
    signature.length !== 64 ||
    !verify('sha256', data, { key: verifier, dsaEncoding: 'ieee-p1363' }, signature)
  )
    throw new Error('稳定版签名无效。')
  return parseRelease(data)
}
export function verifyAsset(expected: Asset, bytes: Buffer) {
  if (bytes.length !== expected.size || createHash('sha256').update(bytes).digest('hex') !== expected.sha256)
    throw new Error('下载包与签名清单不一致。')
}
