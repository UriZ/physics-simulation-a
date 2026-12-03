import type { Vec2 } from './types'

export const v = (x = 0, y = 0): Vec2 => ({ x, y })
export const clone = (a: Vec2): Vec2 => ({ x: a.x, y: a.y })
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y })
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y })
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s })
export const neg = (a: Vec2): Vec2 => ({ x: -a.x, y: -a.y })
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y
/** 2D scalar cross product (z component of the 3D cross). */
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x
/** cross(scalar, vector) = w x r */
export const crossSV = (s: number, a: Vec2): Vec2 => ({ x: -s * a.y, y: s * a.x })
/** cross(vector, scalar) = r x w */
export const crossVS = (a: Vec2, s: number): Vec2 => ({ x: s * a.y, y: -s * a.x })
export const lenSq = (a: Vec2): number => a.x * a.x + a.y * a.y
export const len = (a: Vec2): number => Math.sqrt(a.x * a.x + a.y * a.y)
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y)
export const distSq = (a: Vec2, b: Vec2): number => {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return dx * dx + dy * dy
}

export function normalize(a: Vec2): Vec2 {
  const l = Math.sqrt(a.x * a.x + a.y * a.y)
  if (l < 1e-12) return { x: 0, y: 0 }
  return { x: a.x / l, y: a.y / l }
}

/** Left normal (90 degrees counter-clockwise). */
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x })

export const clamp = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x

/** Rotate a vector by `angle` radians. */
export function rotate(a: Vec2, angle: number): Vec2 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return { x: c * a.x - s * a.y, y: s * a.x + c * a.y }
}

/** Rotate by the inverse of `angle`. */
export function rotateInv(a: Vec2, angle: number): Vec2 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return { x: c * a.x + s * a.y, y: -s * a.x + c * a.y }
}

/** Body-local point -> world point. */
export function toWorld(local: Vec2, position: Vec2, angle: number): Vec2 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return {
    x: position.x + c * local.x - s * local.y,
    y: position.y + s * local.x + c * local.y,
  }
}

/** World point -> body-local point. */
export function toLocal(world: Vec2, position: Vec2, angle: number): Vec2 {
  const dx = world.x - position.x
  const dy = world.y - position.y
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return { x: c * dx + s * dy, y: -s * dx + c * dy }
}

export interface AABB {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export const aabbOverlap = (a: AABB, b: AABB): boolean =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY

export const aabbContainsPoint = (a: AABB, p: Vec2): boolean =>
  p.x >= a.minX && p.x <= a.maxX && p.y >= a.minY && p.y <= a.maxY
