import type { AddonSnapshot } from './addons.js'

export type ClientMod = { id: string; version: string }
export type ClientRecipe = { game: string | null; mods: ClientMod[] }
export type LocalMod = ClientMod & { enabled: boolean | null }
export type LocalProfile = {
  archive?: boolean
  mods: LocalMod[]
  direct: 'present' | 'missing' | 'invalid' | 'unknown'
}
export type ProfileReport = {
  matched: number
  differences: {
    kind: '缺失' | '禁用' | '版本冲突' | '多余项' | '待确认'
    mod: ClientMod
    actual?: LocalMod
  }[]
  game: 'match' | 'different' | 'unknown' | 'invalid'
}

/** Only the public subset of the active profile can cross the download boundary. */
export function clientRecipe(
  snapshot: Pick<AddonSnapshot, 'mods' | 'issues'>,
  game: string | null
): ClientRecipe | null {
  if (snapshot.issues.length) return null
  const mods: ClientMod[] = []
  const seen = new Set<string>()
  for (const { id, version, managed, enabled, side } of snapshot.mods) {
    if (enabled === false || side === 'server') continue
    if (
      enabled !== true ||
      !(side === 'both' || side === 'client') ||
      managed !== true ||
      typeof id !== 'string' ||
      !/^[a-zA-Z0-9_]{1,80}-[a-zA-Z0-9_]{1,96}$/.test(id) ||
      /bridge|^dyson-control$|zhuguang-?(?:access|entry)/i.test(id) ||
      typeof version !== 'string' ||
      !/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(version) ||
      seen.has(id.toLowerCase())
    )
      return null
    seen.add(id.toLowerCase())
    mods.push({ id, version })
  }
  if (!mods.length || mods.length > 512) return null
  return {
    game:
      typeof game === 'string' ? (game.trim().match(/^v?(\d{1,8}(?:\.\d{1,8}){2,3})$/i)?.[1] ?? null) : null,
    mods: mods.sort((a, b) => a.id.localeCompare(b.id, 'en'))
  }
}
