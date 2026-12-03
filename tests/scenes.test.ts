import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadScene, type Scene, type SimEvent } from '../src/core'

const DIR = path.resolve(__dirname, '../scenes')
const REQUIRED = [
  '01-projectile',
  '02-stack',
  '03-ramp-friction',
  '04-pendulum',
  '05-newtons-cradle',
  '06-attractor',
  '07-domino-rules',
  '08-stress-300',
]

const load = (stem: string): Scene =>
  JSON.parse(fs.readFileSync(path.join(DIR, `${stem}.json`), 'utf8')) as Scene

describe('benchmark scenes', () => {
  it('ships all eight with the required filenames', () => {
    for (const stem of REQUIRED) {
      expect(fs.existsSync(path.join(DIR, `${stem}.json`)), stem).toBe(true)
    }
  })

  it('every scene loads, steps and stays finite', () => {
    for (const stem of REQUIRED) {
      const w = loadScene(load(stem))
      for (let i = 0; i < 180; i++) w.step()
      for (const b of w.bodies()) {
        expect(Number.isFinite(b.position.x), `${stem}:${b.id}`).toBe(true)
        expect(Number.isFinite(b.position.y), `${stem}:${b.id}`).toBe(true)
        expect(Number.isFinite(b.angle), `${stem}:${b.id}`).toBe(true)
      }
    }
  }, 30000)

  it('01 projectile follows a ballistic arc and lands on the ground', () => {
    const w = loadScene(load('01-projectile'))
    const ys: number[] = []
    const xs: number[] = []
    for (let i = 0; i < 300; i++) {
      w.step()
      const b = w.getBody('shot')!
      ys.push(b.position.y)
      xs.push(b.position.x)
    }
    const peak = Math.max(...ys)
    expect(peak).toBeGreaterThan(5)
    // Rises then falls, and keeps moving downrange.
    expect(ys.indexOf(peak)).toBeGreaterThan(10)
    expect(xs[xs.length - 1]).toBeGreaterThan(xs[0])
    const final = w.getBody('shot')!
    expect(final.position.y).toBeLessThan(0.6)
    expect(final.position.y).toBeGreaterThan(0.2)
  })

  it('02 stack of ten boxes stays standing and still', () => {
    const w = loadScene(load('02-stack'))
    for (let i = 0; i < 600; i++) w.step()
    const boxes = w.bodies().filter((b) => b.tags.includes('stack'))
    expect(boxes.length).toBe(10)
    boxes.forEach((b, i) => {
      expect(Math.abs(b.position.x), `box${i} x`).toBeLessThan(0.05)
      expect(b.position.y, `box${i} y`).toBeCloseTo(0.25 + i * 0.5, 1)
      expect(Math.abs(b.angle), `box${i} angle`).toBeLessThan(0.05)
      expect(b.asleep, `box${i} asleep`).toBe(true)
    })
  })

  it('03 ramps: 10 and 25 degrees hold, 40 degrees slides', () => {
    const w = loadScene(load('03-ramp-friction'))
    const start = Object.fromEntries(
      [10, 25, 40].map((d) => [d, w.getBody(`box${d}`)!.position.x]),
    )
    for (let i = 0; i < 300; i++) w.step()
    // tan(atan(0.5)) = 26.57 degrees is the friction angle for mu = 0.5.
    const moved = (d: number) => start[d] - w.getBody(`box${d}`)!.position.x
    expect(moved(10)).toBeLessThan(0.05)
    expect(moved(25)).toBeLessThan(0.3)
    expect(moved(40)).toBeGreaterThan(1.5)
  })

  it('04 pendulum swings with the right period and keeps its length', () => {
    const w = loadScene(load('04-pendulum'))
    let lastX = w.getBody('bob')!.position.x
    let crossings = 0
    let t = 0
    for (let i = 0; i < 300 && crossings < 2; i++) {
      w.step()
      t += 1 / 60
      const b = w.getBody('bob')!
      expect(Math.hypot(b.position.x - 0, b.position.y - 4)).toBeCloseTo(1, 2)
      if (Math.sign(b.position.x) !== Math.sign(lastX)) crossings++
      lastX = b.position.x
    }
    expect(crossings).toBe(2)
    const period = (4 / 3) * t
    expect(period).toBeGreaterThan(1.9)
    expect(period).toBeLessThan(2.2)
  })

  it('05 cradle: the raised ball stops and the far ball swings out', () => {
    const w = loadScene(load('05-newtons-cradle'))
    const rest = [0, 1, 2, 3, 4].map((i) => w.getBody(`ball${i}`)!.position.x)
    let farthest = rest[4]
    let middleDrift = 0
    // One transfer takes about 100 steps; watch that first exchange only.
    for (let i = 0; i < 110; i++) {
      w.step()
      farthest = Math.max(farthest, w.getBody('ball4')!.position.x)
      for (const i2 of [1, 2, 3]) {
        middleDrift = Math.max(
          middleDrift,
          Math.abs(w.getBody(`ball${i2}`)!.position.x - rest[i2]),
        )
      }
    }
    // The end ball swings well out past its rest position...
    expect(farthest).toBeGreaterThan(rest[4] + 1)
    // ...while the three middle balls barely move.
    expect(middleDrift).toBeLessThan(0.1)
    // And the raised ball has given up nearly all its speed.
    expect(Math.abs(w.getBody('ball0')!.velocity.x)).toBeLessThan(0.3)
  })

  it('06 attractor keeps several bodies in orbit', () => {
    const w = loadScene(load('06-attractor'))
    const ids = w.bodies().filter((b) => b.tags.includes('orbiter')).map((b) => b.id)
    expect(ids.length).toBeGreaterThanOrEqual(4)
    const start = ids.map((id) => {
      const p = w.getBody(id)!.position
      return Math.hypot(p.x, p.y)
    })
    let revolutions = 0
    let prevAngle = Math.atan2(w.getBody(ids[0])!.position.y, w.getBody(ids[0])!.position.x)
    for (let i = 0; i < 1800; i++) {
      w.step()
      const p = w.getBody(ids[0])!.position
      const a = Math.atan2(p.y, p.x)
      if (prevAngle < 0 && a >= 0) revolutions++
      prevAngle = a
    }
    // Every orbiter still orbits at close to its original radius.
    ids.forEach((id, i) => {
      const p = w.getBody(id)!.position
      const r = Math.hypot(p.x, p.y)
      expect(r, id).toBeGreaterThan(start[i] * 0.8)
      expect(r, id).toBeLessThan(start[i] * 1.25)
    })
    expect(revolutions).toBeGreaterThanOrEqual(1)
  }, 20000)

  it('07 dominoes topple, the sensor fires and the rules score, spawn and destroy', () => {
    const w = loadScene(load('07-domino-rules'))
    const events: SimEvent[] = []
    for (const t of ['ruleFired', 'emit', 'sensorEnter', 'bodyRemoved', 'bodyAdded'] as const) {
      w.on(t, (e) => events.push(e))
    }
    const beforeCount = w.bodies().length
    for (let i = 0; i < 480; i++) w.step()

    const fired = events.filter((e) => e.type === 'ruleFired')
    expect(fired.some((e) => e.ruleId === 'first-hit')).toBe(true)
    expect(fired.some((e) => e.ruleId === 'domino-fell')).toBe(true)
    expect(fired.some((e) => e.ruleId === 'reached-goal')).toBe(true)
    expect(events.some((e) => e.type === 'emit' && e.name === 'chain-started')).toBe(true)
    expect(events.some((e) => e.type === 'emit' && e.name === 'tick')).toBe(true)
    expect(events.some((e) => e.type === 'sensorEnter')).toBe(true)

    // The chain fell: most dominoes are no longer upright.
    const dominoes = w.bodies().filter((b) => b.tags.includes('domino'))
    const fallen = dominoes.filter((b) => Math.abs(b.angle) > 0.6).length
    expect(fallen).toBeGreaterThanOrEqual(6)

    // Scoring, spawning and destroying all happened.
    expect(w.score()).toBeGreaterThanOrEqual(100)
    expect(events.some((e) => e.type === 'bodyAdded')).toBe(true)
    expect(events.some((e) => e.type === 'bodyRemoved')).toBe(true)
    expect(dominoes.length).toBeLessThan(12)
    expect(beforeCount).toBe(15)
  }, 20000)

  it('08 stress scene holds 300 bodies in the container', () => {
    const w = loadScene(load('08-stress-300'))
    expect(w.bodies().length).toBe(303)
    for (let i = 0; i < 600; i++) w.step()
    const dyn = w.bodies().filter((b) => b.mass !== Infinity)
    expect(dyn.length).toBe(300)
    for (const b of dyn) {
      expect(b.position.y, b.id).toBeGreaterThan(-0.3)
      expect(Math.abs(b.position.x), b.id).toBeLessThan(12)
    }
  }, 30000)

  it('every scene round trips through serialize', () => {
    for (const stem of REQUIRED) {
      const a = loadScene(load(stem))
      for (let i = 0; i < 60; i++) a.step()
      const b = loadScene(JSON.parse(JSON.stringify(a.serialize())) as Scene)
      const fp = (w: typeof a) =>
        w.bodies().map((x) => `${x.id}|${x.position.x}|${x.position.y}|${x.angle}`).join(';')
      expect(fp(b), stem).toBe(fp(a))
      a.step()
      b.step()
      expect(fp(b), `${stem} after one more step`).toBe(fp(a))
    }
  }, 30000)
})
