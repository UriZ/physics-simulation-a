import { Body, DEFAULT_DENSITY, DEFAULT_FRICTION, DEFAULT_RESTITUTION } from './body.ts'
import { clamp, rotate, toLocal } from './math.ts'
import type { JointDesc, Vec2 } from './types.ts'

const ANGULAR_SLOP = (2 / 180) * Math.PI
const MAX_LINEAR_CORRECTION = 0.2
const BAUMGARTE = 0.2

/** Immovable stand-in for `b: null` (a world-space anchor). */
export const WORLD_BODY: Body = new Body(
  '__world__',
  -1,
  { shape: { kind: 'circle', radius: 1 }, position: { x: 0, y: 0 }, static: true },
  { density: DEFAULT_DENSITY, restitution: DEFAULT_RESTITUTION, friction: DEFAULT_FRICTION },
)

export abstract class Joint {
  handle = ''
  desc: JointDesc
  a: Body
  b: Body
  breakImpulse?: number
  broken = false

  constructor(desc: JointDesc, a: Body, b: Body) {
    this.desc = desc
    this.a = a
    this.b = b
    const breakable = desc as { breakImpulse?: number }
    if (breakable.breakImpulse !== undefined) this.breakImpulse = breakable.breakImpulse
  }

  /** Anchor offset from a body's centre of mass, in world space. */
  protected armFor(body: Body, localAnchor: Vec2): Vec2 {
    return rotate(
      { x: localAnchor.x - body.localCenter.x, y: localAnchor.y - body.localCenter.y },
      body.angle,
    )
  }

  abstract prepare(h: number, warmStart: boolean): void
  abstract solveVelocity(h: number): void
  /** Returns true when the joint is within tolerance. */
  abstract solvePosition(): boolean
  abstract totalImpulse(): number
  abstract saveState(): Record<string, number>
  abstract loadState(s: Record<string, number>): void

  involves(body: Body): boolean {
    return this.a === body || this.b === body
  }

  wake(): void {
    this.a.wake()
    this.b.wake()
  }
}

// ---------------------------------------------------------------------------
// Distance joint (rigid when `stiffness` is omitted, otherwise a soft spring)
// ---------------------------------------------------------------------------

export class DistanceJoint extends Joint {
  localAnchorA: Vec2
  localAnchorB: Vec2
  length: number
  stiffness: number
  damping: number
  impulse = 0
  private ux = 0
  private uy = 0
  private rA: Vec2 = { x: 0, y: 0 }
  private rB: Vec2 = { x: 0, y: 0 }
  private mass = 0
  private gamma = 0
  private bias = 0

  constructor(desc: Extract<JointDesc, { kind: 'distance' }>, a: Body, b: Body) {
    super(desc, a, b)
    const worldA = desc.anchorA ?? a.position
    const worldB = desc.anchorB ?? b.position
    this.localAnchorA = toLocal(worldA, a.position, a.angle)
    this.localAnchorB = toLocal(worldB, b.position, b.angle)
    const spanX = worldB.x - worldA.x
    const spanY = worldB.y - worldA.y
    this.length = desc.length ?? Math.sqrt(spanX * spanX + spanY * spanY)
    this.stiffness = desc.stiffness ?? 0
    this.damping = desc.damping ?? 0
  }

