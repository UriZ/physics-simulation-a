# 2D Physics Sandbox — Requirements

A single-page **web application** in which a user builds, runs and plays with 2D physics
scenes: place objects, give them materials, wire up interaction rules, run the simulation,
grab things with the mouse while it runs, save and load scenes.

This document is the complete requirement set. Everything not fixed here is your decision.

## What is fixed, and what is not

**Fixed** (because scenes and the physics core must be interchangeable and testable):
the tech-stack constraints, the module boundary, the core API signatures, the scene file
format, the units, and the eight benchmark scenes.

**Yours**: all architecture above the core API, the solver algorithms, the UI design and
framework, the state management, the file layout, the test strategy, and the order of work.

---

## 1. Hard constraints

1. **Stack**: TypeScript, bundled with Vite. `npm install && npm run dev` serves the app;
   `npm run build` produces a static bundle; `npm test` runs the test suite. Target browser:
   current Chrome. Node 22 for tooling and tests.

2. **No third-party physics.** You must implement the simulation yourself. Banned as runtime
   dependencies: `matter-js`, `planck-js`, `box2d-wasm`, `rapier`/`@dimforge/*`, `cannon-es`,
   `p2`, `physx-js`, `three`, `p5`, and any other collision-detection, rigid-body, linear-algebra
   or spatial-index library. Rendering is Canvas2D or hand-written WebGL. A UI framework
   (React, Svelte, Vue, vanilla, …) is allowed. Dev dependencies (bundler, test runner,
   linter, types) are unrestricted.

3. **Core / UI separation.** All simulation code lives under `src/core/` and is importable
   in plain Node with no browser present: no DOM, no `window`, no `requestAnimationFrame`,
   no canvas, no imports from outside `src/core/`. Its public surface is exported from
   `src/core/index.ts`. The UI imports the core; the core never imports the UI.

4. **Determinism.** Fixed timestep. No `Math.random()`, `Date.now()`, or iteration over
   unordered collections anywhere in the step path — use the seeded PRNG from the world seed.
   The same scene plus the same number of `step()` calls must produce bit-identical state,
   across runs and across machines.

5. **Units**: metres, kilograms, seconds, radians. World space has **+Y up**. Default gravity
   is `{x: 0, y: -9.81}`. (Screen space is yours to flip wherever you like.)

6. **Honesty**: no stubbed or faked implementation may be reported as complete. `STATUS.md`
   must state, per requirement below, one of: done / partial (with what is missing) / not done.

---

## 2. Core public API

The exact exported surface of `src/core/index.ts`. An automated conformance suite will import
this module directly, so signatures and names must match. You may export additional things.

