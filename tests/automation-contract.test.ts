// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Scene } from '../src/core'
import type { SimTestHook } from '../src/ui/app'

const ROOT = path.resolve(__dirname, '..')

/** data-testids the automation contract (SPEC 7.2) requires. */
const REQUIRED_TESTIDS = [
  'play',
  'pause',
  'step',
  'reset',
  'scene-menu',
  'tool-circle',
  'tool-box',
  'tool-polygon',
  'tool-select',
  'delete',
  'inspector',
  'inspector-mass',
  'inspector-restitution',
  'inspector-friction',
  'inspector-static',
  'save-scene',
  'debug-hud',
  'debug-toggle-contacts',
  'debug-toggle-aabb',
  'debug-toggle-velocity',
]

const consoleErrors: unknown[][] = []

function stubCanvas(): void {
  // jsdom has no Canvas2D; the renderer only needs a context that accepts calls.
  const ctx = new Proxy(
    {
      canvas: null,
      setTransform() {},
      measureText: () => ({ width: 10 }),
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop as string]
        return () => undefined
      },
      set(target, prop, value) {
        target[prop as string] = value
        return true
      },
    },
  )
  HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext']
  HTMLCanvasElement.prototype.getBoundingClientRect = (() => ({
    x: 0,
    y: 48,
    left: 0,
    top: 48,
    width: 960,
    height: 640,
    right: 960,
    bottom: 688,
    toJSON: () => ({}),
  })) as unknown as HTMLElement['getBoundingClientRect']
  // Chrome throws NotFoundError for pointer ids it did not issue, which is
  // exactly what a script dispatching synthetic PointerEvents produces.
  HTMLCanvasElement.prototype.setPointerCapture = () => {
    throw new DOMException('No active pointer with the given id is found.', 'NotFoundError')
  }
  HTMLCanvasElement.prototype.releasePointerCapture = () => undefined
  HTMLCanvasElement.prototype.hasPointerCapture = () => false
}

function stubFetchFromDisk(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    const m = /scenes\/([A-Za-z0-9._-]+\.json)$/.exec(url)
    if (!m) return { ok: false, status: 404, json: async () => ({}) } as Response
    const file = path.join(ROOT, 'scenes', m[1])
    if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => ({}) } as Response
    const text = fs.readFileSync(file, 'utf8')
    return { ok: true, status: 200, json: async () => JSON.parse(text) } as Response
  }) as typeof fetch
}

const hook = (): SimTestHook => (window as unknown as { __sim: SimTestHook }).__sim

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30))

beforeAll(async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  const bodyStart = html.indexOf('<body>') + '<body>'.length
  document.body.innerHTML = html.slice(bodyStart, html.indexOf('</body>'))
  stubCanvas()
  stubFetchFromDisk()
  // requestAnimationFrame in jsdom would spin forever; drive it manually.
  let rafId = 0
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafId++
    setTimeout(() => cb(performance.now()), 0)
    return rafId
  }) as typeof window.requestAnimationFrame
  const realError = console.error
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args)
    realError(...args)
  }
  await import('../src/main')
  await settle()
})

