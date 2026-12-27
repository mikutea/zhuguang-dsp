import { readFile } from 'node:fs/promises'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The host embeds everything under dist/launcher. Keep only the absolute URLs
// used by the two offline scenes. Vite tracks their imported layers separately.
const publicFiles = [
  'earth-clouds.webp', 'earth-lights.webp',
  'sunrise.webp', 'sunrise-square.webp', 'sunrise-portrait.webp', 'sunrise-wide.webp'
]

export default defineConfig({
  root: 'launcher/ui',
  publicDir: '../../web/public',
  plugins: [react(), {
    name: 'launcher-resources',
    apply: 'build',
    async generateBundle() {
      for (const fileName of publicFiles) {
        const source = await readFile(new URL('../../web/public/' + fileName, import.meta.url))
        this.emitFile({ type: 'asset', fileName, source })
      }
    }
  }],
  build: {
    outDir: '../../dist/launcher', copyPublicDir: false, emptyOutDir: true, target: 'es2022',
    // The portal's deferred observatory is the launcher's built-in alternate view.
    rollupOptions: { output: { inlineDynamicImports: true } }
  }
})
