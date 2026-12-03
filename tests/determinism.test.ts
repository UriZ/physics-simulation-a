import { describe, expect, it } from 'vitest'
import { cloneScene, loadScene, Rng, type BodyDesc, type Scene } from '../src/core'
import { steps } from './helpers'

/** A busy scene: stacks, a pour, joints, fields, rules, sensors and sleeping. */
function busyScene(): Scene {
  const rng = new Rng(1234)
  const bodies: BodyDesc[] = [
    {
      id: 'ground',
      shape: { kind: 'box', width: 30, height: 1 },
      position: { x: 0, y: -0.5 },
      static: true,
      friction: 0.6,
      tags: ['floor'],
    },
    {
      id: 'wallL',
      shape: { kind: 'box', width: 1, height: 8 },
      position: { x: -6, y: 4 },
      static: true,
    },
    {
      id: 'wallR',
      shape: { kind: 'box', width: 1, height: 8 },
      position: { x: 6, y: 4 },
      static: true,
    },
    {
      id: 'sensor',
      shape: { kind: 'box', width: 4, height: 0.4 },
      position: { x: 0, y: 0.5 },
      static: true,
      sensor: true,
      tags: ['pad'],
    },
    {
      id: 'bob',
      shape: { kind: 'circle', radius: 0.3 },
      position: { x: 3, y: 3 },
      tags: ['ball'],
    },
  ]
  for (let i = 0; i < 24; i++) {
    const circle = i % 3 === 0
    bodies.push({
      id: `p${i}`,
      shape: circle
        ? { kind: 'circle', radius: rng.range(0.12, 0.3) }
        : { kind: 'box', width: rng.range(0.25, 0.5), height: rng.range(0.25, 0.5) },
      position: { x: rng.range(-4, 4), y: rng.range(1, 7) },
      angle: rng.range(0, Math.PI),
      velocity: { x: rng.range(-1, 1), y: rng.range(-1, 0) },
      restitution: 0.3,
      friction: 0.4,
      tags: ['ball'],
    })
  }
  return {
    version: 1,
    name: 'busy',
    world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 7 },
    materials: { rubber: { density: 1.2, restitution: 0.85, friction: 0.5 } },
    bodies,
    fields: [
      { kind: 'drag', linear: 0.05, angular: 0.05 },
      { kind: 'radial', center: { x: 0, y: 6 }, strength: 2, falloff: 'linear', region: { kind: 'circle', center: { x: 0, y: 6 }, radius: 4 } },
    ],
    joints: [
      { kind: 'distance', a: 'bob', b: null, anchorA: { x: 3, y: 3 }, anchorB: { x: 3, y: 6 }, length: 3 },
    ],
    rules: [
      { id: 'pad', when: { event: 'sensor', a: 'pad', b: 'ball' }, then: [{ do: 'score', amount: 1 }] },
      { id: 'tick', when: { event: 'interval', everySeconds: 0.5 }, then: [{ do: 'emit', name: 'tick' }] },
    ],
  }
}

function fingerprint(w: ReturnType<typeof loadScene>): string {
  return (
    w
      .bodies()
      .map(
        (b) =>
          `${b.id}|${b.position.x}|${b.position.y}|${b.angle}|${b.velocity.x}|${b.velocity.y}|${b.angularVelocity}|${b.asleep}`,
      )
      .join('\n') + `\nscore=${w.score()}`
  )
}

describe('determinism', () => {
  it('two worlds from the same scene stay bit-identical', () => {
    const a = loadScene(busyScene())
    const b = loadScene(busyScene())
    for (let i = 0; i < 300; i++) {
      a.step()
      b.step()
      if (i % 50 === 0) expect(fingerprint(b)).toBe(fingerprint(a))
    }
    expect(fingerprint(b)).toBe(fingerprint(a))
    expect(a.stats().steps).toBe(300)
  })

  it('the same scene produces the same result after being re-run', () => {
    const first = loadScene(busyScene())
    steps(first, 180)
    const fp = fingerprint(first)
    const second = loadScene(busyScene())
    steps(second, 180)
    expect(fingerprint(second)).toBe(fp)
  })

  it('the seeded PRNG is reproducible and independent of call site', () => {
    const a = new Rng(42)
    const b = new Rng(42)
    const xs = Array.from({ length: 5 }, () => a.next())
    const ys = Array.from({ length: 5 }, () => b.next())
    expect(ys).toEqual(xs)
    expect(xs.every((v) => v >= 0 && v < 1)).toBe(true)
    expect(new Set(xs).size).toBe(5)
  })
})

describe('serialize / loadScene round trip', () => {
  it('reproduces the exact state, then steps identically', () => {
    const a = loadScene(busyScene())
    steps(a, 200)
    const scene = a.serialize()
    const b = loadScene(cloneScene(scene))

    // State matches immediately.
    expect(fingerprint(b)).toBe(fingerprint(a))
    expect(b.score()).toBe(a.score())
    expect(b.stats().steps).toBe(a.stats().steps)

    // And both worlds continue identically.
    for (let i = 0; i < 120; i++) {
      a.step()
      b.step()
    }
    expect(fingerprint(b)).toBe(fingerprint(a))
  })

  it('round trips a scene where bodies are asleep', () => {
    const a = loadScene({
      version: 1,
      bodies: [
        { id: 'g', shape: { kind: 'box', width: 20, height: 1 }, position: { x: 0, y: -0.5 }, static: true },
        { id: 'b', shape: { kind: 'box', width: 1, height: 1 }, position: { x: 0, y: 0.5 } },
      ],
    } as Scene)
    steps(a, 120)
    expect(a.getBody('b')!.asleep).toBe(true)
    const b = loadScene(a.serialize())
    expect(b.getBody('b')!.asleep).toBe(true)
    steps(a, 60)
    steps(b, 60)
    expect(fingerprint(b)).toBe(fingerprint(a))
  })

  it('serialize output is JSON-clean and reloadable', () => {
    const a = loadScene(busyScene())
    steps(a, 50)
    const json = JSON.stringify(a.serialize())
    const b = loadScene(JSON.parse(json) as Scene)
    expect(fingerprint(b)).toBe(fingerprint(a))
  })

  it('keeps auto-assigned ids stable across a round trip', () => {
    const a = loadScene({ version: 1 } as Scene)
    const id1 = a.addBody({ shape: { kind: 'circle', radius: 0.2 }, position: { x: 0, y: 0 } })
    const b = loadScene(a.serialize())
    expect(b.getBody(id1)).toBeDefined()
    const id2 = b.addBody({ shape: { kind: 'circle', radius: 0.2 }, position: { x: 1, y: 0 } })
    expect(id2).not.toBe(id1)
  })

  it('rejects an unsupported version', () => {
    expect(() => loadScene({ version: 2 } as unknown as Scene)).toThrow()
  })
})
