import type { Body } from './body.ts'
import { canCollide, type Pair } from './broadphase.ts'
import {
  collideShapes,
  emptyWorldManifold,
  LINEAR_SLOP,
  worldManifold as wmFn,
  type Manifold,
  type WorldManifold,
} from './collide.ts'
import { rotate, toWorld } from './math.ts'
import type { Vec2 } from './types.ts'

const MAX_LINEAR_CORRECTION = 0.2
const BAUMGARTE = 0.2
const RESTITUTION_THRESHOLD = 1.0

export interface ContactPointState {
  id: number
  /** anchor from body A's centre of mass */
  rAx: number
  rAy: number
  rBx: number
  rBy: number
  separation: number
  normalImpulse: number
  tangentImpulse: number
  normalMass: number
  tangentMass: number
  /** speculative term only: the closing speed this point may still allow */
  velocityBias: number
  /** approach speed measured before the solve, used for restitution */
  relativeVelocity: number
  /** largest normal impulse this point carried during the solve */
  maxNormalImpulse: number
  point: Vec2
}

export class Contact {
  a: Body
  b: Body
  si: number
  sj: number
  manifold: Manifold | null = null
  points: ContactPointState[] = []
  touching = false
  /** true when this pair is sensor-only (never solved) */
  sensor: boolean
  /** disabled by a one-way platform for the current step */
  disabled = false
  /**
   * Once a one-way platform has let a body start passing through, it must keep
   * letting it through until the shapes separate: halfway through, the deepest
   * separating axis flips and the platform would otherwise turn solid around
   * the body.
   */
  passingThrough = false
  friction = 0
  restitution = 0
  tangentSpeed = 0
  normal: Vec2 = { x: 0, y: 0 }
  /** 2x2 normal-direction system for the block solver */
  k11 = 0
  k12 = 0
  k22 = 0
  im11 = 0
  im12 = 0
  im22 = 0
  blockSolve = false
  /** persisted warm-start impulses keyed by manifold point id */
  warm = new Map<number, { n: number; t: number }>()

  constructor(a: Body, b: Body, si: number, sj: number) {
    this.a = a
    this.b = b
    this.si = si
    this.sj = sj
    this.sensor = a.isSensor || b.isSensor
  }

  get key(): string {
    return contactKey(this.a.id, this.b.id, this.si, this.sj)
  }
}

export const contactKey = (ia: string, ib: string, si: number, sj: number): string =>
  `${ia}:${si}|${ib}:${sj}`

export const mixFriction = (a: number, b: number): number => Math.sqrt(a * b)
export const mixRestitution = (a: number, b: number): number => Math.max(a, b)

export interface ContactEventRecord {
  contact: Contact
  point: Vec2
  normal: Vec2
  impulse: number
}

/**
 * Owns the persistent contact set. Contacts survive across steps so warm-start
 * impulses and begin/end event edges are correct.
 */
export class ContactManager {
  contacts = new Map<string, Contact>()
  /** ordered list rebuilt every step; the solver only ever walks this */
  active: Contact[] = []
  beganThisStep: Contact[] = []
  endedThisStep: Array<{ a: string; b: string }> = []
  sensorBegan: Array<{ sensor: Body; other: Body }> = []
  sensorEnded: Array<{ sensor: Body; other: Body }> = []
  private wm: WorldManifold = emptyWorldManifold()

  reset(): void {
    this.contacts.clear()
    this.active.length = 0
  }

  /** Drop every contact referencing `body` (emitting no events). */
  purgeBody(body: Body): void {
    for (const [k, c] of this.contacts) {
      if (c.a === body || c.b === body) this.contacts.delete(k)
    }
  }

