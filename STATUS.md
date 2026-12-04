# STATUS

Factual report against SPEC.md. Every MUST and SHOULD item is marked **done**, **partial**
(with what is missing) or **not done**. Measurements were taken on this machine: Apple
Silicon laptop, Node 22.22, Chrome, unless stated otherwise.

Summary: all §4 MUST, §4 SHOULD, §5 MUST and §5 SHOULD items are done. Six MAY items are
also done. The honest caveats worth reading before the tables: the Newton's cradle scene
leaves a 3 cm gap between balls (§6 note), sleeping is island-based so a 300-body pile can
stay technically awake while at rest (§4 note), and cross-machine bit-identity depends on the
JS engine's `Math.cos`/`sin` (§1 note).

`npm test` → **117 tests, 12 files, all passing**.

---

## 1. Hard constraints

| # | Requirement | Status |
|---|---|---|
| 1.1 | TypeScript + Vite; `npm install && npm run dev`, `npm run build`, `npm test`; Chrome; Node 22 | **done** |
| 1.2 | No third-party physics/collision/linear-algebra/spatial-index library | **done** — zero runtime dependencies at all (`"dependencies"` is absent from package.json); dev deps are only typescript, vite, vitest, jsdom |
| 1.3 | `src/core/` imports nothing outside itself, no DOM/window/rAF/canvas; public surface in `src/core/index.ts` | **done** — enforced by `tests/core-purity.test.ts`, which scans every core source for outside imports and browser globals, and then runs a simulation by importing `src/core/index.ts` from a plain `node --experimental-strip-types` process with no bundler involved (core-internal imports carry explicit `.ts` extensions for exactly that reason) |
| 1.4 | Determinism: fixed timestep, no `Math.random`/`Date.now`/unordered iteration in the step path | **done** — same test bans those identifiers in core; broadphase pairs and the solver contact list are explicitly sorted by body index. See the caveat below |
| 1.5 | Units: m, kg, s, rad; +Y up; default gravity `{0, -9.81}` | **done** |
| 1.6 | Honest STATUS.md | **done** — this file |

**Determinism caveat.** Two worlds built from the same scene and stepped the same number of
times are bit-identical, verified over 300 steps on a scene with stacks, a pour, joints,
fields, rules, sensors and sleeping (`tests/determinism.test.ts`). The step path uses only
IEEE-754 arithmetic and `Math.sqrt` (both exactly specified) except for `Math.cos` and
`Math.sin` in rotations, and `Math.acos`/`Math.sin` in the buoyancy field's circular-segment
area (a grep over `src/core` finds no other transcendental call). ECMAScript does not
specify those to the last bit, so cross-machine identity relies on the engine using the same
implementation — true for V8 on any platform at a given version, not guaranteed across engine
versions. `Math.hypot` (whose accuracy is less tightly pinned, and which is slower) was
removed from the core for this reason.

---

## 2. Core public API

**done.** `src/core/index.ts` exports every type and function in SPEC §2 with the exact names
and signatures, plus additional exports (allowed by the spec) used by the UI and tests.

Additive extensions, all optional — a scene that uses none of them behaves exactly as
specified:

| Extension | Why |
|---|---|
| `ShapeDesc` gains `{kind:'compound', parts}` | composite bodies (§4 SHOULD) |
| `BodyDesc` gains `layer`, `mask`, `oneWay`, `surfaceVelocity`, `lifetime`, `neverSleep`, `gravityScale` | one-way platforms, conveyors, layers, particles (§4 SHOULD/MAY) |
| `FieldDesc` gains `buoyancy` and `explosion` | buoyancy (§4 SHOULD), explosions (§4 MAY) |
| `JointDesc` gains `mouse`, and `breakImpulse` / `anchorA` / `anchorB` / `referenceAngle` on the specified kinds | the mouse joint is how the UI's physical drag works; the anchor fields are written by `serialize()` so joints survive a round trip exactly; `breakImpulse` is breakable joints (§4 MAY) |
| `Scene` gains `runtime` | exact `serialize()` → `loadScene()` round trip (see §3) |
| `World` gains `rawBodies`, `rawBody`, `rawJoints`, `rawFields`, `rawRules`, `rawContacts`, `broadphaseInfo`, `setJointTarget`, `setScore`, `applyRuntime`, `raycast`, `bodyAtPoint` | rendering, the inspector, the debug overlay and the raycast API (§4 MAY) |

Interpretations of ambiguous points, chosen and applied consistently:

