import './styles.css'
import { App } from './ui/app'
import { el, qs } from './ui/dom'
import { Hud } from './ui/hud'
import { Inspector } from './ui/inspector'
import { RuleEditor } from './ui/ruleeditor'
import { downloadScene, readSceneFile, SCENE_FILES } from './ui/sceneio'
import { PointerController } from './ui/tools'
import type { DebugLayers } from './ui/renderer'

const SHORTCUTS: Array<[string, string]> = [
  ['Space', 'Play / pause'],
  ['.', 'Single step (while paused)'],
  ['R', 'Reset the scene'],
  ['1 … 6', 'Select / circle / box / polygon / joint / field tool'],
  ['Click + drag', 'Create a shape, or grab a body while running'],
  ['Drag empty space', 'Pan — also middle, right or Alt + drag'],
  ['Wheel / pinch', 'Zoom at the cursor'],
  ['Enter', 'Finish the polygon being drawn'],
  ['Esc', 'Cancel the current drawing or placement'],
  ['Delete / Backspace', 'Delete the selected body'],
  ['Double click', 'Centre the view on a body'],
  ['F', 'Toggle the field overlay'],
  ['C / B / V', 'Toggle contacts / AABBs / velocity overlays'],
  ['L / Z / J / T / M', 'Toggle cells / sleep / joints / trails / centres of mass'],
  ['A', 'Fit the whole scene in the view'],
  ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo'],
  ['Ctrl+S / Ctrl+O', 'Save scene / open a scene file'],
  ['?', 'Show this help'],
]