  /**
   * Refresh the contact set from broadphase pairs and run the narrowphase.
   * Fills beganThisStep / endedThisStep / sensor transition lists.
   */
  update(pairs: Pair[]): void {
    this.beganThisStep.length = 0
    this.endedThisStep.length = 0
    this.sensorBegan.length = 0
    this.sensorEnded.length = 0

    const seen = new Set<string>()

    for (const pair of pairs) {
      const a = pair.a
      const b = pair.b
      for (let si = 0; si < a.shapes.length; si++) {
        for (let sj = 0; sj < b.shapes.length; sj++) {
          const k = contactKey(a.id, b.id, si, sj)
          seen.add(k)
          let c = this.contacts.get(k)
          if (!c) {
            c = new Contact(a, b, si, sj)
            this.contacts.set(k, c)
          }
          this.narrow(c)
        }
      }
    }

    // Contacts whose pair vanished: keep the ones between dormant bodies so
    // nothing spuriously "ends" just because sleeping bodies skip broadphase.
    for (const [k, c] of this.contacts) {
      if (seen.has(k)) continue
      if (!canCollide(c.a, c.b) && c.touching) continue
      if (c.touching) this.endContact(c)
      this.contacts.delete(k)
    }

    this.active.length = 0
    for (const c of this.contacts.values()) {
      // A pair of dormant bodies keeps its contact but is never solved.
      if (c.touching && !c.sensor && !c.disabled && canCollide(c.a, c.b)) this.active.push(c)
    }
    // Deterministic solver order, independent of map iteration.
    this.active.sort(
      (x, y) => x.a.index - y.a.index || x.b.index - y.b.index || x.si - y.si || x.sj - y.sj,
    )
  }

  private endContact(c: Contact): void {
    c.touching = false
    c.points.length = 0
    c.warm.clear()
    if (c.sensor) {
      const sensor = c.a.isSensor ? c.a : c.b
      const other = c.a.isSensor ? c.b : c.a
      this.sensorEnded.push({ sensor, other })
    } else {
      this.endedThisStep.push({ a: c.a.id, b: c.b.id })
    }
  }

  private narrow(c: Contact): void {
    const a = c.a
    const b = c.b
    const sa = a.shapes[c.si]
    const sb = b.shapes[c.sj]
    const mf = collideShapes(
      sa,
      { position: a.position, angle: a.angle },
      sb,
      { position: b.position, angle: b.angle },
    )
    c.manifold = mf
    c.disabled = false

    if (!mf) {
      c.passingThrough = false
      if (c.touching) this.endContact(c)
      return
    }

    const wm = worldFor(c, this.wm)
    if (c.sensor) {
      // Sensors require real overlap, not a speculative near-miss.
      const overlapping = wm.separations.some((s) => s <= 0)
      if (overlapping && !c.touching) {
        c.touching = true
        const sensor = a.isSensor ? a : b
        const other = a.isSensor ? b : a
        this.sensorBegan.push({ sensor, other })
      } else if (!overlapping && c.touching) {
        this.endContact(c)
      }
      return
    }

    // One-way platforms: a contact whose normal points the wrong way is
    // treated as absent, so it neither solves nor reports a begin event (and
    // reports an end if it was touching a moment ago).
    if (a.oneWay && wm.normal.x * a.oneWay.x + wm.normal.y * a.oneWay.y < 0.05) c.disabled = true
    if (b.oneWay && -(wm.normal.x * b.oneWay.x + wm.normal.y * b.oneWay.y) < 0.05) c.disabled = true
    if (c.passingThrough && (a.oneWay || b.oneWay)) c.disabled = true
    if (c.disabled) {
      c.passingThrough = true
      if (c.touching) this.endContact(c)
      c.manifold = null
      return
    }

    c.friction = mixFriction(a.friction, b.friction)
    c.restitution = mixRestitution(a.restitution, b.restitution)
    c.tangentSpeed = a.surfaceVelocity !== 0 ? a.surfaceVelocity : -b.surfaceVelocity
    c.normal = { x: wm.normal.x, y: wm.normal.y }

    const wasTouching = c.touching
    c.touching = true

    // Rebuild solver points, carrying warm-start impulses by feature id.
    const next: ContactPointState[] = []
    for (let i = 0; i < mf.points.length; i++) {
      const id = mf.points[i].id
      const old = c.warm.get(id)
      next.push({
        id,
        rAx: wm.points[i].x - a.worldCenter.x,
        rAy: wm.points[i].y - a.worldCenter.y,
        rBx: wm.points[i].x - b.worldCenter.x,
        rBy: wm.points[i].y - b.worldCenter.y,
        separation: wm.separations[i],
        normalImpulse: old ? old.n : 0,
        tangentImpulse: old ? old.t : 0,
        normalMass: 0,
        tangentMass: 0,
        velocityBias: 0,
        relativeVelocity: 0,
        maxNormalImpulse: 0,
        point: { x: wm.points[i].x, y: wm.points[i].y },
      })
    }
    c.points = next
    if (!wasTouching) this.beganThisStep.push(c)
  }

