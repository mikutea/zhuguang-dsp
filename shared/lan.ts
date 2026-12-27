/** Only literal, canonical RFC 1918 IPv4 addresses, never URLs or a DNS lookup. */
export function lanAddress(value: string): string | null {
  if (typeof value !== 'string' || value.length > 21 || value !== value.trim()) return null
  const parts = value.split(':')
  if (parts.length > 2) return null
  const [host, port = '8469'] = parts
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return null
  const octets = host.split('.')
  if (octets.length !== 4 || octets.some(o => !/^(?:0|[1-9]\d{0,2})$/.test(o) || Number(o) > 255)) return null
  const [a, b] = octets.map(Number)
  if (a !== 10 && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168)) return null
  return host + ':' + port
}