```ts
export interface Vec2 { x: number; y: number }

export type ShapeDesc =
  | { kind: 'circle';  radius: number }
  | { kind: 'box';     width: number; height: number }
  | { kind: 'polygon'; points: Vec2[] }          // convex, counter-clockwise

export interface BodyDesc {
  shape: ShapeDesc
  position: Vec2
  id?: string                 // if omitted, the world assigns one
  angle?: number              // radians, default 0
  velocity?: Vec2             // default zero
  angularVelocity?: number    // default 0
  static?: boolean            // default false; static bodies never move
  material?: string           // key into the scene's `materials` table
  density?: number            // kg/m^2, default 1; overrides the material
  restitution?: number        // 0..1, default 0.2; overrides the material
  friction?: number           // >= 0, default 0.3; overrides the material
  sensor?: boolean            // default false; sensors detect but never collide
  tags?: string[]             // used by interaction rules
}

export interface BodyState {
  id: string
  position: Vec2
  angle: number
  velocity: Vec2
  angularVelocity: number
  mass: number                // Infinity for static bodies
  inertia: number             // Infinity for static bodies
  asleep: boolean
  tags: string[]
}

export type Region =
  | { kind: 'all' }
  | { kind: 'aabb';   min: Vec2; max: Vec2 }
  | { kind: 'circle'; center: Vec2; radius: number }

export type FieldDesc =
  | { kind: 'uniform'; force: Vec2; region?: Region }                     // force per unit mass
  | { kind: 'radial';  center: Vec2; strength: number; region?: Region
      falloff?: 'none' | 'linear' | 'inverseSquare' }                     // +strength attracts
  | { kind: 'drag';    linear: number; angular?: number; region?: Region }

export type JointDesc =
  | { kind: 'distance'; a: string; b: string | null; anchorA?: Vec2; anchorB?: Vec2
      length?: number; stiffness?: number; damping?: number }             // b: null => world
      // stiffness is in Hz (oscillation frequency) and damping is a ratio where 1 is critical.
      // Omitting stiffness means a rigid joint.
  | { kind: 'revolute'; a: string; b: string | null; anchor: Vec2
      motorSpeed?: number; maxMotorTorque?: number; limits?: [number, number] }
      // motorSpeed and limits describe `a` relative to `b`, positive counter-clockwise.
      // Joint anchors are given in world coordinates as of the moment the joint is created.

export type RuleAction =
  | { do: 'destroy';       target: 'a' | 'b' }
  | { do: 'spawn';         body: BodyDesc; at?: 'contact' | 'a' | 'b' }
  | { do: 'applyImpulse';  target: 'a' | 'b'; impulse: Vec2 }
  | { do: 'setMaterial';   target: 'a' | 'b'; material: string }
  | { do: 'score';         amount: number }
  | { do: 'emit';          name: string }

export interface RuleDesc {
  id?: string
  when:
    | { event: 'contact'; a: string; b: string }    // a, b are tags
    | { event: 'sensor';  a: string; b: string }    // a is the sensor's tag
    | { event: 'interval'; everySeconds: number }
  then: RuleAction[]
}

export type EventName =
  | 'contactBegin' | 'contactEnd'
  | 'sensorEnter'  | 'sensorExit'
  | 'ruleFired'    | 'bodyAdded' | 'bodyRemoved' | 'emit'

export interface SimEvent {
  type: EventName
  a?: string                  // body id
  b?: string                  // body id
  point?: Vec2                // contact point, when applicable
  normal?: Vec2               // contact normal, a -> b
  impulse?: number            // normal impulse magnitude, for contactBegin
  name?: string               // for 'emit'
  ruleId?: string             // for 'ruleFired'
}

export interface WorldOptions {
  gravity?: Vec2              // default { x: 0, y: -9.81 }
  fixedTimeStep?: number      // seconds, default 1/60
  seed?: number               // default 0
}

export interface WorldStats {
  bodyCount: number
  contactCount: number
  steps: number
  stepTimeMs: number          // duration of the most recent step
}

export interface World {
  addBody(desc: BodyDesc): string
  removeBody(id: string): void
  getBody(id: string): BodyState | undefined
  bodies(): BodyState[]                       // stable, deterministic order
  addField(desc: FieldDesc): string
  addJoint(desc: JointDesc): string
  addRule(desc: RuleDesc): string
  remove(handleId: string): void              // field, joint or rule
  step(dt?: number): void                     // dt omitted => fixedTimeStep
  on(event: EventName, cb: (e: SimEvent) => void): () => void   // returns an unsubscribe fn
  score(): number
  serialize(): Scene
  stats(): WorldStats
}

export declare function createWorld(options?: WorldOptions): World
export declare function loadScene(scene: Scene, options?: WorldOptions): World
```

`step(dt)` with an explicit `dt` must still advance the simulation deterministically — accumulate
and run whole fixed sub-steps rather than integrating a variable dt, or document your choice.

## 3. Scene file format