  /** World-space manifold of a contact for the current transforms. */
  world(c: Contact, out: WorldManifold = emptyWorldManifold()): WorldManifold {
    return worldFor(c, out)
  }
}

function worldFor(c: Contact, out: WorldManifold): WorldManifold {
  const mf = c.manifold!
  const sa = c.a.shapes[c.si]
  const sb = c.b.shapes[c.sj]
  return wmFn(
    mf,
    { position: c.a.position, angle: c.a.angle },
    sa.radius,
    { position: c.b.position, angle: c.b.angle },
    sb.radius,
    out,
  )
}

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------

export function prepareContacts(contacts: Contact[], invDt: number, warmStart: boolean): void {
  for (const c of contacts) {
    const a = c.a
    const b = c.b
    const n = c.normal
    const tx = n.y
    const ty = -n.x
    for (const p of c.points) {
      const rnA = p.rAx * n.y - p.rAy * n.x
      const rnB = p.rBx * n.y - p.rBy * n.x
      const kNormal = a.invMass + b.invMass + a.invInertia * rnA * rnA + b.invInertia * rnB * rnB
      p.normalMass = kNormal > 0 ? 1 / kNormal : 0
      const rtA = p.rAx * ty - p.rAy * tx
      const rtB = p.rBx * ty - p.rBy * tx
      const kTangent = a.invMass + b.invMass + a.invInertia * rtA * rtA + b.invInertia * rtB * rtB
      p.tangentMass = kTangent > 0 ? 1 / kTangent : 0

      // Relative normal velocity at the contact point.
      const vax = a.velocity.x - a.angularVelocity * p.rAy
      const vay = a.velocity.y + a.angularVelocity * p.rAx
      const vbx = b.velocity.x - b.angularVelocity * p.rBy
      const vby = b.velocity.y + b.angularVelocity * p.rBx
      const vRel = (vbx - vax) * n.x + (vby - vay) * n.y

      // Speculative contact: allow closing only fast enough to just touch.
      // Restitution is NOT folded in here - a fast body is usually stopped by
      // the speculative constraint (or by the continuous-collision clamp)
      // before it ever penetrates, and bouncing off the approach speed
      // measured at that moment would lose the bounce entirely. It is applied
      // after the solve instead, from the speed recorded here.
      p.velocityBias = p.separation > 0 ? -p.separation * invDt : 0
      p.relativeVelocity = vRel
      p.maxNormalImpulse = 0

      if (!warmStart) {
        p.normalImpulse = 0
        p.tangentImpulse = 0
      }
    }

    // Two-point manifolds are solved as a 2x2 block. Solving them one point at
    // a time makes the impulses asymmetric, which shows up as slow rocking and
    // eventual collapse in tall stacks.
    c.blockSolve = false
    if (c.points.length === 2) {
      const p1 = c.points[0]
      const p2 = c.points[1]
      const rn1A = p1.rAx * n.y - p1.rAy * n.x
      const rn1B = p1.rBx * n.y - p1.rBy * n.x
      const rn2A = p2.rAx * n.y - p2.rAy * n.x
      const rn2B = p2.rBx * n.y - p2.rBy * n.x
      const k11 = a.invMass + b.invMass + a.invInertia * rn1A * rn1A + b.invInertia * rn1B * rn1B
      const k22 = a.invMass + b.invMass + a.invInertia * rn2A * rn2A + b.invInertia * rn2B * rn2B
      const k12 = a.invMass + b.invMass + a.invInertia * rn1A * rn2A + b.invInertia * rn1B * rn2B
      const det = k11 * k22 - k12 * k12
      // Reject ill-conditioned systems (nearly parallel constraints).
      if (k11 * k11 < 1000 * det) {
        c.k11 = k11
        c.k12 = k12
        c.k22 = k22
        const invDet = 1 / det
        c.im11 = invDet * k22
        c.im12 = -invDet * k12
        c.im22 = invDet * k11
        c.blockSolve = true
      }
    }

  }

  // Warm starting runs as a second pass: applying stored impulses while still
  // measuring relative velocities would let one contact's warm-start impulse
  // pollute its neighbour's restitution target (which, in a tall stack, is
  // enough to pump energy in until the stack explodes).
  if (!warmStart) return
  for (const c of contacts) {
    const a = c.a
    const b = c.b
    const n = c.normal
    const tx = n.y
    const ty = -n.x
    for (const p of c.points) {
      const px = p.normalImpulse * n.x + p.tangentImpulse * tx
      const py = p.normalImpulse * n.y + p.tangentImpulse * ty
      a.velocity.x -= a.invMass * px
      a.velocity.y -= a.invMass * py
      a.angularVelocity -= a.invInertia * (p.rAx * py - p.rAy * px)
      b.velocity.x += b.invMass * px
      b.velocity.y += b.invMass * py
      b.angularVelocity += b.invInertia * (p.rBx * py - p.rBy * px)
    }
  }
}

