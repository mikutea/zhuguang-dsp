// Browser and server must agree on the default entry points. Explicit private
// configuration is delivered per document, never through the public API.
export const defaults: Site = { consolePath: '/', playerPath: '/join' }
// Demo mode can preview the optional player page. Installed hosts must opt in.
export const installedSite: Site = { consolePath: '/', playerPath: null }
export type Site = { consolePath: string; playerPath: string | null; publicName?: string }

export function pagesFor({ consolePath, playerPath }: Site): readonly string[] {
  return [consolePath, playerPath].flatMap(p => !p ? [] : p === '/' ? ['/'] : [p, p + '/'])
}

export const communityRelease = true
