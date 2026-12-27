import type { ClientRecipe, LocalProfile, LocalMod, ProfileReport } from '../../shared/preflight.js'

export function parseManifest(text: string): LocalMod[]
export function readProfile(files: ArrayLike<File>, folder: boolean): Promise<LocalProfile>
export function compareProfile(recipe: ClientRecipe, profile: LocalProfile, game: string): ProfileReport
export function mountPreflight(root: HTMLElement, recipe: ClientRecipe): void