export function solveContactVelocities(contacts: Contact[]): void {
  for (const c of contacts) {
    const a = c.a
    const b = c.b
    const n = c.normal
    const tx = n.y
    const ty = -n.x
    const maxFrictionScale = c.friction

    // Friction first (Box2D ordering: normal impulses then dominate).
    for (const p of c.points) {
      const vax = a.velocity.x - a.angularVelocity * p.rAy
      const vay = a.velocity.y + a.angularVelocity * p.rAx
      const vbx = b.velocity.x - b.angularVelocity * p.rBy
      const vby = b.velocity.y + b.angularVelocity * p.rBx
      const vt = (vbx - vax) * tx + (vby - vay) * ty - c.tangentSpeed
      let lambda = -p.tangentMass * vt
      const maxF = maxFrictionScale * p.normalImpulse
      const newImpulse = Math.min(Math.max(p.tangentImpulse + lambda, -maxF), maxF)
      lambda = newImpulse - p.tangentImpulse
      p.tangentImpulse = newImpulse
      const px = lambda * tx
      const py = lambda * ty
      a.velocity.x -= a.invMass * px
      a.velocity.y -= a.invMass * py
      a.angularVelocity -= a.invInertia * (p.rAx * py - p.rAy * px)
      b.velocity.x += b.invMass * px
      b.velocity.y += b.invMass * py
      b.angularVelocity += b.invInertia * (p.rBx * py - p.rBy * px)
    }

    if (c.blockSolve) {
      solveNormalBlock(c)
      continue
    }

    for (const p of c.points) {
      const vax = a.velocity.x - a.angularVelocity * p.rAy
      const vay = a.velocity.y + a.angularVelocity * p.rAx
      const vbx = b.velocity.x - b.angularVelocity * p.rBy
      const vby = b.velocity.y + b.angularVelocity * p.rBx
      const vn = (vbx - vax) * n.x + (vby - vay) * n.y
      let lambda = -p.normalMass * (vn - p.velocityBias)
      const newImpulse = Math.max(p.normalImpulse + lambda, 0)
      lambda = newImpulse - p.normalImpulse
      p.normalImpulse = newImpulse
      if (newImpulse > p.maxNormalImpulse) p.maxNormalImpulse = newImpulse
      const px = lambda * n.x
      const py = lambda * n.y
      a.velocity.x -= a.invMass * px
      a.velocity.y -= a.invMass * py
      a.angularVelocity -= a.invInertia * (p.rAx * py - p.rAy * px)
      b.velocity.x += b.invMass * px
      b.velocity.y += b.invMass * py
      b.angularVelocity += b.invInertia * (p.rBx * py - p.rBy * px)
    }
  }
}

/**
 * Exact 2x2 LCP solve for a two-point manifold (Erin Catto's block solver):
 * try the interior solution first, then each boundary case, then the all-zero
 * case, accepting the first that satisfies the complementarity conditions.
 */
