import type { App } from './app'
import { el, fmt, qs } from './dom'

interface NumRow {
  label: string
  get(): number
  set(v: number): void
  step?: number
  testid?: string
}

/** Body inspector: live values while running, editable while paused or running. */
export class Inspector {
  private root: HTMLElement
  private inputs: Array<{ input: HTMLInputElement; row: NumRow }> = []

  constructor(private app: App) {
    this.root = qs('#inspector-body')
  }

  /** Rebuild the panel (selection changed). */
  rebuild(): void {
    this.root.textContent = ''
    this.inputs = []
    const app = this.app
    const body = app.selected ? app.world.rawBody(app.selected) : undefined
    if (!body) {
      // The automation contract requires these controls to exist; show them
      // disabled rather than removing them when nothing is selected.
      this.root.append(
        el('p', { class: 'muted', text: 'Nothing selected. Click a body with the select tool.' }),
      )
      for (const [label, testid] of [
        ['mass (kg)', 'inspector-mass'],
        ['restitution', 'inspector-restitution'],
        ['friction', 'inspector-friction'],
      ] as const) {
        const input = el('input', { type: 'number', 'data-testid': testid, disabled: 'disabled' })
        this.root.append(el('div', { class: 'row' }, [el('label', { text: label }), input]))
      }
      const box = el('input', { type: 'checkbox', 'data-testid': 'inspector-static', disabled: 'disabled' })
      this.root.append(
        el('div', { class: 'row checkboxes' }, [
          el('label', {}, [box, document.createTextNode('static')]),
        ]),
      )
      return
    }

    const area = body.shapes.reduce((t, s) => t + s.area, 0)
    const shapeLabel = body.shapes.length > 1 ? `compound (${body.shapes.length})` : body.shapes[0].kind

    this.root.append(
      el('div', { class: 'row' }, [
        el('label', { text: 'id' }),
        el('span', { class: 'muted', text: `${body.id} · ${shapeLabel}` }),
      ]),
    )

    const rows: NumRow[] = [
      { label: 'x (m)', get: () => body.position.x, set: (v) => body.setTransform({ x: v, y: body.position.y }, body.angle) },
      { label: 'y (m)', get: () => body.position.y, set: (v) => body.setTransform({ x: body.position.x, y: v }, body.angle) },
      { label: 'angle (°)', get: () => (body.angle * 180) / Math.PI, set: (v) => body.setTransform(body.position, (v * Math.PI) / 180) },
      { label: 'vx (m/s)', get: () => body.velocity.x, set: (v) => { body.velocity.x = v; body.wake() } },
      { label: 'vy (m/s)', get: () => body.velocity.y, set: (v) => { body.velocity.y = v; body.wake() } },
      { label: 'ω (rad/s)', get: () => body.angularVelocity, set: (v) => { body.angularVelocity = v; body.wake() } },
      {
        label: 'mass (kg)',
        testid: 'inspector-mass',
        get: () => (body.isStatic ? Infinity : body.mass),
        set: (v) => {
          if (!(v > 0) || !Number.isFinite(v)) return
          body.density = v / area
          body.resetMass()
          body.desc = { ...body.desc, density: body.density }
        },
      },
      {
        label: 'density',
        get: () => body.density,
        set: (v) => {
          if (!(v > 0)) return
          body.density = v
          body.resetMass()
          body.desc = { ...body.desc, density: v }
        },
      },
      {
        label: 'restitution',
        testid: 'inspector-restitution',
        step: 0.05,
        get: () => body.restitution,
        set: (v) => {
          body.restitution = Math.min(1, Math.max(0, v))
          body.desc = { ...body.desc, restitution: body.restitution }
        },
      },
      {
        label: 'friction',
        testid: 'inspector-friction',
        step: 0.05,
        get: () => body.friction,
        set: (v) => {
          body.friction = Math.max(0, v)
          body.desc = { ...body.desc, friction: body.friction }
        },
      },
    ]

    for (const row of rows) {
      const input = el('input', {
        type: 'number',
        step: String(row.step ?? 0.1),
        value: fmt(row.get(), 3),
        ...(row.testid ? { 'data-testid': row.testid } : {}),
      })
      input.addEventListener('change', () => {
        const v = Number(input.value)
        if (!Number.isFinite(v)) return
        this.app.mark()
        row.set(v)
        this.app.onChange()
      })
      // Typing must not be hijacked by the global shortcuts.
      input.addEventListener('keydown', (e) => e.stopPropagation())
      this.inputs.push({ input, row })
      this.root.append(el('div', { class: 'row' }, [el('label', { text: row.label }), input]))
    }

    // Material.
    const matSelect = el('select', { 'data-testid': 'inspector-material' })
    matSelect.append(el('option', { value: '', text: '(none)' }))
    for (const name of Object.keys(this.app.world.materials)) {
      matSelect.append(el('option', { value: name, text: name }))
    }
    matSelect.value = body.material ?? ''
    matSelect.addEventListener('change', () => {
      this.app.mark()
      const mat = this.app.world.materials[matSelect.value]
      body.material = matSelect.value || undefined
      if (mat) {
        if (mat.density !== undefined) {
          body.density = mat.density
          body.resetMass()
        }
        if (mat.restitution !== undefined) body.restitution = mat.restitution
        if (mat.friction !== undefined) body.friction = mat.friction
      }
      body.desc = {
        ...body.desc,
        material: body.material,
        density: body.density,
        restitution: body.restitution,
        friction: body.friction,
      }
      this.app.onChange()
      this.rebuild()
    })
    this.root.append(el('div', { class: 'row' }, [el('label', { text: 'material' }), matSelect]))

    // Flags.
    const staticBox = el('input', { type: 'checkbox', 'data-testid': 'inspector-static' })
    staticBox.checked = body.isStatic
    staticBox.addEventListener('change', () => {
      this.app.mark()
      body.isStatic = staticBox.checked
      body.desc = { ...body.desc, static: staticBox.checked }
      body.velocity.x = 0
      body.velocity.y = 0
      body.angularVelocity = 0
      body.resetMass()
      body.wake()
      this.app.onChange()
      this.rebuild()
    })

    const sensorBox = el('input', { type: 'checkbox', 'data-testid': 'inspector-sensor' })
    sensorBox.checked = body.isSensor
    sensorBox.addEventListener('change', () => {
      this.app.mark()
      body.isSensor = sensorBox.checked
      body.desc = { ...body.desc, sensor: sensorBox.checked }
      this.app.onChange()
    })

    this.root.append(
      el('div', { class: 'row checkboxes' }, [
        el('label', {}, [staticBox, document.createTextNode('static')]),
        el('label', {}, [sensorBox, document.createTextNode('sensor')]),
      ]),
    )

    // Tags.
    const tags = el('input', {
      type: 'text',
      value: body.tags.join(', '),
      placeholder: 'tag1, tag2',
      'data-testid': 'inspector-tags',
    })
    tags.addEventListener('change', () => {
      this.app.mark()
      body.tags = tags.value
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
      body.desc = { ...body.desc, tags: [...body.tags] }
      this.app.onChange()
    })
    tags.addEventListener('keydown', (e) => e.stopPropagation())
    this.root.append(el('div', { class: 'row' }, [el('label', { text: 'tags' }), tags]))

    this.root.append(
      el('div', { class: 'row' }, [
        el('label', { text: 'state' }),
        el('span', {
          class: 'muted',
          'data-testid': 'inspector-state',
          text: `${body.isStatic ? 'static' : body.asleep ? 'asleep' : 'awake'} · I=${fmt(body.inertia, 3)}`,
        }),
      ]),
    )
  }

  /** Refresh values without rebuilding the DOM (called every frame). */
  refresh(): void {
    const body = this.app.selected ? this.app.world.rawBody(this.app.selected) : undefined
    if (!body) return
    for (const { input, row } of this.inputs) {
      if (document.activeElement === input) continue
      const next = fmt(row.get(), 3)
      if (input.value !== next) input.value = next
    }
    const state = this.root.querySelector('[data-testid="inspector-state"]')
    if (state) {
      state.textContent = `${body.isStatic ? 'static' : body.asleep ? 'asleep' : 'awake'} · I=${fmt(body.inertia, 3)}`
    }
  }
}