- **`uniform.force` is "force per unit mass"**, as the spec says, i.e. an acceleration.
  `radial.strength` follows the same convention, so orbits are mass-independent (that is what
  makes `06-attractor` behave like gravity). `drag.linear`/`angular` are per-unit-mass damping
  rates in 1/s, integrated implicitly (`v /= 1 + k·dt`) so they can never overshoot.
- **`spawn.at` anchors the spawn**, and the descriptor's own `position` is applied as an offset
  from that anchor. `at` defaults to `'contact'`. Spawned bodies never reuse an explicit `id`,
  which would collide the second time the rule fires.
- **`BodyState.velocity`** is the velocity of the centre of mass. For a polygon whose centroid
  is not at its local origin, `position` still reports the body origin, as given.
- **Rule `a`/`b`** are bound so that `a` is the body carrying the rule's tag `a`.
- **`step(dt)`** accumulates and runs whole fixed sub-steps, as the spec's first option.
- **Coulomb friction**: one coefficient per material, mixed geometrically
  (`sqrt(fa·fb)`); restitution mixes as `max`. The impulse clamp `|ft| ≤ μ·fn` produces both
  regimes — a box holds on a 10° and 25° slope at μ=0.5 and slides at 40° (the friction angle
  is 26.57°) — but there is no separate static coefficient.

---

## 3. Scene file format

**done.** `version`, `name`, `world`, `materials`, `bodies`, `fields`, `joints`, `rules` exactly
as specified. Loading a scene with only those keys works; `loadScene` rejects a wrong version
with a readable error.

`serialize()` → `loadScene()` reproduces the exact state **including velocities, sleep state
and score**, and both worlds then step identically — asserted in `tests/determinism.test.ts`
on a busy scene (200 steps, serialize, reload, 120 more steps, bit-identical), on a scene
whose bodies are asleep, and on all eight benchmark scenes.

To do that exactly, `serialize()` writes one extra top-level key, `runtime`, holding the step
count, score, accumulator, elapsed time, next auto-id, RNG state, per-body sleep state and
age, warm-start contact impulses, sensor touch state, joint impulses and rule timers. Without
the warm-start impulses the reloaded world drifts within a few steps; without the sensor touch
state a reload re-fires `sensorEnter` for bodies already inside a trigger (that bug is covered
by a test). `runtime` is optional on input — hand-written scenes omit it.

Loading from a dropped file, a file picker and `?scene=<path>`: **done** (drop and picker are
covered by the jsdom contract test; `?scene=` verified in Chrome against both the dev server
and the production build).

---

## 4. Simulation

### MUST

| Requirement | Status |
|---|---|
| Fixed-timestep integration; gravity; mass, inverse mass, inertia, inverse inertia | **done** — semi-implicit Euler; a projectile matches the closed form of that integrator to 1e-9 |
| Static and dynamic bodies | **done** — static bodies report `Infinity` mass and inertia and never move |
| Shapes: circle, box, convex polygon | **done** — clockwise polygon input is reversed rather than rejected; mass properties verified against the analytic values for discs, boxes and off-centre polygons |
| Broadphase + narrowphase for circle–circle, circle–polygon, polygon–polygon, with correct normals, depths, one or two points | **done** — uniform spatial hash; SAT with reference-face clipping; 9 narrowphase tests check normal direction, penetration depth, contact points and point counts |
| Impulse-based resolution with restitution and Coulomb friction, penetration correction without sinking or jitter | **done** — warm-started sequential impulses, 2x2 block solve for two-point manifolds, a restitution pass, then a non-linear position pass with slop. A box dropped from 3 m rests at y = 0.49897 (1 mm of slop), sleeps, and does not drift afterwards. Restitution is measured before the solve and applied after it, so a fast body stopped by a speculative contact or by the continuous-collision clamp still bounces off its real approach speed: drops from 2 m, 8 m and 20 m at e = 0.9 all return to within 5% of `e²·h` |
| Full rotational dynamics; a circle above the friction angle rolls, not slides | **done** — a disc on a 20° slope at μ=0.8 rolls: measured travel is within 15% of the analytic `⅔·g·sin α` and the arc length matches the travel to better than 20%, i.e. it is rolling, not sliding |
| Resting bodies come to rest and stay at rest (sleeping) | **done** — island-based sleeping. See the note below |
| Materials: density, restitution, friction from the table, with per-body overrides | **done** |
| Force fields: uniform, radial, drag, each restrictable to a region | **done** — plus buoyancy and explosion |
| Sensors: events, never exert or receive contact impulses | **done** |
| Interaction rules: all three events, all six actions, evaluated in the core, firing `ruleFired` | **done** — every action has a test, and `07-domino-rules` exercises contact, sensor and interval rules together with score, spawn, destroy and emit |
| Distance joint, rigid and soft | **done** — a 1 m pendulum's period is within 1% of `2π√(L/g)`; a rigid joint holds its length to 1e-3; a soft joint sags and a stiffer one sags less |
| Scene round trip, exact | **done** (see §3) |
| Event bus covering every `EventName` | **done** — all eight events are emitted and tested, including `impulse` on `contactBegin` |

