export const publicLauncherPath = '/api/public/launcher'
export const publicLauncherRoutes: readonly string[] = [publicLauncherPath, publicLauncherPath + '/:hash']
export type PublicLauncher = { version: string; size: number; sha256: string }
