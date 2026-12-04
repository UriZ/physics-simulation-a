/**
 * Authors the eight benchmark scenes in scenes/. Run with `npm run scenes`.
 * The output is committed; this script exists so the big scenes stay
 * reproducible and easy to tweak.
 */
import fs from 'node:fs'
import path from 'node:path'
import { Rng, type BodyDesc, type Scene } from '../src/core'

const OUT = path.resolve(import.meta.dirname, '../scenes')

const write = (file: string, scene: Scene): void => {
  fs.writeFileSync(path.join(OUT, file), JSON.stringify(scene, null, 2) + '\n')
  console.log('wrote', file, `(${scene.bodies?.length ?? 0} bodies)`)
}

const MATERIALS = {
  rubber: { density: 1.2, restitution: 0.85, friction: 0.5 },
  wood: { density: 0.7, restitution: 0.2, friction: 0.5 },
  steel: { density: 7.8, restitution: 0.3, friction: 0.25 },
  ice: { density: 0.9, restitution: 0.05, friction: 0.02 },
  stone: { density: 2.4, restitution: 0.1, friction: 0.7 },
}

const groundBody = (width = 60, friction = 0.5, y = 0): BodyDesc => ({
  id: 'ground',
  shape: { kind: 'box', width, height: 1 },
  position: { x: 0, y: y - 0.5 },
  static: true,
  material: 'stone',
  friction,
  restitution: 0,
  tags: ['ground'],
})

// 01 -------------------------------------------------------------------------
write('01-projectile.json', {
  version: 1,
  name: 'projectile',
  world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 0 },
  materials: MATERIALS,
  bodies: [
    groundBody(80, 0.5),
    {
      id: 'shot',
      shape: { kind: 'circle', radius: 0.25 },
      position: { x: -14, y: 0.25 },
      velocity: { x: 11, y: 11 },
      material: 'rubber',
      restitution: 0.5,
      friction: 0.3,
      tags: ['projectile'],
    },
  ],
  fields: [],
  joints: [],
  rules: [],
})

// 02 -------------------------------------------------------------------------
{
  const bodies: BodyDesc[] = [groundBody(40, 0.6)]
  for (let i = 0; i < 10; i++) {
    bodies.push({
      id: `box${i}`,
      shape: { kind: 'box', width: 1, height: 0.5 },
      position: { x: 0, y: 0.25 + i * 0.5 },
      material: 'wood',
      friction: 0.6,
      restitution: 0.05,
      tags: ['stack'],
    })
  }
  write('02-stack.json', {
    version: 1,
    name: 'stack',
    world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 0 },
    materials: MATERIALS,
    bodies,
    fields: [],
    joints: [],
    rules: [],
  })
}

// 03 -------------------------------------------------------------------------
{
  const bodies: BodyDesc[] = [groundBody(60, 0.5)]
  const angles = [10, 25, 40]
  angles.forEach((deg, i) => {
    const a = (deg * Math.PI) / 180
    const cx = -12 + i * 12
    const len = 9
    // Ramp centred on cx, tilted so downhill is -x.
    bodies.push({
      id: `ramp${deg}`,
      shape: { kind: 'box', width: len, height: 0.4 },
      position: { x: cx, y: 1.6 + (len / 2) * Math.sin(a) },
      angle: a,
      static: true,
      material: 'stone',
      friction: 0.5,
      restitution: 0,
      tags: ['ramp'],
    })
    // Identical box resting on the upper half of each ramp.
    const d = 2.5 // distance up the slope from the ramp centre
    bodies.push({
      id: `box${deg}`,
      shape: { kind: 'box', width: 0.8, height: 0.8 },
      position: {
        x: cx + d * Math.cos(a) - 0.4 * Math.sin(a) + 0.2 * Math.sin(a),
        y: 1.6 + (len / 2) * Math.sin(a) + d * Math.sin(a) + 0.605 * Math.cos(a),
      },
      angle: a,
      material: 'wood',
      density: 1,
      friction: 0.5,
      restitution: 0,
      tags: ['slider', `slope${deg}`],
    })
  })
  write('03-ramp-friction.json', {
    version: 1,
    name: 'ramp-friction',
    world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 0 },
    materials: MATERIALS,
    bodies,
    fields: [],
    joints: [],
    rules: [],
  })
}

