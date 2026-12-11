import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ command }) => {
  const nonce = command === 'serve' ? randomBytes(18).toString('base64') : undefined
  const developmentCsp: Plugin = {
    name: 'gather-development-csp',
    apply: 'serve',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => html
        .replace("script-src 'self';", `script-src 'self' 'nonce-${nonce}';`)
        .replace("connect-src 'self';", "connect-src 'self' ws://localhost:5173 ws://127.0.0.1:5173;")
    }
  }
  return {
    html: { cspNonce: nonce },
    resolve: { alias: { '@': fileURLToPath(new URL('./src/client', import.meta.url)) } },
    plugins: [react(), tailwindcss(), developmentCsp],
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      proxy: { '/api': { target: 'http://127.0.0.1:3001' } }
    },
    build: { outDir: 'dist/client', emptyOutDir: true }
  }
})
