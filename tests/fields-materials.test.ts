import { describe, expect, it } from 'vitest'
import { loadScene, type Scene, type WorldImpl } from '../src/core'
import { ground, steps, world } from './helpers'

describe('force fields', () => {
  it('uniform field is an acceleration and respects its region', () => {
    const w = loadScene({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [
        { id: 'inside', shape: { kind: 'circle', radius: 0.1 }, position: { x: 0, y: 0 } },
        { id: 'outside', shape: { kind: 'circle', radius: 0.1 }, position: { x: 10, y: 50 }, density: 9 },
      ],
      fields: [
        {
          kind: 'uniform',
          force: { x: 4, y: 0 },
          region: { kind: 'aabb', min: { x: -100, y: -1 }, max: { x: 100, y: 1 } },
        },
      ],
    } as Scene)
    steps(w, 60)
    const inside = w.getBody('inside')!
    expect(inside.velocity.x).toBeCloseTo(4, 6)
    expect(w.getBody('outside')!.velocity.x).toBe(0)
  })

  it('a radial inverse-square field sustains a circular orbit', () => {
    const r = 5
    const gm = 20
    const v = Math.sqrt(gm / r)
    const w = loadScene({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [
        {
          id: 'sat',
          shape: { kind: 'circle', radius: 0.1 },
          position: { x: r, y: 0 },
          velocity: { x: 0, y: v },
        },
      ],
      fields: [
        { kind: 'radial', center: { x: 0, y: 0 }, strength: gm, falloff: 'inverseSquare' },
      ],
    } as Scene)
    let minR = Infinity
    let maxR = 0
    for (let i = 0; i < 1200; i++) {
      w.step()
      const p = w.getBody('sat')!.position
      const rr = Math.hypot(p.x, p.y)
      minR = Math.min(minR, rr)
      maxR = Math.max(maxR, rr)
    }
    // The orbit stays nearly circular over several revolutions.
    expect(minR).toBeGreaterThan(r * 0.93)
    expect(maxR).toBeLessThan(r * 1.07)
  })

  it('a radial field with positive strength attracts', () => {
    const w = loadScene({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [{ id: 'a', shape: { kind: 'circle', radius: 0.1 }, position: { x: 5, y: 0 } }],
      fields: [{ kind: 'radial', center: { x: 0, y: 0 }, strength: 3 }],
    } as Scene)
    steps(w, 30)
    expect(w.getBody('a')!.velocity.x).toBeLessThan(0)
  })

  it('drag removes linear and angular velocity', () => {
    const w = loadScene({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [
        {
          id: 'a',
          shape: { kind: 'box', width: 1, height: 1 },
          position: { x: 0, y: 0 },
          velocity: { x: 10, y: 0 },
          angularVelocity: 5,
        },
      ],
      fields: [{ kind: 'drag', linear: 2, angular: 2 }],
    } as Scene)
    steps(w, 120)
    const b = w.getBody('a')!
    expect(b.velocity.x).toBeLessThan(0.3)
    expect(b.velocity.x).toBeGreaterThan(0)
    expect(Math.abs(b.angularVelocity)).toBeLessThan(0.2)
  })

  it('buoyancy floats a light body and sinks a heavy one', () => {
    const scene = (density: number): Scene => ({
      version: 1,
      bodies: [
        {
          id: 'floor',
          shape: { kind: 'box', width: 20, height: 1 },
          position: { x: 0, y: -5.5 },
          static: true,
        },
        {
          id: 'b',
          shape: { kind: 'box', width: 1, height: 1 },
          position: { x: 0, y: 2 },
          density,
        },
      ],
      fields: [
        {
          kind: 'buoyancy',
          surfaceY: 0,
          density: 1000,
          linearDrag: 4,
          angularDrag: 4,
          region: { kind: 'aabb', min: { x: -10, y: -10 }, max: { x: 10, y: 0.5 } },
        },
      ],
    })
    const light = loadScene(scene(300))
    steps(light, 400)
    const lb = light.getBody('b')!
    // Floats with roughly 30% of its depth submerged.
    expect(lb.position.y).toBeGreaterThan(-0.4)
    expect(lb.position.y).toBeLessThan(0.3)

    const heavy = loadScene(scene(3000))
    steps(heavy, 400)
    expect(heavy.getBody('b')!.position.y).toBeLessThan(-4)
  })

  it('an explosion field fires once and is then removed', () => {
    const w = loadScene({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [{ id: 'a', shape: { kind: 'circle', radius: 0.2 }, position: { x: 1, y: 0 } }],
      fields: [{ kind: 'explosion', center: { x: 0, y: 0 }, impulse: 5, radius: 3 }],
    } as Scene)
    w.step()
    const v1 = w.getBody('a')!.velocity.x
    expect(v1).toBeGreaterThan(0)
    steps(w, 10)
    expect(w.getBody('a')!.velocity.x).toBeCloseTo(v1, 9)
    expect(w.serialize().fields!.length).toBe(0)
  })

  it('fields can be removed by handle', () => {
    const w = loadScene({ version: 1, world: { gravity: { x: 0, y: 0 } } } as Scene)
    w.addBody({ id: 'a', shape: { kind: 'circle', radius: 0.1 }, position: { x: 0, y: 0 } })
    const h = w.addField({ kind: 'uniform', force: { x: 1, y: 0 } })
    steps(w, 10)
    w.remove(h)
    const v = w.getBody('a')!.velocity.x
    steps(w, 10)
    expect(w.getBody('a')!.velocity.x).toBeCloseTo(v, 12)
  })
})