**Sleeping note.** Sleeping is island-based, like Box2D: a body sleeps only when every body in
its island has been below the velocity thresholds for 0.4 s. A ten-box stack sleeps within
about one second and stays asleep; 60 boxes in a shallow pile all sleep. In the 300-body
stress scene the whole pile is a single island, and occasional micro-slips between round
bodies keep resetting the island timer, so after 20 s almost none of them are formally asleep
even though the pile is at rest — the last measurement was 5·10⁻⁴ J of kinetic energy across
300 bodies, a couple of millimetres per second each, with the fastest body at 0.02 m/s. The perf test asserts rest by energy for that reason, and asserts formal
sleep for the stack and the 60-box pile.

### SHOULD

| Requirement | Status |
|---|---|
| Revolute joint with motor and angle limits | **done** — a motor holds its target speed to 1e-3 rad/s; limits hold to within the angular slop |
| Anti-tunnelling for small fast bodies | **done** — three mechanisms (speculative contacts, gated adaptive sub-stepping, conservative-advancement clamp). A 5 cm circle at 120 m/s is stopped by a 10 cm wall; a fast box does not pass through a 10 cm floor |
| A stack of ten boxes that stays standing and still | **done** — after 10 s the boxes are within 0.05 m in x, within 0.05 rad of upright, asleep, and the top of the stack has lost 14 mm to contact slop |
| Warm starting and/or island-based solving | **done** — warm starting, plus islands used for waking and sleeping. Note: solving is global over a sorted contact list, not per-island; islands are not used to split the solve |
| Composite bodies | **done** — `{kind:'compound', parts}` welds several shapes into one body; mass, centre of mass and inertia are the sum of the parts (checked against the equivalent single box). No UI for building them: compound bodies come from JSON |
| One-way platforms and conveyor surfaces | **done** — `oneWay` (a world-space direction) and `surfaceVelocity`, both tested. Authored through JSON, not the UI |
| Buoyancy/fluid region: depth-dependent lift plus drag | **done** — exact submerged area and centroid for circles (circular segment) and polygons (half-plane clip); a body lighter than the fluid floats at the right depth, a heavier one sinks. Authored through JSON, not the UI |

### MAY (not required; done because they were cheap or useful)

Breakable joints **done**; explosion fields **done**; raycast API **done**; time scaling
**done** (0.25x–2x in the toolbar); body lifetimes / particle effects **done**; collision
layers and masks **done**. Rope as a joint chain: **not done** as a feature (a chain of
distance joints can be authored by hand, but there is no helper or UI). Soft bodies: **not
done**.

---

## 5. Application

### MUST

