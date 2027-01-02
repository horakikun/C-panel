import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['VITE_', 'NEXT_PUBLIC_'])
  const processEnvDefines: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    processEnvDefines[`process.env.${key}`] = JSON.stringify(value)
  }

  // Browser preview (`vite` / `vite preview`) has no horeki-api sidecar behind
  // Nginx, so /api/* must be proxied to the Node backend (127.0.0.1:8091)
  // instead of falling through to the SPA index.html — otherwise every panel
  // module (Docker, Cron, Mail, Cloudflare, …) silently looks like a dummy
  // preview with mock/empty state. Override with HOREKI_API_TARGET or
  // VITE_API_PROXY_TARGET, e.g. http://127.0.0.1:8091
  const apiTarget =
    process.env.HOREKI_API_TARGET ||
    env.VITE_API_PROXY_TARGET ||
    `http://127.0.0.1:${process.env.HOREKI_API_PORT || 8091}`
  const apiProxy = { '/api': { target: apiTarget, changeOrigin: true } }

  return {
    plugins: [react(), tailwindcss()],
    envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
    define: processEnvDefines,
    server: { host: true, allowedHosts: true, proxy: apiProxy },
    preview: { host: true, allowedHosts: true, proxy: apiProxy },
  }
})