  override prepare(h: number, warmStart: boolean): void {
    const a = this.a
    const b = this.b
    this.rA = this.armFor(a, this.localAnchorA)
    this.rB = this.armFor(b, this.localAnchorB)
    let dx = b.worldCenter.x + this.rB.x - a.worldCenter.x - this.rA.x
    let dy = b.worldCenter.y + this.rB.y - a.worldCenter.y - this.rA.y
    const l = Math.sqrt(dx * dx + dy * dy)
    if (l > 1e-9) {
      dx /= l
      dy /= l
    } else {
      dx = 0
      dy = 0
    }
    this.ux = dx
    this.uy = dy

    const crA = this.rA.x * dy - this.rA.y * dx
    const crB = this.rB.x * dy - this.rB.y * dx
    const invMass =
      a.invMass + a.invInertia * crA * crA + b.invMass + b.invInertia * crB * crB
    const mass = invMass !== 0 ? 1 / invMass : 0
    const C = l - this.length

    if (this.stiffness > 0) {
      const omega = 2 * Math.PI * this.stiffness
      const d = 2 * mass * this.damping * omega
      const k = mass * omega * omega
      let gamma = h * (d + h * k)
      gamma = gamma !== 0 ? 1 / gamma : 0
      this.bias = C * h * k * gamma
      this.gamma = gamma
      const inv = invMass + gamma
      this.mass = inv !== 0 ? 1 / inv : 0
    } else {
      this.gamma = 0
      this.bias = 0
      this.mass = mass
    }

    if (warmStart) {
      const px = this.impulse * this.ux
      const py = this.impulse * this.uy
      applyImpulsePair(a, b, this.rA, this.rB, px, py)
    } else {
      this.impulse = 0
    }
  }

  override solveVelocity(_h: number): void {
    const a = this.a
    const b = this.b
    const vax = a.velocity.x - a.angularVelocity * this.rA.y
    const vay = a.velocity.y + a.angularVelocity * this.rA.x
    const vbx = b.velocity.x - b.angularVelocity * this.rB.y
    const vby = b.velocity.y + b.angularVelocity * this.rB.x
    const Cdot = (vbx - vax) * this.ux + (vby - vay) * this.uy
    const lambda = -this.mass * (Cdot + this.bias + this.gamma * this.impulse)
    this.impulse += lambda
    applyImpulsePair(a, b, this.rA, this.rB, lambda * this.ux, lambda * this.uy)
  }

  override solvePosition(): boolean {
    if (this.stiffness > 0) return true // soft joints do not need position correction
    const a = this.a
    const b = this.b
    const rA = this.armFor(a, this.localAnchorA)
    const rB = this.armFor(b, this.localAnchorB)
    let dx = b.worldCenter.x + rB.x - a.worldCenter.x - rA.x
    let dy = b.worldCenter.y + rB.y - a.worldCenter.y - rA.y
    const l = Math.sqrt(dx * dx + dy * dy)
    if (l < 1e-9) return true
    dx /= l
    dy /= l
    const C = clamp(l - this.length, -MAX_LINEAR_CORRECTION, MAX_LINEAR_CORRECTION)
    const crA = rA.x * dy - rA.y * dx
    const crB = rB.x * dy - rB.y * dx
    const invMass = a.invMass + a.invInertia * crA * crA + b.invMass + b.invInertia * crB * crB
    const impulse = invMass !== 0 ? -C / invMass : 0
    const px = impulse * dx
    const py = impulse * dy
    a.worldCenter.x -= a.invMass * px
    a.worldCenter.y -= a.invMass * py
    a.angle -= a.invInertia * (rA.x * py - rA.y * px)
    b.worldCenter.x += b.invMass * px
    b.worldCenter.y += b.invMass * py
    b.angle += b.invInertia * (rB.x * py - rB.y * px)
    return Math.abs(C) < 0.005
  }

  override totalImpulse(): number {
    return Math.abs(this.impulse)
  }

  override saveState(): Record<string, number> {
    return { impulse: this.impulse }
  }

  override loadState(s: Record<string, number>): void {
    this.impulse = s.impulse ?? 0
  }
}

// ---------------------------------------------------------------------------
// Revolute joint
// ---------------------------------------------------------------------------

export class RevoluteJoint extends Joint {
  localAnchorA: Vec2
  localAnchorB: Vec2
  referenceAngle: number
  motorSpeed: number
  maxMotorTorque: number
  limits?: [number, number]
  /** accumulated point-constraint impulse */
  impulseX = 0
  impulseY = 0
  motorImpulse = 0
  lowerImpulse = 0
  upperImpulse = 0
  private rA: Vec2 = { x: 0, y: 0 }
  private rB: Vec2 = { x: 0, y: 0 }
  private k00 = 0
  private k01 = 0
  private k11 = 0
  private axialMass = 0

