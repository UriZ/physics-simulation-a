import {
  cloneScene,
  loadScene,
  WorldImpl,
  type BodyDesc,
  type Scene,
  type Vec2,
  type WorldStats,
} from '../core'
import { Camera } from './camera'
import { defaultLayers, Renderer, type DebugLayers } from './renderer'
import { Rewind, UndoStack } from './history'
import { fetchScene, SCENE_FILES } from './sceneio'

export type ToolName = 'select' | 'circle' | 'box' | 'polygon' | 'joint' | 'field'

export interface SimTestHook {
  version: 1
  world: WorldImpl
  loadScene(scene: Scene): void
  reset(): void
  play(): void
  pause(): void
  stepOnce(): void
  isPaused(): boolean
  stats(): WorldStats & { fps: number }
  select(id: string | null): void
  selected(): string | null
  canvas(): HTMLCanvasElement
  worldToScreen(p: Vec2): Vec2
  screenToWorld(p: Vec2): Vec2
}

const DEFAULT_SCENE: Scene = {
  version: 1,
  name: 'empty',
  world: { gravity: { x: 0, y: -9.81 }, fixedTimeStep: 1 / 60, seed: 0 },
  materials: {
    rubber: { density: 1.2, restitution: 0.85, friction: 0.5 },
    wood: { density: 0.7, restitution: 0.2, friction: 0.5 },
    steel: { density: 7.8, restitution: 0.3, friction: 0.25 },
    ice: { density: 0.9, restitution: 0.05, friction: 0.02 },
    stone: { density: 2.4, restitution: 0.1, friction: 0.7 },
  },
  bodies: [
    {
      id: 'ground',
      shape: { kind: 'box', width: 60, height: 1 },
      position: { x: 0, y: -0.5 },
      static: true,
      material: 'stone',
      tags: ['ground'],
    },
  ],
  fields: [],
  joints: [],
  rules: [],
}

export class App {
  canvas: HTMLCanvasElement
  camera = new Camera()
  renderer: Renderer
  world: WorldImpl
  /** the scene as last loaded or reset to; `reset()` returns to this */
  initialScene: Scene
  sceneName = 'empty'

  paused = true
  tool: ToolName = 'select'
  material = 'wood'
  timeScale = 1
  layers: DebugLayers = defaultLayers()
  selected: string | null = null
  hovered: string | null = null
  preview: { kind: 'circle' | 'box' | 'polygon'; points: Vec2[]; radius?: number } | null = null

  undoStack = new UndoStack()
  rewind = new Rewind()
  /** null = live; otherwise the rewind frame being shown */
  rewindIndex: number | null = null

