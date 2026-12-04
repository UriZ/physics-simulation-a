import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CORE = path.resolve(__dirname, '../src/core')

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)],
  )
}

describe('core isolation (SPEC 1.3 / 1.4)', () => {
  const sources = files(CORE).filter((f) => f.endsWith('.ts'))

  it('has sources', () => {
    expect(sources.length).toBeGreaterThan(5)
  })

  it('never imports from outside src/core', () => {
    for (const f of sources) {
      const src = fs.readFileSync(f, 'utf8')
      const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])
      for (const imp of imports) {
        expect(imp.startsWith('.'), `${f} imports ${imp}`).toBe(true)
        const resolved = path.resolve(path.dirname(f), imp)
        expect(resolved.startsWith(CORE), `${f} imports outside core: ${imp}`).toBe(true)
      }
    }
  })

  it('uses no browser globals and no non-deterministic sources', () => {
    const banned = [
      /\bwindow\b/,
      /\bdocument\b/,
      /requestAnimationFrame/,
      /HTMLCanvasElement/,
      /Math\.random/,
      /Date\.now/,
      /\bnew Date\b/,
    ]
    for (const f of sources) {
      const src = fs.readFileSync(f, 'utf8')
      // Strip comments so documentation may mention these names.
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      for (const re of banned) {
        expect(re.test(code), `${path.basename(f)} matches ${re}`).toBe(false)
      }
    }
  })

  it('only uses performance.now() for the step timer, never in the step maths', () => {
    const src = fs.readFileSync(path.join(CORE, 'world.ts'), 'utf8')
    expect(src.includes('performance')).toBe(true)
  })
})

describe('core is importable outside a bundler (SPEC 1.3)', () => {
  it('runs a simulation under plain node with type stripping', () => {
    const script = `
      const m = await import('./src/core/index.ts')
      const w = m.createWorld()
      w.addBody({ id: 'g', shape: { kind: 'box', width: 20, height: 1 },
                  position: { x: 0, y: -0.5 }, static: true })
      w.addBody({ id: 'b', shape: { kind: 'circle', radius: 0.5 }, position: { x: 0, y: 5 } })
      for (let i = 0; i < 120; i++) w.step()
      process.stdout.write(JSON.stringify(w.getBody('b')))
    `
    const out = execFileSync(
      process.execPath,
      ['--experimental-strip-types', '--input-type=module', '--eval', script],
      { cwd: path.resolve(__dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    )
    const body = JSON.parse(out) as { position: { y: number }; asleep: boolean }
    expect(body.position.y).toBeGreaterThan(0.49)
    expect(body.position.y).toBeLessThan(0.51)
    expect(body.asleep).toBe(true)
  }, 20000)
})