  constructor(desc: Extract<JointDesc, { kind: 'revolute' }>, a: Body, b: Body) {
    super(desc, a, b)
    this.localAnchorA = toLocal(desc.anchorA ?? desc.anchor, a.position, a.angle)
    this.localAnchorB = toLocal(desc.anchorB ?? desc.anchor, b.position, b.angle)
    this.referenceAngle = desc.referenceAngle ?? b.angle - a.angle
    this.motorSpeed = desc.motorSpeed ?? 0
    this.maxMotorTorque = desc.maxMotorTorque ?? 0
    if (desc.limits) this.limits = [desc.limits[0], desc.limits[1]]
  }

  /** Angle of `a` relative to `b`, matching the sign convention in the spec. */
  get jointAngle(): number {
    return this.a.angle - this.b.angle + this.referenceAngle
  }

  override prepare(h: number, warmStart: boolean): void {
    const a = this.a
    const b = this.b
    this.rA = this.armFor(a, this.localAnchorA)
    this.rB = this.armFor(b, this.localAnchorB)
    const mA = a.invMass
    const mB = b.invMass
    const iA = a.invInertia
    const iB = b.invInertia
    this.k00 = mA + mB + this.rA.y * this.rA.y * iA + this.rB.y * this.rB.y * iB
    this.k01 = -this.rA.y * this.rA.x * iA - this.rB.y * this.rB.x * iB
    this.k11 = mA + mB + this.rA.x * this.rA.x * iA + this.rB.x * this.rB.x * iB
    const iSum = iA + iB
    this.axialMass = iSum > 0 ? 1 / iSum : 0
    void h

    if (warmStart) {
      applyImpulsePair(a, b, this.rA, this.rB, this.impulseX, this.impulseY)
      // Motor and limit impulses act on `a` positively (counter-clockwise).
      const axial = this.motorImpulse + this.lowerImpulse - this.upperImpulse
      a.angularVelocity += iA * axial
      b.angularVelocity -= iB * axial
    } else {
      this.impulseX = 0
      this.impulseY = 0
      this.motorImpulse = 0
      this.lowerImpulse = 0
      this.upperImpulse = 0
    }
  }

  override solveVelocity(h: number): void {
    const a = this.a
    const b = this.b
    const iA = a.invInertia
    const iB = b.invInertia

    if (this.maxMotorTorque > 0) {
      const Cdot = a.angularVelocity - b.angularVelocity - this.motorSpeed
      let impulse = -this.axialMass * Cdot
      const old = this.motorImpulse
      const maxImpulse = h * this.maxMotorTorque
      this.motorImpulse = clamp(old + impulse, -maxImpulse, maxImpulse)
      impulse = this.motorImpulse - old
      a.angularVelocity += iA * impulse
      b.angularVelocity -= iB * impulse
    }

    if (this.limits) {
      const angle = this.jointAngle
      // Lower limit.
      {
        const C = angle - this.limits[0]
        // Speculative: while still inside the limit, only the approach speed
        // that would overshoot within this step is removed.
        const bias = C > 0 ? C / h : 0
        const Cdot = a.angularVelocity - b.angularVelocity
        let impulse = -this.axialMass * (Cdot + bias)
        const old = this.lowerImpulse
        this.lowerImpulse = Math.max(old + impulse, 0)
        impulse = this.lowerImpulse - old
        a.angularVelocity += iA * impulse
        b.angularVelocity -= iB * impulse
      }
      // Upper limit.
      {
        const C = this.limits[1] - angle
        const bias = C > 0 ? C / h : 0
        const Cdot = b.angularVelocity - a.angularVelocity
        let impulse = -this.axialMass * (Cdot + bias)
        const old = this.upperImpulse
        this.upperImpulse = Math.max(old + impulse, 0)
        impulse = this.upperImpulse - old
        a.angularVelocity -= iA * impulse
        b.angularVelocity += iB * impulse
      }
    }

    // Point constraint (2x2 block solve).
    const vax = a.velocity.x - a.angularVelocity * this.rA.y
    const vay = a.velocity.y + a.angularVelocity * this.rA.x
    const vbx = b.velocity.x - b.angularVelocity * this.rB.y
    const vby = b.velocity.y + b.angularVelocity * this.rB.x
    const cdx = vbx - vax
    const cdy = vby - vay
    const det = this.k00 * this.k11 - this.k01 * this.k01
    let px: number
    let py: number
    if (Math.abs(det) > 1e-12) {
      const inv = 1 / det
      px = -inv * (this.k11 * cdx - this.k01 * cdy)
      py = -inv * (this.k00 * cdy - this.k01 * cdx)
    } else {
      px = 0
      py = 0
    }
    this.impulseX += px
    this.impulseY += py
    applyImpulsePair(a, b, this.rA, this.rB, px, py)
  }

