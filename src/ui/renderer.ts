import {
  DistanceJoint,
  MouseJoint,
  RevoluteJoint,
  type Body,
  type Shape,
  type Vec2,
  type WorldImpl,
} from '../core'
import type { Camera } from './camera'

export interface DebugLayers {
  contacts: boolean
  aabb: boolean
  cells: boolean
  velocity: boolean
  sleep: boolean
  joints: boolean
  fields: boolean
  trails: boolean
  centroids: boolean
}

export const defaultLayers = (): DebugLayers => ({
  contacts: false,
  aabb: false,
  cells: false,
  velocity: false,
  sleep: true,
  joints: true,
  fields: true,
  trails: false,
  centroids: false,
})

const MATERIAL_COLORS: Record<string, string> = {
  rubber: '#d2566b',
  wood: '#c08a4a',
  steel: '#8e9bad',
  ice: '#6fd0e0',
  stone: '#8a8f98',
}

const STATIC_FILL = '#3a4150'
const STATIC_STROKE = '#596273'
const DEFAULT_FILL = '#5b8dd9'
const SLEEP_FILL = '#4a5468'

function fillFor(b: Body): string {
  if (b.isStatic) return STATIC_FILL
  if (b.asleep) return SLEEP_FILL
  if (b.material && MATERIAL_COLORS[b.material]) return MATERIAL_COLORS[b.material]
  return DEFAULT_FILL
}

/** Choose a grid step that stays between ~40 and ~160 px on screen. */
function gridStep(zoom: number): number {
  const target = 80 / zoom
  const pow = Math.pow(10, Math.floor(Math.log10(target)))
  for (const m of [1, 2, 5, 10]) {
    if (pow * m >= target) return pow * m
  }
  return pow * 10
}

export class Renderer {
  ctx: CanvasRenderingContext2D
  /** world-space trails per body id */
  trails = new Map<string, Vec2[]>()

  constructor(
    private canvas: HTMLCanvasElement,
    private camera: Camera,
  ) {
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('Canvas2D is not available')
    this.ctx = ctx
  }

  /** Backing-store pixels to aim for; beyond this, fill rate costs more than
   *  the extra sharpness is worth on a large canvas. */
  maxBackingPixels = 2_600_000

