import { describe, expect, it } from 'vitest'
import { loadScene, Rng, type BodyDesc, type Scene } from '../src/core'

/** 300 mixed bodies poured into a static container, as in 08-stress-300. */
function stressScene(n: number): Scene {
  const rng = new Rng(99)
  const bodies: BodyDesc[] = [
    { id: 'floor', shape: { kind: 'box', width: 24, height: 1 }, position: { x: 0, y: -0.5 }, static: true, friction: 0.5 },
    { id: 'left', shape: { kind: 'box', width: 1, height: 30 }, position: { x: -12, y: 15 }, static: true, friction: 0.5 },
    { id: 'right', shape: { kind: 'box', width: 1, height: 30 }, position: { x: 12, y: 15 }, static: true, friction: 0.5 },
  ]
  for (let i = 0; i < n; i++) {
    const col = i % 22
    const row = Math.floor(i / 22)
    const x = -10.5 + col + rng.range(-0.1, 0.1)
    const y = 1 + row * 0.75 + rng.range(-0.05, 0.05)
    bodies.push(
      i % 2 === 0
        ? { shape: { kind: 'circle', radius: rng.range(0.18, 0.3) }, position: { x, y }, friction: 0.4, restitution: 0.1 }
        : {
            shape: { kind: 'box', width: rng.range(0.35, 0.55), height: rng.range(0.35, 0.55) },
            position: { x, y },
            angle: rng.range(0, Math.PI),
            friction: 0.4,
            restitution: 0.1,
          },
    )
  }
  return { version: 1, name: 'stress', bodies }
}

describe('performance', () => {
  it('steps 300 interacting bodies well inside the frame budget', () => {
    const w = loadScene(stressScene(300))
    // Warm up, then measure the settling phase (the worst case for the solver).
    for (let i = 0; i < 60; i++) w.step()
    const samples: number[] = []
    for (let i = 0; i < 180; i++) {
      w.step()
      samples.push(w.stats().stepTimeMs)
    }
    samples.sort((a, b) => a - b)
    const median = samples[Math.floor(samples.length / 2)]
    const p95 = samples[Math.floor(samples.length * 0.95)]
    // Reported for the record; the budget is one 60 fps frame (16.6 ms).
    console.log(`300 bodies: median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`)
    expect(median).toBeLessThan(16.6)
    expect(w.stats().bodyCount).toBe(303)
  }, 30000)

  it('settles 300 bodies into a stable pile that comes to rest', () => {
    const w = loadScene(stressScene(300))
    for (let i = 0; i < 1200; i++) w.step()
    const bodies = w.bodies().filter((b) => b.mass !== Infinity)
    const asleep = bodies.filter((b) => b.asleep).length
    const maxSpeed = Math.max(...bodies.map((b) => Math.hypot(b.velocity.x, b.velocity.y)))
    const lowest = Math.min(...bodies.map((b) => b.position.y))
    const ke = bodies.reduce(
      (t, b) => t + 0.5 * b.mass * (b.velocity.x ** 2 + b.velocity.y ** 2),
      0,
    )
    console.log(
      `after 20 s: ${asleep}/${bodies.length} asleep, max speed ${maxSpeed.toFixed(3)}, KE ${ke.toExponential(2)} J`,
    )
    // Sleeping is island based and the whole pile is one island, so a single
    // creeping body keeps it awake; rest is therefore asserted by energy.
    expect(ke / bodies.length).toBeLessThan(1e-4)
    // Round bodies in a deep pile still slip against each other occasionally.
    expect(maxSpeed).toBeLessThan(0.6)
    // Nothing fell through the floor or squeezed out of the container.
    expect(lowest).toBeGreaterThan(-0.2)
    for (const b of bodies) {
      expect(Math.abs(b.position.x)).toBeLessThan(12)
      expect(Number.isFinite(b.position.y)).toBe(true)
    }
  }, 30000)

  it('a calm pile of 60 boxes falls asleep', () => {
    const bodies: BodyDesc[] = [
      {
        id: 'floor',
        shape: { kind: 'box', width: 30, height: 1 },
        position: { x: 0, y: -0.5 },
        static: true,
        friction: 0.6,
      },
    ]
    for (let i = 0; i < 60; i++) {
      bodies.push({
        shape: { kind: 'box', width: 0.5, height: 0.5 },
        position: { x: -7 + (i % 20) * 0.75, y: 0.25 + Math.floor(i / 20) * 0.5 },
        friction: 0.6,
        restitution: 0,
      })
    }
    const w = loadScene({ version: 1, bodies })
    for (let i = 0; i < 600; i++) w.step()
    const dyn = w.bodies().filter((b) => b.mass !== Infinity)
    expect(dyn.filter((b) => b.asleep).length).toBe(dyn.length)
  }, 30000)
})