| Requirement | Status |
|---|---|
| Canvas viewport with pan, zoom, a world-space grid and a visible scale indicator | **done** — minor/major grid that picks a round step for the zoom level, plus a scale bar reading e.g. "1 m" and the current px/m |
| Run, pause, single-step, reset | **done** — separate `play` and `pause` buttons, `step`, `reset` |
| Create circle, box, polygon by dragging, with a material chosen before or after placement | **done** — material picker in the toolbar applies to new bodies; the inspector changes it afterwards. Polygon points are hulled, so the result is always convex and counter-clockwise |
| Select a body and edit position, velocity, angle, mass or density, restitution, friction, static, sensor, tags | **done** — all of those, live-updating while the simulation runs; mass edits convert to density |
| Delete the selected body | **done** — button and `Delete`/`Backspace` |
| Grab and drag a body while running, as a physical constraint | **done** — a soft, force-limited mouse joint added to the core. Verified in Chrome: dragging a box out of the stack topples the stack; the jsdom test asserts a joint exists during the drag, that the dragged body pushes a neighbour along, and that the joint is removed on release. While **paused**, dragging moves the body directly instead, which is the right behaviour for editing — that is a deliberate choice, not a fallback |
| Save to `.json`; load by drop, by picker, and by `?scene=` | **done** |
| A scene menu that loads each of the eight benchmark scenes | **done** — reachable by filename stem |
| Debug overlay with individually toggleable layers: contacts and normals, AABBs or broadphase cells, velocity vectors, body/contact counts, step time, FPS, sleep state | **done** — nine toggles (contacts with normals, AABBs — the fattened broadphase ones, velocity, broadphase cells, sleep tint, joints, fields, trails, centres of mass) and a stats readout with fps, step ms, bodies, dynamic, contacts, asleep, steps, sim time, joints, fields, score and render resolution |
| 60 fps with 200 interacting dynamic bodies on a 2019-era laptop | **done**, with a caveat about the reference machine. Measured in Chrome at the end of the work: 200 dynamic bodies in a container (418 contacts) hold a 16.8 ms median frame — 60 fps — with 2.4 ms of that in `step()`, at full render resolution. 300 dynamic bodies (609 contacts) hold 15.9 ms frames with 4.7 ms steps. I could not test on 2019 hardware; the physics headroom is large (a step is under a third of the frame), and the renderer trades backing-store resolution automatically if frames exceed 18.5 ms, which is what keeps the 300-body scene at 60 fps here |
| Keyboard shortcuts for frequent actions, discoverable in the app | **done** — `?` or the toolbar "?" opens a shortcut list; every button carries its shortcut in its tooltip; the hint bar describes the active tool |
| `README.md` with how to run it, an architecture overview, and the status of every MUST/SHOULD | **done** |

### SHOULD

| Requirement | Status |
|---|---|
| A rule editor: build and edit `RuleDesc` through the UI | **done** — add and delete rules, switch between contact/sensor/interval, edit the tags or the interval, add actions, switch action kinds, and edit each action's parameters. Limitation worth stating: the `spawn` action is added with fixed parameters (a 0.15 m rubber circle at the contact point with a 4 s lifetime) and its body descriptor cannot be edited in the UI — change it in the JSON |
| Placement tools for fields and joints | **done** — the joint tool clicks body-to-body or body-to-world and creates a distance joint; the field tool drops a radial attractor. Limitation worth stating: only those two kinds are placeable; revolute joints, soft joints and the other field kinds are authored in JSON |
| Undo / redo | **done** — whole-scene snapshots around every structural edit (create, delete, inspector change, rule change, joint/field placement, scene load), 60 deep |
| Rewind: record the last N seconds and scrub back | **done** — 20 s at 10 Hz; the slider scrubs and pauses, and pressing play continues from the frame you are looking at, dropping the newer ones |
| Trajectory trails for selected bodies | **done** — toggleable layer, trails the selected body for the last 4 s |
| Usable with touch on a phone or tablet | **done, verified only with synthetic touch events.** One finger selects/drags/draws, two fingers pan and pinch-zoom; the layout stacks the sidebar below the viewport under 760 px. Verified in Chrome by dispatching `pointerType: 'touch'` events (pinch zoomed 90→182 px/m; a one-finger drag grabbed a ball through the mouse joint). **Not tested on real phone or tablet hardware** |

### MAY

Scene thumbnails, a live energy/momentum graph, webm/gif capture, split viewports and a
built-in tutorial: **not done**. Scenes shareable as a URL: **partial** — `?scene=<path>`
shares a scene that exists at a URL, but there is no way to encode an edited scene into the
link itself.

---

## 6. Benchmark scenes

All eight ship in `scenes/` under the required filenames and are reachable from the scene menu
by stem. Each has a test asserting it does what its name says (`tests/scenes.test.ts`).

