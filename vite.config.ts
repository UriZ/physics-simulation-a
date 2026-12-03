import { defineConfig, type Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

const SCENES_DIR = path.resolve(__dirname, 'scenes')

/**
 * The canonical benchmark scenes live in /scenes at the repo root (required by the spec).
 * This plugin serves them at /scenes/*.json in dev and copies them into the build output.
 */
function scenesPlugin(): Plugin {
  return {
    name: 'sim-scenes',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0]
        const m = /^\/scenes\/([A-Za-z0-9._-]+\.json)$/.exec(url)
        if (!m) return next()
        const file = path.join(SCENES_DIR, m[1])
        if (!fs.existsSync(file)) return next()
        res.setHeader('Content-Type', 'application/json')
        res.end(fs.readFileSync(file))
      })
    },
    generateBundle() {
      if (!fs.existsSync(SCENES_DIR)) return
      for (const name of fs.readdirSync(SCENES_DIR).sort()) {
        if (!name.endsWith('.json')) continue
        this.emitFile({
          type: 'asset',
          fileName: `scenes/${name}`,
          source: fs.readFileSync(path.join(SCENES_DIR, name), 'utf8'),
        })
      }
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [scenesPlugin()],
  build: { target: 'es2022', outDir: 'dist' },
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts'],
  },
} as any)
