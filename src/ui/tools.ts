import type { BodyDesc, Vec2 } from '../core'
import type { App } from './app'

const MIN_SIZE = 0.05

interface PointerState {
  id: number
  start: Vec2
  startScreen: Vec2
  last: Vec2
  button: number
}

/**
 * All pointer interaction: selection, physical dragging, shape creation,
 * joint and field placement, panning, zooming and pinch-zoom on touch.
 */
export class PointerController {
  private pointers = new Map<number, PointerState>()
  private mode: 'idle' | 'pan' | 'grab' | 'move' | 'create' | 'pinch' = 'idle'
  private grabHandle: string | null = null
  private polygonPoints: Vec2[] = []
  private jointStart: { bodyId: string; point: Vec2 } | null = null
  private moveOffset: Vec2 = { x: 0, y: 0 }
  private pinchStart = { dist: 0, zoom: 1 }

  constructor(private app: App) {
    const c = app.canvas
    c.addEventListener('pointerdown', this.onDown)
    c.addEventListener('pointermove', this.onMove)
    c.addEventListener('pointerup', this.onUp)
    c.addEventListener('pointercancel', this.onUp)
    c.addEventListener('wheel', this.onWheel, { passive: false })
    c.addEventListener('dblclick', this.onDoubleClick)
    c.addEventListener('contextmenu', (e) => e.preventDefault())
  }

  /** Screen position relative to the canvas, in CSS pixels. */
  private local(e: PointerEvent | WheelEvent | MouseEvent): Vec2 {
    const r = this.app.canvas.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  private world(e: PointerEvent | WheelEvent | MouseEvent): Vec2 {
    return this.app.camera.screenToWorld(this.local(e))
  }

  cancel(): void {
    this.polygonPoints = []
    this.jointStart = null
    this.app.preview = null
    this.releaseGrab()
    this.mode = 'idle'
    this.app.canvas.classList.remove('grabbing')
  }

  private releaseGrab(): void {
    if (this.grabHandle) {
      this.app.world.remove(this.grabHandle)
      this.grabHandle = null
    }
  }

  /**
   * Pointer capture is best-effort: Chrome throws NotFoundError when the
   * event was synthesised (as an automation script does) rather than coming
   * from a real pointer, and an uncaught error there would kill the gesture.
   */
  private capture(id: number, on: boolean): void {
    try {
      const c = this.app.canvas
      if (on) c.setPointerCapture(id)
      else if (c.hasPointerCapture(id)) c.releasePointerCapture(id)
    } catch {
      /* synthetic pointer: nothing to capture */
    }
  }

  private onDown = (e: PointerEvent): void => {
    this.capture(e.pointerId, true)
    const screen = this.local(e)
    const w = this.world(e)
    this.pointers.set(e.pointerId, {
      id: e.pointerId,
      start: w,
      startScreen: screen,
      last: w,
      button: e.button,
    })

    if (this.pointers.size === 2) {
      // Two fingers: pinch to zoom and pan.
      const [a, b] = [...this.pointers.values()]
      this.pinchStart = {
        dist: Math.hypot(a.startScreen.x - b.startScreen.x, a.startScreen.y - b.startScreen.y),
        zoom: this.app.camera.zoom,
      }
      this.mode = 'pinch'
      this.app.preview = null
      this.releaseGrab()
      return
    }

    const app = this.app
    const panRequested = e.button === 1 || e.button === 2 || e.altKey

    if (panRequested) {
      this.mode = 'pan'
      return
    }

    switch (app.tool) {
      case 'select': {
        const body = app.world.bodyAtPoint(w)
        if (!body) {
          app.select(null)
          this.mode = 'pan'
          return
        }
        app.select(body.id)
        if (body.isStatic) {
          // Static bodies are moved by editing, never by a constraint.
          if (app.paused) {
            app.mark()
            this.moveOffset = { x: body.position.x - w.x, y: body.position.y - w.y }
            this.mode = 'move'
          } else {
            this.mode = 'idle'
            app.toast('Static bodies can only be moved while paused')
          }
          return
        }
        if (app.paused) {
          app.mark()
          this.moveOffset = { x: body.position.x - w.x, y: body.position.y - w.y }
          this.mode = 'move'
        } else {
          this.grabHandle = app.world.addJoint({
            kind: 'mouse',
            a: body.id,
            target: w,
            anchor: w,
            stiffness: 8,
            damping: 0.9,
            maxForce: 2000 * Math.max(body.mass, 0.05),
          })
          this.mode = 'grab'
          app.canvas.classList.add('grabbing')
        }
        return
      }
      case 'circle':
        this.mode = 'create'
        app.preview = { kind: 'circle', points: [w], radius: 0 }
        return
      case 'box':
        this.mode = 'create'
        app.preview = { kind: 'box', points: [w, w] }
        return
      case 'polygon': {
        this.polygonPoints.push(w)
        app.preview = { kind: 'polygon', points: [...this.polygonPoints, w] }
        this.mode = 'idle'
        return
      }
      case 'joint': {
        const body = app.world.bodyAtPoint(w)
        if (!this.jointStart) {
          if (!body) {
            app.toast('Click a body to start the joint')
            return
          }
          this.jointStart = { bodyId: body.id, point: w }
          app.preview = { kind: 'polygon', points: [w, w] }
          return
        }
        this.finishJoint(w, body?.id ?? null)
        return
      }
      case 'field': {
        app.mark()
        app.world.addField({
          kind: 'radial',
          center: w,
          strength: 40,
          falloff: 'inverseSquare',
          region: { kind: 'circle', center: w, radius: 12 },
        })
        app.toast('Added a radial attractor (inverse square)')
        app.onChange()
        return
      }
    }
  }

  private onMove = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId)
    const w = this.world(e)
    const app = this.app

