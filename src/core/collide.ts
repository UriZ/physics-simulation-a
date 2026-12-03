import { normalize, rotate, toLocal, toWorld } from './math.ts'
import type { Shape } from './shapes.ts'
import type { Vec2 } from './types.ts'

export const LINEAR_SLOP = 0.005
/**
 * Contacts are created slightly before shapes touch ("speculative contacts").
 * The velocity solver limits the closing speed of such a point to
 * separation/dt, so bodies neither float apart nor tunnel through thin
 * geometry within one step.
 */
export const SPECULATIVE_MARGIN = 4 * LINEAR_SLOP

export type ManifoldType = 'circles' | 'faceA' | 'faceB'

export interface ManifoldPoint {
  /** local point: for 'circles' it is B's circle centre in B's frame;
   *  for 'faceA' the clipped point in B's frame; for 'faceB' in A's frame. */
  localPoint: Vec2
  /** stable feature id, used to carry warm-start impulses across steps */
  id: number
}

export interface Manifold {
  type: ManifoldType
  /** reference-face normal in the reference body's local frame */
  localNormal: Vec2
  /** reference point in the reference body's local frame */
  localPoint: Vec2
  points: ManifoldPoint[]
}

/** World-space data derived from a manifold for the current transforms. */
export interface WorldManifold {
  normal: Vec2
  points: Vec2[]
  separations: number[]
}

interface Xf {
  position: Vec2
  angle: number
}

const ID = (ia: number, ib: number, flip: boolean) => (ia << 9) | (ib << 1) | (flip ? 1 : 0)

export function collideCircles(a: Shape, xa: Xf, b: Shape, xb: Xf): Manifold | null {
  const pa = toWorld(a.center, xa.position, xa.angle)
  const pb = toWorld(b.center, xb.position, xb.angle)
  const dx = pb.x - pa.x
  const dy = pb.y - pa.y
  const d2 = dx * dx + dy * dy
  const r = a.radius + b.radius + SPECULATIVE_MARGIN
  if (d2 > r * r) return null
  return {
    type: 'circles',
    localNormal: { x: 0, y: 0 },
    localPoint: { x: a.center.x, y: a.center.y },
    points: [{ localPoint: { x: b.center.x, y: b.center.y }, id: ID(0, 0, false) }],
  }
}

/** Polygon (A) against circle (B). */
export function collidePolygonCircle(a: Shape, xa: Xf, b: Shape, xb: Xf): Manifold | null {
  const cWorld = toWorld(b.center, xb.position, xb.angle)
  const c = toLocal(cWorld, xa.position, xa.angle)
  const radius = b.radius
  const reach = radius + SPECULATIVE_MARGIN

  let normalIndex = 0
  let separation = -Infinity
  const n = a.verts.length
  for (let i = 0; i < n; i++) {
    const s = a.normals[i].x * (c.x - a.verts[i].x) + a.normals[i].y * (c.y - a.verts[i].y)
    if (s > reach) return null
    if (s > separation) {
      separation = s
      normalIndex = i
    }
  }

  const v1 = a.verts[normalIndex]
  const v2 = a.verts[(normalIndex + 1) % n]

  // Circle centre is inside the polygon.
  if (separation < 1e-12) {
    return {
      type: 'faceA',
      localNormal: { x: a.normals[normalIndex].x, y: a.normals[normalIndex].y },
      localPoint: { x: 0.5 * (v1.x + v2.x), y: 0.5 * (v1.y + v2.y) },
      points: [{ localPoint: { x: b.center.x, y: b.center.y }, id: ID(normalIndex, 0, false) }],
    }
  }

  const u1 = (c.x - v1.x) * (v2.x - v1.x) + (c.y - v1.y) * (v2.y - v1.y)
  const u2 = (c.x - v2.x) * (v1.x - v2.x) + (c.y - v2.y) * (v1.y - v2.y)
  let localNormal: Vec2
  let localPoint: Vec2
  if (u1 <= 0) {
    const dx = c.x - v1.x
    const dy = c.y - v1.y
    if (dx * dx + dy * dy > reach * reach) return null
    localNormal = normalize({ x: dx, y: dy })
    localPoint = { x: v1.x, y: v1.y }
  } else if (u2 <= 0) {
    const dx = c.x - v2.x
    const dy = c.y - v2.y
    if (dx * dx + dy * dy > reach * reach) return null
    localNormal = normalize({ x: dx, y: dy })
    localPoint = { x: v2.x, y: v2.y }
  } else {
    localNormal = { x: a.normals[normalIndex].x, y: a.normals[normalIndex].y }
    localPoint = { x: 0.5 * (v1.x + v2.x), y: 0.5 * (v1.y + v2.y) }
    const s = (c.x - localPoint.x) * localNormal.x + (c.y - localPoint.y) * localNormal.y
    if (s > reach) return null
  }
  return {
    type: 'faceA',
    localNormal,
    localPoint,
    points: [{ localPoint: { x: b.center.x, y: b.center.y }, id: ID(normalIndex, 0, false) }],
  }
}

