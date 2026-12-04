import { Body, DEFAULT_DENSITY, DEFAULT_FRICTION, DEFAULT_RESTITUTION } from './body.ts'
import { Broadphase } from './broadphase.ts'
import { emptyWorldManifold, LINEAR_SLOP } from './collide.ts'
import {
  applyRestitution,
  Contact,
  ContactManager,
  prepareContacts,
  solveContactPositions,
  solveContactVelocities,
  storeImpulses,
} from './contact.ts'
import { applyFields, type FieldHandle } from './fields.ts'
import { DistanceJoint, Joint, MouseJoint, RevoluteJoint, WORLD_BODY } from './joints.ts'
import { toWorld } from './math.ts'
import { Rng } from './rng.ts'
import { raycastWorld } from './raycast.ts'
import type {
  BodyDesc,
  BodyState,
  EventName,
  FieldDesc,
  JointDesc,
  MaterialDesc,
  RaycastHit,
  RuleAction,
  RuleDesc,
  Scene,
  SimEvent,
  Vec2,
  World,
  WorldOptions,
  WorldStats,
} from './types.ts'

const SLEEP_LINEAR = 0.012
const SLEEP_ANGULAR = 0.08
const SLEEP_TIME = 0.4
const MAX_TRANSLATION = 4 // metres per step
const MAX_ROTATION = 0.5 * Math.PI // radians per step

interface RuleEntry {
  handle: string
  id: string
  desc: RuleDesc
  timer: number
  index: number
}

interface PendingAction {
  action: RuleAction
  ruleId: string
  a?: Body
  b?: Body
  point?: Vec2
}

const now = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : 0

export class WorldImpl implements World {
  gravity: Vec2
  fixedTimeStep: number
  seed: number
  velocityIterations: number
  positionIterations: number
  allowSleep: boolean
  maxSubSteps: number

  rng: Rng
  materials: Record<string, MaterialDesc> = {}
  name?: string

  private bodyList: Body[] = []
  private byId = new Map<string, Body>()
  private fieldList: FieldHandle[] = []
  private jointList: Joint[] = []
  private ruleList: RuleEntry[] = []
  private listeners = new Map<EventName, Array<(e: SimEvent) => void>>()
  private broadphase = new Broadphase()
  private contactMgr = new ContactManager()

  private nextBodyNum = 1
  private nextHandleNum = 1
  private scoreValue = 0
  private stepCount = 0
  private accumulator = 0
  private lastStepMs = 0
  time = 0

  /** Set while a step is running; used to defer structural changes. */
  private stepping = false
  private deferred: Array<() => void> = []

  constructor(options: WorldOptions = {}) {
    this.gravity = options.gravity ? { ...options.gravity } : { x: 0, y: -9.81 }
    this.fixedTimeStep = options.fixedTimeStep ?? 1 / 60
    this.seed = options.seed ?? 0
    this.velocityIterations = options.velocityIterations ?? 8
    this.positionIterations = options.positionIterations ?? 3
    this.allowSleep = options.allowSleep ?? true
    this.maxSubSteps = options.maxSubSteps ?? 4
    this.rng = new Rng(this.seed)
  }

  // -------------------------------------------------------------------------
  // Bodies
  // -------------------------------------------------------------------------

  private resolveMaterial(desc: BodyDesc) {
    const m = desc.material ? this.materials[desc.material] : undefined
    return {
      density: m?.density ?? DEFAULT_DENSITY,
      restitution: m?.restitution ?? DEFAULT_RESTITUTION,
      friction: m?.friction ?? DEFAULT_FRICTION,
    }
  }

  addBody(desc: BodyDesc): string {
    let id = desc.id
    if (id === undefined || id === '') {
      do {
        id = `b${this.nextBodyNum++}`
      } while (this.byId.has(id))
    } else if (this.byId.has(id)) {
      throw new Error(`duplicate body id: ${id}`)
    }
    const body = new Body(id, this.bodyList.length, { ...desc, id }, this.resolveMaterial(desc))
    this.bodyList.push(body)
    this.byId.set(id, body)
    this.emit({ type: 'bodyAdded', a: id })
    return id
  }