    if (!p) {
      // Hover highlight only.
      const body = app.tool === 'select' ? app.world.bodyAtPoint(w) : undefined
      app.hovered = body ? body.id : null
      if (this.jointStart) {
        app.preview = { kind: 'polygon', points: [this.jointStart.point, w] }
      }
      return
    }

    if (this.mode === 'pinch' && this.pointers.size === 2) {
      p.last = w
      const [a, b] = [...this.pointers.values()]
      const screenA = this.app.camera.worldToScreen(a.last)
      const screenB = this.app.camera.worldToScreen(b.last)
      const dist = Math.hypot(screenA.x - screenB.x, screenA.y - screenB.y)
      if (this.pinchStart.dist > 1 && dist > 1) {
        const mid = { x: (screenA.x + screenB.x) / 2, y: (screenA.y + screenB.y) / 2 }
        const factor = (this.pinchStart.zoom * (dist / this.pinchStart.dist)) / app.camera.zoom
        app.camera.zoomAt(mid, factor)
      }
      return
    }

    switch (this.mode) {
      case 'pan': {
        const screen = this.local(e)
        app.camera.panByScreen(screen.x - p.startScreen.x, screen.y - p.startScreen.y)
        p.startScreen = screen
        return
      }
      case 'grab':
        if (this.grabHandle) app.world.setJointTarget(this.grabHandle, w)
        return
      case 'move': {
        const body = app.selected ? app.world.rawBody(app.selected) : undefined
        if (!body) return
        body.setTransform({ x: w.x + this.moveOffset.x, y: w.y + this.moveOffset.y }, body.angle)
        body.velocity.x = 0
        body.velocity.y = 0
        body.wake()
        app.onChange()
        return
      }
      case 'create': {
        if (!app.preview) return
        if (app.preview.kind === 'circle') {
          app.preview.radius = Math.hypot(w.x - p.start.x, w.y - p.start.y)
        } else if (app.preview.kind === 'box') {
          app.preview.points[1] = w
        }
        return
      }
    }
  }

  private onUp = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId)
    this.pointers.delete(e.pointerId)
    this.capture(e.pointerId, false)
    const app = this.app
    const w = this.world(e)

    if (this.mode === 'create' && p && app.preview) {
      this.finishCreate(p.start, w)
    }
    if (this.mode === 'grab') this.releaseGrab()
    if (this.mode === 'move') app.onChange()

    app.canvas.classList.remove('grabbing')
    if (this.pointers.size === 0) this.mode = 'idle'
  }

  private onDoubleClick = (e: MouseEvent): void => {
    if (this.app.tool === 'polygon' && this.polygonPoints.length >= 3) {
      this.finishPolygon()
      return
    }
    // Double click with the select tool centres the view on a body.
    const w = this.app.camera.screenToWorld(this.local(e))
    const body = this.app.world.bodyAtPoint(w)
    if (body) this.app.camera.center = { x: body.position.x, y: body.position.y }
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    const factor = Math.pow(0.999, e.deltaY * (e.deltaMode === 1 ? 16 : 1))
    this.app.camera.zoomAt(this.local(e), factor)
  }

  /** Enter finishes a polygon; called from the keyboard handler. */
  finishPolygonFromKeyboard(): void {
    if (this.polygonPoints.length >= 3) this.finishPolygon()
    else this.cancel()
  }

  private baseDesc(position: Vec2): Omit<BodyDesc, 'shape'> {
    const desc: Omit<BodyDesc, 'shape'> = { position, tags: [] }
    // An empty picker means "no material", not a material named "".
    if (this.app.material) desc.material = this.app.material
    return desc
  }

  private finishCreate(start: Vec2, end: Vec2): void {
    const app = this.app
    if (app.preview?.kind === 'circle') {
      const radius = Math.max(MIN_SIZE, Math.hypot(end.x - start.x, end.y - start.y))
      app.addBody({ ...this.baseDesc(start), shape: { kind: 'circle', radius } })
      app.toast(`Circle r=${radius.toFixed(2)} m`)
    } else if (app.preview?.kind === 'box') {
      const width = Math.max(MIN_SIZE, Math.abs(end.x - start.x))
      const height = Math.max(MIN_SIZE, Math.abs(end.y - start.y))
      const center = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
      app.addBody({ ...this.baseDesc(center), shape: { kind: 'box', width, height } })
      app.toast(`Box ${width.toFixed(2)} x ${height.toFixed(2)} m`)
    }
    app.preview = null
  }

  private finishPolygon(): void {
    const app = this.app
    const hull = convexHull(this.polygonPoints)
    this.polygonPoints = []
    app.preview = null
    if (hull.length < 3) {
      app.toast('A polygon needs at least 3 points that are not collinear', true)
      return
    }
    const centroid = hull.reduce((a, p) => ({ x: a.x + p.x / hull.length, y: a.y + p.y / hull.length }), {
      x: 0,
      y: 0,
    })
    const points = hull.map((p) => ({ x: p.x - centroid.x, y: p.y - centroid.y }))
    app.addBody({ ...this.baseDesc(centroid), shape: { kind: 'polygon', points } })
    app.toast(`Polygon with ${points.length} points`)
  }

  private finishJoint(point: Vec2, otherId: string | null): void {
    const app = this.app
    const start = this.jointStart
    this.jointStart = null
    app.preview = null
    if (!start) return
    if (otherId === start.bodyId) {
      app.toast('Pick a different body (or empty space for a world anchor)', true)
      return
    }
    app.mark()
    app.world.addJoint({
      kind: 'distance',
      a: start.bodyId,
      b: otherId,
      anchorA: start.point,
      anchorB: point,
    })
    app.toast(otherId ? `Joint ${start.bodyId} ↔ ${otherId}` : `Joint ${start.bodyId} ↔ world`)
    app.onChange()
  }
}

/** Monotone chain convex hull, counter-clockwise, collinear points dropped. */
export function convexHull(points: Vec2[]): Vec2[] {
  if (points.length < 3) return []
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const cross = (o: Vec2, a: Vec2, b: Vec2): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower: Vec2[] = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9)
      lower.pop()
    lower.push(p)
  }
  const upper: Vec2[] = []
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9)
      upper.pop()
    upper.push(p)
  }
  lower.pop()
  upper.pop()
  const hull = lower.concat(upper)
  return hull.length >= 3 ? hull : []
}
