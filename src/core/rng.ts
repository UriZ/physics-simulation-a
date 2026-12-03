/**
 * Deterministic 32-bit PRNG (mulberry32). The world owns one instance seeded
 * from `WorldOptions.seed`; nothing in the step path may use Math.random().
 */
export class Rng {
  private s: number

  constructor(seed = 0) {
    this.s = seed >>> 0
  }

  get state(): number {
    return this.s >>> 0
  }

  set state(x: number) {
    this.s = x >>> 0
  }

  /** Uniform in [0, 1). */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let t = this.s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /** Uniform in [lo, hi). */
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next()
  }

  /** Integer in [lo, hi). */
  int(lo: number, hi: number): number {
    return Math.floor(this.range(lo, hi))
  }
}
