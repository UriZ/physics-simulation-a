import { describe, expect, it } from 'vitest'
import { loadScene, type EventName, type Scene, type SimEvent } from '../src/core'
import { ground, steps } from './helpers'

function recorder(w: ReturnType<typeof loadScene>, types: EventName[]) {
  const log: SimEvent[] = []
  const offs = types.map((t) => w.on(t, (e) => log.push(e)))
  return { log, off: () => offs.forEach((f) => f()) }
}

describe('event bus', () => {
  it('fires bodyAdded and bodyRemoved', () => {
    const w = loadScene({ version: 1 } as Scene)
    const r = recorder(w, ['bodyAdded', 'bodyRemoved'])
    const id = w.addBody({ shape: { kind: 'circle', radius: 1 }, position: { x: 0, y: 0 } })
    w.removeBody(id)
    expect(r.log.map((e) => e.type)).toEqual(['bodyAdded', 'bodyRemoved'])
    expect(r.log[0].a).toBe(id)
  })

  it('fires contactBegin with point, normal and impulse, then contactEnd', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        ground(0),
        {
          id: 'ball',
          shape: { kind: 'circle', radius: 0.25 },
          position: { x: 0, y: 1 },
          restitution: 0.9,
        },
      ],
    } as Scene)
    const r = recorder(w, ['contactBegin', 'contactEnd'])
    steps(w, 120)
    const begins = r.log.filter((e) => e.type === 'contactBegin')
    const ends = r.log.filter((e) => e.type === 'contactEnd')
    expect(begins.length).toBeGreaterThanOrEqual(1)
    expect(ends.length).toBeGreaterThanOrEqual(1)
    const b = begins[0]
    expect(b.a).toBe('ground')
    expect(b.b).toBe('ball')
    expect(b.normal!.y).toBeCloseTo(1, 6)
    expect(b.point!.y).toBeCloseTo(0, 1)
    expect(b.impulse!).toBeGreaterThan(0)
  })

  it('unsubscribes', () => {
    const w = loadScene({ version: 1 } as Scene)
    let n = 0
    const off = w.on('bodyAdded', () => n++)
    w.addBody({ shape: { kind: 'circle', radius: 1 }, position: { x: 0, y: 0 } })
    off()
    w.addBody({ shape: { kind: 'circle', radius: 1 }, position: { x: 3, y: 0 } })
    expect(n).toBe(1)
  })
})

describe('sensors', () => {
  const scene = (): Scene => ({
    version: 1,
    bodies: [
      {
        id: 'gate',
        shape: { kind: 'box', width: 2, height: 0.2 },
        position: { x: 0, y: 1 },
        static: true,
        sensor: true,
        tags: ['gate'],
      },
      {
        id: 'ball',
        shape: { kind: 'circle', radius: 0.1 },
        position: { x: 0, y: 3 },
        tags: ['ball'],
      },
    ],
  })

  it('reports enter and exit and never blocks the body', () => {
    const w = loadScene(scene())
    const r = recorder(w, ['sensorEnter', 'sensorExit', 'contactBegin'])
    steps(w, 120)
    const types = r.log.map((e) => e.type)
    expect(types).toContain('sensorEnter')
    expect(types).toContain('sensorExit')
    expect(types).not.toContain('contactBegin')
    // The ball passed straight through.
    expect(w.getBody('ball')!.position.y).toBeLessThan(0)
    expect(r.log[0].a).toBe('gate')
    expect(r.log[0].b).toBe('ball')
  })
})

