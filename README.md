# 2D Physics Sandbox

Build, run and play with 2D rigid-body scenes in the browser: place objects, give them
materials, wire up interaction rules, run the simulation, grab things with the mouse while it
runs, save and load scenes.

The simulation is written from scratch — no third-party physics, collision, linear-algebra or
spatial-index library. Rendering is Canvas2D; the UI is vanilla TypeScript. The only runtime
dependency is the browser.

## Running it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static bundle in dist/
npm run preview    # serve the built bundle
npm test           # 116 tests (vitest)
npm run scenes     # re-author the benchmark scenes in scenes/
```

Node 22, current Chrome. Open a benchmark scene directly with `?scene=02-stack`, or point the
parameter at any JSON path (`?scene=/my/scene.json`).

## Using it

| | |
|---|---|
| Play / pause | `Space`, or the toolbar buttons |
| Single step | `.` |
| Reset | `R` |
| Tools | `1` select · `2` circle · `3` box · `4` polygon · `5` joint · `6` field |
| Create | Drag with a shape tool. Circle drags from the centre; box corner to corner; polygon clicks points, then `Enter` or double-click (the points are hulled, so the result is always convex) |
| Grab | With the select tool, drag a body **while the simulation runs**. The drag is a soft force-limited constraint, so the body still collides and shoves the rest of the scene. While paused, dragging moves the body directly, which is what you want when editing |
| Pan / zoom | Drag empty space, or middle / right / `Alt` + drag; wheel or pinch to zoom; `A` fits the scene |
| Delete | `Delete` / `Backspace` |
| Overlays | `C` contacts · `B` AABBs · `V` velocity · `L` broadphase cells · `Z` sleep tint · `J` joints · `F` fields · `T` trails · `M` centres of mass |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Save / open | `Ctrl+S` / `Ctrl+O`, or drop a `.json` file on the viewport |
| Help | `?` |

Touch: one finger selects, drags and draws; two fingers pan and pinch-zoom. The sidebar moves
below the viewport on narrow screens.

## Architecture

```
src/core/      the simulation. No DOM, no window, no canvas, no imports from outside src/core.
               Imports carry explicit .ts extensions so the module can also be loaded by
               plain `node --experimental-strip-types`, with no bundler.
  types.ts       the public type surface (SPEC §2) plus clearly marked extensions
  math.ts        Vec2 helpers, rotations, AABB
  rng.ts         seeded mulberry32; the only source of randomness in the step path
  shapes.ts      circle/box/polygon/compound -> internal shapes, area, centroid, inertia
  body.ts        transform, mass data, material resolution, AABB, sleep flags
  broadphase.ts  uniform spatial hash with an oversized-body list; emits sorted pairs
  collide.ts     narrowphase: circle-circle, polygon-circle, polygon-polygon (SAT + clipping)
  contact.ts     persistent contacts, warm starting, block solver, position solver
  joints.ts      distance (rigid and soft), revolute (motor + limits), mouse (grab)
  fields.ts      uniform, radial, drag, buoyancy, explosion, with regions
  raycast.ts     ray vs circle and convex polygon
  world.ts       stepping, islands, sleeping, rules, events, serialization
  serialize.ts   createWorld / loadScene / cloneScene
  index.ts       the public surface

src/ui/        the application. Imports the core; the core never imports this.
  app.ts         app state, frame loop, undo, rewind, window.__sim hook
  camera.ts      world metres (+Y up) <-> CSS pixels
  renderer.ts    Canvas2D drawing, batched by style; debug layers
  tools.ts       pointer handling: select, grab, create, place, pan, pinch
  inspector.ts   body inspector
  hud.ts         stats readout and layer toggles
  ruleeditor.ts  build and edit RuleDesc interactions
  sceneio.ts     fetch / validate / read / download scenes
  history.ts     undo stack and the rewind ring buffer

scenes/        the eight benchmark scenes (authored by scripts/gen-scenes.ts)
tests/         vitest suites, run in plain Node (the UI suite uses jsdom)
```

### How a step works

`step()` runs one fixed timestep (default 1/60 s). `step(dt)` accumulates and runs whole fixed
sub-steps, so a variable frame time never changes the integration; the leftover accumulator is
part of the serialized state.

1. Update AABBs, run the broadphase, run the narrowphase. Contacts persist across steps, keyed
   by body id and shape index, so warm-start impulses and begin/end event edges survive.
2. Build islands over touching contacts and joints; wake any island containing an awake body.
3. Integrate velocities: gravity, then fields.
4. Prepare contacts (effective masses, restitution targets), then warm-start in a second pass.
5. Velocity iterations (8): joints, then contacts — friction first, then the normal direction.
   Two-point manifolds use a 2x2 block solve, which is what keeps tall stacks upright.
6. Integrate positions, clamping a fast body's translation to the first thing in its path.
7. Position iterations (3): non-linear Gauss-Seidel push-out with slop, then joint correction.
8. Sleep bookkeeping, contact/sensor events, rule evaluation, lifetimes, breakable joints.

Contacts are solved with warm-started sequential impulses. Restitution targets are measured
before any warm-start impulse is applied — measuring them afterwards lets one contact's stored
impulse pollute its neighbour's target, which pumps energy into a stack until it explodes.

Anti-tunnelling has three parts: speculative contacts (manifolds are created within 2 cm and
the solver limits the closing speed to the gap over the step), adaptive sub-stepping when a
body would move further than its own smallest extent *and* its swept box meets something, and
a conservative-advancement clamp that stops a fast body at the first surface in its path.

### Determinism

Fixed timestep; no `Math.random`, `Date.now` or `new Date` anywhere in the core (a test
enforces this); the only randomness is the seeded PRNG from `WorldOptions.seed`. Broadphase
pairs and the solver's contact list are sorted by body index, so no result depends on hash-map
iteration order. `serialize()` captures warm-start impulses, sleep state, sensor overlap, rule
timers, the accumulator and the RNG state, so `loadScene(world.serialize())` reproduces the
exact state and both worlds then step identically — there is a test for that.

## Status of every MUST and SHOULD

The full itemised report, including what is partial and what is missing, is in
[STATUS.md](STATUS.md). In summary: every §4 and §5 MUST is done, every §4 SHOULD is done,
every §5 SHOULD is done, and several MAY items (raycast, explosions, breakable joints,
collision layers, time scaling, body lifetimes) came along for the ride.

Measured in Chrome on this machine: 200 interacting dynamic bodies at 60 fps with 2.9 ms
steps; the 300-body benchmark also holds 60 fps (4.5 ms steps) once the renderer's adaptive
backing-store scaling kicks in.

## Automation hooks

`window.__sim` is mounted as soon as the app is interactive, in both dev and production, with
the `SimTestHook` surface from SPEC §7.1. `window.__app` is also exposed for debugging. The
required `data-testid` attributes are on the toolbar, inspector and debug panel; every
benchmark scene is reachable from `scene-menu` by its filename stem. `tests/automation-contract.test.ts`
drives the real application through those hooks in jsdom and asserts the session logs no
`console.error`.
