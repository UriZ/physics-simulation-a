import type { AABB } from './math.ts'
import { normalize, rotate } from './math.ts'
import type { CompoundPart, PrimitiveShapeDesc, ShapeDesc, Vec2 } from './types.ts'

/**
 * Internal shape representation. Every primitive is reduced to either a circle
 * (centre + radius) or a convex polygon (counter-clockwise vertices + outward
 * edge normals), expressed in the owning body's local frame.
 */
export interface Shape {
  kind: 'circle' | 'polygon'
  /** local centre (circle) */
  center: Vec2
  radius: number
  /** local vertices, counter-clockwise (polygon) */
  verts: Vec2[]
  /** outward unit normal of edge i (verts[i] -> verts[i+1]) */
  normals: Vec2[]
  /** area in m^2 */
  area: number
  /** area-weighted centroid in the body local frame */
  centroid: Vec2
  /** second area moment about the body local origin (multiply by density for inertia) */
  momentOriginPerDensity: number
  /** the descriptor this shape came from, for exact serialization */
  desc: PrimitiveShapeDesc
  /** local offset/rotation of this part within a compound body */
  partPosition: Vec2
  partAngle: number
}

export interface MassData {
  mass: number
  /** inertia about the centre of mass */
  inertia: number
  /** centre of mass in the body local frame */
  center: Vec2
}

function polygonFromPoints(points: Vec2[]): Vec2[] {
  if (points.length < 3) throw new Error('polygon needs at least 3 points')
  let signedArea = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    signedArea += a.x * b.y - b.x * a.y
  }
  const verts = points.map((p) => ({ x: p.x, y: p.y }))
  // Be forgiving about winding: a clockwise polygon is simply reversed.
  if (signedArea < 0) verts.reverse()
  return verts
}

function computePolygonMass(verts: Vec2[]): {
  area: number
  centroid: Vec2
  momentOrigin: number
} {
  let area = 0
  let cx = 0
  let cy = 0
  let I = 0
  const n = verts.length
  for (let i = 1; i < n - 1; i++) {
    // Triangle fan from verts[0]; p1 is the origin of the fan triangle.
    const p1 = verts[0]
    const p2 = verts[i]
    const p3 = verts[i + 1]
    const e1x = p2.x - p1.x
    const e1y = p2.y - p1.y
    const e2x = p3.x - p1.x
    const e2y = p3.y - p1.y
    const d = e1x * e2y - e1y * e2x
    const triArea = 0.5 * d
    area += triArea
    cx += (triArea * (p1.x + p2.x + p3.x)) / 3
    cy += (triArea * (p1.y + p2.y + p3.y)) / 3
    const intx2 = p1.x * p1.x + p2.x * p2.x + p3.x * p3.x + p1.x * p2.x + p2.x * p3.x + p3.x * p1.x
    const inty2 = p1.y * p1.y + p2.y * p2.y + p3.y * p3.y + p1.y * p2.y + p2.y * p3.y + p3.y * p1.y
    I += (d / 12) * (intx2 + inty2)
  }
  if (area <= 0) throw new Error('polygon has non-positive area')
  return { area, centroid: { x: cx / area, y: cy / area }, momentOrigin: I }
}

function makeNormals(verts: Vec2[]): Vec2[] {
  const n = verts.length
  const normals: Vec2[] = []
  for (let i = 0; i < n; i++) {
    const a = verts[i]
    const b = verts[(i + 1) % n]
    normals.push(normalize({ x: b.y - a.y, y: -(b.x - a.x) }))
  }
  return normals
}

