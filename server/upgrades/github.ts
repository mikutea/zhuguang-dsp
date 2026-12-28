import { get } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { assetName, maxEnvelope, maxZip, stableVersion, type StableRelease } from './stable.js'

const base = '/mikutea/zhuguang-dsp/releases/'
const latest = base + 'latest/download/zhuguang-stable.json'
const prefix = base + 'download/v'
const hosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])

// Only the umbrella manifest may discover a tag. All ZIP names come from the
// verified release. Never forward a query string to GitHub or across CDNs.
export function redirect(from: URL, location: string) {
  const to = new URL(location, from)
  if (
    from.hostname !== 'github.com' ||
    to.username ||
    to.password ||
    to.port ||
    to.protocol !== 'https:' ||
    to.hash
  )
    throw new Error('无效的下载跳转。')
  if (hosts.has(to.hostname)) return to
  if (
    from.pathname === latest &&
    to.hostname === 'github.com' &&
    !to.search &&
    to.pathname.startsWith(prefix)
  ) {
    const [version, name, ...rest] = to.pathname.slice(prefix.length).split('/')
    if (stableVersion.safeParse(version).success && !rest.length && name === 'zhuguang-stable.json') return to
  }
  throw new Error('无法确认下载来源。')
}
function request(url: URL, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        signal,
        rejectUnauthorized: true,
        headers: { 'User-Agent': 'Zhuguang-DSP-Updater', 'Accept-Encoding': 'identity' }
      },
      resolve
    ).once('error', reject)
  })
}
async function receive(path: string, max: number, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(max <= maxEnvelope ? 45_000 : 600_000)])
  let url = new URL('https://github.com' + path)
  for (let step = 0; step <= 2; step++) {
    const response = await request(url, signal)
    try {
      const status = response.statusCode
      if (status && [301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        url = redirect(url, response.headers.location)
        continue
      }
      if (
        status !== 200 ||
        Number(response.headers['content-length'] ?? 0) > max ||
        !['identity', undefined].includes(response.headers['content-encoding'])
      )
        throw new Error('下载响应异常。')
      const chunks: Buffer[] = []
      let length = 0
      for await (const chunk of response) {
        if ((length += chunk.length) > max) throw new Error('下载超出限制。')
        chunks.push(chunk)
      }
      if (!response.complete) throw new Error('连接中断。')
      return Buffer.concat(chunks, length)
    } finally {
      response.destroy()
    }
  }
  throw new Error('下载跳转过多。')
}
export const github = {
  manifest: (signal: AbortSignal) => receive(latest, maxEnvelope, signal),
  asset: (release: StableRelease, kind: 'host' | 'site', signal: AbortSignal) =>
    receive(
      prefix + stableVersion.parse(release.version) + '/' + assetName(kind, release.version),
      Math.min(maxZip, release.assets[kind].size),
      signal
    )
}