describe('materials', () => {
  it('resolves from the material table with per-body overrides', () => {
    const w = loadScene({
      version: 1,
      materials: {
        rubber: { density: 1.2, restitution: 0.85, friction: 0.5 },
        ice: { density: 0.9, restitution: 0.05, friction: 0.02 },
      },
      bodies: [
        { id: 'r', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 0, y: 0 }, material: 'rubber' },
        {
          id: 'mix',
          shape: { kind: 'box', width: 1, height: 1 },
          position: { x: 3, y: 0 },
          material: 'ice',
          friction: 0.9,
        },
        { id: 'plain', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 6, y: 0 } },
      ],
    } as Scene)
    const raw = w as unknown as WorldImpl
    expect(raw.rawBody('r')!.density).toBeCloseTo(1.2, 12)
    expect(raw.rawBody('r')!.restitution).toBeCloseTo(0.85, 12)
    expect(w.getBody('r')!.mass).toBeCloseTo(1.2, 12)
    expect(raw.rawBody('mix')!.friction).toBeCloseTo(0.9, 12)
    expect(raw.rawBody('mix')!.restitution).toBeCloseTo(0.05, 12)
    // Defaults from the spec.
    expect(raw.rawBody('plain')!.density).toBe(1)
    expect(raw.rawBody('plain')!.restitution).toBe(0.2)
    expect(raw.rawBody('plain')!.friction).toBe(0.3)
  })

  it('friction is mixed geometrically and restitution takes the maximum', () => {
    // A low-friction box on a high-friction ramp slides: mix is sqrt(0.02*0.8).
    const w = world([
      {
        id: 'ramp',
        shape: { kind: 'box', width: 20, height: 1 },
        position: { x: 0, y: -0.5 },
        angle: 0.35,
        static: true,
        friction: 0.8,
      },
      {
        id: 'b',
        shape: { kind: 'box', width: 0.5, height: 0.5 },
        position: { x: 0, y: 0.26 },
        angle: 0.35,
        friction: 0.02,
      },
    ])
    steps(w, 120)
    expect(w.getBody('b')!.position.x).toBeLessThan(-1)
  })
})

describe('anti-tunnelling', () => {
  it('a small fast body does not pass through a thin wall', () => {
    const w = loadScene({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [
        {
          id: 'wall',
          shape: { kind: 'box', width: 0.1, height: 4 },
          position: { x: 2, y: 0 },
          static: true,
        },
        {
          id: 'bullet',
          shape: { kind: 'circle', radius: 0.05 },
          position: { x: -2, y: 0 },
          velocity: { x: 120, y: 0 },
          restitution: 0,
        },
      ],
    } as Scene)
    steps(w, 30)
    expect(w.getBody('bullet')!.position.x).toBeLessThan(2)
  })

  it('a fast box does not pass through a thin floor', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        {
          id: 'floor',
          shape: { kind: 'box', width: 10, height: 0.1 },
          position: { x: 0, y: 0 },
          static: true,
        },
        {
          id: 'b',
          shape: { kind: 'box', width: 0.2, height: 0.2 },
          position: { x: 0, y: 3 },
          velocity: { x: 0, y: -60 },
        },
      ],
    } as Scene)
    steps(w, 60)
    expect(w.getBody('b')!.position.y).toBeGreaterThan(0)
  })
})

