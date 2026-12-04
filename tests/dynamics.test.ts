import { describe, expect, it } from 'vitest'
import type { BodyDesc } from '../src/core'
import { ground, steps, world } from './helpers'

describe('integration and gravity', () => {
  it('matches the analytic projectile solution for its integrator', () => {
    const w = world([
      {
        id: 'p',
        shape: { kind: 'circle', radius: 0.1 },
        position: { x: 0, y: 10 },
        velocity: { x: 5, y: 8 },
      },
    ])
    const h = 1 / 60
    const n = 60
    steps(w, n)
    const t = n * h
    const b = w.getBody('p')!
    // Semi-implicit Euler: y = y0 + v0 t - g t^2 / 2 - g h t / 2.
    const analytic = 10 + 8 * t - 0.5 * 9.81 * t * t
    expect(b.position.x).toBeCloseTo(5 * t, 10)
    expect(b.position.y).toBeCloseTo(analytic - 0.5 * 9.81 * h * t, 9)
    expect(b.velocity.y).toBeCloseTo(8 - 9.81 * t, 9)
  })

  it('static bodies never move and report infinite mass', () => {
    const w = world([ground(0)])
    steps(w, 30)
    const g = w.getBody('ground')!
    expect(g.mass).toBe(Infinity)
    expect(g.inertia).toBe(Infinity)
    expect(g.position.y).toBeCloseTo(-0.5, 12)
  })

  it('step(dt) accumulates whole fixed sub-steps', () => {
    const descs: BodyDesc[] = [
      { id: 'p', shape: { kind: 'circle', radius: 0.1 }, position: { x: 0, y: 10 } },
    ]
    const a = world(descs)
    const b = world(descs)
    for (let i = 0; i < 10; i++) a.step()
    // 10 fixed steps worth of time delivered in uneven chunks.
    // 1/30 is exactly two fixed steps; the leftover accumulator is exact.
    for (let i = 0; i < 5; i++) b.step(1 / 30)
    expect(b.stats().steps).toBe(10)
    expect(b.getBody('p')!.position.y).toBeCloseTo(a.getBody('p')!.position.y, 12)
  })
})

describe('resting contacts', () => {
  it('a dropped box lands and rests without sinking or jitter', () => {
    const w = world([
      ground(0),
      { id: 'b', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 0, y: 3 } },
    ])
    steps(w, 240)
    const b = w.getBody('b')!
    expect(b.position.y).toBeGreaterThan(0.49)
    expect(b.position.y).toBeLessThan(0.502)
    expect(Math.abs(b.velocity.y)).toBeLessThan(0.002)
    // The manifold briefly drops to one point during the bounce, which leaves a
    // sub-degree tilt. It must not grow afterwards.
    expect(Math.abs(b.angle)).toBeLessThan(0.01)
    const angle = b.angle
    steps(w, 360)
    expect(w.getBody('b')!.angle).toBeCloseTo(angle, 12)
    expect(w.getBody('b')!.asleep).toBe(true)
  })

  it('a dropped circle rests on the ground', () => {
    const w = world([
      ground(0),
      { id: 'c', shape: { kind: 'circle', radius: 0.5 }, position: { x: 0, y: 2 } },
    ])
    steps(w, 240)
    const c = w.getBody('c')!
    expect(c.position.y).toBeGreaterThan(0.49)
    expect(c.position.y).toBeLessThan(0.502)
  })

  it('restitution controls bounce height monotonically', () => {
    const heights: number[] = []
    for (const r of [0, 0.5, 0.9]) {
      const w = world([
        ground(0),
        {
          id: 'c',
          shape: { kind: 'circle', radius: 0.25 },
          position: { x: 0, y: 2 },
          restitution: r,
        },
      ])
      let peak = 0
      let landed = false
      for (let i = 0; i < 300; i++) {
        w.step()
        const b = w.getBody('c')!
        if (!landed && b.position.y < 0.3) landed = true
        if (landed) peak = Math.max(peak, b.position.y)
      }
      heights.push(peak)
    }
    expect(heights[0]).toBeLessThan(0.3)
    expect(heights[1]).toBeGreaterThan(0.35)
    expect(heights[2]).toBeGreaterThan(heights[1] + 0.3)
    // A perfectly elastic bounce from 2 m would return to ~2 m; 0.9 restitution
    // should reach roughly 0.81 of the drop height.
    expect(heights[2]).toBeLessThan(2)
  })

  it('bounces off its real approach speed however fast the impact', () => {
    // A fast body is usually stopped by a speculative contact or by the
    // continuous-collision clamp before it ever penetrates. Restitution must
    // still see the speed it was travelling at.
    for (const [dropY, e] of [
      [2, 0.9],
      [8, 0.9],
      [20, 0.9],
      [8, 0.5],
    ] as const) {
      const w = world([
        ground(0, 200, 0.5),
        {
          id: 'c',
          shape: { kind: 'circle', radius: 0.25 },
          position: { x: 0, y: dropY },
          restitution: e,
        },
      ])
      let landed = false
      let peak = 0
      for (let i = 0; i < 2400; i++) {
        w.step()
        const b = w.getBody('c')!
        if (!landed && b.position.y < 0.26) landed = true
        if (landed) peak = Math.max(peak, b.position.y)
      }
      // Ideal rebound height for coefficient e is e^2 times the drop height.
      const ideal = 0.25 + e * e * (dropY - 0.25)
      const ratio = (peak - 0.25) / (ideal - 0.25)
      expect(ratio, `drop ${dropY} m at e=${e}`).toBeGreaterThan(0.9)
      expect(ratio, `drop ${dropY} m at e=${e}`).toBeLessThan(1.1)
    }
  })

  it('a ten-box stack stays standing and still', () => {
    const bodies: BodyDesc[] = [ground(0, 20, 0.6)]
    for (let i = 0; i < 10; i++) {
      bodies.push({
        id: `box${i}`,
        shape: { kind: 'box', width: 1, height: 0.5 },
        position: { x: 0, y: 0.25 + i * 0.5 },
        friction: 0.6,
      })
    }
    const w = world(bodies)
    steps(w, 600)
    for (let i = 0; i < 10; i++) {
      const b = w.getBody(`box${i}`)!
      expect(Math.abs(b.position.x), `box${i} drifted in x`).toBeLessThan(0.02)
      expect(b.position.y, `box${i} height`).toBeCloseTo(0.25 + i * 0.5, 1)
      expect(Math.abs(b.angle), `box${i} rotated`).toBeLessThan(0.02)
      expect(Math.hypot(b.velocity.x, b.velocity.y), `box${i} still moving`).toBeLessThan(0.02)
    }
    // Penetration must not be visible: the top of the stack keeps its height.
    const top = w.getBody('box9')!
    expect(top.position.y).toBeGreaterThan(4.7)
  })
})