```jsonc
{
  "version": 1,
  "name": "stack",
  "world":     { "gravity": { "x": 0, "y": -9.81 }, "fixedTimeStep": 0.016666666666666666, "seed": 0 },
  "materials": { "rubber": { "density": 1.2, "restitution": 0.85, "friction": 0.5 } },
  "bodies":    [ /* BodyDesc */ ],
  "fields":    [ /* FieldDesc */ ],
  "joints":    [ /* JointDesc */ ],
  "rules":     [ /* RuleDesc */ ]
}
```

`serialize()` followed by `loadScene()` must reproduce the exact simulation state, including
velocities, sleep state and score, such that both worlds then step identically.

The app must load a scene from a dropped or picked `.json` file, and from a `?scene=<path>` URL
parameter.

---

## 4. Simulation requirements

### MUST
- Fixed-timestep integration; gravity; per-body mass, inverse mass, inertia and inverse inertia.
- Static and dynamic bodies.
- Shapes: circle, box, convex polygon.
- Broadphase (your choice of algorithm) plus narrowphase for circle–circle, circle–polygon and
  polygon–polygon, producing contact manifolds with correct normals, penetration depths and one
  or two contact points.
- Impulse-based contact resolution with restitution and Coulomb friction (static and dynamic),
  and penetration correction that produces neither visible sinking nor jitter.
- Full rotational dynamics: torque from off-centre impulses, angular velocity, rolling driven
  by friction. A circle on a slope above the friction angle must roll, not slide.
- Resting bodies come to rest and stay at rest. (Sleeping is the usual mechanism; if you omit it,
  say why in `STATUS.md`.)
- Materials: density, restitution, friction, resolved from the scene's material table with
  per-body overrides.
- Force fields: `uniform`, `radial` and `drag`, each restrictable to a region.
- Sensors: bodies that generate `sensorEnter`/`sensorExit` events and never exert or receive
  contact impulses.
- Interaction rules as specified by `RuleDesc`: declarative, evaluated inside the core, firing
  `ruleFired` and applying their actions. All six actions must work. Rules are the main
  "interactions between objects" surface — treat them as a first-class feature, not an afterthought.
- Distance joint: both rigid and soft (stiffness/damping) behaviour.
- Scene `serialize` / `loadScene` round-trip, exact.
- Event bus covering every `EventName`.

### SHOULD
- Revolute joint with motor and angle limits.
- Anti-tunnelling for small fast bodies (continuous collision, speculative contacts, or
  sub-stepping).
- A stack of ten boxes that stays standing and still.
- Warm starting and/or island-based solving for stability and performance.
- Composite bodies: several shapes welded into one rigid body.
- One-way platforms and conveyor-belt surfaces.
- A buoyancy/fluid region: depth-dependent lift plus drag.

### MAY
Breakable joints, rope as a joint chain, soft bodies, explosion fields, a raycast API,
time scaling, body-lifetime/particle effects, collision layers and masks.

---

## 5. Application requirements

### MUST
- Canvas viewport with pan and zoom, a world-space grid, and a visible scale indicator.
- Run, pause, single-step and reset.
- Create objects: circle, box, polygon — placed and sized by dragging — with a material chosen
  before or after placement.
- Select a body and edit it in an inspector: position, velocity, angle, mass or density,
  restitution, friction, static flag, sensor flag, tags.
- Delete the selected body.
- Grab and drag a body with the mouse **while the simulation is running**, with the drag
  implemented as a physical constraint (so the dragged body still collides with the world and
  shoves other bodies around) rather than by teleporting it.
- Save the current scene to a `.json` file; load one by drop, by file picker, and by `?scene=`.
- A scene menu that loads each of the eight benchmark scenes in §6.
- Debug overlay with individually toggleable layers: contact points and normals, AABBs or
  broadphase cells, velocity vectors, body/contact counts, step time in ms, FPS, sleep state.
- 60 fps with 200 interacting dynamic bodies on a 2019-era laptop.
- Keyboard shortcuts for the frequent actions, discoverable from inside the app.
- A `README.md` with: how to run it, a short architecture overview, and the status of every
  MUST/SHOULD item.