function solveNormalBlock(c: Contact): void {
  const a = c.a
  const b = c.b
  const n = c.normal
  const p1 = c.points[0]
  const p2 = c.points[1]
  const a1 = p1.normalImpulse
  const a2 = p2.normalImpulse

  const vax1 = a.velocity.x - a.angularVelocity * p1.rAy
  const vay1 = a.velocity.y + a.angularVelocity * p1.rAx
  const vbx1 = b.velocity.x - b.angularVelocity * p1.rBy
  const vby1 = b.velocity.y + b.angularVelocity * p1.rBx
  const vax2 = a.velocity.x - a.angularVelocity * p2.rAy
  const vay2 = a.velocity.y + a.angularVelocity * p2.rAx
  const vbx2 = b.velocity.x - b.angularVelocity * p2.rBy
  const vby2 = b.velocity.y + b.angularVelocity * p2.rBx
  let vn1 = (vbx1 - vax1) * n.x + (vby1 - vay1) * n.y
  let vn2 = (vbx2 - vax2) * n.x + (vby2 - vay2) * n.y

  // b = Vn - Vbias - K * a
  const b1 = vn1 - p1.velocityBias - (c.k11 * a1 + c.k12 * a2)
  const b2 = vn2 - p2.velocityBias - (c.k12 * a1 + c.k22 * a2)

  let x1 = 0
  let x2 = 0
  let accepted = false

  // Case 1: both points active.
  x1 = -(c.im11 * b1 + c.im12 * b2)
  x2 = -(c.im12 * b1 + c.im22 * b2)
  if (x1 >= 0 && x2 >= 0) accepted = true

  // Case 2: only point 1 active.
  if (!accepted) {
    x1 = -p1.normalMass * b1
    x2 = 0
    vn2 = c.k12 * x1 + b2
    if (x1 >= 0 && vn2 >= 0) accepted = true
  }
  // Case 3: only point 2 active.
  if (!accepted) {
    x1 = 0
    x2 = -p2.normalMass * b2
    vn1 = c.k12 * x2 + b1
    if (x2 >= 0 && vn1 >= 0) accepted = true
  }
  // Case 4: neither point active.
  if (!accepted) {
    x1 = 0
    x2 = 0
    vn1 = b1
    vn2 = b2
    if (vn1 >= 0 && vn2 >= 0) accepted = true
  }
  if (!accepted) return

  const d1 = x1 - a1
  const d2 = x2 - a2
  const px = (d1 + d2) * n.x
  const py = (d1 + d2) * n.y
  a.velocity.x -= a.invMass * px
  a.velocity.y -= a.invMass * py
  a.angularVelocity -=
    a.invInertia *
    (p1.rAx * (d1 * n.y) - p1.rAy * (d1 * n.x) + p2.rAx * (d2 * n.y) - p2.rAy * (d2 * n.x))
  b.velocity.x += b.invMass * px
  b.velocity.y += b.invMass * py
  b.angularVelocity +=
    b.invInertia *
    (p1.rBx * (d1 * n.y) - p1.rBy * (d1 * n.x) + p2.rBx * (d2 * n.y) - p2.rBy * (d2 * n.x))
  p1.normalImpulse = x1
  p2.normalImpulse = x2
  if (x1 > p1.maxNormalImpulse) p1.maxNormalImpulse = x1
  if (x2 > p2.maxNormalImpulse) p2.maxNormalImpulse = x2
}

/**
 * Restitution pass, run once after the velocity iterations. Only points that
 * actually carried a normal impulse bounce, and they bounce off the approach
 * speed measured before the solve.
 */
export function applyRestitution(contacts: Contact[]): void {
  for (const c of contacts) {
    if (c.restitution === 0) continue
    const a = c.a
    const b = c.b
    const n = c.normal
    for (const p of c.points) {
      if (p.relativeVelocity > -RESTITUTION_THRESHOLD || p.maxNormalImpulse === 0) continue
      const vax = a.velocity.x - a.angularVelocity * p.rAy
      const vay = a.velocity.y + a.angularVelocity * p.rAx
      const vbx = b.velocity.x - b.angularVelocity * p.rBy
      const vby = b.velocity.y + b.angularVelocity * p.rBx
      const vn = (vbx - vax) * n.x + (vby - vay) * n.y
      let lambda = -p.normalMass * (vn + c.restitution * p.relativeVelocity)
      const newImpulse = Math.max(p.normalImpulse + lambda, 0)
      lambda = newImpulse - p.normalImpulse
      p.normalImpulse = newImpulse
      if (newImpulse > p.maxNormalImpulse) p.maxNormalImpulse = newImpulse
      const px = lambda * n.x
      const py = lambda * n.y
      a.velocity.x -= a.invMass * px
      a.velocity.y -= a.invMass * py
      a.angularVelocity -= a.invInertia * (p.rAx * py - p.rAy * px)
      b.velocity.x += b.invMass * px
      b.velocity.y += b.invMass * py
      b.angularVelocity += b.invInertia * (p.rBx * py - p.rBy * px)
    }
  }
}

