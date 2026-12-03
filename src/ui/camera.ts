import type { Vec2 } from '../core'

/**
 * Maps world metres (+Y up) to CSS pixels on the canvas (+Y down).
 * `worldToScreen` is relative to the canvas element's top-left corner, which
 * is what the automation hook promises.
 */
export class Camera {
  /** world point at the centre of the viewport */
  center: Vec2 = { x: 0, y: 3 }
  /** pixels per metre */
  zoom = 40
  width = 800
  height = 600

  readonly minZoom = 2
  readonly maxZoom = 600

  resize(width: number, height: number): void {
    this.width = width
    this.height = height
  }

  worldToScreen(p: Vec2): Vec2 {
    return {
      x: (p.x - this.center.x) * this.zoom + this.width / 2,
      y: this.height / 2 - (p.y - this.center.y) * this.zoom,
    }
  }

  screenToWorld(p: Vec2): Vec2 {
    return {
      x: (p.x - this.width / 2) / this.zoom + this.center.x,
      y: (this.height / 2 - p.y) / this.zoom + this.center.y,
    }
  }

  /** Pan by a screen-space delta in CSS pixels. */
  panByScreen(dx: number, dy: number): void {
    this.center.x -= dx / this.zoom
    this.center.y += dy / this.zoom
  }

  /** Zoom keeping the world point under `screenPoint` fixed. */
  zoomAt(screenPoint: Vec2, factor: number): void {
    const before = this.screenToWorld(screenPoint)
    this.zoom = Math.min(this.maxZoom, Math.max(this.minZoom, this.zoom * factor))
    const after = this.screenToWorld(screenPoint)
    this.center.x += before.x - after.x
    this.center.y += before.y - after.y
  }

  /** Visible world rectangle. */
  bounds(): { minX: number; minY: number; maxX: number; maxY: number } {
    const a = this.screenToWorld({ x: 0, y: this.height })
    const b = this.screenToWorld({ x: this.width, y: 0 })
    return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y }
  }

  /** Frame a world-space rectangle with a margin. */
  fit(min: Vec2, max: Vec2, margin = 1.15): void {
    const w = Math.max(max.x - min.x, 0.5) * margin
    const h = Math.max(max.y - min.y, 0.5) * margin
    this.center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }
    this.zoom = Math.min(
      this.maxZoom,
      Math.max(this.minZoom, Math.min(this.width / w, this.height / h)),
    )
  }
}
