import type { Body } from './body.ts'

export interface Pair {
  a: Body
  b: Body
}

/**
 * Uniform spatial hash grid. Cell size adapts to the mean body size each step.
 * Bodies spanning an unreasonable number of cells (ground planes, containers)
 * are kept in a small "oversized" list that is tested against everything else,
 * which keeps insertion cost bounded.
 *
 * Determinism: cells hold body indices, pairs are emitted in a fixed traversal
 * order and then sorted by (indexA, indexB), so the pair list is independent of
 * hash-map iteration order.
 */
export class Broadphase {
  cellSize = 1
  private cells = new Map<number, number[]>()
  private oversized: number[] = []
  private pairKeys = new Set<number>()
  lastPairCount = 0

  /** Cells touched by the last query, for the debug overlay. */
  debugCells: Array<{ x: number; y: number }> = []

  private key(cx: number, cy: number): number {
    // Interleave-free but collision-free for |c| < 2^15, which covers any
    // practical world extent at the cell sizes we choose.
    return ((cx + 32768) << 16) | (cy + 32768)
  }

  compute(bodies: Body[], collectDebug = false): Pair[] {
    this.cells.clear()
    this.oversized.length = 0
    this.pairKeys.clear()
    if (collectDebug) this.debugCells.length = 0

    let extentSum = 0
    let dynCount = 0
    for (const b of bodies) {
      if (b.isStatic) continue
      extentSum += Math.max(b.aabb.maxX - b.aabb.minX, b.aabb.maxY - b.aabb.minY)
      dynCount++
    }
    const mean = dynCount > 0 ? extentSum / dynCount : 1
    this.cellSize = Math.min(Math.max(2 * mean, 0.05), 1000)
    const inv = 1 / this.cellSize

    const pairs: Pair[] = []
    const n = bodies.length
    for (let i = 0; i < n; i++) {
      const b = bodies[i]
      const x0 = Math.floor(b.aabb.minX * inv)
      const x1 = Math.floor(b.aabb.maxX * inv)
      const y0 = Math.floor(b.aabb.minY * inv)
      const y1 = Math.floor(b.aabb.maxY * inv)
      const span = (x1 - x0 + 1) * (y1 - y0 + 1)
      if (span > 1024 || !Number.isFinite(span)) {
        // Test against everything inserted so far, and remember it for later bodies.
        for (let j = 0; j < i; j++) this.tryPair(bodies, j, i, pairs)
        this.oversized.push(i)
        continue
      }
      for (const j of this.oversized) this.tryPair(bodies, j, i, pairs)
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const k = this.key(cx, cy)
          let bucket = this.cells.get(k)
          if (bucket === undefined) {
            bucket = []
            this.cells.set(k, bucket)
            if (collectDebug) this.debugCells.push({ x: cx, y: cy })
          }
          for (const j of bucket) this.tryPair(bodies, j, i, pairs)
          bucket.push(i)
        }
      }
    }
    pairs.sort((p, q) => p.a.index - q.a.index || p.b.index - q.b.index)
    this.lastPairCount = pairs.length
    return pairs
  }

  private tryPair(bodies: Body[], i: number, j: number, out: Pair[]): void {
    const a = bodies[i]
    const b = bodies[j]
    if (!canCollide(a, b)) return
    const A = a.aabb
    const B = b.aabb
    if (A.minX > B.maxX || A.maxX < B.minX || A.minY > B.maxY || A.maxY < B.minY) return
    const lo = Math.min(a.index, b.index)
    const hi = Math.max(a.index, b.index)
    const key = lo * 1048576 + hi
    if (this.pairKeys.has(key)) return
    this.pairKeys.add(key)
    out.push(lo === a.index ? { a, b } : { a: b, b: a })
  }
}

export function canCollide(a: Body, b: Body): boolean {
  if (a === b) return false
  if (a.isStatic && b.isStatic) return false
  if ((a.layer & b.mask) === 0 || (b.layer & a.mask) === 0) return false
  // Two sleeping bodies (or sleeping + static) need no narrowphase work.
  if (!(a.awake && !a.isStatic) && !(b.awake && !b.isStatic)) return false
  return true
}