function boot(): void {
  const canvas = qs<HTMLCanvasElement>('#viewport')
  const app = new App(canvas)
  const pointer = new PointerController(app)
  const inspector = new Inspector(app)
  const hud = new Hud(app)
  const rules = new RuleEditor(app)

  // ---- toast -------------------------------------------------------------
  const toastEl = qs('#toast')
  let toastTimer = 0
  app.toast = (msg: string, isError = false): void => {
    toastEl.textContent = msg
    toastEl.style.borderColor = isError ? 'var(--danger)' : 'var(--line)'
    toastEl.classList.add('show')
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2600)
  }

  // ---- toolbar -----------------------------------------------------------
  const playBtn = qs<HTMLButtonElement>('#btn-play')
  // The spec allows one control to carry both ids.
  playBtn.setAttribute('data-testid', 'play')
  playBtn.setAttribute('data-testid-pause', 'pause')
  const pauseAlias = el('span', { 'data-testid': 'pause', hidden: 'hidden' })
  playBtn.append(pauseAlias)

  const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('#tool-group button')]
  const sceneMenu = qs<HTMLSelectElement>('#scene-menu')
  const materialSelect = qs<HTMLSelectElement>('#material-select')
  const speedSelect = qs<HTMLSelectElement>('#speed-select')
  const rewindSlider = qs<HTMLInputElement>('#rewind-slider')
  const rewindLabel = qs('#rewind-label')
  const hintBar = qs('#hint-bar')
  const scoreBadge = qs('#score-badge')
  const undoBtn = qs<HTMLButtonElement>('#btn-undo')
  const redoBtn = qs<HTMLButtonElement>('#btn-redo')

  sceneMenu.append(el('option', { value: '', text: '— pick a scene —' }))
  for (const stem of SCENE_FILES) sceneMenu.append(el('option', { value: stem, text: stem }))
  sceneMenu.addEventListener('change', () => {
    const stem = sceneMenu.value
    if (!stem) return
    void app.loadBenchmark(stem)
  })

  const syncMaterials = (): void => {
    const names = Object.keys(app.world.materials)
    materialSelect.textContent = ''
    materialSelect.append(el('option', { value: '', text: '(default)' }))
    for (const n of names) materialSelect.append(el('option', { value: n, text: n }))
    materialSelect.value = names.includes(app.material) ? app.material : ''
    app.material = materialSelect.value
  }
  materialSelect.addEventListener('change', () => {
    app.material = materialSelect.value
  })

  const setTool = (tool: string): void => {
    app.tool = tool as App['tool']
    pointer.cancel()
    for (const b of toolButtons) b.classList.toggle('active', b.dataset.tool === tool)
    const hints: Record<string, string> = {
      select: 'Select: click a body. While running, drag it — the drag is a physical constraint.',
      circle: 'Circle: drag from the centre outwards.',
      box: 'Box: drag one corner to the other.',
      polygon: 'Polygon: click points, then Enter or double click to finish (convex hull).',
      joint: 'Joint: click a body, then another body or empty space for a world anchor.',
      field: 'Field: click to drop a radial attractor.',
    }
    hintBar.textContent = hints[tool] ?? ''
  }
  for (const b of toolButtons) {
    b.addEventListener('click', () => setTool(b.dataset.tool ?? 'select'))
  }

  playBtn.addEventListener('click', () => app.togglePlay())
  qs('#btn-step').addEventListener('click', () => app.stepOnce())
  qs('#btn-reset').addEventListener('click', () => {
    app.reset()
    app.toast('Scene reset')
  })
  qs('#btn-delete').addEventListener('click', () => app.deleteSelected())
  undoBtn.addEventListener('click', () => app.undo())
  redoBtn.addEventListener('click', () => app.redo())
  speedSelect.addEventListener('change', () => {
    app.timeScale = Number(speedSelect.value) || 1
  })

  qs('#btn-save').addEventListener('click', () => {
    const scene = app.world.serialize()
    scene.name = app.sceneName
    downloadScene(scene, `${app.sceneName || 'scene'}.json`)
    app.toast('Saved scene JSON')
  })

  const fileInput = qs<HTMLInputElement>('#file-input')
  qs('#btn-open').addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (!file) return
    void openFile(file)
    fileInput.value = ''
  })

  async function openFile(file: File): Promise<void> {
    try {
      const scene = await readSceneFile(file)
      app.load(scene, scene.name ?? file.name.replace(/\.json$/i, ''))
      sceneMenu.value = ''
      app.toast(`Loaded ${file.name}`)
    } catch (err) {
      app.toast(`Could not read ${file.name}: ${(err as Error).message}`, true)
    }
  }

  // ---- drag and drop -----------------------------------------------------
  const stage = qs('#stage')
  for (const type of ['dragenter', 'dragover'] as const) {
    stage.addEventListener(type, (e) => {
      e.preventDefault()
      stage.classList.add('dragover')
    })
  }
  for (const type of ['dragleave', 'dragend'] as const) {
    stage.addEventListener(type, () => stage.classList.remove('dragover'))
  }
  stage.addEventListener('drop', (e) => {
    e.preventDefault()
    stage.classList.remove('dragover')
    const file = (e as DragEvent).dataTransfer?.files?.[0]
    if (file) void openFile(file)
  })

  // ---- rewind ------------------------------------------------------------
  rewindSlider.addEventListener('input', () => {
    const index = Number(rewindSlider.value)
    if (index >= app.rewind.length - 1) {
      app.rewindIndex = null
      rewindLabel.textContent = 'live'
      return
    }
    app.showRewind(index)
    rewindLabel.textContent = `-${((app.rewind.length - 1 - index) / 10).toFixed(1)} s`
  })

  // ---- help --------------------------------------------------------------
  const helpOverlay = qs('#help-overlay')
  const helpContent = qs('#help-content')
  for (const [keys, text] of SHORTCUTS) {
    helpContent.append(el('kbd', { text: keys }), el('span', { text }))
  }
  const showHelp = (show: boolean): void => {
    helpOverlay.toggleAttribute('hidden', !show)
  }
  qs('#btn-help').addEventListener('click', () => showHelp(true))
  qs('#help-close').addEventListener('click', () => showHelp(false))
  helpOverlay.addEventListener('click', (e) => {
    if (e.target === helpOverlay) showHelp(false)
  })

  // ---- keyboard ----------------------------------------------------------
  const layerKeys: Record<string, keyof DebugLayers> = {
    c: 'contacts',
    b: 'aabb',
    v: 'velocity',
    l: 'cells',
    z: 'sleep',
    j: 'joints',
    f: 'fields',
    t: 'trails',
    m: 'centroids',
  }

  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null
    if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return

    if (e.key === ' ') {
      e.preventDefault()
      pointer.spaceHeld = true
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      if (e.shiftKey) app.redo()
      else app.undo()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      qs<HTMLButtonElement>('#btn-save').click()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      fileInput.click()
      return
    }
    if (e.ctrlKey || e.metaKey) return

    switch (e.key) {
      case 'Escape':
        pointer.cancel()
        showHelp(false)
        return
      case 'Enter':
        pointer.finishPolygonFromKeyboard()
        return
      case '.':
        app.stepOnce()
        return
      case 'Delete':
      case 'Backspace':
        e.preventDefault()
        app.deleteSelected()
        return
      case '?':
        showHelp(true)
        return
      case '1':
        setTool('select')
        return
      case '2':
        setTool('circle')
        return
      case '3':
        setTool('box')
        return
      case '4':
        setTool('polygon')
        return
      case '5':
        setTool('joint')
        return
      case '6':
        setTool('field')
        return
    }

    const key = e.key.toLowerCase()
    if (key === 'r') {
      app.reset()
      app.toast('Scene reset')
      return
    }
    if (key === 'a') {
      app.fitView()
      return
    }
    if (layerKeys[key]) {
      hud.toggle(layerKeys[key])
      return
    }
  })

  window.addEventListener('keyup', (e) => {
    if (e.key === ' ') {
      pointer.spaceHeld = false
      const target = e.target as HTMLElement | null
      if (!(target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName))) app.togglePlay()
    }
  })

  // ---- panel refresh -----------------------------------------------------
  let lastSelected: string | null = null
  let lastRuleCount = -1
  app.onChange = (): void => {
    syncMaterials()
    inspector.rebuild()
    rules.rebuild()
    hud.syncToggles()
    lastSelected = app.selected
    lastRuleCount = app.world.rawRules().length
    playBtn.classList.toggle('active', !app.paused)
    playBtn.querySelector('.icon')!.textContent = app.paused ? '▶' : '❙❙'
    playBtn.querySelector('.label')!.textContent = app.paused ? 'Play' : 'Pause'
    undoBtn.disabled = !app.undoStack.canUndo
    redoBtn.disabled = !app.undoStack.canRedo
  }

  const tick = (): void => {
    if (app.selected !== lastSelected) {
      inspector.rebuild()
      lastSelected = app.selected
    }
    if (app.world.rawRules().length !== lastRuleCount) {
      rules.rebuild()
      lastRuleCount = app.world.rawRules().length
    }
    inspector.refresh()
    hud.refresh()
    scoreBadge.textContent = String(app.world.score())
    const frames = app.rewind.length
    rewindSlider.max = String(Math.max(0, frames - 1))
    if (app.rewindIndex === null) {
      rewindSlider.value = String(Math.max(0, frames - 1))
      rewindLabel.textContent = frames > 1 ? 'live' : '—'
    }
    window.setTimeout(tick, 100)
  }

  // ---- boot --------------------------------------------------------------
  setTool('select')
  app.installHook()
  app.onChange()
  app.start()
  tick()

  // Handy for profiling and for driving the UI from the console; the
  // automation contract only requires window.__sim.
  ;(window as unknown as { __app: App }).__app = app

  const params = new URLSearchParams(window.location.search)
  const requested = params.get('scene')
  if (requested) {
    void app.loadBenchmark(requested).then(() => {
      sceneMenu.value = SCENE_FILES.includes(requested as (typeof SCENE_FILES)[number])
        ? requested
        : ''
      if (params.get('play') !== '0') app.play()
    })
  } else {
    void app.loadBenchmark('02-stack').then(() => {
      sceneMenu.value = '02-stack'
    })
  }
}

boot()