  removeBody(id: string): void {
    const body = this.byId.get(id)
    if (!body) return
    if (this.stepping) {
      this.deferred.push(() => this.removeBody(id))
      return
    }
    this.contactMgr.purgeBody(body)
    for (let i = this.jointList.length - 1; i >= 0; i--) {
      if (this.jointList[i].involves(body)) this.jointList.splice(i, 1)
    }
    const idx = this.bodyList.indexOf(body)
    if (idx >= 0) this.bodyList.splice(idx, 1)
    this.byId.delete(id)
    // Reindex so the solver's deterministic ordering stays dense and stable.
    // Contact keys are id-based, so surviving contacts keep their warm-start
    // impulses across a removal.
    for (let i = 0; i < this.bodyList.length; i++) this.bodyList[i].index = i
    this.emit({ type: 'bodyRemoved', a: id })
  }

  getBody(id: string): BodyState | undefined {
    return this.byId.get(id)?.state()
  }

  bodies(): BodyState[] {
    return this.bodyList.map((b) => b.state())
  }

  /** EXTENSION: the internal body objects, in deterministic order. */
  rawBodies(): Body[] {
    return this.bodyList
  }

  /** EXTENSION: internal body lookup. */
  rawBody(id: string): Body | undefined {
    return this.byId.get(id)
  }

  // -------------------------------------------------------------------------
  // Handles: fields, joints, rules
  // -------------------------------------------------------------------------

  addField(desc: FieldDesc): string {
    const handle = `field:${this.nextHandleNum++}`
    this.fieldList.push({ handle, desc })
    for (const b of this.bodyList) b.wake()
    return handle
  }

  addJoint(desc: JointDesc): string {
    const handle = `joint:${this.nextHandleNum++}`
    const a = this.byId.get(desc.a)
    if (!a) throw new Error(`joint references unknown body: ${desc.a}`)
    if (desc.kind === 'mouse') {
      const mouse = new MouseJoint(desc, a)
      mouse.handle = handle
      this.jointList.push(mouse)
      mouse.wake()
      return handle
    }
    const b = desc.b === null || desc.b === undefined ? WORLD_BODY : this.byId.get(desc.b)
    if (!b) throw new Error(`joint references unknown body: ${desc.b}`)
    const joint: Joint =
      desc.kind === 'distance' ? new DistanceJoint(desc, a, b) : new RevoluteJoint(desc, a, b)
    joint.handle = handle
    this.jointList.push(joint)
    joint.wake()
    return handle
  }

  addRule(desc: RuleDesc): string {
    const handle = `rule:${this.nextHandleNum++}`
    const id = desc.id ?? handle
    this.ruleList.push({ handle, id, desc, timer: 0, index: this.ruleList.length })
    return handle
  }

  remove(handleId: string): void {
    if (this.stepping) {
      this.deferred.push(() => this.remove(handleId))
      return
    }
    const fi = this.fieldList.findIndex((f) => f.handle === handleId)
    if (fi >= 0) {
      this.fieldList.splice(fi, 1)
      return
    }
    const ji = this.jointList.findIndex((j) => j.handle === handleId)
    if (ji >= 0) {
      this.jointList[ji].wake()
      this.jointList.splice(ji, 1)
      return
    }
    const ri = this.ruleList.findIndex((r) => r.handle === handleId)
    if (ri >= 0) {
      this.ruleList.splice(ri, 1)
      for (let i = 0; i < this.ruleList.length; i++) this.ruleList[i].index = i
    }
  }

  /** EXTENSION: move a mouse joint's target (used by the editor's grab tool). */
  setJointTarget(handle: string, target: Vec2): void {
    const j = this.jointList.find((x) => x.handle === handle)
    if (j instanceof MouseJoint) j.setTarget(target)
  }

  /** EXTENSION: live joint list (for rendering and the UI). */
  rawJoints(): Joint[] {
    return this.jointList
  }

  /** EXTENSION: live field list. */
  rawFields(): FieldHandle[] {
    return this.fieldList
  }