describe('rotation and friction', () => {
  const slope = (deg: number, friction: number): BodyDesc[] => {
    const a = (deg * Math.PI) / 180
    return [
      {
        id: 'ramp',
        shape: { kind: 'box', width: 20, height: 1 },
        position: { x: 0, y: -0.5 },
        angle: a,
        static: true,
        friction,
      },
    ]
  }

  it('a box stays put on a 10 degree slope with friction 0.5', () => {
    const w = world([
      ...slope(10, 0.5),
      {
        id: 'b',
        shape: { kind: 'box', width: 0.6, height: 0.6 },
        position: { x: 0, y: 0.31 },
        angle: (10 * Math.PI) / 180,
        friction: 0.5,
      },
    ])
    const start = w.getBody('b')!.position.x
    steps(w, 300)
    const end = w.getBody('b')!
    expect(Math.abs(end.position.x - start)).toBeLessThan(0.02)
  })

  it('a box slides down a 40 degree slope with friction 0.5', () => {
    const w = world([
      ...slope(40, 0.5),
      {
        id: 'b',
        shape: { kind: 'box', width: 0.6, height: 0.6 },
        position: { x: 0, y: 0.31 },
        angle: (40 * Math.PI) / 180,
        friction: 0.5,
      },
    ])
    steps(w, 180)
    const end = w.getBody('b')!
    // Downhill is -x for a positive ramp angle.
    expect(end.position.x).toBeLessThan(-0.5)
  })

  it('a circle on a slope rolls rather than slides', () => {
    const deg = 20
    const a = (deg * Math.PI) / 180
    const r = 0.5
    const w = world([
      {
        id: 'ramp',
        shape: { kind: 'box', width: 40, height: 1 },
        position: { x: 0, y: -0.5 },
        angle: a,
        static: true,
        friction: 0.8,
      },
      {
        id: 'ball',
        shape: { kind: 'circle', radius: r },
        position: { x: 0, y: r + 0.001 },
        friction: 0.8,
      },
    ])
    steps(w, 120)
    const b = w.getBody('ball')!
    const travelled = Math.hypot(b.position.x - 0, b.position.y - (r + 0.001))
    // Rolling without slipping: arc length = r * |dTheta|.
    const arc = r * Math.abs(b.angle)
    expect(travelled).toBeGreaterThan(0.5)
    expect(arc).toBeGreaterThan(0.8 * travelled)
    // Rolling acceleration of a disc is g sin(a) / (1 + 1/2) = 2/3 g sin a.
    const t = 120 / 60
    const expected = 0.5 * ((2 / 3) * 9.81 * Math.sin(a)) * t * t
    expect(travelled).toBeGreaterThan(0.75 * expected)
    expect(travelled).toBeLessThan(1.15 * expected)
    // The ball rolls downhill (-x), so it spins counter-clockwise (+angle).
    expect(b.angle).toBeGreaterThan(0)
  })

  it('an off-centre impulse creates spin', () => {
    const w = world([
      {
        id: 'b',
        shape: { kind: 'box', width: 1, height: 1 },
        position: { x: 0, y: 0 },
        gravityScale: 0,
      },
    ])
    const raw = (w as any).rawBody('b')
    raw.applyImpulse({ x: 10, y: 0 }, { x: 0, y: 0.5 })
    expect(raw.angularVelocity).toBeLessThan(0)
    w.step()
    expect(w.getBody('b')!.angularVelocity).toBeLessThan(0)
  })
})

describe('sleeping', () => {
  it('a resting body falls asleep and wakes when hit', () => {
    const w = world([
      ground(0),
      { id: 'b', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 0, y: 0.5 } },
    ])
    steps(w, 120)
    expect(w.getBody('b')!.asleep).toBe(true)
    w.addBody({
      id: 'hammer',
      shape: { kind: 'circle', radius: 0.3 },
      position: { x: 0, y: 4 },
      density: 5,
    })
    steps(w, 60)
    expect(w.getBody('b')!.asleep).toBe(false)
  })
})
