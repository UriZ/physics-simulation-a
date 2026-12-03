import type { App } from './app'
import type { DebugLayers } from './renderer'
import { el, qs } from './dom'

const TOGGLES: Array<{ key: keyof DebugLayers; label: string; testid?: string; hotkey: string }> = [
  { key: 'contacts', label: 'Contacts', testid: 'debug-toggle-contacts', hotkey: 'C' },
  { key: 'aabb', label: 'AABBs', testid: 'debug-toggle-aabb', hotkey: 'B' },
  { key: 'velocity', label: 'Velocity', testid: 'debug-toggle-velocity', hotkey: 'V' },
  { key: 'cells', label: 'Grid cells', testid: 'debug-toggle-cells', hotkey: 'L' },
  { key: 'sleep', label: 'Sleep tint', testid: 'debug-toggle-sleep', hotkey: 'Z' },
  { key: 'joints', label: 'Joints', testid: 'debug-toggle-joints', hotkey: 'J' },
  { key: 'fields', label: 'Fields', testid: 'debug-toggle-fields', hotkey: 'F' },
  { key: 'trails', label: 'Trails', testid: 'debug-toggle-trails', hotkey: 'T' },
  { key: 'centroids', label: 'Centres of mass', testid: 'debug-toggle-centroids', hotkey: 'M' },
]

/** Stats readout plus the individually toggleable debug layers. */
export class Hud {
  private stats: HTMLElement
  private boxes = new Map<keyof DebugLayers, HTMLInputElement>()

  constructor(private app: App) {
    this.stats = qs('#hud-stats')
    const host = qs('#hud-toggles')
    for (const t of TOGGLES) {
      const input = el('input', { type: 'checkbox', ...(t.testid ? { 'data-testid': t.testid } : {}) })
      input.checked = app.layers[t.key]
      input.addEventListener('change', () => {
        app.layers[t.key] = input.checked
        if (t.key === 'trails' && !input.checked) app.renderer.clearTrails()
      })
      this.boxes.set(t.key, input)
      host.append(el('label', { title: `Toggle with ${t.hotkey}` }, [input, document.createTextNode(t.label)]))
    }
  }

  toggle(key: keyof DebugLayers): void {
    this.app.layers[key] = !this.app.layers[key]
    const box = this.boxes.get(key)
    if (box) box.checked = this.app.layers[key]
    if (key === 'trails' && !this.app.layers[key]) this.app.renderer.clearTrails()
  }

  syncToggles(): void {
    for (const [key, box] of this.boxes) box.checked = this.app.layers[key]
  }

  refresh(): void {
    const app = this.app
    const s = app.world.stats()
    const bodies = app.world.rawBodies()
    let asleep = 0
    let dynamic = 0
    for (const b of bodies) {
      if (b.isStatic) continue
      dynamic++
      if (b.asleep) asleep++
    }
    const rows: Array<[string, string]> = [
      ['fps', app.fps.toFixed(0)],
      ['step ms', s.stepTimeMs.toFixed(2)],
      ['bodies', `${s.bodyCount}`],
      ['dynamic', `${dynamic}`],
      ['contacts', `${s.contactCount}`],
      ['asleep', `${asleep}`],
      ['steps', `${s.steps}`],
      ['sim time', `${(s.steps * app.world.fixedTimeStep).toFixed(2)} s`],
      ['joints', `${app.world.rawJoints().length}`],
      ['fields', `${app.world.rawFields().length}`],
      ['score', `${app.world.score()}`],
      ['render px', `${(app.renderer.maxBackingPixels / 1e6).toFixed(1)}M`],
    ]
    this.stats.innerHTML = rows
      .map(([k, v]) => `<span class="muted">${k}</span><b data-testid="hud-${k.replace(/ /g, '-')}">${v}</b>`)
      .join('')
  }
}
