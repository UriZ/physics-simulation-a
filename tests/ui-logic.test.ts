import { describe, expect, it } from 'vitest'
import { Camera } from '../src/ui/camera'
import { Rewind, UndoStack } from '../src/ui/history'
import { sceneUrl, validateScene } from '../src/ui/sceneio'
import { convexHull } from '../src/ui/tools'
import type { Scene } from '../src/core'

describe('camera', () => {
  const cam = (): Camera => {
    const c = new Camera()
    c.resize(800, 600)
    c.center = { x: 2, y: 3 }
    c.zoom = 50
    return c
  }

  it('maps world to screen with +Y up and back again', () => {
    const c = cam()
    // The camera centre lands in the middle of the canvas.
    const mid = c.worldToScreen({ x: 2, y: 3 })
    expect(mid.x).toBeCloseTo(400, 10)
    expect(mid.y).toBeCloseTo(300, 10)
    // One metre up is 50 px *up* the screen.
    const up = c.worldToScreen({ x: 2, y: 4 })
    expect(up.y).toBeCloseTo(250, 10)
    const right = c.worldToScreen({ x: 3, y: 3 })
    expect(right.x).toBeCloseTo(450, 10)
    for (const p of [
      { x: 0, y: 0 },
      { x: -7.25, y: 11.5 },
    ]) {
      const back = c.screenToWorld(c.worldToScreen(p))
      expect(back.x).toBeCloseTo(p.x, 10)
      expect(back.y).toBeCloseTo(p.y, 10)
    }
  })

  it('keeps the point under the cursor fixed while zooming', () => {
    const c = cam()
    const screen = { x: 123, y: 456 }
    const before = c.screenToWorld(screen)
    c.zoomAt(screen, 2.5)
    const after = c.screenToWorld(screen)
    expect(after.x).toBeCloseTo(before.x, 9)
    expect(after.y).toBeCloseTo(before.y, 9)
    expect(c.zoom).toBeCloseTo(125, 9)
  })

  it('clamps zoom and pans in screen pixels', () => {
    const c = cam()
    c.zoomAt({ x: 400, y: 300 }, 1e6)
    expect(c.zoom).toBe(c.maxZoom)
    c.zoomAt({ x: 400, y: 300 }, 1e-9)
    expect(c.zoom).toBe(c.minZoom)
    c.zoom = 50
    c.center = { x: 0, y: 0 }
    c.panByScreen(50, 50)
    expect(c.center.x).toBeCloseTo(-1, 10)
    expect(c.center.y).toBeCloseTo(1, 10)
  })

  it('fits a rectangle into the viewport', () => {
    const c = cam()
    c.fit({ x: -10, y: -5 }, { x: 10, y: 5 }, 1)
    expect(c.center.x).toBeCloseTo(0, 10)
    expect(c.center.y).toBeCloseTo(0, 10)
    expect(c.zoom).toBeCloseTo(Math.min(800 / 20, 600 / 10), 10)
  })
})

describe('convex hull for the polygon tool', () => {
  it('returns a counter-clockwise hull and drops interior points', () => {
    const hull = convexHull([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
      { x: 1, y: 1 },
    ])
    expect(hull.length).toBe(4)
    let area = 0
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i]
      const b = hull[(i + 1) % hull.length]
      area += a.x * b.y - b.x * a.y
    }
    expect(area / 2).toBeCloseTo(4, 10)
  })

  it('rejects degenerate input', () => {
    expect(convexHull([{ x: 0, y: 0 }])).toEqual([])
    expect(
      convexHull([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ]),
    ).toEqual([])
  })
})

describe('undo stack', () => {
  const scene = (n: number): Scene => ({ version: 1, name: `s${n}` })

  it('undoes and redoes', () => {
    const u = new UndoStack()
    expect(u.canUndo).toBe(false)
    u.push(scene(1))
    expect(u.canUndo).toBe(true)
    const back = u.undo(scene(2))!
    expect(back.name).toBe('s1')
    expect(u.canRedo).toBe(true)
    const forward = u.redo(scene(1))!
    expect(forward.name).toBe('s2')
  })

  it('drops the redo branch after a new edit and honours its limit', () => {
    const u = new UndoStack(3)
    u.push(scene(1))
    u.undo(scene(2))
    expect(u.canRedo).toBe(true)
    u.push(scene(3))
    expect(u.canRedo).toBe(false)
    for (let i = 0; i < 10; i++) u.push(scene(i))
    let count = 0
    while (u.canUndo) {
      u.undo(scene(99))
      count++
    }
    expect(count).toBe(3)
  })
})

describe('rewind buffer', () => {
  it('samples at its rate and keeps a bounded window', () => {
    const r = new Rewind(1, 10, 1 / 60) // 1 second at 10 Hz
    expect(r.everySteps).toBe(6)
    let n = 0
    for (let step = 0; step <= 180; step++) r.maybeRecord(step, () => ({ version: 1, name: `f${n++}` }))
    expect(r.length).toBe(r.capacity)
    expect(r.at(r.length - 1)!.name).toBe('f30')
    r.truncate(2)
    expect(r.length).toBe(3)
  })
})

describe('scene io', () => {
  it('resolves benchmark names and explicit paths', () => {
    expect(sceneUrl('02-stack')).toBe('scenes/02-stack.json')
    expect(sceneUrl('02-stack.json')).toBe('scenes/02-stack.json')
    expect(sceneUrl('/custom/path.json')).toBe('/custom/path.json')
    expect(sceneUrl('https://example.com/s.json')).toBe('https://example.com/s.json')
  })

  it('rejects malformed scenes with a readable message', () => {
    expect(() => validateScene(null)).toThrow(/JSON object/)
    expect(() => validateScene({ version: 7 })).toThrow(/version/)
    expect(() => validateScene({ version: 1, bodies: {} })).toThrow(/array/)
    expect(validateScene({ version: 1 }).version).toBe(1)
  })
})