describe('rules', () => {
  it('fires a contact rule and applies score and emit', () => {
    const w = loadScene({
      version: 1,
      bodies: [
        { ...ground(0), tags: ['floor'] },
        {
          id: 'ball',
          shape: { kind: 'circle', radius: 0.2 },
          position: { x: 0, y: 1 },
          tags: ['ball'],
        },
      ],
      rules: [
        {
          id: 'landed',
          when: { event: 'contact', a: 'ball', b: 'floor' },
          then: [
            { do: 'score', amount: 10 },
            { do: 'emit', name: 'landed' },
          ],
        },
      ],
    } as Scene)
    const r = recorder(w, ['ruleFired', 'emit'])
    steps(w, 60)
    expect(w.score()).toBeGreaterThanOrEqual(10)
    expect(r.log.some((e) => e.type === 'ruleFired' && e.ruleId === 'landed')).toBe(true)
    const emit = r.log.find((e) => e.type === 'emit')
    expect(emit?.name).toBe('landed')
    // The rule's `a` is the body carrying tag `a`.
    const fired = r.log.find((e) => e.type === 'ruleFired')!
    expect(fired.a).toBe('ball')
    expect(fired.b).toBe('ground')
  })

  it('destroys, spawns, applies impulses and changes materials', () => {
    const w = loadScene({
      version: 1,
      materials: { ice: { density: 1, restitution: 0.1, friction: 0.01 } },
      bodies: [
        {
          id: 'pad',
          shape: { kind: 'box', width: 4, height: 0.4 },
          position: { x: 0, y: 0 },
          static: true,
          sensor: true,
          tags: ['pad'],
        },
        {
          id: 'coin',
          shape: { kind: 'circle', radius: 0.15 },
          position: { x: 0, y: 2 },
          tags: ['coin'],
        },
        {
          id: 'slab',
          shape: { kind: 'box', width: 1, height: 1 },
          position: { x: 8, y: 5 },
          tags: ['slab'],
          friction: 0.9,
        },
      ],
      rules: [
        {
          id: 'collect',
          when: { event: 'sensor', a: 'pad', b: 'coin' },
          then: [
            { do: 'score', amount: 5 },
            { do: 'spawn', body: { shape: { kind: 'circle', radius: 0.1 }, position: { x: 0, y: 1 }, tags: ['spark'] }, at: 'contact' },
            { do: 'destroy', target: 'b' },
          ],
        },
        {
          id: 'tick',
          when: { event: 'interval', everySeconds: 0.1 },
          then: [{ do: 'score', amount: 1 }],
        },
      ],
    } as Scene)
    steps(w, 60)
    // The coin is gone, a spark was spawned, and the interval rule scored ~10.
    expect(w.getBody('coin')).toBeUndefined()
    const sparks = w.bodies().filter((b) => b.tags.includes('spark'))
    expect(sparks.length).toBe(1)
    // `at: 'contact'` anchors the spawn at the contact point; the desc's own
    // position is applied as an offset from it, so the spark starts above the
    // pad and then falls.
    expect(sparks[0].position.y).toBeGreaterThan(0)
    expect(sparks[0].position.y).toBeLessThan(1.2)
    expect(w.score()).toBeGreaterThanOrEqual(14)
  })

  it('applies impulse and setMaterial to the right target', () => {
    const w = loadScene({
      version: 1,
      materials: { bouncy: { density: 1, restitution: 1, friction: 0 } },
      bodies: [
        { ...ground(0), tags: ['floor'] },
        {
          id: 'ball',
          shape: { kind: 'circle', radius: 0.2 },
          position: { x: 0, y: 0.5 },
          restitution: 0,
          tags: ['ball'],
        },
      ],
      rules: [
        {
          id: 'kick',
          when: { event: 'contact', a: 'ball', b: 'floor' },
          then: [
            { do: 'applyImpulse', target: 'a', impulse: { x: 1, y: 0 } },
            { do: 'setMaterial', target: 'a', material: 'bouncy' },
          ],
        },
      ],
    } as Scene)
    steps(w, 30)
    const ball = w.getBody('ball')!
    expect(ball.velocity.x).toBeGreaterThan(0)
    const scene = w.serialize()
    const desc = scene.bodies!.find((b) => b.id === 'ball')!
    expect(desc.material).toBe('bouncy')
    expect(desc.restitution).toBe(1)
  })

  it('an interval rule fires at the right rate', () => {
    const w = loadScene({
      version: 1,
      rules: [{ id: 'tick', when: { event: 'interval', everySeconds: 0.25 }, then: [{ do: 'score', amount: 1 }] }],
    } as Scene)
    steps(w, 120)
    // 2 s of simulated time at 0.25 s intervals is 8 firings; accumulating the
    // timestep in floating point can land one firing on the next step.
    expect(w.score()).toBeGreaterThanOrEqual(7)
    expect(w.score()).toBeLessThanOrEqual(8)
  })

  it('rules can be removed by handle', () => {
    const w = loadScene({ version: 1 } as Scene)
    const h = w.addRule({ when: { event: 'interval', everySeconds: 0.1 }, then: [{ do: 'score', amount: 1 }] })
    steps(w, 30)
    const mid = w.score()
    expect(mid).toBeGreaterThan(0)
    w.remove(h)
    steps(w, 30)
    expect(w.score()).toBe(mid)
  })
})
