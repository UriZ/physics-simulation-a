import { describe, expect, it } from 'vitest'
import { buildShapes, computeMass, vec } from '../src/core'

describe('shape mass properties', () => {
  it('computes circle mass and inertia', () => {
    const s = buildShapes({ kind: 'circle', radius: 2 })
    const m = computeMass(s, 3)
    const area = Math.PI * 4
    expect(m.mass).toBeCloseTo(3 * area, 10)
    // I = 1/2 m r^2
    expect(m.inertia).toBeCloseTo(0.5 * 3 * area * 4, 8)
    expect(m.center.x).toBeCloseTo(0, 12)
  })

  it('computes box mass and inertia', () => {
    const s = buildShapes({ kind: 'box', width: 2, height: 4 })
    const m = computeMass(s, 1)
    expect(m.mass).toBeCloseTo(8, 10)
    // I = m (w^2 + h^2) / 12
    expect(m.inertia).toBeCloseTo((8 * (4 + 16)) / 12, 8)
  })

  it('matches box inertia for an equivalent polygon and handles clockwise input', () => {
    const cw = buildShapes({
      kind: 'polygon',
      points: [
        { x: -1, y: -1 },
        { x: -1, y: 1 },
        { x: 1, y: 1 },
        { x: 1, y: -1 },
      ],
    })
    const m = computeMass(cw, 1)
    expect(m.mass).toBeCloseTo(4, 10)
    expect(m.inertia).toBeCloseTo((4 * (4 + 4)) / 12, 8)
  })

  it('finds the centroid of an off-centre polygon', () => {
    const s = buildShapes({
      kind: 'polygon',
      points: [
        { x: 2, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 2 },
        { x: 2, y: 2 },
      ],
    })
    const m = computeMass(s, 1)
    expect(m.center.x).toBeCloseTo(3, 10)
    expect(m.center.y).toBeCloseTo(1, 10)
  })

  it('computes compound mass as the sum of its parts', () => {
    const s = buildShapes({
      kind: 'compound',
      parts: [
        { shape: { kind: 'box', width: 2, height: 1 }, position: { x: -1, y: 0 } },
        { shape: { kind: 'box', width: 2, height: 1 }, position: { x: 1, y: 0 } },
      ],
    })
    const m = computeMass(s, 1)
    expect(m.mass).toBeCloseTo(4, 10)
    expect(m.center.x).toBeCloseTo(0, 10)
    // Equivalent to a 4x1 box.
    expect(m.inertia).toBeCloseTo((4 * (16 + 1)) / 12, 8)
  })

  it('vector helpers are consistent', () => {
    expect(vec.cross({ x: 1, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(1, 12)
    const r = vec.rotate({ x: 1, y: 0 }, Math.PI / 2)
    expect(r.x).toBeCloseTo(0, 12)
    expect(r.y).toBeCloseTo(1, 12)
    const back = vec.rotateInv(r, Math.PI / 2)
    expect(back.x).toBeCloseTo(1, 12)
  })
})