export function storeImpulses(contacts: Contact[]): void {
  for (const c of contacts) {
    c.warm.clear()
    for (const p of c.points) c.warm.set(p.id, { n: p.normalImpulse, t: p.tangentImpulse })
  }
}

/** Recompute normal/point/separation from the *current* centres and angles. */
function positionSolverPoint(
  c: Contact,
  i: number,
  out: { nx: number; ny: number; px: number; py: number; separation: number },
): void {
  const mf = c.manifold!
  const a = c.a
  const b = c.b
  const ra = a.shapes[c.si].radius
  const rb = b.shapes[c.sj].radius
  // Reconstruct origins from centres of mass (which the position solver moves).
  const pa = originFrom(a)
  const pb = originFrom(b)
  if (mf.type === 'circles') {
    const pAw = toWorld(mf.localPoint, pa, a.angle)
    const pBw = toWorld(mf.points[0].localPoint, pb, b.angle)
    let nx = pBw.x - pAw.x
    let ny = pBw.y - pAw.y
    const l = Math.sqrt(nx * nx + ny * ny)
    if (l > 1e-12) {
      nx /= l
      ny /= l
    } else {
      nx = 0
      ny = 1
    }
    out.nx = nx
    out.ny = ny
    out.px = 0.5 * (pAw.x + ra * nx + pBw.x - rb * nx)
    out.py = 0.5 * (pAw.y + ra * ny + pBw.y - rb * ny)
    out.separation = l - ra - rb
    return
  }
  if (mf.type === 'faceA') {
    const nrm = rotate(mf.localNormal, a.angle)
    const plane = toWorld(mf.localPoint, pa, a.angle)
    const clip = toWorld(mf.points[i].localPoint, pb, b.angle)
    out.nx = nrm.x
    out.ny = nrm.y
    out.px = clip.x
    out.py = clip.y
    out.separation = (clip.x - plane.x) * nrm.x + (clip.y - plane.y) * nrm.y - ra - rb
    return
  }
  const nrm = rotate(mf.localNormal, b.angle)
  const plane = toWorld(mf.localPoint, pb, b.angle)
  const clip = toWorld(mf.points[i].localPoint, pa, a.angle)
  out.nx = -nrm.x
  out.ny = -nrm.y
  out.px = clip.x
  out.py = clip.y
  out.separation = (clip.x - plane.x) * nrm.x + (clip.y - plane.y) * nrm.y - ra - rb
}

function originFrom(body: Body): Vec2 {
  const c = Math.cos(body.angle)
  const s = Math.sin(body.angle)
  return {
    x: body.worldCenter.x - (c * body.localCenter.x - s * body.localCenter.y),
    y: body.worldCenter.y - (s * body.localCenter.x + c * body.localCenter.y),
  }
}

const psp = { nx: 0, ny: 0, px: 0, py: 0, separation: 0 }

/** One non-linear Gauss-Seidel position iteration. Returns the min separation. */
export function solveContactPositions(contacts: Contact[]): number {
  let minSeparation = 0
  for (const c of contacts) {
    const a = c.a
    const b = c.b
    for (let i = 0; i < c.points.length; i++) {
      positionSolverPoint(c, i, psp)
      const rAx = psp.px - a.worldCenter.x
      const rAy = psp.py - a.worldCenter.y
      const rBx = psp.px - b.worldCenter.x
      const rBy = psp.py - b.worldCenter.y
      if (psp.separation < minSeparation) minSeparation = psp.separation
      const cCorr = Math.min(
        Math.max(BAUMGARTE * (psp.separation + LINEAR_SLOP), -MAX_LINEAR_CORRECTION),
        0,
      )
      const rnA = rAx * psp.ny - rAy * psp.nx
      const rnB = rBx * psp.ny - rBy * psp.nx
      const k = a.invMass + b.invMass + a.invInertia * rnA * rnA + b.invInertia * rnB * rnB
      const impulse = k > 0 ? -cCorr / k : 0
      const px = impulse * psp.nx
      const py = impulse * psp.ny
      a.worldCenter.x -= a.invMass * px
      a.worldCenter.y -= a.invMass * py
      a.angle -= a.invInertia * (rAx * py - rAy * px)
      b.worldCenter.x += b.invMass * px
      b.worldCenter.y += b.invMass * py
      b.angle += b.invInertia * (rBx * py - rBy * px)
    }
  }
  return minSeparation
}