  override solvePosition(): boolean {
    const a = this.a
    const b = this.b
    let ok = true

    if (this.limits) {
      const angle = this.jointAngle
      const iSum = a.invInertia + b.invInertia
      const axialMass = iSum > 0 ? 1 / iSum : 0
      let C = 0
      if (angle < this.limits[0]) C = clamp(angle - this.limits[0], -0.1, 0)
      else if (angle > this.limits[1]) C = clamp(angle - this.limits[1], 0, 0.1)
      if (C !== 0) {
        const impulse = -axialMass * C
        a.angle += a.invInertia * impulse
        b.angle -= b.invInertia * impulse
        if (Math.abs(C) > ANGULAR_SLOP) ok = false
      }
    }

    const rA = this.armFor(a, this.localAnchorA)
    const rB = this.armFor(b, this.localAnchorB)
    const cx = b.worldCenter.x + rB.x - a.worldCenter.x - rA.x
    const cy = b.worldCenter.y + rB.y - a.worldCenter.y - rA.y
    const mA = a.invMass
    const mB = b.invMass
    const iA = a.invInertia
    const iB = b.invInertia
    const k00 = mA + mB + rA.y * rA.y * iA + rB.y * rB.y * iB
    const k01 = -rA.y * rA.x * iA - rB.y * rB.x * iB
    const k11 = mA + mB + rA.x * rA.x * iA + rB.x * rB.x * iB
    const det = k00 * k11 - k01 * k01
    if (Math.abs(det) > 1e-12) {
      const inv = 1 / det
      const px = -inv * (k11 * cx - k01 * cy)
      const py = -inv * (k00 * cy - k01 * cx)
      a.worldCenter.x -= mA * px
      a.worldCenter.y -= mA * py
      a.angle -= iA * (rA.x * py - rA.y * px)
      b.worldCenter.x += mB * px
      b.worldCenter.y += mB * py
      b.angle += iB * (rB.x * py - rB.y * px)
    }
    if (Math.sqrt(cx * cx + cy * cy) > 0.005) ok = false
    return ok
  }

  override totalImpulse(): number {
    return Math.sqrt(this.impulseX * this.impulseX + this.impulseY * this.impulseY)
  }

  override saveState(): Record<string, number> {
    return {
      impulseX: this.impulseX,
      impulseY: this.impulseY,
      motorImpulse: this.motorImpulse,
      lowerImpulse: this.lowerImpulse,
      upperImpulse: this.upperImpulse,
    }
  }

  override loadState(s: Record<string, number>): void {
    this.impulseX = s.impulseX ?? 0
    this.impulseY = s.impulseY ?? 0
    this.motorImpulse = s.motorImpulse ?? 0
    this.lowerImpulse = s.lowerImpulse ?? 0
    this.upperImpulse = s.upperImpulse ?? 0
  }
}

function applyImpulsePair(
  a: Body,
  b: Body,
  rA: Vec2,
  rB: Vec2,
  px: number,
  py: number,
): void {
  a.velocity.x -= a.invMass * px
  a.velocity.y -= a.invMass * py
  a.angularVelocity -= a.invInertia * (rA.x * py - rA.y * px)
  b.velocity.x += b.invMass * px
  b.velocity.y += b.invMass * py
  b.angularVelocity += b.invInertia * (rB.x * py - rB.y * px)
}

export const BAUMGARTE_JOINT = BAUMGARTE

// ---------------------------------------------------------------------------
// Mouse joint: a soft, force-limited point constraint towards a moving target
// ---------------------------------------------------------------------------

