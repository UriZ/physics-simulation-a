import type { Scene } from '../core'

/** Undo/redo over whole-scene snapshots. Scenes are small, edits are rare. */
export class UndoStack {
  private past: string[] = []
  private future: string[] = []
  private limit: number

  constructor(limit = 60) {
    this.limit = limit
  }

  push(scene: Scene): void {
    this.past.push(JSON.stringify(scene))
    if (this.past.length > this.limit) this.past.shift()
    this.future.length = 0
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  undo(current: Scene): Scene | null {
    const prev = this.past.pop()
    if (!prev) return null
    this.future.push(JSON.stringify(current))
    return JSON.parse(prev) as Scene
  }

  redo(current: Scene): Scene | null {
    const next = this.future.pop()
    if (!next) return null
    this.past.push(JSON.stringify(current))
    return JSON.parse(next) as Scene
  }

  clear(): void {
    this.past.length = 0
    this.future.length = 0
  }
}

/**
 * Rolling record of recent simulation states so the user can scrub back.
 * States are kept as serialized scenes, sampled every `everySteps` steps.
 */
export class Rewind {
  private frames: Scene[] = []
  everySteps: number
  capacity: number

  constructor(seconds = 20, hz = 10, fixedStep = 1 / 60) {
    this.everySteps = Math.max(1, Math.round(1 / (hz * fixedStep)))
    this.capacity = Math.max(2, Math.round(seconds * hz))
  }

  get length(): number {
    return this.frames.length
  }

  clear(): void {
    this.frames.length = 0
  }

  maybeRecord(steps: number, serialize: () => Scene): void {
    if (steps % this.everySteps !== 0) return
    this.frames.push(serialize())
    if (this.frames.length > this.capacity) this.frames.shift()
  }

  at(index: number): Scene | undefined {
    return this.frames[Math.max(0, Math.min(this.frames.length - 1, index))]
  }

  /** Drop everything after `index`, so play-from-here continues cleanly. */
  truncate(index: number): void {
    this.frames.length = Math.min(this.frames.length, index + 1)
  }
}