// 04 -------------------------------------------------------------------------
{
  const theta = 0.35 // released at ~20 degrees
  const anchor = { x: 0, y: 4 }
  const bob = { x: anchor.x + Math.sin(theta), y: anchor.y - Math.cos(theta) }
  write('04-pendulum.json', {
    version: 1,
    name: 'pendulum',
    world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 0 },
    materials: MATERIALS,
    bodies: [
      groundBody(40, 0.5),
      {
        id: 'bob',
        shape: { kind: 'circle', radius: 0.18 },
        position: bob,
        material: 'steel',
        friction: 0.3,
        restitution: 0.2,
        tags: ['bob'],
      },
      {
        id: 'post',
        shape: { kind: 'box', width: 0.3, height: 4 },
        position: { x: 0, y: 2 },
        static: true,
        material: 'wood',
        layer: 2,
        mask: 2,
        tags: ['decor'],
      },
    ],
    fields: [],
    joints: [
      {
        kind: 'distance',
        a: 'bob',
        b: null,
        anchorA: bob,
        anchorB: anchor,
        length: 1,
      },
    ],
    rules: [],
  })
}

// 05 -------------------------------------------------------------------------
{
  const r = 0.3
  const ropeLen = 2.5
  const topY = 5
  const bodies: BodyDesc[] = [groundBody(40, 0.5)]
  const joints: Scene['joints'] = []
  // A 3 cm gap between neighbours - 5% of a ball's diameter, about three
  // pixels on screen. With the balls touching (or closer together than the
  // engine's 2 cm speculative contact margin) all four contacts are live at
  // once, and an iterative solver then resolves them as a single elastic
  // block: the last three balls leave together. Clearance wider than the
  // speculative margin lets the impulse travel pair by pair across steps,
  // which is the behaviour this scene exists to show.
  const gap = 0.03
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * (2 * r + gap)
    const anchor = { x, y: topY }
    const isRaised = i === 0
    const theta = isRaised ? 0.7 : 0
    const p = {
      x: anchor.x - ropeLen * Math.sin(theta),
      y: anchor.y - ropeLen * Math.cos(theta),
    }
    bodies.push({
      id: `ball${i}`,
      shape: { kind: 'circle', radius: r },
      position: p,
      material: 'steel',
      restitution: 1,
      friction: 0,
      tags: ['cradle'],
    })
    joints.push({
      kind: 'distance',
      a: `ball${i}`,
      b: null,
      anchorA: p,
      anchorB: anchor,
      length: ropeLen,
    })
  }
  write('05-newtons-cradle.json', {
    version: 1,
    name: 'newtons-cradle',
    world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 0 },
    materials: MATERIALS,
    bodies,
    fields: [],
    joints,
    rules: [],
  })
}

// 06 -------------------------------------------------------------------------
{
  const GM = 60
  const bodies: BodyDesc[] = [
    {
      id: 'star',
      shape: { kind: 'circle', radius: 0.8 },
      position: { x: 0, y: 0 },
      static: true,
      material: 'steel',
      restitution: 0.2,
      tags: ['star'],
    },
  ]
  const radii = [3, 4.5, 6, 7.5, 9]
  radii.forEach((rr, i) => {
    const speed = Math.sqrt(GM / rr)
    const phase = (i * 2 * Math.PI) / radii.length
    bodies.push({
      id: `planet${i}`,
      shape:
        i % 2 === 0
          ? { kind: 'circle', radius: 0.22 }
          : { kind: 'box', width: 0.36, height: 0.36 },
      position: { x: rr * Math.cos(phase), y: rr * Math.sin(phase) },
      velocity: { x: -speed * Math.sin(phase), y: speed * Math.cos(phase) },
      material: 'stone',
      density: 1,
      restitution: 0.4,
      friction: 0.3,
      tags: ['orbiter'],
    })
  })
  write('06-attractor.json', {
    version: 1,
    name: 'attractor',
    world: { gravity: { x: 0, y: 0 }, fixedTimeStep: 1 / 60, seed: 0 },
    materials: MATERIALS,
    bodies,
    fields: [
      {
        kind: 'radial',
        center: { x: 0, y: 0 },
        strength: GM,
        falloff: 'inverseSquare',
      },
    ],
    joints: [],
    rules: [],
  })
}

