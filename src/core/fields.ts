import type { Body } from './body.ts'
import { toWorld } from './math.ts'
import type { FieldDesc, Region, Vec2 } from './types.ts'

export interface FieldHandle {
  handle: string
  desc: FieldDesc
  /** one-shot fields (explosion) are removed after firing */
  consumed?: boolean
}

export function inRegion(region: Region | undefined, p: Vec2): boolean {
  if (!region || region.kind === 'all') return true
  if (region.kind === 'aabb') {
    return p.x >= region.min.x && p.x <= region.max.x && p.y >= region.min.y && p.y <= region.max.y
  }
  const dx = p.x - region.center.x
  const dy = p.y - region.center.y
  return dx * dx + dy * dy <= region.radius * region.radius
}

/**
 * Apply every field to every awake dynamic body.
 *
 * `uniform.force` and `radial.strength` are accelerations (force per unit
 * mass, as the spec states for `uniform`; `radial` follows the same convention
 * so that orbits are mass independent). `drag` coefficients are per-unit-mass
 * damping rates in 1/s, integrated implicitly so they can never overshoot.
 */
export function applyFields(
  fields: FieldHandle[],
  bodies: Body[],
  dt: number,
  gravityMag: number,
): void {
  for (const f of fields) {
    const d = f.desc
    if (d.kind === 'explosion') {
      for (const b of bodies) {
        if (b.isStatic) continue
        const dx = b.worldCenter.x - d.center.x
        const dy = b.worldCenter.y - d.center.y
        const r = Math.sqrt(dx * dx + dy * dy)
        if (r > d.radius || r < 1e-9) continue
        const falloff = 1 - r / d.radius
        const j = (d.impulse * falloff) / r
        b.wake()
        b.velocity.x += dx * j * b.invMass
        b.velocity.y += dy * j * b.invMass
      }
      f.consumed = true
      continue
    }

    for (const b of bodies) {
      if (b.isStatic || b.asleep) continue
      const c = b.worldCenter
      switch (d.kind) {
        case 'uniform': {
          if (!inRegion(d.region, c)) break
          b.velocity.x += d.force.x * dt
          b.velocity.y += d.force.y * dt
          break
        }
        case 'radial': {
          if (!inRegion(d.region, c)) break
          const dx = d.center.x - c.x
          const dy = d.center.y - c.y
          let r = Math.sqrt(dx * dx + dy * dy)
          if (r < 1e-9) break
          const ux = dx / r
          const uy = dy / r
          r = Math.max(r, 0.05)
          let a: number
          switch (d.falloff ?? 'none') {
            case 'linear':
              a = d.strength / r
              break
            case 'inverseSquare':
              a = d.strength / (r * r)
              break
            default:
              a = d.strength
          }
          b.velocity.x += ux * a * dt
          b.velocity.y += uy * a * dt
          break
        }
        case 'drag': {
          if (!inRegion(d.region, c)) break
          const lin = 1 / (1 + Math.max(0, d.linear) * dt)
          b.velocity.x *= lin
          b.velocity.y *= lin
          if (d.angular) b.angularVelocity *= 1 / (1 + Math.max(0, d.angular) * dt)
          break
        }
        case 'buoyancy': {
          if (!inRegion(d.region, c)) break
          applyBuoyancy(b, d, dt, gravityMag)
          break
        }
      }
    }
  }
}

function applyBuoyancy(
  b: Body,
  d: Extract<FieldDesc, { kind: 'buoyancy' }>,
  dt: number,
  gravityMag: number,
): void {
  let totalArea = 0
  let cx = 0
  let cy = 0
  for (const s of b.shapes) {
    const sub =
      s.kind === 'circle'
        ? submergedCircle(toWorld(s.center, b.position, b.angle), s.radius, d.surfaceY)
        : submergedPolygon(
            s.verts.map((p) => toWorld(p, b.position, b.angle)),
            d.surfaceY,
          )
    if (sub.area <= 0) continue
    totalArea += sub.area
    cx += sub.area * sub.centroid.x
    cy += sub.area * sub.centroid.y
  }
  if (totalArea <= 0) return
  cx /= totalArea
  cy /= totalArea

  // Archimedes: upward force = fluid density * g * displaced area.
  const force = d.density * gravityMag * totalArea
  const impulse = force * dt
  b.wake()
  b.velocity.y += impulse * b.invMass
  // The buoyant impulse is vertical, so its torque is rx * impulse.
  const rx = cx - b.worldCenter.x
  b.angularVelocity += b.invInertia * (rx * impulse)
  void cy

  const frac = Math.min(1, totalArea / Math.max(1e-9, b.shapes.reduce((t, s) => t + s.area, 0)))
  const lin = Math.max(0, d.linearDrag ?? 2) * frac
  const ang = Math.max(0, d.angularDrag ?? 1) * frac
  b.velocity.x *= 1 / (1 + lin * dt)
  b.velocity.y *= 1 / (1 + lin * dt)
  b.angularVelocity *= 1 / (1 + ang * dt)
}

function submergedCircle(
  center: Vec2,
  radius: number,
  surfaceY: number,
): { area: number; centroid: Vec2 } {
  const depth = surfaceY - center.y
  if (depth <= -radius) return { area: 0, centroid: center }
  if (depth >= radius) return { area: Math.PI * radius * radius, centroid: center }
  // Circular segment below y = surfaceY.
  const r = radius
  const h = depth + r // height of the submerged cap measured from the bottom
  const theta = 2 * Math.acos((r - h) / r)
  const area = 0.5 * r * r * (theta - Math.sin(theta))
  // Centroid of the circular segment, measured from the circle centre.
  const s = Math.sin(theta / 2)
  const dist = area > 1e-12 ? (4 * r * s * s * s) / (3 * (theta - Math.sin(theta))) : 0
  return { area, centroid: { x: center.x, y: center.y - dist } }
}

function submergedPolygon(verts: Vec2[], surfaceY: number): { area: number; centroid: Vec2 } {
  // Clip the polygon to the half plane y <= surfaceY (Sutherland-Hodgman).
  const out: Vec2[] = []
  const n = verts.length
  for (let i = 0; i < n; i++) {
    const a = verts[i]
    const b = verts[(i + 1) % n]
    const da = surfaceY - a.y
    const db = surfaceY - b.y
    if (da >= 0) out.push(a)
    if (da * db < 0) {
      const t = da / (da - db)
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) })
    }
  }
  if (out.length < 3) return { area: 0, centroid: { x: 0, y: 0 } }
  let area = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < out.length; i++) {
    const p = out[i]
    const q = out[(i + 1) % out.length]
    const cr = p.x * q.y - q.x * p.y
    area += cr
    cx += (p.x + q.x) * cr
    cy += (p.y + q.y) * cr
  }
  area *= 0.5
  if (Math.abs(area) < 1e-12) return { area: 0, centroid: { x: 0, y: 0 } }
  cx /= 6 * area
  cy /= 6 * area
  return { area: Math.abs(area), centroid: { x: cx, y: cy } }
}
