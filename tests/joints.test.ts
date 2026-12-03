import { describe, expect, it } from 'vitest'
import { loadScene, type Scene } from '../src/core'
import { steps } from './helpers'

describe('distance joint', () => {
  it('holds a rigid length while swinging', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        {
          id: 'bob',
          shape: { kind: 'circle', radius: 0.05 },
          position: { x: 1, y: 0 },
        },
      ],
      joints: [
        { kind: 'distance', a: 'bob', b: null, anchorA: { x: 1, y: 0 }, anchorB: { x: 0, y: 0 } },
      ],
    } as Scene)
    for (let i = 0; i < 600; i++) {
      w.step()
      const p = w.getBody('bob')!.position
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(1, 2)
    }
  })

  it('matches the small-angle pendulum period', () => {
    // A 1 m pendulum has T = 2 pi sqrt(L/g) = 2.006 s.
    const theta0 = 0.12
    const w = loadScene({
      version: 1,
      bodies: [
        {
          id: 'bob',
          shape: { kind: 'circle', radius: 0.02 },
          position: { x: Math.sin(theta0), y: -Math.cos(theta0) },
        },
      ],
      joints: [
        {
          kind: 'distance',
          a: 'bob',
          b: null,
          anchorA: { x: Math.sin(theta0), y: -Math.cos(theta0) },
          anchorB: { x: 0, y: 0 },
          length: 1,
        },
      ],
    } as Scene)
    // Find the time of the second zero crossing of x (half a period each).
    let crossings = 0
    let lastX = w.getBody('bob')!.position.x
    let t = 0
    for (let i = 0; i < 400 && crossings < 2; i++) {
      w.step()
      t += 1 / 60
      const x = w.getBody('bob')!.position.x
      if (Math.sign(x) !== Math.sign(lastX)) crossings++
      lastX = x
    }
    expect(crossings).toBe(2)
    // Released from the extreme, the first crossing is at T/4 and the second at
    // 3T/4, so the elapsed time is 3T/4 = 1.5045 s for T = 2.006 s.
    const period = (4 / 3) * t
    expect(period).toBeGreaterThan(1.95)
    expect(period).toBeLessThan(2.07)
  })

  it('a soft joint oscillates about its rest length and a stiffer one sags less', () => {
    const sag = (stiffness: number): number => {
      const w = loadScene({
        version: 1,
        bodies: [
          { id: 'b', shape: { kind: 'circle', radius: 0.05 }, position: { x: 0, y: -1 } },
        ],
        joints: [
          {
            kind: 'distance',
            a: 'b',
            b: null,
            anchorA: { x: 0, y: -1 },
            anchorB: { x: 0, y: 0 },
            length: 1,
            stiffness,
            damping: 1,
          },
        ],
      } as Scene)
      steps(w, 600)
      return -w.getBody('b')!.position.y
    }
    const soft = sag(1)
    const stiff = sag(6)
    expect(soft).toBeGreaterThan(1.02)
    expect(stiff).toBeLessThan(soft)
    expect(stiff).toBeGreaterThan(1.0)
    // Rigid joint: no sag at all.
    const w = loadScene({
      version: 1,
      bodies: [{ id: 'b', shape: { kind: 'circle', radius: 0.05 }, position: { x: 0, y: -1 } }],
      joints: [
        {
          kind: 'distance',
          a: 'b',
          b: null,
          anchorA: { x: 0, y: -1 },
          anchorB: { x: 0, y: 0 },
          length: 1,
        },
      ],
    } as Scene)
    steps(w, 300)
    expect(-w.getBody('b')!.position.y).toBeCloseTo(1, 3)
  })

  it('breaks when the impulse exceeds breakImpulse', () => {
    const w = loadScene({
      version: 1,
      bodies: [{ id: 'b', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 0, y: -1 } }],
      joints: [
        {
          kind: 'distance',
          a: 'b',
          b: null,
          anchorA: { x: 0, y: -1 },
          anchorB: { x: 0, y: 0 },
          breakImpulse: 0.01,
        },
      ],
    } as Scene)
    steps(w, 60)
    expect(w.getBody('b')!.position.y).toBeLessThan(-2)
  })
})

describe('revolute joint', () => {
  it('pins two bodies together at the anchor', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        {
          id: 'arm',
          shape: { kind: 'box', width: 2, height: 0.2 },
          position: { x: 1, y: 0 },
        },
      ],
      joints: [{ kind: 'revolute', a: 'arm', b: null, anchor: { x: 0, y: 0 } }],
    } as Scene)
    steps(w, 240)
    const b = w.getBody('arm')!
    // The pinned end stays at the origin: the free end swings down.
    const pinX = b.position.x - Math.cos(b.angle) * 1
    const pinY = b.position.y - Math.sin(b.angle) * 1
    expect(pinX).toBeCloseTo(0, 2)
    expect(pinY).toBeCloseTo(0, 2)
    expect(Math.abs(b.angle)).toBeGreaterThan(0.5)
  })

  it('a motor drives a body at the requested speed', () => {
    const w = loadScene({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [
        { id: 'wheel', shape: { kind: 'box', width: 1, height: 0.2 }, position: { x: 0, y: 0 } },
      ],
      joints: [
        {
          kind: 'revolute',
          a: 'wheel',
          b: null,
          anchor: { x: 0, y: 0 },
          motorSpeed: 2,
          maxMotorTorque: 50,
        },
      ],
    } as Scene)
    steps(w, 120)
    expect(w.getBody('wheel')!.angularVelocity).toBeCloseTo(2, 3)
    expect(w.getBody('wheel')!.angle).toBeCloseTo(2 * 2, 1)
  })

  it('respects angle limits', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        { id: 'arm', shape: { kind: 'box', width: 2, height: 0.2 }, position: { x: 1, y: 0 } },
      ],
      joints: [
        {
          kind: 'revolute',
          a: 'arm',
          b: null,
          anchor: { x: 0, y: 0 },
          limits: [-0.5, 0.5],
        },
      ],
    } as Scene)
    steps(w, 300)
    const a = w.getBody('arm')!.angle
    expect(a).toBeGreaterThan(-0.55)
    expect(a).toBeLessThan(0.55)
    // Gravity drives it to the lower limit.
    expect(a).toBeLessThan(-0.45)
  })
})

describe("newton's cradle", () => {
  it('transfers momentum across five touching balls', () => {
    const r = 0.25
    const bodies = []
    const joints = []
    for (let i = 0; i < 5; i++) {
      const x = i * 2 * r
      bodies.push({
        id: `b${i}`,
        shape: { kind: 'circle' as const, radius: r },
        position: { x, y: 0 },
        restitution: 1,
        friction: 0,
      })
      joints.push({
        kind: 'distance' as const,
        a: `b${i}`,
        b: null,
        anchorA: { x, y: 0 },
        anchorB: { x, y: 2 },
        length: 2,
      })
    }
    // Raise the left ball by swinging it out.
    bodies[0].position = { x: -2 * Math.sin(0.6), y: 2 - 2 * Math.cos(0.6) }
    joints[0].anchorA = { ...bodies[0].position }
    const w = loadScene({ version: 1, bodies, joints } as Scene)
    steps(w, 120)
    const last = w.getBody('b4')!
    const first = w.getBody('b0')!
    // The far ball must be the one moving now.
    expect(last.position.x).toBeGreaterThan(2)
    expect(Math.abs(first.velocity.x)).toBeLessThan(Math.abs(last.velocity.x) + 1)
  })
})