function findMaxSeparation(
  poly1: Shape,
  x1: Xf,
  poly2: Shape,
  x2: Xf,
): { edge: number; separation: number } {
  let bestIndex = 0
  let maxSeparation = -Infinity
  const n1 = poly1.verts.length
  for (let i = 0; i < n1; i++) {
    // Normal and vertex of poly1's face, expressed in poly2's frame.
    const nWorld = rotate(poly1.normals[i], x1.angle)
    const nLocal2 = rotate(nWorld, -x2.angle)
    const vWorld = toWorld(poly1.verts[i], x1.position, x1.angle)
    const vLocal2 = toLocal(vWorld, x2.position, x2.angle)
    // Deepest point of poly2 along -n.
    let si = Infinity
    for (const p of poly2.verts) {
      const d = (p.x - vLocal2.x) * nLocal2.x + (p.y - vLocal2.y) * nLocal2.y
      if (d < si) si = d
    }
    if (si > maxSeparation) {
      maxSeparation = si
      bestIndex = i
    }
  }
  return { edge: bestIndex, separation: maxSeparation }
}

function findIncidentEdge(
  refNormalWorld: Vec2,
  poly2: Shape,
  x2: Xf,
): { i1: number; i2: number } {
  const nLocal = rotate(refNormalWorld, -x2.angle)
  let index = 0
  let minDot = Infinity
  const n = poly2.normals.length
  for (let i = 0; i < n; i++) {
    const d = nLocal.x * poly2.normals[i].x + nLocal.y * poly2.normals[i].y
    if (d < minDot) {
      minDot = d
      index = i
    }
  }
  return { i1: index, i2: (index + 1) % n }
}

interface ClipVertex {
  v: Vec2
  idA: number
  idB: number
}

function clipSegmentToLine(
  out: ClipVertex[],
  input: ClipVertex[],
  normal: Vec2,
  offset: number,
  edgeIndexA: number,
): number {
  let count = 0
  const d0 = normal.x * input[0].v.x + normal.y * input[0].v.y - offset
  const d1 = normal.x * input[1].v.x + normal.y * input[1].v.y - offset
  if (d0 <= 0) out[count++] = input[0]
  if (d1 <= 0) out[count++] = input[1]
  if (d0 * d1 < 0) {
    const t = d0 / (d0 - d1)
    out[count++] = {
      v: {
        x: input[0].v.x + t * (input[1].v.x - input[0].v.x),
        y: input[0].v.y + t * (input[1].v.y - input[0].v.y),
      },
      idA: edgeIndexA,
      idB: input[0].idB,
    }
  }
  return count
}

export function collidePolygons(a: Shape, xa: Xf, b: Shape, xb: Xf): Manifold | null {
  const resA = findMaxSeparation(a, xa, b, xb)
  if (resA.separation > SPECULATIVE_MARGIN) return null
  const resB = findMaxSeparation(b, xb, a, xa)
  if (resB.separation > SPECULATIVE_MARGIN) return null

  let poly1: Shape
  let poly2: Shape
  let x1: Xf
  let x2: Xf
  let edge1: number
  let flip: boolean
  let type: ManifoldType
  if (resB.separation > resA.separation + 0.1 * LINEAR_SLOP) {
    poly1 = b
    poly2 = a
    x1 = xb
    x2 = xa
    edge1 = resB.edge
    flip = true
    type = 'faceB'
  } else {
    poly1 = a
    poly2 = b
    x1 = xa
    x2 = xb
    edge1 = resA.edge
    flip = false
    type = 'faceA'
  }

  const n1 = poly1.verts.length
  const iv1 = edge1
  const iv2 = (edge1 + 1) % n1
  const v11 = poly1.verts[iv1]
  const v12 = poly1.verts[iv2]
  const localTangent = normalize({ x: v12.x - v11.x, y: v12.y - v11.y })
  const localNormal = { x: localTangent.y, y: -localTangent.x }
  const planePoint = { x: 0.5 * (v11.x + v12.x), y: 0.5 * (v11.y + v12.y) }

  const normalWorld = rotate(localNormal, x1.angle)
  const tangentWorld = rotate(localTangent, x1.angle)
  const inc = findIncidentEdge(normalWorld, poly2, x2)

  // Incident edge vertices in poly1's local frame.
  const toP1 = (p: Vec2): Vec2 => toLocal(toWorld(p, x2.position, x2.angle), x1.position, x1.angle)
  const incident: ClipVertex[] = [
    { v: toP1(poly2.verts[inc.i1]), idA: iv1, idB: inc.i1 },
    { v: toP1(poly2.verts[inc.i2]), idA: iv2, idB: inc.i2 },
  ]
  void tangentWorld

  const sideOffset1 = -(localTangent.x * v11.x + localTangent.y * v11.y)
  const sideOffset2 = localTangent.x * v12.x + localTangent.y * v12.y

  const clip1: ClipVertex[] = []
  const n = clipSegmentToLine(
    clip1,
    incident,
    { x: -localTangent.x, y: -localTangent.y },
    sideOffset1,
    iv1,
  )
  if (n < 2) return null
  const clip2: ClipVertex[] = []
  const m = clipSegmentToLine(clip2, clip1, localTangent, sideOffset2, iv2)
  if (m < 2) return null

  const points: ManifoldPoint[] = []
  for (let i = 0; i < m; i++) {
    const cp = clip2[i]
    const separation =
      (cp.v.x - planePoint.x) * localNormal.x + (cp.v.y - planePoint.y) * localNormal.y
    if (separation <= SPECULATIVE_MARGIN) {
      // Store the clipped point in poly2's frame (the non-reference body).
      const world = toWorld(cp.v, x1.position, x1.angle)
      const local2 = toLocal(world, x2.position, x2.angle)
      points.push({ localPoint: local2, id: ID(cp.idA, cp.idB, flip) })
    }
  }
  if (points.length === 0) return null
  return { type, localNormal, localPoint: planePoint, points }
}

