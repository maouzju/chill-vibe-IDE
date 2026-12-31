import { fileURLToPath } from 'node:url'
import { build } from 'vite'

// A single offline script. No Vite server, filesystem URLs or CDN on the LAN client.
export async function buildMonitorRenderer() {
  const output = await build({
    configFile: false,
    root: fileURLToPath(new URL('../', import.meta.url)),
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      lib: { entry: 'src/monitor-renderer.tsx', formats: ['iife'], name: 'monitorRenderer' },
    },
  })
  const [{ output: files }] = Array.isArray(output) ? output : [output]
  const [script] = files
  if (files.length !== 1 || script.type !== 'chunk') throw new Error('Expected one standalone monitor renderer')
  return script.code
}