  /** Sync the backing store with the element size and device pixel ratio. */
  syncSize(): void {
    const rect = this.canvas.getBoundingClientRect()
    const w = Math.max(1, Math.round(rect.width))
    const h = Math.max(1, Math.round(rect.height))
    const dpr = Math.min(
      window.devicePixelRatio || 1,
      2,
      Math.max(1, Math.sqrt(this.maxBackingPixels / (w * h))),
    )
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr)
      this.canvas.height = Math.round(h * dpr)
    }
    this.camera.resize(w, h)
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  recordTrails(world: WorldImpl, selected: string | null, limit = 240): void {
    const ids = selected ? [selected] : []
    for (const id of ids) {
      const b = world.rawBody(id)
      if (!b) continue
      let t = this.trails.get(id)
      if (!t) {
        t = []
        this.trails.set(id, t)
      }
      t.push({ x: b.worldCenter.x, y: b.worldCenter.y })
      if (t.length > limit) t.shift()
    }
    for (const id of [...this.trails.keys()]) {
      if (!ids.includes(id)) this.trails.delete(id)
    }
  }

  clearTrails(): void {
    this.trails.clear()
  }

  draw(
    world: WorldImpl,
    opts: {
      layers: DebugLayers
      selected: string | null
      hovered: string | null
      preview?: { kind: 'circle' | 'box' | 'polygon'; points: Vec2[]; radius?: number } | null
    },
  ): void {
    const ctx = this.ctx
    const cam = this.camera
    ctx.fillStyle = '#141821'
    ctx.fillRect(0, 0, cam.width, cam.height)

    this.drawGrid()
    if (opts.layers.cells) this.drawCells(world)
    if (opts.layers.trails) this.drawTrails()

    this.drawBodies(world, opts.selected, opts.hovered, opts.layers)

    if (opts.layers.joints) this.drawJoints(world)
    if (opts.layers.fields) this.drawFields(world)
    if (opts.layers.aabb) this.drawAABBs(world)
    if (opts.layers.contacts) this.drawContacts(world)
    if (opts.layers.velocity) this.drawVelocities(world)
    if (opts.preview) this.drawPreview(opts.preview)
    this.drawScaleBar()
  }

  private drawGrid(): void {
    const ctx = this.ctx
    const cam = this.camera
    const step = gridStep(cam.zoom)
    const view = cam.bounds()
    ctx.lineWidth = 1

    const drawLines = (s: number, color: string): void => {
      ctx.strokeStyle = color
      ctx.beginPath()
      const x0 = Math.floor(view.minX / s) * s
      for (let x = x0; x <= view.maxX; x += s) {
        const p = cam.worldToScreen({ x, y: 0 })
        ctx.moveTo(Math.round(p.x) + 0.5, 0)
        ctx.lineTo(Math.round(p.x) + 0.5, cam.height)
      }
      const y0 = Math.floor(view.minY / s) * s
      for (let y = y0; y <= view.maxY; y += s) {
        const p = cam.worldToScreen({ x: 0, y })
        ctx.moveTo(0, Math.round(p.y) + 0.5)
        ctx.lineTo(cam.width, Math.round(p.y) + 0.5)
      }
      ctx.stroke()
    }

    drawLines(step, '#1c222e')
    drawLines(step * 5, '#262e3d')

    // World axes.
    const origin = cam.worldToScreen({ x: 0, y: 0 })
    ctx.strokeStyle = '#38445c'
    ctx.beginPath()
    ctx.moveTo(0, Math.round(origin.y) + 0.5)
    ctx.lineTo(cam.width, Math.round(origin.y) + 0.5)
    ctx.moveTo(Math.round(origin.x) + 0.5, 0)
    ctx.lineTo(Math.round(origin.x) + 0.5, cam.height)
    ctx.stroke()
  }

  private shapePath(b: Body, s: Shape): void {
    const ctx = this.ctx
    const cam = this.camera
    const cos = Math.cos(b.angle)
    const sin = Math.sin(b.angle)
    const toW = (p: Vec2): Vec2 => ({
      x: b.position.x + cos * p.x - sin * p.y,
      y: b.position.y + sin * p.x + cos * p.y,
    })
    if (s.kind === 'circle') {
      const c = cam.worldToScreen(toW(s.center))
      ctx.moveTo(c.x + s.radius * cam.zoom, c.y)
      ctx.arc(c.x, c.y, s.radius * cam.zoom, 0, Math.PI * 2)
      return
    }
    s.verts.forEach((v, i) => {
      const p = cam.worldToScreen(toW(v))
      if (i === 0) ctx.moveTo(p.x, p.y)
      else ctx.lineTo(p.x, p.y)
    })
    ctx.closePath()
  }

  /**
   * Draw every visible body, batched by fill colour: one path per colour keeps
   * the number of Canvas2D draw calls near constant instead of growing with
   * the body count, which is what a 300-body scene needs to stay at 60 fps.
   */
  private drawBodies(
    world: WorldImpl,
    selected: string | null,
    hovered: string | null,
    layers: DebugLayers,
  ): void {
    const ctx = this.ctx
    const cam = this.camera
    const view = cam.bounds()
    const buckets = new Map<string, Body[]>()
    const sensors: Body[] = []
    const circles: Body[] = []

    for (const b of world.rawBodies()) {
      if (
        b.aabb.maxX < view.minX ||
        b.aabb.minX > view.maxX ||
        b.aabb.maxY < view.minY ||
        b.aabb.minY > view.maxY
      )
        continue
      if (b.isSensor) {
        sensors.push(b)
        continue
      }
      const key = layers.sleep ? fillFor(b) : b.isStatic ? STATIC_FILL : DEFAULT_FILL
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = []
        buckets.set(key, bucket)
      }
      bucket.push(b)
      if (b.shapes.some((s) => s.kind === 'circle')) circles.push(b)
    }

    for (const [color, bodies] of buckets) {
      ctx.beginPath()
      for (const b of bodies) for (const s of b.shapes) this.shapePath(b, s)
      ctx.fillStyle = color
      ctx.fill()
      ctx.strokeStyle = color === STATIC_FILL ? STATIC_STROKE : 'rgba(0,0,0,0.45)'
      ctx.lineWidth = 1
      ctx.stroke()
    }

    // Spokes on circles so rotation is visible: one path for all of them.
    if (cam.zoom > 8) {
      ctx.beginPath()
      for (const b of circles) {
        for (const s of b.shapes) {
          if (s.kind !== 'circle') continue
          const cos = Math.cos(b.angle)
          const sin = Math.sin(b.angle)
          const c = cam.worldToScreen({
            x: b.position.x + cos * s.center.x - sin * s.center.y,
            y: b.position.y + sin * s.center.x + cos * s.center.y,
          })
          const r = s.radius * cam.zoom
          ctx.moveTo(c.x, c.y)
          ctx.lineTo(c.x + Math.cos(-b.angle) * r, c.y + Math.sin(-b.angle) * r)
        }
      }
      ctx.strokeStyle = 'rgba(0,0,0,0.35)'
      ctx.stroke()
    }

    if (sensors.length > 0) {
      ctx.beginPath()
      for (const b of sensors) for (const s of b.shapes) this.shapePath(b, s)
      ctx.setLineDash([6, 4])
      ctx.strokeStyle = '#e0b23c'
      ctx.lineWidth = 1.5
      ctx.fillStyle = 'rgba(224,178,60,0.10)'
      ctx.fill()
      ctx.stroke()
      ctx.setLineDash([])
    }

    if (layers.centroids) {
      ctx.fillStyle = '#ffffff'
      for (const b of world.rawBodies()) {
        if (b.isStatic) continue
        const c = cam.worldToScreen(b.worldCenter)
        ctx.fillRect(c.x - 1.5, c.y - 1.5, 3, 3)
      }
    }

    for (const id of [hovered, selected]) {
      if (!id) continue
      const b = world.rawBody(id)
      if (!b) continue
      const isSelected = id === selected
      ctx.beginPath()
      for (const s of b.shapes) this.shapePath(b, s)
      ctx.strokeStyle = isSelected ? '#ffd166' : 'rgba(255,255,255,0.5)'
      ctx.lineWidth = isSelected ? 2.5 : 1.5
      ctx.stroke()
    }
  }

  private drawJoints(world: WorldImpl): void {
    const ctx = this.ctx
    const cam = this.camera
    for (const j of world.rawJoints()) {
      if (j instanceof DistanceJoint) {
        const a = cam.worldToScreen(localToWorld(j.a, j.localAnchorA))
        const b = cam.worldToScreen(localToWorld(j.b, j.localAnchorB))
        ctx.strokeStyle = j.stiffness > 0 ? '#79c7a0' : '#9fb2cc'
        ctx.lineWidth = 2
        ctx.beginPath()
        if (j.stiffness > 0) {
          // Draw soft joints as a spring.
          const segs = 12
          for (let i = 0; i <= segs; i++) {
            const t = i / segs
            const ox = (i % 2 === 0 ? 1 : -1) * 4 * (i === 0 || i === segs ? 0 : 1)
            const nx = -(b.y - a.y)
            const ny = b.x - a.x
            const len = Math.hypot(nx, ny) || 1
            const px = a.x + (b.x - a.x) * t + (nx / len) * ox
            const py = a.y + (b.y - a.y) * t + (ny / len) * ox
            if (i === 0) ctx.moveTo(px, py)
            else ctx.lineTo(px, py)
          }
        } else {
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(b.x, b.y)
        }
        ctx.stroke()
        dot(ctx, a, '#9fb2cc')
        dot(ctx, b, '#9fb2cc')
      } else if (j instanceof RevoluteJoint) {
        const a = cam.worldToScreen(localToWorld(j.a, j.localAnchorA))
        ctx.strokeStyle = '#e08f5a'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(a.x, a.y, 6, 0, Math.PI * 2)
        ctx.stroke()
        dot(ctx, a, '#e08f5a')
      } else if (j instanceof MouseJoint) {
        const a = cam.worldToScreen(localToWorld(j.a, j.localAnchor))
        const t = cam.worldToScreen(j.target)
        ctx.strokeStyle = '#ffd166'
        ctx.setLineDash([4, 3])
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(t.x, t.y)
        ctx.stroke()
        ctx.setLineDash([])
        dot(ctx, t, '#ffd166')
      }
    }
  }

  private drawFields(world: WorldImpl): void {
    const ctx = this.ctx
    const cam = this.camera
    ctx.save()
    for (const f of world.rawFields()) {
      const d = f.desc
      ctx.strokeStyle = 'rgba(120,200,255,0.5)'
      ctx.fillStyle = 'rgba(120,200,255,0.06)'
      ctx.lineWidth = 1
      ctx.setLineDash([5, 4])
      const region = 'region' in d ? d.region : undefined
      if (region && region.kind === 'aabb') {
        const a = cam.worldToScreen({ x: region.min.x, y: region.max.y })
        const b = cam.worldToScreen({ x: region.max.x, y: region.min.y })
        ctx.beginPath()
        ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y)
        ctx.fill()
        ctx.stroke()
      } else if (region && region.kind === 'circle') {
        const c = cam.worldToScreen(region.center)
        ctx.beginPath()
        ctx.arc(c.x, c.y, region.radius * cam.zoom, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
      if (d.kind === 'radial') {
        const c = cam.worldToScreen(d.center)
        ctx.setLineDash([])
        ctx.strokeStyle = d.strength >= 0 ? '#9ad1ff' : '#ff9a9a'
        ctx.beginPath()
        ctx.arc(c.x, c.y, 10, 0, Math.PI * 2)
        ctx.moveTo(c.x - 14, c.y)
        ctx.lineTo(c.x + 14, c.y)
        ctx.moveTo(c.x, c.y - 14)
        ctx.lineTo(c.x, c.y + 14)
        ctx.stroke()
      }
      if (d.kind === 'buoyancy') {
        const y = cam.worldToScreen({ x: 0, y: d.surfaceY }).y
        ctx.setLineDash([])
        ctx.fillStyle = 'rgba(90,170,255,0.12)'
        ctx.fillRect(0, y, cam.width, cam.height - y)
        ctx.strokeStyle = 'rgba(140,200,255,0.7)'
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(cam.width, y)
        ctx.stroke()
      }
      if (d.kind === 'uniform') {
        const o = cam.worldToScreen({ x: 0, y: 0 })
        ctx.setLineDash([])
        ctx.strokeStyle = 'rgba(120,200,255,0.6)'
        arrow(ctx, o, { x: o.x + d.force.x * 4, y: o.y - d.force.y * 4 })
      }
    }
    ctx.restore()
  }

  private drawAABBs(world: WorldImpl): void {
    const ctx = this.ctx
    const cam = this.camera
    ctx.strokeStyle = '#4ad2a0'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (const b of world.rawBodies()) {
      const a = cam.worldToScreen({ x: b.aabb.minX, y: b.aabb.maxY })
      const c = cam.worldToScreen({ x: b.aabb.maxX, y: b.aabb.minY })
      ctx.rect(a.x, a.y, c.x - a.x, c.y - a.y)
    }
    ctx.stroke()
  }

  private drawCells(world: WorldImpl): void {
    const ctx = this.ctx
    const cam = this.camera
    const { cellSize, cells } = world.broadphaseInfo()
    ctx.strokeStyle = 'rgba(255,209,102,0.22)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (const c of cells) {
      const a = cam.worldToScreen({ x: c.x * cellSize, y: (c.y + 1) * cellSize })
      const px = cellSize * cam.zoom
      ctx.rect(a.x, a.y, px, px)
    }
    ctx.stroke()
  }

  private drawContacts(world: WorldImpl): void {
    const ctx = this.ctx
    const cam = this.camera
    const contacts = world.rawContacts()
    ctx.beginPath()
    for (const c of contacts) {
      for (const p of c.points) {
        const s = cam.worldToScreen(p.point)
        ctx.moveTo(s.x + 3, s.y)
        ctx.arc(s.x, s.y, 3, 0, Math.PI * 2)
      }
    }
    ctx.fillStyle = '#ff6b6b'
    ctx.fill()

    ctx.beginPath()
    for (const c of contacts) {
      for (const p of c.points) {
        const s = cam.worldToScreen(p.point)
        const tip = cam.worldToScreen({
          x: p.point.x + c.normal.x * 0.35,
          y: p.point.y + c.normal.y * 0.35,
        })
        arrowPath(ctx, s, tip)
      }
    }
    ctx.strokeStyle = '#ffb36b'
    ctx.lineWidth = 1.5
    ctx.stroke()
  }

  private drawVelocities(world: WorldImpl): void {
    const ctx = this.ctx
    const cam = this.camera
    ctx.strokeStyle = '#7ee787'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    for (const b of world.rawBodies()) {
      if (b.isStatic) continue
      const speed = Math.hypot(b.velocity.x, b.velocity.y)
      if (speed < 1e-3) continue
      const from = cam.worldToScreen(b.worldCenter)
      const to = cam.worldToScreen({
        x: b.worldCenter.x + b.velocity.x * 0.25,
        y: b.worldCenter.y + b.velocity.y * 0.25,
      })
      arrowPath(ctx, from, to)
    }
    ctx.stroke()
  }

  private drawTrails(): void {
    const ctx = this.ctx
    const cam = this.camera
    ctx.strokeStyle = 'rgba(255,209,102,0.7)'
    ctx.lineWidth = 1.5
    for (const t of this.trails.values()) {
      if (t.length < 2) continue
      ctx.beginPath()
      t.forEach((p, i) => {
        const s = cam.worldToScreen(p)
        if (i === 0) ctx.moveTo(s.x, s.y)
        else ctx.lineTo(s.x, s.y)
      })
      ctx.stroke()
    }
  }

  private drawPreview(preview: {
    kind: 'circle' | 'box' | 'polygon'
    points: Vec2[]
    radius?: number
  }): void {
    const ctx = this.ctx
    const cam = this.camera
    ctx.save()
    ctx.strokeStyle = '#ffd166'
    ctx.setLineDash([5, 4])
    ctx.lineWidth = 1.5
    ctx.beginPath()
    if (preview.kind === 'circle' && preview.points.length > 0) {
      const c = cam.worldToScreen(preview.points[0])
      ctx.arc(c.x, c.y, Math.max(1, (preview.radius ?? 0) * cam.zoom), 0, Math.PI * 2)
    } else if (preview.kind === 'box' && preview.points.length === 2) {
      const a = cam.worldToScreen(preview.points[0])
      const b = cam.worldToScreen(preview.points[1])
      ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y))
    } else {
      preview.points.forEach((p, i) => {
        const s = cam.worldToScreen(p)
        if (i === 0) ctx.moveTo(s.x, s.y)
        else ctx.lineTo(s.x, s.y)
      })
    }
    ctx.stroke()
    ctx.setLineDash([])
    for (const p of preview.points) dot(ctx, cam.worldToScreen(p), '#ffd166')
    ctx.restore()
  }

  /** Scale indicator: a bar of a whole number of metres. */
  private drawScaleBar(): void {
    const ctx = this.ctx
    const cam = this.camera
    const step = gridStep(cam.zoom)
    const px = step * cam.zoom
    const x = 16
    const y = cam.height - 18
    ctx.strokeStyle = '#c7d2e0'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + px, y)
    ctx.moveTo(x, y - 5)
    ctx.lineTo(x, y + 5)
    ctx.moveTo(x + px, y - 5)
    ctx.lineTo(x + px, y + 5)
    ctx.stroke()
    ctx.fillStyle = '#c7d2e0'
    ctx.font = '12px ui-monospace, monospace'
    ctx.textBaseline = 'bottom'
    const label = step >= 1 ? `${step} m` : `${(step * 100).toFixed(0)} cm`
    ctx.fillText(label, x + px + 8, y + 5)
    ctx.fillText(`${cam.zoom.toFixed(0)} px/m`, x, y - 10)
  }
}

