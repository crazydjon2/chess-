import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import svgr from 'vite-plugin-svgr'

// `npm run build:portal` (mode "portal"): a self-contained copy for portals
// that host the files themselves (Newgrounds). Relative asset paths, hash
// routing (see main.jsx), server calls go to mischess.com (.env.portal).
export default defineConfig(({ mode }) => ({
  plugins: [react(), svgr()],
  base: mode === 'portal' ? './' : '/',
  build: mode === 'portal' ? { outDir: 'dist-portal' } : undefined,
}))