function buildPrimitive(desc: PrimitiveShapeDesc, partPosition: Vec2, partAngle: number): Shape {
  const base: Pick<Shape, 'desc' | 'partPosition' | 'partAngle'> = {
    desc,
    partPosition: { x: partPosition.x, y: partPosition.y },
    partAngle,
  }
  if (desc.kind === 'circle') {
    if (!(desc.radius > 0)) throw new Error('circle radius must be > 0')
    const center = { x: partPosition.x, y: partPosition.y }
    const area = Math.PI * desc.radius * desc.radius
    const momentOrigin =
      area * (0.5 * desc.radius * desc.radius + center.x * center.x + center.y * center.y)
    return {
      kind: 'circle',
      center,
      radius: desc.radius,
      verts: [],
      normals: [],
      area,
      centroid: center,
      momentOriginPerDensity: momentOrigin,
      ...base,
    }
  }

  let pts: Vec2[]
  if (desc.kind === 'box') {
    if (!(desc.width > 0) || !(desc.height > 0)) throw new Error('box needs positive extents')
    const hw = desc.width / 2
    const hh = desc.height / 2
    pts = [
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh },
    ]
  } else {
    pts = polygonFromPoints(desc.points)
  }
  // Apply the compound part transform into the body local frame.
  const verts = pts.map((p) => {
    const r = rotate(p, partAngle)
    return { x: r.x + partPosition.x, y: r.y + partPosition.y }
  })
  const m = computePolygonMass(verts)
  return {
    kind: 'polygon',
    center: m.centroid,
    radius: 0,
    verts,
    normals: makeNormals(verts),
    area: m.area,
    centroid: m.centroid,
    momentOriginPerDensity: m.momentOrigin,
    ...base,
  }
}

export function buildShapes(desc: ShapeDesc): Shape[] {
  if (desc.kind === 'compound') {
    if (!desc.parts || desc.parts.length === 0) throw new Error('compound needs parts')
    return desc.parts.map((p: CompoundPart) =>
      buildPrimitive(p.shape, p.position ?? { x: 0, y: 0 }, p.angle ?? 0),
    )
  }
  return [buildPrimitive(desc, { x: 0, y: 0 }, 0)]
}

export function computeMass(shapes: Shape[], density: number): MassData {
  let mass = 0
  let cx = 0
  let cy = 0
  let momentOrigin = 0
  for (const s of shapes) {
    const m = density * s.area
    mass += m
    cx += m * s.centroid.x
    cy += m * s.centroid.y
    momentOrigin += density * s.momentOriginPerDensity
  }
  if (mass <= 0) return { mass: 0, inertia: 0, center: { x: 0, y: 0 } }
  const center = { x: cx / mass, y: cy / mass }
  const inertia = momentOrigin - mass * (center.x * center.x + center.y * center.y)
  return { mass, inertia: Math.max(inertia, 1e-12), center }
}

/** World-space AABB of one shape for a body at (position, angle). */
export function shapeAABB(s: Shape, position: Vec2, angle: number, out: AABB): AABB {
  const c = Math.cos(angle)
  const sn = Math.sin(angle)
  if (s.kind === 'circle') {
    const wx = position.x + c * s.center.x - sn * s.center.y
    const wy = position.y + sn * s.center.x + c * s.center.y
    out.minX = wx - s.radius
    out.maxX = wx + s.radius
    out.minY = wy - s.radius
    out.maxY = wy + s.radius
    return out
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of s.verts) {
    const wx = position.x + c * p.x - sn * p.y
    const wy = position.y + sn * p.x + c * p.y
    if (wx < minX) minX = wx
    if (wx > maxX) maxX = wx
    if (wy < minY) minY = wy
    if (wy > maxY) maxY = wy
  }
  out.minX = minX
  out.maxX = maxX
  out.minY = minY
  out.maxY = maxY
  return out
}

/** Smallest local-frame "radius" of a shape, used to size CCD sub-steps. */
export function shapeMinExtent(s: Shape): number {
  if (s.kind === 'circle') return s.radius
  // Distance from the centroid to the closest edge.
  let best = Infinity
  const n = s.verts.length
  for (let i = 0; i < n; i++) {
    const nrm = s.normals[i]
    const vtx = s.verts[i]
    const d = nrm.x * (vtx.x - s.centroid.x) + nrm.y * (vtx.y - s.centroid.y)
    if (d < best) best = d
  }
  return Math.max(best, 1e-6)
}