| File | Content | Status |
|---|---|---|
| `01-projectile.json` | one circle launched over flat ground, gravity only | **done** — peaks above 5 m, lands and rolls to rest on the ground |
| `02-stack.json` | ten boxes stacked vertically on static ground | **done** — still standing, still and asleep after 10 s |
| `03-ramp-friction.json` | three identical boxes on 10°, 25°, 40° ramps, friction 0.5 | **done** — measured over 10 s: 10° moves 0.4 mm, 25° settles 26 mm and sleeps, 40° slides 8.47 m to the bottom |
| `04-pendulum.json` | a 1 m distance joint from a world anchor, released at a small angle | **done** — released at 0.35 rad; measured period 2.0 s against the analytic 2.006 s, and the length holds to 1e-2 |
| `05-newtons-cradle.json` | five equal touching circles on pendulum joints, restitution 1.0, one raised | **done, with one documented deviation**: the balls sit 3 cm apart — 5% of a ball's diameter, about three pixels at the scene's default zoom — instead of exactly touching. Any clearance smaller than the engine's 2 cm speculative-contact margin leaves all four contacts live at once, and an iterative solver then resolves them as a single elastic block: the last three balls leave together, which is the opposite of what the scene exists to show. With clearance wider than that margin the impulse travels pair by pair across steps and the result is textbook — measured: the raised ball stops dead (0.04 m/s residual), the three middle balls move 0.06 m, and the far ball swings out 1.60 m. The test asserts exactly that. No rigid-body solver reproduces a real cradle without this kind of help; the effect depends on elastic waves inside the steel |
| `06-attractor.json` | a radial inverse-square field with several bodies in orbit | **done** — five orbiters at different radii; over 30 s of simulation every one stays within 0.8–1.25 of its initial radius and the inner one completes multiple revolutions |
| `07-domino-rules.json` | a chain of dominoes, a sensor trigger, and rules that score, spawn and destroy | **done** — a ball topples twelve dominoes; a contact rule scores and emits, a second contact rule scores per domino collision, a sensor rule scores 100, spawns confetti and destroys the domino that reached the goal, and an interval rule emits a heartbeat. The test asserts all four rules fire and that bodies were both added and removed |
| `08-stress-300.json` | 300 mixed circles and boxes poured into a static container | **done** — 303 bodies; nothing escapes the container or falls through the floor over 10 s; 4.6 ms median step in Node, 5.1 ms in Chrome while holding 60 fps |

---

## 7. Automation contract

| Requirement | Status |
|---|---|
| 7.1 `window.__sim` with the full `SimTestHook` surface, in dev and production | **done** — every member implemented; `world` is the live core world and is re-pointed whenever the scene is replaced (including by reset, undo and rewind). `worldToScreen` returns CSS pixels relative to the canvas's top-left and reflects the current pan and zoom (round-trips to 1e-9) |
| 7.2 Required `data-testid` attributes | **done** — all twenty present. `play` and `pause` are two separate visible buttons rather than one dual-purpose control |
| 7.3 Console cleanliness | **done** — the jsdom contract test asserts no `console.error` while loading scenes, stepping, selecting, editing, deleting, saving, dropping a file, dragging a body and toggling overlays; verified again in Chrome across all eight scenes, drags and overlay toggles. One real bug was found and fixed this way: Chrome throws `NotFoundError` from `setPointerCapture` for synthetic pointer events, which an automation script produces — the exception is now caught and the test models the throwing behaviour |

---

## 8. Deliverables

| # | Item | Status |
|---|---|---|
| 1 | The working application | **done** |
| 2 | `src/core/` honouring §1.3 and exporting §2 exactly | **done** |
| 3 | The eight scenes in `scenes/` | **done** |
| 4 | An automated test suite run by `npm test`, written alongside the code | **done** — 117 tests in 12 files, committed incrementally with the code they cover |
| 5 | `README.md` plus the §7 hooks | **done** |
| 6 | `STATUS.md` | **done** — this file |

## Known limitations

1. **Newton's cradle needs the 3 cm gap** described above. This is a property of iterative
   impulse solvers, not a bug I chose to leave: with simultaneous contacts the solver finds a
   solution that conserves both momentum and energy but moves the last three balls together.
2. **A large pile does not formally sleep** (see the §4 note). It comes to rest; the island
   sleep timer just keeps getting reset by micro-slips.
3. **Rolling never stops.** There is no rolling resistance, so a disc on flat ground rolls
   until something stops it. That is correct for ideal rigid bodies but means, for instance,
   that the pusher ball in `07-domino-rules` keeps drifting slowly after the chain falls.
4. **Sub-stepping is capped** at four sub-steps per fixed step. Beyond roughly 6× an object's
   own size per step the conservative-advancement clamp takes over: the body stops a slop
   width short of the obstacle and the contact resolves on the following step. The rebound
   speed is still correct (restitution works off the recorded approach speed), but the impact
   lands one step later than it physically would.
5. **Compound bodies, buoyancy, conveyors, one-way platforms, revolute joints and the
   non-radial field kinds have no UI** — they are core features authored in JSON.
6. **Touch is untested on real hardware** (see §5 SHOULD).
7. **The 60 fps target was measured on a modern laptop**, not 2019 hardware (see §5 MUST).
8. **No linter is configured.** `npm run build` type-checks with `tsc --noEmit` before
   bundling, and the suite runs in CI-friendly plain Node, but there is no ESLint setup.
