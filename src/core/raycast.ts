import type { Body } from './body.ts'
import { rotate, toLocal } from './math.ts'
import type { RaycastHit, Vec2 } from './types.ts'

/**
 * Nearest-hit raycast against every body. `direction` need not be normalised;
 * `maxDistance` is measured in metres along the normalised direction.
 */
export function raycastWorld(
  bodies: Body[],
  origin: Vec2,
  direction: Vec2,
  maxDistance = Infinity,
  filter?: (b: Body) => boolean,
): RaycastHit | null {
  const l = Math.sqrt(direction.x * direction.x + direction.y * direction.y)
  if (l < 1e-12) return null
  const d = { x: direction.x / l, y: direction.y / l }
  let best: RaycastHit | null = null
  let bestT = maxDistance

  // Cheap rejection box around the ray, so a raycast over a few hundred
  // bodies costs a few hundred comparisons rather than a transform per shape.
  const far = Number.isFinite(maxDistance) ? maxDistance : 1e9
  const rMinX = Math.min(origin.x, origin.x + d.x * far)
  const rMaxX = Math.max(origin.x, origin.x + d.x * far)
  const rMinY = Math.min(origin.y, origin.y + d.y * far)
  const rMaxY = Math.max(origin.y, origin.y + d.y * far)

  for (const b of bodies) {
    if (b.aabb.minX > rMaxX || b.aabb.maxX < rMinX) continue
    if (b.aabb.minY > rMaxY || b.aabb.maxY < rMinY) continue
    if (filter && !filter(b)) continue
    for (const s of b.shapes) {
      // Work in the body's local frame.
      const o = toLocal(origin, b.position, b.angle)
      const dir = rotate(d, -b.angle)
      let t = Infinity
      let nLocal: Vec2 | null = null

      if (s.kind === 'circle') {
        const ex = o.x - s.center.x
        const ey = o.y - s.center.y
        const bq = ex * dir.x + ey * dir.y
        const c = ex * ex + ey * ey - s.radius * s.radius
        const disc = bq * bq - c
        if (disc < 0) continue
        const root = Math.sqrt(disc)
        const t0 = -bq - root
        const t1 = -bq + root
        t = t0 >= 0 ? t0 : t1
        if (t < 0) continue
        nLocal = {
          x: (o.x + dir.x * t - s.center.x) / s.radius,
          y: (o.y + dir.y * t - s.center.y) / s.radius,
        }
      } else {
        // Slab clipping against the convex polygon's half planes.
        let lower = 0
        let upper = bestT
        let index = -1
        for (let i = 0; i < s.verts.length; i++) {
          const n = s.normals[i]
          const num = n.x * (s.verts[i].x - o.x) + n.y * (s.verts[i].y - o.y)
          const den = n.x * dir.x + n.y * dir.y
          if (den === 0) {
            if (num < 0) {
              index = -2
              break
            }
          } else {
            const tt = num / den
            if (den < 0 && tt > lower) {
              lower = tt
              index = i
            } else if (den > 0 && tt < upper) {
              upper = tt
            }
          }
          if (upper < lower) {
            index = -2
            break
          }
        }
        if (index < 0) continue
        t = lower
        nLocal = s.normals[index]
      }

      if (t < 0 || t > bestT || !nLocal) continue
      bestT = t
      const nWorld = rotate(nLocal, b.angle)
      best = {
        bodyId: b.id,
        point: { x: origin.x + d.x * t, y: origin.y + d.y * t },
        normal: nWorld,
        fraction: t,
      }
    }
  }
  return best
}
