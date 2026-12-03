import { describe, expect, it } from 'vitest'
import {
  buildShapes,
  collideShapes,
  emptyWorldManifold,
  worldManifold,
} from '../src/core'

const xf = (x: number, y: number, a = 0) => ({ position: { x, y }, angle: a })

function manifoldOf(
  sa: ReturnType<typeof buildShapes>[number],
  xa: ReturnType<typeof xf>,
  sb: ReturnType<typeof buildShapes>[number],
  xb: ReturnType<typeof xf>,
) {
  const mf = collideShapes(sa, xa, sb, xb)
  if (!mf) return null
  return worldManifold(mf, xa, sa.radius, xb, sb.radius, emptyWorldManifold())
}

describe('narrowphase', () => {
  const circle = (r: number) => buildShapes({ kind: 'circle', radius: r })[0]
  const box = (w: number, h: number) => buildShapes({ kind: 'box', width: w, height: h })[0]

  it('circle-circle: normal points a -> b with the right depth', () => {
    const wm = manifoldOf(circle(1), xf(0, 0), circle(1), xf(1.5, 0))!
    expect(wm).not.toBeNull()
    expect(wm.normal.x).toBeCloseTo(1, 10)
    expect(wm.normal.y).toBeCloseTo(0, 10)
    expect(wm.separations[0]).toBeCloseTo(-0.5, 10)
    expect(wm.points[0].x).toBeCloseTo(0.75, 10)
  })

  it('circle-circle: separated circles do not collide', () => {
    expect(collideShapes(circle(1), xf(0, 0), circle(1), xf(3, 0))).toBeNull()
  })

  it('box-box: face contact gives two points and an axis-aligned normal', () => {
    // b sits on top of a, overlapping by 0.1
    const wm = manifoldOf(box(2, 1), xf(0, 0), box(2, 1), xf(0, 0.9))!
    expect(wm.points.length).toBe(2)
    expect(wm.normal.x).toBeCloseTo(0, 10)
    expect(wm.normal.y).toBeCloseTo(1, 10)
    for (const s of wm.separations) expect(s).toBeCloseTo(-0.1, 10)
  })

  it('box-box: deepest axis wins for a side overlap', () => {
    const wm = manifoldOf(box(2, 2), xf(0, 0), box(2, 2), xf(1.8, 0.2))!
    expect(wm.normal.x).toBeCloseTo(1, 10)
    expect(Math.abs(wm.normal.y)).toBeLessThan(1e-9)
  })

  it('polygon-circle: face region', () => {
    const wm = manifoldOf(box(4, 1), xf(0, 0), circle(0.5), xf(0.5, 0.9))!
    expect(wm.normal.y).toBeCloseTo(1, 10)
    expect(wm.separations[0]).toBeCloseTo(-0.1, 10)
    expect(wm.points[0].x).toBeCloseTo(0.5, 10)
    // Midway between the box face (0.5) and the circle's lowest point (0.4).
    expect(wm.points[0].y).toBeCloseTo(0.45, 6)
  })

  it('polygon-circle: vertex region', () => {
    const wm = manifoldOf(box(2, 2), xf(0, 0), circle(1), xf(1.6, 1.6))!
    const inv = Math.SQRT1_2
    expect(wm.normal.x).toBeCloseTo(inv, 6)
    expect(wm.normal.y).toBeCloseTo(inv, 6)
  })

  it('circle-polygon: reports the normal from a to b', () => {
    const wm = manifoldOf(circle(0.5), xf(0.5, 0.9), box(4, 1), xf(0, 0))!
    expect(wm.normal.y).toBeCloseTo(-1, 10)
    expect(wm.separations[0]).toBeCloseTo(-0.1, 10)
  })

  it('rotated box against a flat ground gives a single corner contact', () => {
    const wm = manifoldOf(box(10, 1), xf(0, -0.5), box(1, 1), xf(0, 0.6, Math.PI / 4))!
    expect(wm.points.length).toBe(1)
    expect(wm.normal.y).toBeCloseTo(1, 10)
    expect(wm.points[0].y).toBeLessThan(0.01)
  })

  it('creates a speculative manifold just before touching but with positive separation', () => {
    const wm = manifoldOf(box(2, 1), xf(0, 0), box(2, 1), xf(0, 1.01))!
    expect(wm).not.toBeNull()
    expect(wm.separations[0]).toBeGreaterThan(0)
    expect(wm.separations[0]).toBeCloseTo(0.01, 10)
  })
})