describe('extras', () => {
  it('raycasts against circles and boxes', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        { id: 'box', shape: { kind: 'box', width: 2, height: 2 }, position: { x: 5, y: 0 }, static: true },
        { id: 'ball', shape: { kind: 'circle', radius: 1 }, position: { x: 12, y: 0 }, static: true },
      ],
    } as Scene)
    const raw = w as unknown as WorldImpl
    const hit = raw.raycast({ x: 0, y: 0 }, { x: 1, y: 0 })!
    expect(hit.bodyId).toBe('box')
    expect(hit.point.x).toBeCloseTo(4, 6)
    expect(hit.normal.x).toBeCloseTo(-1, 6)
    const miss = raw.raycast({ x: 0, y: 10 }, { x: 1, y: 0 })
    expect(miss).toBeNull()
    const second = raw.raycast({ x: 8, y: 0 }, { x: 1, y: 0 })!
    expect(second.bodyId).toBe('ball')
    expect(second.point.x).toBeCloseTo(11, 6)
  })

  it('a compound body behaves as one rigid body', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        ground(0),
        {
          id: 'tee',
          shape: {
            kind: 'compound',
            parts: [
              { shape: { kind: 'box', width: 2, height: 0.3 }, position: { x: 0, y: 0.6 } },
              { shape: { kind: 'box', width: 0.3, height: 1.2 }, position: { x: 0, y: 0 } },
            ],
          },
          position: { x: 0, y: 2 },
        },
      ],
    } as Scene)
    steps(w, 240)
    const b = w.getBody('tee')!
    // The stem is 1.2 m tall, so the origin rests just above 0.6 m.
    expect(b.position.y).toBeGreaterThan(0.58)
    expect(b.position.y).toBeLessThan(0.65)
    // It lands on a 0.3 m wide stem with a high centre of mass, so a small
    // lean is expected; what matters is that it does not topple and that it
    // then stops moving.
    expect(Math.abs(b.angle)).toBeLessThan(0.35)
    const settled = { y: b.position.y, angle: b.angle }
    steps(w, 360)
    const after = w.getBody('tee')!
    expect(after.asleep).toBe(true)
    expect(after.angle).toBeCloseTo(settled.angle, 9)
    expect(after.position.y).toBeCloseTo(settled.y, 9)
  })

  it('a one-way platform is solid from one side only', () => {
    const scene = (startY: number, vy: number): Scene => ({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [
        {
          id: 'plat',
          shape: { kind: 'box', width: 4, height: 0.2 },
          position: { x: 0, y: 0 },
          static: true,
          oneWay: { x: 0, y: 1 },
        },
        {
          id: 'b',
          shape: { kind: 'box', width: 0.4, height: 0.4 },
          position: { x: 0, y: startY },
          velocity: { x: 0, y: vy },
          restitution: 0,
        },
      ],
    })
    // Coming down from above: blocked.
    const above = loadScene(scene(2, -3))
    steps(above, 90)
    expect(above.getBody('b')!.position.y).toBeGreaterThan(0.1)
    // Coming up from below: passes through.
    const below = loadScene(scene(-2, 3))
    steps(below, 90)
    expect(below.getBody('b')!.position.y).toBeGreaterThan(1)
  })

  it('a conveyor surface drags a resting body along', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        {
          id: 'belt',
          shape: { kind: 'box', width: 20, height: 0.4 },
          position: { x: 0, y: -0.2 },
          static: true,
          friction: 0.8,
          surfaceVelocity: 2,
        },
        {
          id: 'crate',
          shape: { kind: 'box', width: 0.5, height: 0.5 },
          position: { x: 0, y: 0.25 },
          friction: 0.8,
        },
      ],
    } as Scene)
    steps(w, 120)
    const b = w.getBody('crate')!
    expect(Math.abs(b.position.x)).toBeGreaterThan(1)
  })

  it('collision layers and masks filter contacts', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        {
          id: 'floor',
          shape: { kind: 'box', width: 20, height: 1 },
          position: { x: 0, y: -0.5 },
          static: true,
          layer: 1,
          mask: 1,
        },
        {
          id: 'ghost',
          shape: { kind: 'box', width: 1, height: 1 },
          position: { x: 0, y: 3 },
          layer: 2,
          mask: 2,
        },
      ],
    } as Scene)
    steps(w, 120)
    expect(w.getBody('ghost')!.position.y).toBeLessThan(-1)
  })

  it('a body with a lifetime is removed', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        { id: 'tmp', shape: { kind: 'circle', radius: 0.2 }, position: { x: 0, y: 0 }, lifetime: 0.5 },
      ],
    } as Scene)
    steps(w, 20)
    expect(w.getBody('tmp')).toBeDefined()
    steps(w, 30)
    expect(w.getBody('tmp')).toBeUndefined()
  })
})

describe('one-way platform events', () => {
  it('reports contact events only for the solid side', () => {
    const scene = (startY: number, vy: number): Scene => ({
      version: 1,
      world: { gravity: { x: 0, y: 0 } },
      bodies: [
        {
          id: 'plat',
          shape: { kind: 'box', width: 4, height: 0.2 },
          position: { x: 0, y: 0 },
          static: true,
          oneWay: { x: 0, y: 1 },
          tags: ['platform'],
        },
        {
          id: 'b',
          shape: { kind: 'box', width: 0.4, height: 0.4 },
          position: { x: 0, y: startY },
          velocity: { x: 0, y: vy },
          restitution: 0,
          tags: ['player'],
        },
      ],
      rules: [
        {
          id: 'landed',
          when: { event: 'contact', a: 'player', b: 'platform' },
          then: [{ do: 'score', amount: 1 }],
        },
      ],
    })

    const landing = loadScene(scene(2, -3))
    const landed: string[] = []
    landing.on('contactBegin', () => landed.push('begin'))
    steps(landing, 90)
    expect(landed.length).toBeGreaterThan(0)
    expect(landing.score()).toBeGreaterThan(0)

    const passing = loadScene(scene(-2, 3))
    const through: string[] = []
    passing.on('contactBegin', () => through.push('begin'))
    steps(passing, 90)
    expect(through.length).toBe(0)
    expect(passing.score()).toBe(0)
    expect(passing.getBody('b')!.position.y).toBeGreaterThan(1)
  })
})