  /** EXTENSION: live rule list. */
  rawRules(): Array<{ handle: string; id: string; desc: RuleDesc }> {
    return this.ruleList
  }

  /** EXTENSION: live contacts (for the debug overlay). */
  rawContacts(): Contact[] {
    return this.contactMgr.active
  }

  /** EXTENSION: broadphase grid info (for the debug overlay). */
  broadphaseInfo(): { cellSize: number; cells: Array<{ x: number; y: number }> } {
    return { cellSize: this.broadphase.cellSize, cells: this.broadphase.debugCells }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  on(event: EventName, cb: (e: SimEvent) => void): () => void {
    let arr = this.listeners.get(event)
    if (!arr) {
      arr = []
      this.listeners.set(event, arr)
    }
    arr.push(cb)
    return () => {
      const list = this.listeners.get(event)
      if (!list) return
      const i = list.indexOf(cb)
      if (i >= 0) list.splice(i, 1)
    }
  }

  private emit(e: SimEvent): void {
    const arr = this.listeners.get(e.type)
    if (!arr || arr.length === 0) return
    for (const cb of arr.slice()) cb(e)
  }

  score(): number {
    return this.scoreValue
  }

  /** EXTENSION: set the score directly (used by the scene loader). */
  setScore(v: number): void {
    this.scoreValue = v
  }

  stats(): WorldStats {
    // Count every touching non-sensor pair, including pairs that are asleep
    // (those are skipped by the solver but are still real contacts).
    let contactCount = 0
    for (const c of this.contactMgr.contacts.values()) {
      if (c.touching && !c.sensor) contactCount++
    }
    return {
      bodyCount: this.bodyList.length,
      contactCount,
      steps: this.stepCount,
      stepTimeMs: this.lastStepMs,
    }
  }

  /** EXTENSION: raycast against every body. */
  raycast(origin: Vec2, direction: Vec2, maxDistance = Infinity): RaycastHit | null {
    return raycastWorld(this.bodyList, origin, direction, maxDistance)
  }

  /** EXTENSION: topmost body whose shape contains the world point. */
  bodyAtPoint(p: Vec2): Body | undefined {
    for (let i = this.bodyList.length - 1; i >= 0; i--) {
      const b = this.bodyList[i]
      if (
        p.x < b.aabb.minX ||
        p.x > b.aabb.maxX ||
        p.y < b.aabb.minY ||
        p.y > b.aabb.maxY
      )
        continue
      if (containsPoint(b, p)) return b
    }
    return undefined
  }

  // -------------------------------------------------------------------------
  // Stepping
  // -------------------------------------------------------------------------

  step(dt?: number): void {
    const t0 = now()
    const h = this.fixedTimeStep
    if (dt === undefined) {
      this.fixedStep(h)
    } else {
      // Accumulate and run whole fixed sub-steps, so a variable dt never
      // changes the integration.
      this.accumulator += dt
      let guard = 0
      while (this.accumulator >= h && guard < 8) {
        this.accumulator -= h
        this.fixedStep(h)
        guard++
      }
      if (guard === 8) this.accumulator = 0
    }
    this.lastStepMs = now() - t0
  }

  private fixedStep(h: number): void {
    // Continuous-collision sub-stepping: if any body would move further than
    // its own smallest extent this step, split the step.
    let sub = 1
    if (this.maxSubSteps > 1) {
      let worst = 0
      for (const b of this.bodyList) {
        if (b.isStatic || b.asleep) continue
        const dx = b.velocity.x * h
        const dy = b.velocity.y * h
        const ratio = Math.sqrt(dx * dx + dy * dy) / Math.max(b.minExtent, 1e-6)
        if (ratio <= 1.5 || ratio <= worst) continue
        // Only pay for sub-stepping if the swept volume actually meets
        // something: a body flying through empty space cannot tunnel.
        if (this.sweptMeetsAnything(b, dx, dy)) worst = ratio
      }
      if (worst > 1.5) sub = Math.min(Math.ceil(worst / 1.5), this.maxSubSteps)
    }
    const sh = h / sub
    for (let s = 0; s < sub; s++) this.solveStep(sh)
    this.stepCount++
  }

  private sweptMeetsAnything(b: Body, dx: number, dy: number): boolean {
    const minX = Math.min(b.aabb.minX, b.aabb.minX + dx)
    const maxX = Math.max(b.aabb.maxX, b.aabb.maxX + dx)
    const minY = Math.min(b.aabb.minY, b.aabb.minY + dy)
    const maxY = Math.max(b.aabb.maxY, b.aabb.maxY + dy)
    for (const o of this.bodyList) {
      if (o === b) continue
      if ((o.layer & b.mask) === 0 || (b.layer & o.mask) === 0) continue
      const A = o.aabb
      if (A.minX > maxX || A.maxX < minX || A.minY > maxY || A.maxY < minY) continue
      return true
    }
    return false
  }

  private solveStep(h: number): void {
    this.stepping = true
    const invH = h > 0 ? 1 / h : 0

    for (const b of this.bodyList) b.updateAABB()
    const pairs = this.broadphase.compute(this.bodyList, true)
    this.contactMgr.update(pairs)

    this.buildIslandsAndWake()

    // Integrate velocities.
    for (const b of this.bodyList) {
      if (b.isStatic || b.asleep) continue
      b.velocity.x += this.gravity.x * b.gravityScale * h
      b.velocity.y += this.gravity.y * b.gravityScale * h
    }
    if (this.fieldList.length > 0) {
      const g = Math.sqrt(this.gravity.x * this.gravity.x + this.gravity.y * this.gravity.y)
      applyFields(this.fieldList, this.bodyList, h, g)
      for (let i = this.fieldList.length - 1; i >= 0; i--) {
        if (this.fieldList[i].consumed) this.fieldList.splice(i, 1)
      }
    }

    const contacts = this.contactMgr.active
    prepareContacts(contacts, invH, true)
    for (const j of this.jointList) j.prepare(h, true)

    for (let i = 0; i < this.velocityIterations; i++) {
      for (const j of this.jointList) j.solveVelocity(h)
      solveContactVelocities(contacts)
    }
    applyRestitution(contacts)
    storeImpulses(contacts)

    // Integrate positions.
    for (const b of this.bodyList) {
      if (b.isStatic || b.asleep) continue
      let dx = b.velocity.x * h
      let dy = b.velocity.y * h
      const trans = Math.sqrt(dx * dx + dy * dy)
      if (trans > MAX_TRANSLATION) {
        const s = MAX_TRANSLATION / trans
        dx *= s
        dy *= s
        b.velocity.x *= s
        b.velocity.y *= s
      }
      let dAngle = b.angularVelocity * h
      if (Math.abs(dAngle) > MAX_ROTATION) {
        const s = MAX_ROTATION / Math.abs(dAngle)
        dAngle *= s
        b.angularVelocity *= s
      }
      // Conservative advancement for very fast bodies: never translate past
      // the first thing in the way. The contact is then resolved next step
      // (speculative contacts make that a touching pair, not a jump).
      const motion = Math.sqrt(dx * dx + dy * dy)
      if (motion > 0.5 * b.minExtent) {
        const reach = b.extentAlong(dx / motion, dy / motion)
        const hit = raycastWorld(
          this.bodyList,
          b.worldCenter,
          { x: dx, y: dy },
          motion + reach,
          (o) =>
            o !== b && !o.isSensor && (o.layer & b.mask) !== 0 && (b.layer & o.mask) !== 0,
        )
        if (hit) {
          const allowed = hit.fraction - reach - LINEAR_SLOP
          if (allowed < motion) {
            const s = Math.max(allowed, 0) / motion
            dx *= s
            dy *= s
          }
        }
      }
      b.worldCenter.x += dx
      b.worldCenter.y += dy
      b.angle += dAngle
    }

    for (let i = 0; i < this.positionIterations; i++) {
      const minSep = solveContactPositions(contacts)
      let jointsOk = true
      for (const j of this.jointList) if (!j.solvePosition()) jointsOk = false
      if (minSep >= -3 * LINEAR_SLOP && jointsOk) break
    }

    for (const b of this.bodyList) {
      if (b.isStatic) continue
      b.syncPositionFromCenter()
      b.updateAABB()
    }

    this.updateSleep(h)
    this.flushContactEvents()
    this.evaluateRules(h)
    this.updateLifetimes(h)

    this.breakJoints()

    this.time += h
    this.stepping = false
    if (this.deferred.length > 0) {
      const d = this.deferred.slice()
      this.deferred.length = 0
      for (const fn of d) fn()
    }
  }

  // -------------------------------------------------------------------------
  // Islands and sleeping
  // -------------------------------------------------------------------------

  private parent: number[] = []

  private find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]]
      i = this.parent[i]
    }
    return i
  }

  private union(i: number, j: number): void {
    const a = this.find(i)
    const b = this.find(j)
    if (a !== b) this.parent[Math.max(a, b)] = Math.min(a, b)
  }

  /**
   * Group connected dynamic bodies, then wake every body in an island that
   * contains an awake body (so a sleeping pile reacts when something lands
   * on it).
   */
  private buildIslandsAndWake(): void {
    const n = this.bodyList.length
    this.parent.length = n
    for (let i = 0; i < n; i++) this.parent[i] = i
    for (const c of this.contactMgr.contacts.values()) {
      if (!c.touching || c.sensor) continue
      if (c.a.isStatic || c.b.isStatic) continue
      this.union(c.a.index, c.b.index)
    }
    for (const j of this.jointList) {
      if (j.a.isStatic || j.b.isStatic || j.a.index < 0 || j.b.index < 0) continue
      this.union(j.a.index, j.b.index)
    }
    const awake = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const b = this.bodyList[i]
      b.island = this.find(i)
      if (!b.isStatic && !b.asleep) awake[b.island] = 1
    }
    for (let i = 0; i < n; i++) {
      const b = this.bodyList[i]
      if (b.isStatic) continue
      if (b.asleep && awake[b.island]) b.wake()
    }
  }

  private updateSleep(h: number): void {
    const n = this.bodyList.length
    if (!this.allowSleep) {
      for (const b of this.bodyList) b.sleepTime = 0
      return
    }
    const islandTime = new Map<number, number>()
    for (let i = 0; i < n; i++) {
      const b = this.bodyList[i]
      if (b.isStatic) continue
      if (
        b.neverSleep ||
        Math.sqrt(b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y) > SLEEP_LINEAR ||
        Math.abs(b.angularVelocity) > SLEEP_ANGULAR
      ) {
        b.sleepTime = 0
      } else if (!b.asleep) {
        b.sleepTime += h
      }
      const cur = islandTime.get(b.island)
      islandTime.set(b.island, cur === undefined ? b.sleepTime : Math.min(cur, b.sleepTime))
    }
    for (let i = 0; i < n; i++) {
      const b = this.bodyList[i]
      if (b.isStatic || b.asleep) continue
      const t = islandTime.get(b.island) ?? 0
      if (t >= SLEEP_TIME) b.sleep()
    }
  }

  // -------------------------------------------------------------------------
  // Contact / sensor events
  // -------------------------------------------------------------------------

  private pendingContactEvents: Array<{
    a: string
    b: string
    point: Vec2
    normal: Vec2
    impulse: number
    tagsA: string[]
    tagsB: string[]
  }> = []

  private pendingSensorEvents: Array<{ sensor: Body; other: Body; enter: boolean }> = []

  private flushContactEvents(): void {
    this.pendingContactEvents.length = 0
    this.pendingSensorEvents.length = 0
    const wm = emptyWorldManifold()

    for (const c of this.contactMgr.beganThisStep) {
      if (!c.manifold || c.points.length === 0) continue
      this.contactMgr.world(c, wm)
      let impulse = 0
      for (const p of c.points) impulse += p.normalImpulse
      const rec = {
        a: c.a.id,
        b: c.b.id,
        point: { x: wm.points[0].x, y: wm.points[0].y },
        normal: { x: wm.normal.x, y: wm.normal.y },
        impulse,
        tagsA: c.a.tags,
        tagsB: c.b.tags,
      }
      this.pendingContactEvents.push(rec)
      this.emit({
        type: 'contactBegin',
        a: rec.a,
        b: rec.b,
        point: rec.point,
        normal: rec.normal,
        impulse,
      })
    }
    for (const e of this.contactMgr.endedThisStep) {
      this.emit({ type: 'contactEnd', a: e.a, b: e.b })
    }
    for (const e of this.contactMgr.sensorBegan) {
      this.pendingSensorEvents.push({ sensor: e.sensor, other: e.other, enter: true })
      this.emit({ type: 'sensorEnter', a: e.sensor.id, b: e.other.id })
    }
    for (const e of this.contactMgr.sensorEnded) {
      this.pendingSensorEvents.push({ sensor: e.sensor, other: e.other, enter: false })
      this.emit({ type: 'sensorExit', a: e.sensor.id, b: e.other.id })
    }
  }

  // -------------------------------------------------------------------------
  // Rules
  // -------------------------------------------------------------------------

  private evaluateRules(h: number): void {
    if (this.ruleList.length === 0) return
    const pending: PendingAction[] = []

    for (const rule of this.ruleList) {
      const when = rule.desc.when
      if (when.event === 'interval') {
        const period = Math.max(when.everySeconds, 1e-6)
        rule.timer += h
        let fires = 0
        while (rule.timer >= period && fires < 64) {
          rule.timer -= period
          fires++
          this.emit({ type: 'ruleFired', ruleId: rule.id })
          for (const action of rule.desc.then) pending.push({ action, ruleId: rule.id })
        }
        continue
      }
      if (when.event === 'contact') {
        for (const e of this.pendingContactEvents) {
          const direct = e.tagsA.includes(when.a) && e.tagsB.includes(when.b)
          const swapped = e.tagsB.includes(when.a) && e.tagsA.includes(when.b)
          if (!direct && !swapped) continue
          const bodyA = this.byId.get(direct ? e.a : e.b)
          const bodyB = this.byId.get(direct ? e.b : e.a)
          this.emit({
            type: 'ruleFired',
            ruleId: rule.id,
            a: bodyA?.id,
            b: bodyB?.id,
            point: e.point,
            normal: e.normal,
          })
          for (const action of rule.desc.then) {
            pending.push({ action, ruleId: rule.id, a: bodyA, b: bodyB, point: e.point })
          }
        }
        continue
      }
      // sensor
      for (const e of this.pendingSensorEvents) {
        if (!e.enter) continue
        if (!e.sensor.tags.includes(when.a)) continue
        if (!e.other.tags.includes(when.b)) continue
        this.emit({ type: 'ruleFired', ruleId: rule.id, a: e.sensor.id, b: e.other.id })
        for (const action of rule.desc.then) {
          pending.push({
            action,
            ruleId: rule.id,
            a: e.sensor,
            b: e.other,
            point: { x: e.other.worldCenter.x, y: e.other.worldCenter.y },
          })
        }
      }
    }

    for (const p of pending) this.runAction(p)
  }

  private runAction(p: PendingAction): void {
    const action = p.action
    const target = (t: 'a' | 'b'): Body | undefined => (t === 'a' ? p.a : p.b)
    switch (action.do) {
      case 'score':
        this.scoreValue += action.amount
        break
      case 'emit':
        this.emit({ type: 'emit', name: action.name, ruleId: p.ruleId, a: p.a?.id, b: p.b?.id })
        break
      case 'destroy': {
        const body = target(action.target)
        if (body && this.byId.has(body.id)) this.removeBody(body.id)
        break
      }
      case 'applyImpulse': {
        const body = target(action.target)
        if (body && !body.isStatic) {
          body.wake()
          body.velocity.x += action.impulse.x * body.invMass
          body.velocity.y += action.impulse.y * body.invMass
        }
        break
      }
      case 'setMaterial': {
        const body = target(action.target)
        const mat = this.materials[action.material]
        if (body && mat) {
          body.material = action.material
          if (mat.density !== undefined && body.density !== mat.density) {
            body.density = mat.density
            body.resetMass()
          }
          if (mat.restitution !== undefined) body.restitution = mat.restitution
          if (mat.friction !== undefined) body.friction = mat.friction
          body.desc = { ...body.desc, material: action.material }
        }
        break
      }
      case 'spawn': {
        const at = action.at ?? 'contact'
        let pos: Vec2 | undefined
        if (at === 'contact') pos = p.point
        else pos = target(at)?.position
        const desc: BodyDesc = { ...action.body }
        if (pos) {
          // `at` anchors the spawn; the descriptor's own position is the
          // offset from that anchor.
          desc.position = {
            x: pos.x + (desc.position?.x ?? 0),
            y: pos.y + (desc.position?.y ?? 0),
          }
        }
        // Spawned bodies never reuse an explicit id (it would collide on the
        // second firing); the world assigns a fresh one.
        delete desc.id
        this.addBody(desc)
        break
      }
    }
  }

  private updateLifetimes(h: number): void {
    for (let i = this.bodyList.length - 1; i >= 0; i--) {
      const b = this.bodyList[i]
      b.age += h
      if (b.lifetime !== undefined && b.age >= b.lifetime) this.removeBody(b.id)
    }
  }

  private breakJoints(): void {
    for (let i = this.jointList.length - 1; i >= 0; i--) {
      const j = this.jointList[i]
      if (j.breakImpulse === undefined) continue
      if (j.totalImpulse() > j.breakImpulse) {
        j.wake()
        this.jointList.splice(i, 1)
      }
    }
  }

  // -------------------------------------------------------------------------
  // Serialization
  // -------------------------------------------------------------------------

  serialize(): Scene {
    const bodies: BodyDesc[] = this.bodyList.map((b) => {
      const d: BodyDesc = {
        ...b.desc,
        id: b.id,
        shape: b.desc.shape,
        position: { x: b.position.x, y: b.position.y },
        angle: b.angle,
        velocity: { x: b.velocity.x, y: b.velocity.y },
        angularVelocity: b.angularVelocity,
      }
      if (b.isStatic) d.static = true
      else delete d.static
      if (b.isSensor) d.sensor = true
      d.density = b.density
      d.restitution = b.restitution
      d.friction = b.friction
      if (b.tags.length > 0) d.tags = [...b.tags]
      else delete d.tags
      if (b.material !== undefined) d.material = b.material
      return d
    })

    const persistentJoints = this.jointList.filter((j) => !(j instanceof MouseJoint))
    const joints: JointDesc[] = persistentJoints.map((j) => {
      if (j instanceof DistanceJoint) {
        const base = j.desc as Extract<JointDesc, { kind: 'distance' }>
        return {
          ...base,
          kind: 'distance',
          a: j.a.id,
          b: j.b === WORLD_BODY ? null : j.b.id,
          anchorA: toWorld(j.localAnchorA, j.a.position, j.a.angle),
          anchorB: toWorld(j.localAnchorB, j.b.position, j.b.angle),
          length: j.length,
          ...(j.stiffness > 0 ? { stiffness: j.stiffness, damping: j.damping } : {}),
        }
      }
      const r = j as RevoluteJoint
      const base = r.desc as Extract<JointDesc, { kind: 'revolute' }>
      return {
        ...base,
        kind: 'revolute',
        a: r.a.id,
        b: r.b === WORLD_BODY ? null : r.b.id,
        anchor: toWorld(r.localAnchorA, r.a.position, r.a.angle),
        anchorA: toWorld(r.localAnchorA, r.a.position, r.a.angle),
        anchorB: toWorld(r.localAnchorB, r.b.position, r.b.angle),
        referenceAngle: r.referenceAngle,
      }
    })

    const contacts: NonNullable<Scene['runtime']>['contacts'] = []
    for (const c of this.contactMgr.contacts.values()) {
      // Touching sensor pairs carry no impulses but must be restored, or a
      // reloaded scene fires sensorEnter again for bodies already inside.
      if (!c.touching && c.warm.size === 0) continue
      const points = [...c.warm.entries()].map(([id, imp]) => ({
        id,
        normalImpulse: imp.n,
        tangentImpulse: imp.t,
      }))
      contacts.push({ a: c.a.id, b: c.b.id, si: c.si, sj: c.sj, touching: c.touching, points })
    }

    return {
      version: 1,
      name: this.name,
      world: {
        gravity: { x: this.gravity.x, y: this.gravity.y },
        fixedTimeStep: this.fixedTimeStep,
        seed: this.seed,
        velocityIterations: this.velocityIterations,
        positionIterations: this.positionIterations,
        allowSleep: this.allowSleep,
        maxSubSteps: this.maxSubSteps,
      },
      materials: JSON.parse(JSON.stringify(this.materials)),
      bodies,
      fields: this.fieldList.map((f) => JSON.parse(JSON.stringify(f.desc))),
      joints,
      rules: this.ruleList.map((r) => ({ ...r.desc, id: r.id })),
      runtime: {
        steps: this.stepCount,
        score: this.scoreValue,
        accumulator: this.accumulator,
        time: this.time,
        nextId: this.nextBodyNum,
        rngState: this.rng.state,
        bodies: this.bodyList.map((b) => ({
          id: b.id,
          asleep: b.asleep,
          sleepTime: b.sleepTime,
          age: b.age,
        })),
        contacts,
        joints: persistentJoints.map((j, i) => ({ index: i, ...j.saveState() })),
        ruleTimers: this.ruleList.map((r, i) => ({ index: i, timer: r.timer })),
      },
    }
  }

  /** Restore the runtime block produced by serialize(). */
  applyRuntime(rt: NonNullable<Scene['runtime']>): void {
    if (!rt) return
    this.stepCount = rt.steps ?? 0
    this.scoreValue = rt.score ?? 0
    this.accumulator = rt.accumulator ?? 0
    this.time = rt.time ?? 0
    if (rt.nextId !== undefined) this.nextBodyNum = rt.nextId
    if (rt.rngState !== undefined) this.rng.state = rt.rngState
    for (const bs of rt.bodies ?? []) {
      const b = this.byId.get(bs.id)
      if (!b) continue
      b.asleep = bs.asleep === true
      b.sleepTime = bs.sleepTime ?? 0
      b.age = bs.age ?? 0
    }
    for (const js of rt.joints ?? []) {
      const j = this.jointList[js.index]
      if (j) j.loadState(js as unknown as Record<string, number>)
    }
    for (const rs of rt.ruleTimers ?? []) {
      const r = this.ruleList[rs.index]
      if (r) r.timer = rs.timer
    }
    for (const cs of rt.contacts ?? []) {
      const a = this.byId.get(cs.a)
      const b = this.byId.get(cs.b)
      if (!a || !b) continue
      const c = new Contact(a, b, cs.si, cs.sj)
      c.touching = cs.touching !== false
      for (const p of cs.points) {
        c.warm.set(p.id, { n: p.normalImpulse, t: p.tangentImpulse })
      }
      this.contactMgr.contacts.set(c.key, c)
    }
  }
}

function containsPoint(b: Body, p: Vec2): boolean {
  for (const s of b.shapes) {
    if (s.kind === 'circle') {
      const c = toWorld(s.center, b.position, b.angle)
      const dx = p.x - c.x
      const dy = p.y - c.y
      if (dx * dx + dy * dy <= s.radius * s.radius) return true
      continue
    }
    let inside = true
    for (let i = 0; i < s.verts.length; i++) {
      const vw = toWorld(s.verts[i], b.position, b.angle)
      const n = s.normals[i]
      const nx = Math.cos(b.angle) * n.x - Math.sin(b.angle) * n.y
      const ny = Math.sin(b.angle) * n.x + Math.cos(b.angle) * n.y
      if ((p.x - vw.x) * nx + (p.y - vw.y) * ny > 0) {
        inside = false
        break
      }
    }
    if (inside) return true
  }
  return false
}