### SHOULD
- A rule editor: build and edit `RuleDesc` interactions through the UI, not by hand-editing JSON.
- Placement tools for fields and joints.
- Undo / redo.
- Rewind: record the last N seconds of state and scrub back through it.
- Trajectory trails for selected bodies.
- Usable with touch on a phone or tablet.

### MAY
Scene thumbnails, a live energy/momentum graph, webm or gif capture, scenes shareable as a URL,
split viewports, a built-in tutorial.

---

## 6. Benchmark scenes

Ship all eight as `scenes/NN-name.json`, loadable from the scene menu. These exact filenames
are required; their contents are yours to author so long as each one exercises what its name says.

| File | Content |
|---|---|
| `01-projectile.json`      | One circle launched over flat ground; gravity only. |
| `02-stack.json`           | Ten boxes stacked vertically on static ground. |
| `03-ramp-friction.json`   | Three identical boxes on static ramps at 10°, 25° and 40°, friction 0.5. |
| `04-pendulum.json`        | A 1 m distance joint from a world anchor, released at a small angle. |
| `05-newtons-cradle.json`  | Five equal touching circles on pendulum joints, restitution 1.0, one raised. |
| `06-attractor.json`       | A radial inverse-square field with several bodies in orbit. |
| `07-domino-rules.json`    | A chain of dominoes, a sensor trigger, and rules that score, spawn and destroy. |
| `08-stress-300.json`      | 300 mixed circles and boxes poured into a static container. |

---

## 7. Automation contract

The application will be evaluated partly by an automated script that drives it in a real browser.
The script knows nothing about your UI design, so the following hooks are required. They are the
only constraints on the front end; the layout, the look and the interaction model are yours.

### 7.1 Test hook

Mount this object on `window.__sim` as soon as the app is interactive, in both the dev server and
the production build:

```ts
interface SimTestHook {
  version: 1
  world: World                                 // the live core world object from §2
  loadScene(scene: Scene): void                // replaces the current scene
  reset(): void                                // reload the current scene from its initial state
  play(): void
  pause(): void
  stepOnce(): void                             // advance exactly one fixed step while paused
  isPaused(): boolean
  stats(): WorldStats & { fps: number }
  select(id: string | null): void
  selected(): string | null
  canvas(): HTMLCanvasElement                  // the viewport canvas
  worldToScreen(p: Vec2): Vec2                 // world metres -> CSS pixels, relative to the
                                               // canvas element's top-left corner
  screenToWorld(p: Vec2): Vec2
}
```

`worldToScreen` is what lets a script put the mouse on a specific body, so it must reflect the
current pan and zoom.

### 7.2 Required `data-testid` attributes

On the controls implementing the §5 MUST features, exactly these ids:

`play`, `pause`, `step`, `reset`, `scene-menu`, `tool-circle`, `tool-box`, `tool-polygon`,
`tool-select`, `delete`, `inspector`, `inspector-mass`, `inspector-restitution`,
`inspector-friction`, `inspector-static`, `save-scene`, `debug-hud`, `debug-toggle-contacts`,
`debug-toggle-aabb`, `debug-toggle-velocity`.

A single control that both plays and pauses may carry `play` and `pause` on the same element.
Each benchmark scene must be reachable from `scene-menu` by its filename stem (e.g. `02-stack`).

### 7.3 Console cleanliness

Normal operation — loading each benchmark scene, running it, dragging bodies, toggling overlays —
must produce no `console.error` and no uncaught exceptions. The evaluation records every one.

---

## 8. Deliverables

1. The working application.
2. `src/core/` honouring §1.3 and exporting §2 exactly.
3. The eight scenes in `scenes/`.
4. An automated test suite run by `npm test`, written alongside the code rather than at the end.
5. `README.md` as described in §5, plus the §7 automation hooks in place.
6. `STATUS.md`: every MUST and SHOULD item marked done / partial / not done, with one line each.
   Partial and not-done items must say what is missing. This file is read as a factual report.