// 07 -------------------------------------------------------------------------
{
  const bodies: BodyDesc[] = [groundBody(40, 0.7)]
  const n = 12
  for (let i = 0; i < n; i++) {
    bodies.push({
      id: `domino${i}`,
      shape: { kind: 'box', width: 0.16, height: 1.2 },
      position: { x: -6 + i * 0.72, y: 0.6 },
      material: 'wood',
      friction: 0.7,
      restitution: 0.02,
      tags: ['domino'],
    })
  }
  bodies.push({
    id: 'pusher',
    shape: { kind: 'circle', radius: 0.3 },
    position: { x: -8.5, y: 1.4 },
    velocity: { x: 4.5, y: 0 },
    material: 'steel',
    friction: 0.4,
    restitution: 0.1,
    tags: ['pusher'],
  })
  bodies.push({
    id: 'goal',
    shape: { kind: 'box', width: 1.1, height: 2.2 },
    position: { x: 2.95, y: 1.1 },
    static: true,
    sensor: true,
    tags: ['goal'],
  })
  write('07-domino-rules.json', {
    version: 1,
    name: 'domino-rules',
    world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 0 },
    materials: MATERIALS,
    bodies,
    fields: [],
    joints: [],
    rules: [
      {
        id: 'first-hit',
        when: { event: 'contact', a: 'pusher', b: 'domino' },
        then: [
          { do: 'score', amount: 10 },
          { do: 'emit', name: 'chain-started' },
        ],
      },
      {
        id: 'domino-fell',
        when: { event: 'contact', a: 'domino', b: 'domino' },
        then: [{ do: 'score', amount: 5 }],
      },
      {
        id: 'reached-goal',
        when: { event: 'sensor', a: 'goal', b: 'domino' },
        then: [
          { do: 'score', amount: 100 },
          {
            do: 'spawn',
            at: 'contact',
            body: {
              shape: { kind: 'circle', radius: 0.12 },
              position: { x: 0, y: 1.5 },
              velocity: { x: 0, y: 3 },
              material: 'rubber',
              restitution: 0.8,
              lifetime: 4,
              tags: ['confetti'],
            },
          },
          { do: 'destroy', target: 'b' },
        ],
      },
      {
        id: 'heartbeat',
        when: { event: 'interval', everySeconds: 2 },
        then: [{ do: 'emit', name: 'tick' }],
      },
    ],
  })
}

// 08 -------------------------------------------------------------------------
{
  const rng = new Rng(2024)
  const bodies: BodyDesc[] = [
    {
      id: 'floor',
      shape: { kind: 'box', width: 24, height: 1 },
      position: { x: 0, y: -0.5 },
      static: true,
      material: 'stone',
      friction: 0.5,
      restitution: 0,
      tags: ['container'],
    },
    {
      id: 'wall-left',
      shape: { kind: 'box', width: 1, height: 30 },
      position: { x: -12, y: 14.5 },
      static: true,
      material: 'stone',
      friction: 0.5,
      restitution: 0,
      tags: ['container'],
    },
    {
      id: 'wall-right',
      shape: { kind: 'box', width: 1, height: 30 },
      position: { x: 12, y: 14.5 },
      static: true,
      material: 'stone',
      friction: 0.5,
      restitution: 0,
      tags: ['container'],
    },
  ]
  for (let i = 0; i < 300; i++) {
    const col = i % 22
    const row = Math.floor(i / 22)
    const x = -10.5 + col + rng.range(-0.12, 0.12)
    const y = 1.2 + row * 0.8 + rng.range(-0.06, 0.06)
    bodies.push(
      i % 2 === 0
        ? {
            shape: { kind: 'circle', radius: rng.range(0.18, 0.3) },
            position: { x, y },
            material: 'rubber',
            density: 1,
            restitution: 0.1,
            friction: 0.4,
            tags: ['pour'],
          }
        : {
            shape: {
              kind: 'box',
              width: rng.range(0.34, 0.56),
              height: rng.range(0.34, 0.56),
            },
            position: { x, y },
            angle: rng.range(0, Math.PI),
            material: 'wood',
            density: 1,
            restitution: 0.1,
            friction: 0.4,
            tags: ['pour'],
          },
    )
  }
  write('08-stress-300.json', {
    version: 1,
    name: 'stress-300',
    world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 2024 },
    materials: MATERIALS,
    bodies,
    fields: [],
    joints: [],
    rules: [],
  })
}