export class MouseJoint extends Joint {
  localAnchor: Vec2
  target: Vec2
  maxForce: number
  stiffness: number
  damping: number
  impulseX = 0
  impulseY = 0
  private rA: Vec2 = { x: 0, y: 0 }
  private k00 = 0
  private k01 = 0
  private k11 = 0
  private gamma = 0
  private betaX = 0
  private betaY = 0

  constructor(desc: Extract<JointDesc, { kind: 'mouse' }>, a: Body) {
    super(desc, a, WORLD_BODY)
    const anchor = desc.anchor ?? desc.target
    this.localAnchor = toLocal(anchor, a.position, a.angle)
    this.target = { x: desc.target.x, y: desc.target.y }
    this.maxForce = desc.maxForce ?? 1000 * Math.max(a.mass, 0.01)
    this.stiffness = desc.stiffness ?? 5
    this.damping = desc.damping ?? 0.7
  }

  setTarget(p: Vec2): void {
    this.target.x = p.x
    this.target.y = p.y
    this.a.wake()
  }

  override prepare(h: number, warmStart: boolean): void {
    const a = this.a
    this.rA = this.armFor(a, this.localAnchor)
    const mass = Math.max(a.mass, 1e-6)
    const omega = 2 * Math.PI * this.stiffness
    const d = 2 * mass * this.damping * omega
    const k = mass * omega * omega
    let gamma = h * (d + h * k)
    gamma = gamma !== 0 ? 1 / gamma : 0
    this.gamma = gamma
    const beta = h * k * gamma

    const anchorX = a.worldCenter.x + this.rA.x
    const anchorY = a.worldCenter.y + this.rA.y
    this.betaX = beta * (anchorX - this.target.x)
    this.betaY = beta * (anchorY - this.target.y)

    const mA = a.invMass
    const iA = a.invInertia
    this.k00 = mA + iA * this.rA.y * this.rA.y + gamma
    this.k01 = -iA * this.rA.x * this.rA.y
    this.k11 = mA + iA * this.rA.x * this.rA.x + gamma

    if (warmStart) {
      a.velocity.x += mA * this.impulseX
      a.velocity.y += mA * this.impulseY
      a.angularVelocity += iA * (this.rA.x * this.impulseY - this.rA.y * this.impulseX)
    } else {
      this.impulseX = 0
      this.impulseY = 0
    }
  }

  override solveVelocity(h: number): void {
    const a = this.a
    const vx = a.velocity.x - a.angularVelocity * this.rA.y
    const vy = a.velocity.y + a.angularVelocity * this.rA.x
    const bx = vx + this.betaX + this.gamma * this.impulseX
    const by = vy + this.betaY + this.gamma * this.impulseY
    const det = this.k00 * this.k11 - this.k01 * this.k01
    if (Math.abs(det) < 1e-12) return
    const inv = 1 / det
    let px = -inv * (this.k11 * bx - this.k01 * by)
    let py = -inv * (this.k00 * by - this.k01 * bx)

    const oldX = this.impulseX
    const oldY = this.impulseY
    this.impulseX += px
    this.impulseY += py
    const maxImpulse = h * this.maxForce
    const mag = Math.sqrt(this.impulseX * this.impulseX + this.impulseY * this.impulseY)
    if (mag > maxImpulse) {
      const s = maxImpulse / mag
      this.impulseX *= s
      this.impulseY *= s
    }
    px = this.impulseX - oldX
    py = this.impulseY - oldY

    a.velocity.x += a.invMass * px
    a.velocity.y += a.invMass * py
    a.angularVelocity += a.invInertia * (this.rA.x * py - this.rA.y * px)
  }

  override solvePosition(): boolean {
    return true
  }

  override totalImpulse(): number {
    return Math.sqrt(this.impulseX * this.impulseX + this.impulseY * this.impulseY)
  }

  override saveState(): Record<string, number> {
    return { impulseX: this.impulseX, impulseY: this.impulseY }
  }

  override loadState(s: Record<string, number>): void {
    this.impulseX = s.impulseX ?? 0
    this.impulseY = s.impulseY ?? 0
  }
}
