import type { AABB } from './math.ts'
import { toWorld } from './math.ts'
import { buildShapes, computeMass, shapeAABB, shapeMinExtent, type Shape } from './shapes.ts'
import type { BodyDesc, BodyState, Vec2 } from './types.ts'

/**
 * Broadphase AABBs are fattened by this much. It must exceed the speculative
 * contact margin, or a body held just short of a surface (by a speculative
 * contact or by the continuous-collision clamp) would produce no broadphase
 * pair, and so never collide at all.
 */
export const AABB_MARGIN = 0.05

export const DEFAULT_DENSITY = 1
export const DEFAULT_RESTITUTION = 0.2
export const DEFAULT_FRICTION = 0.3

export interface ResolvedMaterial {
  density: number
  restitution: number
  friction: number
}

export class Body {
  readonly id: string
  /** insertion index: gives every deterministic ordering in the engine a stable key */
  index: number
  shapes: Shape[]
  desc: BodyDesc

  /** world position of the body's local origin (what the public API reports) */
  position: Vec2
  angle: number
  /** world position of the centre of mass */
  worldCenter: Vec2
  /** centre of mass in the local frame */
  localCenter: Vec2
  /** linear velocity of the centre of mass */
  velocity: Vec2
  angularVelocity: number

  isStatic: boolean
  isSensor: boolean
  mass = 0
  invMass = 0
  inertia = 0
  invInertia = 0
  density: number
  restitution: number
  friction: number
  material?: string
  tags: string[]
  layer: number
  mask: number
  oneWay?: Vec2
  surfaceVelocity: number
  gravityScale: number
  neverSleep: boolean
  lifetime?: number
  age = 0

  asleep = false
  sleepTime = 0
  /** solver island id, recomputed each step */
  island = -1

  aabb: AABB = { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  minExtent = 1

  constructor(id: string, index: number, desc: BodyDesc, mat: ResolvedMaterial) {
    this.id = id
    this.index = index
    this.desc = desc
    this.shapes = buildShapes(desc.shape)
    this.position = { x: desc.position.x, y: desc.position.y }
    this.angle = desc.angle ?? 0
    this.velocity = desc.velocity ? { x: desc.velocity.x, y: desc.velocity.y } : { x: 0, y: 0 }
    this.angularVelocity = desc.angularVelocity ?? 0
    this.isStatic = desc.static === true
    this.isSensor = desc.sensor === true
    this.density = desc.density ?? mat.density
    this.restitution = desc.restitution ?? mat.restitution
    this.friction = desc.friction ?? mat.friction
    this.material = desc.material
    this.tags = desc.tags ? [...desc.tags] : []
    this.layer = desc.layer ?? 1
    this.mask = desc.mask ?? 0xffffffff
    if (desc.oneWay) this.oneWay = { x: desc.oneWay.x, y: desc.oneWay.y }
    this.surfaceVelocity = desc.surfaceVelocity ?? 0
    this.gravityScale = desc.gravityScale ?? 1
    this.neverSleep = desc.neverSleep === true
    this.lifetime = desc.lifetime
    this.localCenter = { x: 0, y: 0 }
    this.worldCenter = { x: 0, y: 0 }
    this.resetMass()
    this.syncTransform()
    this.updateAABB()
  }

  resetMass(): void {
    const md = computeMass(this.shapes, this.density)
    this.localCenter = md.center
    this.minExtent = Math.min(...this.shapes.map(shapeMinExtent))
    if (this.isStatic) {
      this.mass = 0
      this.invMass = 0
      this.inertia = 0
      this.invInertia = 0
      return
    }
    this.mass = md.mass
    this.invMass = md.mass > 0 ? 1 / md.mass : 0
    this.inertia = md.inertia
    this.invInertia = md.inertia > 0 ? 1 / md.inertia : 0
  }

  /** Recompute worldCenter from position/angle. */
  syncTransform(): void {
    this.worldCenter = toWorld(this.localCenter, this.position, this.angle)
  }

  /** Recompute position from worldCenter/angle (after integration). */
  syncPositionFromCenter(): void {
    const c = Math.cos(this.angle)
    const s = Math.sin(this.angle)
    this.position = {
      x: this.worldCenter.x - (c * this.localCenter.x - s * this.localCenter.y),
      y: this.worldCenter.y - (s * this.localCenter.x + c * this.localCenter.y),
    }
  }

  setTransform(position: Vec2, angle: number): void {
    this.position = { x: position.x, y: position.y }
    this.angle = angle
    this.syncTransform()
    this.updateAABB()
  }

  updateAABB(): void {
    const tmp: AABB = { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const s of this.shapes) {
      shapeAABB(s, this.position, this.angle, tmp)
      if (tmp.minX < minX) minX = tmp.minX
      if (tmp.minY < minY) minY = tmp.minY
      if (tmp.maxX > maxX) maxX = tmp.maxX
      if (tmp.maxY > maxY) maxY = tmp.maxY
    }
    this.aabb.minX = minX - AABB_MARGIN
    this.aabb.minY = minY - AABB_MARGIN
    this.aabb.maxX = maxX + AABB_MARGIN
    this.aabb.maxY = maxY + AABB_MARGIN
  }

  /** Half-extent of the body along a unit direction, from its centre of mass. */
  extentAlong(dx: number, dy: number): number {
    let best = 0
    for (const s of this.shapes) {
      if (s.kind === 'circle') {
        const c = toWorld(s.center, this.position, this.angle)
        const d = (c.x - this.worldCenter.x) * dx + (c.y - this.worldCenter.y) * dy + s.radius
        if (d > best) best = d
        continue
      }
      for (const v of s.verts) {
        const w = toWorld(v, this.position, this.angle)
        const d = (w.x - this.worldCenter.x) * dx + (w.y - this.worldCenter.y) * dy
        if (d > best) best = d
      }
    }
    return best
  }

  get awake(): boolean {
    return !this.asleep
  }

  wake(): void {
    if (this.isStatic) return
    this.asleep = false
    this.sleepTime = 0
  }

  sleep(): void {
    this.asleep = true
    this.velocity.x = 0
    this.velocity.y = 0
    this.angularVelocity = 0
  }

  /** Apply a world-space impulse at a world-space point. */
  applyImpulse(impulse: Vec2, point?: Vec2): void {
    if (this.isStatic) return
    this.wake()
    this.velocity.x += impulse.x * this.invMass
    this.velocity.y += impulse.y * this.invMass
    if (point) {
      const rx = point.x - this.worldCenter.x
      const ry = point.y - this.worldCenter.y
      this.angularVelocity += this.invInertia * (rx * impulse.y - ry * impulse.x)
    }
  }

  state(): BodyState {
    return {
      id: this.id,
      position: { x: this.position.x, y: this.position.y },
      angle: this.angle,
      velocity: { x: this.velocity.x, y: this.velocity.y },
      angularVelocity: this.angularVelocity,
      mass: this.isStatic ? Infinity : this.mass,
      inertia: this.isStatic ? Infinity : this.inertia,
      asleep: this.asleep,
      tags: [...this.tags],
    }
  }
}