/** Dispatch on shape kinds; returns a manifold whose normal points from A to B. */
export function collideShapes(a: Shape, xa: Xf, b: Shape, xb: Xf): Manifold | null {
  if (a.kind === 'circle' && b.kind === 'circle') return collideCircles(a, xa, b, xb)
  if (a.kind === 'polygon' && b.kind === 'circle') return collidePolygonCircle(a, xa, b, xb)
  if (a.kind === 'circle' && b.kind === 'polygon') {
    // Reuse the polygon/circle routine with swapped roles, reported as faceB.
    const mf = collidePolygonCircle(b, xb, a, xa)
    if (!mf) return null
    return { ...mf, type: 'faceB' }
  }
  return collidePolygons(a, xa, b, xb)
}

/** Resolve a manifold into world-space contact points, normal and separations. */
export function worldManifold(
  m: Manifold,
  xa: Xf,
  ra: number,
  xb: Xf,
  rb: number,
  out: WorldManifold,
): WorldManifold {
  out.points.length = 0
  out.separations.length = 0
  if (m.type === 'circles') {
    const pa = toWorld(m.localPoint, xa.position, xa.angle)
    const pb = toWorld(m.points[0].localPoint, xb.position, xb.angle)
    let nx = pb.x - pa.x
    let ny = pb.y - pa.y
    const l = Math.sqrt(nx * nx + ny * ny)
    if (l > 1e-12) {
      nx /= l
      ny /= l
    } else {
      nx = 0
      ny = 1
    }
    out.normal.x = nx
    out.normal.y = ny
    const cax = pa.x + ra * nx
    const cay = pa.y + ra * ny
    const cbx = pb.x - rb * nx
    const cby = pb.y - rb * ny
    out.points.push({ x: 0.5 * (cax + cbx), y: 0.5 * (cay + cby) })
    out.separations.push((cbx - cax) * nx + (cby - cay) * ny)
    return out
  }
  if (m.type === 'faceA') {
    const nrm = rotate(m.localNormal, xa.angle)
    const planePoint = toWorld(m.localPoint, xa.position, xa.angle)
    out.normal.x = nrm.x
    out.normal.y = nrm.y
    for (const p of m.points) {
      const clip = toWorld(p.localPoint, xb.position, xb.angle)
      const d = (clip.x - planePoint.x) * nrm.x + (clip.y - planePoint.y) * nrm.y
      const cax = clip.x + (ra - d) * nrm.x
      const cay = clip.y + (ra - d) * nrm.y
      const cbx = clip.x - rb * nrm.x
      const cby = clip.y - rb * nrm.y
      out.points.push({ x: 0.5 * (cax + cbx), y: 0.5 * (cay + cby) })
      out.separations.push((cbx - cax) * nrm.x + (cby - cay) * nrm.y)
    }
    return out
  }
  // faceB: reference face belongs to B, so flip the reported normal to point A -> B.
  const nrm = rotate(m.localNormal, xb.angle)
  const planePoint = toWorld(m.localPoint, xb.position, xb.angle)
  out.normal.x = -nrm.x
  out.normal.y = -nrm.y
  for (const p of m.points) {
    const clip = toWorld(p.localPoint, xa.position, xa.angle)
    const d = (clip.x - planePoint.x) * nrm.x + (clip.y - planePoint.y) * nrm.y
    const cbx = clip.x + (rb - d) * nrm.x
    const cby = clip.y + (rb - d) * nrm.y
    const cax = clip.x - ra * nrm.x
    const cay = clip.y - ra * nrm.y
    out.points.push({ x: 0.5 * (cax + cbx), y: 0.5 * (cay + cby) })
    out.separations.push((cax - cbx) * nrm.x + (cay - cby) * nrm.y)
  }
  return out
}

export const emptyWorldManifold = (): WorldManifold => ({
  normal: { x: 0, y: 0 },
  points: [],
  separations: [],
})