  fps = 0
  private frameTimes: number[] = []
  private accumulator = 0
  private lastFrame = 0
  /** fired after any change the panels should redraw for */
  onChange: () => void = () => {}
  toast: (msg: string, isError?: boolean) => void = () => {}

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.renderer = new Renderer(canvas, this.camera)
    this.initialScene = cloneScene(DEFAULT_SCENE)
    this.world = loadScene(this.initialScene) as WorldImpl
    this.camera.center = { x: 0, y: 4 }
  }

  // ---- world lifecycle ----------------------------------------------------

  private setWorld(scene: Scene): void {
    this.adoptWorld(loadScene(scene) as WorldImpl)
  }

  private adoptWorld(world: WorldImpl): void {
    this.world = world
    this.world.name = this.sceneName
    this.renderer.clearTrails()
    if (this.selected && !this.world.rawBody(this.selected)) this.selected = null
    this.hook.world = this.world
    this.accumulator = 0
    this.onChange()
  }

  /**
   * Replace the current scene. Becomes the reset point. A scene that fails to
   * build (duplicate ids, a joint naming a missing body) throws without
   * disturbing the world that is already running.
   */
  load(scene: Scene, name?: string, options: { fit?: boolean; pushUndo?: boolean } = {}): void {
    const copy = cloneScene(scene)
    const next = loadScene(copy) as WorldImpl
    if (options.pushUndo !== false) this.undoStack.push(this.currentSceneForHistory())
    this.sceneName = name ?? scene.name ?? 'scene'
    this.initialScene = copy
    this.rewind.clear()
    this.rewindIndex = null
    this.adoptWorld(next)
    if (options.fit !== false) this.fitView()
  }

  /** Reload the current scene from its initial state. */
  reset(): void {
    // Resetting throws away whatever was built since the scene loaded, so
    // leave an undo point behind.
    this.undoStack.push(this.currentSceneForHistory())
    this.rewind.clear()
    this.rewindIndex = null
    this.setWorld(this.initialScene)
  }

  async loadBenchmark(stem: string): Promise<void> {
    try {
      const scene = await fetchScene(stem)
      this.load(scene, stem)
      this.toast(`Loaded ${stem}`)
    } catch (err) {
      this.toast(`Could not load scene "${stem}": ${(err as Error).message}`, true)
    }
  }

  get sceneList(): readonly string[] {
    return SCENE_FILES
  }

  /** Snapshot used for undo: the live state, so undo restores what you saw. */
  currentSceneForHistory(): Scene {
    const s = this.world.serialize()
    s.name = this.sceneName
    return s
  }

  undo(): void {
    const scene = this.undoStack.undo(this.currentSceneForHistory())
    if (!scene) {
      this.toast('Nothing to undo')
      return
    }
    this.initialScene = cloneScene(scene)
    this.rewind.clear()
    this.rewindIndex = null
    this.setWorld(scene)
  }

  redo(): void {
    const scene = this.undoStack.redo(this.currentSceneForHistory())
    if (!scene) {
      this.toast('Nothing to redo')
      return
    }
    this.initialScene = cloneScene(scene)
    this.rewind.clear()
    this.rewindIndex = null
    this.setWorld(scene)
  }

  /** Record an undo point before a structural edit. */
  mark(): void {
    this.undoStack.push(this.currentSceneForHistory())
  }

  // ---- playback -----------------------------------------------------------

  play(): void {
    if (this.rewindIndex !== null) this.commitRewind()
    this.paused = false
    this.onChange()
  }

  pause(): void {
    this.paused = true
    this.onChange()
  }

  togglePlay(): void {
    if (this.paused) this.play()
    else this.pause()
  }

  stepOnce(): void {
    if (this.rewindIndex !== null) this.commitRewind()
    this.paused = true
    this.world.step()
    this.afterStep()
    this.onChange()
  }

  private afterStep(): void {
    this.rewind.maybeRecord(this.world.stats().steps, () => this.world.serialize())
    if (this.layers.trails) this.renderer.recordTrails(this.world, this.selected)
  }

  /** Show a recorded frame (pauses the simulation). */
  showRewind(index: number): void {
    const frame = this.rewind.at(index)
    if (!frame) return
    this.paused = true
    this.rewindIndex = index
    this.setWorld(frame)
  }

  /** Continue from the frame currently shown, dropping the newer ones. */
  commitRewind(): void {
    if (this.rewindIndex === null) return
    this.rewind.truncate(this.rewindIndex)
    this.rewindIndex = null
  }

  // ---- selection and editing ---------------------------------------------

  select(id: string | null): void {
    this.selected = id && this.world.rawBody(id) ? id : null
    this.renderer.clearTrails()
    this.onChange()
  }

  deleteSelected(): void {
    if (!this.selected) {
      this.toast('Nothing selected')
      return
    }
    this.mark()
    this.world.removeBody(this.selected)
    this.selected = null
    this.onChange()
  }

  addBody(desc: BodyDesc): string {
    this.mark()
    const id = this.world.addBody(desc)
    this.select(id)
    return id
  }

  fitView(): void {
    const all = this.world.rawBodies()
    // Frame what moves: a 60 m wide ground would otherwise zoom everything out.
    const dynamic = all.filter((b) => !b.isStatic)
    const bodies = dynamic.length > 0 ? dynamic : all
    if (bodies.length === 0) {
      this.camera.center = { x: 0, y: 4 }
      this.camera.zoom = 40
      return
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const b of bodies) {
      minX = Math.min(minX, b.aabb.minX)
      minY = Math.min(minY, b.aabb.minY)
      maxX = Math.max(maxX, b.aabb.maxX)
      maxY = Math.max(maxY, b.aabb.maxY)
    }
    // Always show a little of the surroundings.
    const pad = Math.max(1, 0.15 * Math.max(maxX - minX, maxY - minY))
    this.camera.fit({ x: minX - pad, y: minY - pad }, { x: maxX + pad, y: maxY + pad })
    this.camera.zoom = Math.min(90, Math.max(6, this.camera.zoom))
  }

  // ---- frame loop ---------------------------------------------------------

  start(): void {
    this.lastFrame = performance.now()
    const frame = (now: number): void => {
      const dt = Math.min((now - this.lastFrame) / 1000, 0.25)
      this.lastFrame = now
      this.frameTimes.push(dt)
      if (this.frameTimes.length > 30) this.frameTimes.shift()
      const mean = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
      this.fps = mean > 0 ? 1 / mean : 0
      this.adaptRenderScale(mean)

      if (!this.paused) {
        const h = this.world.fixedTimeStep
        this.accumulator += dt * this.timeScale
        // Cap catch-up so a slow frame cannot spiral.
        let budget = 6
        while (this.accumulator >= h && budget-- > 0) {
          this.accumulator -= h
          this.world.step()
          this.afterStep()
        }
        if (budget <= 0) this.accumulator = 0
      }

      this.renderer.syncSize()
      this.renderer.draw(this.world, {
        layers: this.layers,
        selected: this.selected,
        hovered: this.hovered,
        preview: this.preview,
      })
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }

  /**
   * Keep the frame inside the 60 fps budget by trading backing-store
   * resolution: on a heavy scene the canvas rasterisation, not the
   * simulation, is what costs the frame. Hysteresis stops it oscillating.
   */
  private adaptTicks = 0
  private adaptRenderScale(meanFrameSeconds: number): void {
    if (this.frameTimes.length < 20) return
    if (++this.adaptTicks < 30) return
    this.adaptTicks = 0
    const ms = meanFrameSeconds * 1000
    const r = this.renderer
    if (ms > 18.5 && r.maxBackingPixels > 1.4e6) {
      r.maxBackingPixels = Math.max(1.4e6, r.maxBackingPixels * 0.72)
    } else if (ms < 13.5 && r.maxBackingPixels < 2.6e6) {
      r.maxBackingPixels = Math.min(2.6e6, r.maxBackingPixels * 1.2)
    }
  }

  // ---- automation hook ----------------------------------------------------

  hook: SimTestHook = {
    version: 1,
    world: undefined as unknown as WorldImpl,
    loadScene: (scene: Scene) => this.load(scene, scene.name),
    reset: () => this.reset(),
    play: () => this.play(),
    pause: () => this.pause(),
    stepOnce: () => this.stepOnce(),
    isPaused: () => this.paused,
    stats: () => ({ ...this.world.stats(), fps: this.fps }),
    select: (id: string | null) => this.select(id),
    selected: () => this.selected,
    canvas: () => this.canvas,
    worldToScreen: (p: Vec2) => this.camera.worldToScreen(p),
    screenToWorld: (p: Vec2) => this.camera.screenToWorld(p),
  }

  installHook(): void {
    this.hook.world = this.world
    ;(window as unknown as { __sim: SimTestHook }).__sim = this.hook
  }
}