function localToWorld(b: Body, local: Vec2): Vec2 {
  const cos = Math.cos(b.angle)
  const sin = Math.sin(b.angle)
  return {
    x: b.position.x + cos * local.x - sin * local.y,
    y: b.position.y + sin * local.x + cos * local.y,
  }
}

function dot(ctx: CanvasRenderingContext2D, p: Vec2, color: string): void {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(p.x, p.y, 3, 0, Math.PI * 2)
  ctx.fill()
}

function arrow(ctx: CanvasRenderingContext2D, from: Vec2, to: Vec2): void {
  ctx.beginPath()
  arrowPath(ctx, from, to)
  ctx.stroke()
}

/** Append an arrow to the current path (so many can be stroked at once). */
function arrowPath(ctx: CanvasRenderingContext2D, from: Vec2, to: Vec2): void {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len = Math.hypot(dx, dy)
  if (len < 0.5) return
  const ux = dx / len
  const uy = dy / len
  ctx.moveTo(from.x, from.y)
  ctx.lineTo(to.x, to.y)
  ctx.lineTo(to.x - ux * 6 - uy * 3, to.y - uy * 6 + ux * 3)
  ctx.moveTo(to.x, to.y)
  ctx.lineTo(to.x - ux * 6 + uy * 3, to.y - uy * 6 - ux * 3)
}
