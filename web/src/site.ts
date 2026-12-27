import { defaults } from '../../shared/site.js'

function meta(name: string) {
  return document.querySelector<HTMLMetaElement>('meta[name="' + name + '"]')?.content
}
const role = meta('dyson-surface')
const page = location.pathname.replace(/\/$/, '') || '/'
export const isConsole = role ? role === 'console' : page === defaults.consolePath
export const playerPage = role ? meta('dyson-player') || null : defaults.playerPath
export const publicName = meta('dyson-label') || '戴森球计划联机服'
export const consolePage = role === 'player' ? null : meta('dyson-console') ?? defaults.consolePath