describe('automation contract (SPEC 7)', () => {
  it('mounts window.__sim with version 1 and a live world', () => {
    const h = hook()
    expect(h).toBeDefined()
    expect(h.version).toBe(1)
    expect(typeof h.world.step).toBe('function')
    expect(h.world.bodies().length).toBeGreaterThan(0)
    expect(h.canvas()).toBeInstanceOf(HTMLCanvasElement)
  })

  it('exposes every required data-testid', () => {
    for (const id of REQUIRED_TESTIDS) {
      expect(document.querySelector(`[data-testid="${id}"]`), id).not.toBeNull()
    }
  })

  it('reaches every benchmark scene from the scene menu by filename stem', async () => {
    const menu = document.querySelector<HTMLSelectElement>('[data-testid="scene-menu"]')!
    const values = [...menu.options].map((o) => o.value)
    for (const stem of [
      '01-projectile',
      '02-stack',
      '03-ramp-friction',
      '04-pendulum',
      '05-newtons-cradle',
      '06-attractor',
      '07-domino-rules',
      '08-stress-300',
    ]) {
      expect(values, stem).toContain(stem)
      menu.value = stem
      menu.dispatchEvent(new Event('change'))
      await settle()
      expect(hook().world.bodies().length, stem).toBeGreaterThan(1)
    }
  })

  it('play, pause and stepOnce drive the simulation', async () => {
    const h = hook()
    h.pause()
    expect(h.isPaused()).toBe(true)
    const before = h.stats().steps
    h.stepOnce()
    expect(h.stats().steps).toBe(before + 1)
    h.play()
    expect(h.isPaused()).toBe(false)
    h.pause()
  })

  it('the play, pause and step buttons work through the DOM', async () => {
    const h = hook()
    h.pause()
    const steps = h.stats().steps
    document.querySelector<HTMLButtonElement>('[data-testid="step"]')!.click()
    expect(h.stats().steps).toBe(steps + 1)
    document.querySelector<HTMLButtonElement>('[data-testid="play"]')!.click()
    expect(h.isPaused()).toBe(false)
    document.querySelector<HTMLButtonElement>('[data-testid="pause"]')!.click()
    expect(h.isPaused()).toBe(true)
  })

  it('saves the current scene as a downloadable JSON file', () => {
    const h = hook()
    const urls: string[] = []
    const blobs: Blob[] = []
    URL.createObjectURL = ((b: Blob) => {
      blobs.push(b)
      const u = `blob:${blobs.length}`
      urls.push(u)
      return u
    }) as typeof URL.createObjectURL
    URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL
    let downloaded = ''
    const realClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      downloaded = this.download
    }
    document.querySelector<HTMLButtonElement>('[data-testid="save-scene"]')!.click()
    HTMLAnchorElement.prototype.click = realClick
    expect(downloaded).toMatch(/\.json$/)
    expect(blobs.length).toBe(1)
    expect(blobs[0].type).toBe('application/json')
    expect(h.world.bodies().length).toBeGreaterThan(0)
  })

  it('loads a scene dropped onto the viewport', async () => {
    const scene = { version: 1, name: 'dropped', bodies: [
      { id: 'dropped-body', shape: { kind: 'circle', radius: 0.4 }, position: { x: 1, y: 2 } },
    ] }
    const file = new File([JSON.stringify(scene)], 'dropped.json', { type: 'application/json' })
    const dt = { files: [file] } as unknown as DataTransfer
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent
    Object.defineProperty(ev, 'dataTransfer', { value: dt })
    document.querySelector('#stage')!.dispatchEvent(ev)
    await settle()
    await settle()
    expect(hook().world.getBody('dropped-body')).toBeDefined()
  })

  it('reset returns the scene to its initial state', async () => {
    const menu = document.querySelector<HTMLSelectElement>('[data-testid="scene-menu"]')!
    menu.value = '01-projectile'
    menu.dispatchEvent(new Event('change'))
    await settle()
    const h = hook()
    const start = h.world.getBody('shot')!.position.x
    for (let i = 0; i < 30; i++) h.stepOnce()
    expect(h.world.getBody('shot')!.position.x).toBeGreaterThan(start)
    document.querySelector<HTMLButtonElement>('[data-testid="reset"]')!.click()
    await settle()
    expect(hook().world.getBody('shot')!.position.x).toBeCloseTo(start, 12)
    expect(hook().stats().steps).toBe(0)
  })

  it('select, selected and the inspector reflect a chosen body', async () => {
    const menu = document.querySelector<HTMLSelectElement>('[data-testid="scene-menu"]')!
    menu.value = '02-stack'
    menu.dispatchEvent(new Event('change'))
    await settle()
    const h = hook()
    h.select('box3')
    expect(h.selected()).toBe('box3')
    const mass = document.querySelector<HTMLInputElement>('[data-testid="inspector-mass"]')!
    const restitution = document.querySelector<HTMLInputElement>(
      '[data-testid="inspector-restitution"]',
    )!
    const friction = document.querySelector<HTMLInputElement>('[data-testid="inspector-friction"]')!
    const isStatic = document.querySelector<HTMLInputElement>('[data-testid="inspector-static"]')!
    expect(Number(mass.value)).toBeCloseTo(0.35, 2)
    expect(Number(restitution.value)).toBeCloseTo(0.05, 6)
    expect(Number(friction.value)).toBeCloseTo(0.6, 6)
    expect(isStatic.checked).toBe(false)

    // Editing the inspector changes the body.
    mass.value = '2'
    mass.dispatchEvent(new Event('change'))
    expect(h.world.getBody('box3')!.mass).toBeCloseTo(2, 6)
    restitution.value = '0.9'
    restitution.dispatchEvent(new Event('change'))
    friction.value = '0.1'
    friction.dispatchEvent(new Event('change'))
    const raw = h.world.rawBody('box3')!
    expect(raw.restitution).toBeCloseTo(0.9, 6)
    expect(raw.friction).toBeCloseTo(0.1, 6)
    isStatic.checked = true
    isStatic.dispatchEvent(new Event('change'))
    expect(h.world.getBody('box3')!.mass).toBe(Infinity)

    h.select(null)
    expect(h.selected()).toBeNull()
  })

  it('deletes the selected body', async () => {
    const h = hook()
    h.select('box5')
    const before = h.world.bodies().length
    document.querySelector<HTMLButtonElement>('[data-testid="delete"]')!.click()
    expect(h.world.getBody('box5')).toBeUndefined()
    expect(h.world.bodies().length).toBe(before - 1)
    expect(h.selected()).toBeNull()
  })

  it('worldToScreen and screenToWorld follow pan and zoom', () => {
    const h = hook()
    const p = { x: 1.5, y: 2.25 }
    const round = h.screenToWorld(h.worldToScreen(p))
    expect(round.x).toBeCloseTo(p.x, 9)
    expect(round.y).toBeCloseTo(p.y, 9)
    const screenBefore = h.worldToScreen(p)
    // Zooming in moves a point away from the centre, so the mapping is live.
    const app = (window as unknown as { __app: { camera: { zoom: number } } }).__app
    app.camera.zoom *= 2
    const screenAfter = h.worldToScreen(p)
    expect(screenAfter.x).not.toBeCloseTo(screenBefore.x, 3)
    const roundAfter = h.screenToWorld(screenAfter)
    expect(roundAfter.x).toBeCloseTo(p.x, 9)
  })

  it('loadScene through the hook replaces the scene', async () => {
    const scene: Scene = {
      version: 1,
      name: 'hook-scene',
      bodies: [
        { id: 'solo', shape: { kind: 'circle', radius: 0.5 }, position: { x: 0, y: 5 } },
      ],
    }
    hook().loadScene(scene)
    await settle()
    expect(hook().world.bodies().map((b) => b.id)).toEqual(['solo'])
    hook().stepOnce()
    expect(hook().world.getBody('solo')!.position.y).toBeLessThan(5)
  })

  it('debug toggles flip their layers', () => {
    const app = (window as unknown as { __app: { layers: Record<string, boolean> } }).__app
    for (const [id, key] of [
      ['debug-toggle-contacts', 'contacts'],
      ['debug-toggle-aabb', 'aabb'],
      ['debug-toggle-velocity', 'velocity'],
    ] as const) {
      const box = document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!
      const before = app.layers[key]
      box.click()
      expect(app.layers[key], id).toBe(!before)
      box.click()
      expect(app.layers[key], id).toBe(before)
    }
  })

  it('drags a body with synthetic pointer events, as a physical constraint', async () => {
    const h = hook()
    const app = (window as unknown as { __app: { world: { rawJoints(): unknown[] } } }).__app
    h.loadScene({
      version: 1,
      name: 'drag-test',
      bodies: [
        {
          id: 'floor',
          shape: { kind: 'box', width: 20, height: 1 },
          position: { x: 0, y: -0.5 },
          static: true,
        },
        { id: 'crate', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 0, y: 0.5 } },
        { id: 'target', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 2.2, y: 0.5 } },
      ],
    })
    await settle()
    h.play()
    const canvas = h.canvas()
    const rect = canvas.getBoundingClientRect()
    const send = (type: string, world: { x: number; y: number }): void => {
      const s = h.worldToScreen(world)
      canvas.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 7,
          pointerType: 'mouse',
          isPrimary: true,
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: rect.left + s.x,
          clientY: rect.top + s.y,
          bubbles: true,
        }),
      )
    }

    send('pointerdown', { x: 0, y: 0.5 })
    expect(h.selected()).toBe('crate')
    // A mouse joint now holds the body: the drag is a constraint, not a teleport.
    expect(app.world.rawJoints().length).toBe(1)

    for (let i = 1; i <= 24; i++) {
      send('pointermove', { x: i * 0.1, y: 0.5 })
      h.stepOnce()
    }
    const crate = h.world.getBody('crate')!
    expect(crate.position.x).toBeGreaterThan(0.5)
    // The dragged body pushed the other one along instead of passing through.
    expect(h.world.getBody('target')!.position.x).toBeGreaterThan(2.3)

    send('pointerup', { x: 2.4, y: 0.5 })
    expect(app.world.rawJoints().length).toBe(0)
    h.pause()
  })

  it('creates a circle by dragging with the circle tool', async () => {
    const h = hook()
    h.pause()
    const before = h.world.bodies().length
    document.querySelector<HTMLButtonElement>('[data-testid="tool-circle"]')!.click()
    const canvas = h.canvas()
    const rect = canvas.getBoundingClientRect()
    const send = (type: string, world: { x: number; y: number }): void => {
      const s = h.worldToScreen(world)
      canvas.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 9,
          pointerType: 'mouse',
          isPrimary: true,
          button: 0,
          clientX: rect.left + s.x,
          clientY: rect.top + s.y,
          bubbles: true,
        }),
      )
    }
    send('pointerdown', { x: -3, y: 4 })
    send('pointermove', { x: -3, y: 4.6 })
    send('pointerup', { x: -3, y: 4.6 })
    expect(h.world.bodies().length).toBe(before + 1)
    const made = h.world.getBody(h.selected()!)!
    expect(made.position.x).toBeCloseTo(-3, 6)
    expect(made.position.y).toBeCloseTo(4, 6)
    // Radius 0.6 m at the default density of 1 kg/m^2 (this scene has no
    // material table, so the material picker falls back to the default).
    expect(made.mass).toBeCloseTo(Math.PI * 0.36, 5)
    document.querySelector<HTMLButtonElement>('[data-testid="tool-select"]')!.click()
  })

  it('produced no console.error while doing all of that', () => {
    expect(consoleErrors).toEqual([])
  })
})
