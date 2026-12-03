import type { RuleAction, RuleDesc } from '../core'
import type { App } from './app'
import { el, qs } from './dom'

const EVENTS = ['contact', 'sensor', 'interval'] as const
const ACTIONS: RuleAction['do'][] = [
  'score',
  'emit',
  'destroy',
  'spawn',
  'applyImpulse',
  'setMaterial',
]

/** Build and edit RuleDesc interactions without hand-editing JSON. */
export class RuleEditor {
  private list: HTMLElement

  constructor(private app: App) {
    this.list = qs('#rules-list')
    qs('#btn-add-rule').addEventListener('click', () => {
      this.app.mark()
      this.app.world.addRule({
        id: `rule-${this.app.world.rawRules().length + 1}`,
        when: { event: 'contact', a: '', b: '' },
        then: [{ do: 'score', amount: 1 }],
      })
      this.rebuild()
    })
  }

  rebuild(): void {
    this.list.textContent = ''
    const rules = this.app.world.rawRules()
    if (rules.length === 0) {
      this.list.append(
        el('p', {
          class: 'muted',
          text: 'No rules. Add one, then tag bodies in the inspector to make it fire.',
        }),
      )
    }
    rules.forEach((entry, index) => this.list.append(this.renderRule(entry.handle, entry.desc, index)))
  }

  private replace(handle: string, desc: RuleDesc): void {
    this.app.mark()
    this.app.world.remove(handle)
    this.app.world.addRule(desc)
    this.rebuild()
    this.app.onChange()
  }

  private renderRule(handle: string, desc: RuleDesc, index: number): HTMLElement {
    const card = el('div', { class: 'rule', 'data-testid': `rule-${index}` })
    const idInput = el('input', { type: 'text', value: desc.id ?? '', placeholder: 'rule id' })
    idInput.addEventListener('change', () => this.replace(handle, { ...desc, id: idInput.value }))
    idInput.addEventListener('keydown', (e) => e.stopPropagation())

    const del = el('button', { class: 'small', text: '✕', title: 'Delete rule' })
    del.addEventListener('click', () => {
      this.app.mark()
      this.app.world.remove(handle)
      this.rebuild()
      this.app.onChange()
    })
    card.append(el('header', {}, [idInput, del]))

    const when = el('select', { 'data-testid': `rule-${index}-event` })
    for (const ev of EVENTS) when.append(el('option', { value: ev, text: `when ${ev}` }))
    when.value = desc.when.event
    when.addEventListener('change', () => {
      const ev = when.value as (typeof EVENTS)[number]
      const next: RuleDesc =
        ev === 'interval'
          ? { ...desc, when: { event: 'interval', everySeconds: 1 } }
          : { ...desc, when: { event: ev, a: '', b: '' } }
      this.replace(handle, next)
    })
    card.append(when)

    if (desc.when.event === 'interval') {
      const secs = el('input', { type: 'number', step: '0.1', value: String(desc.when.everySeconds) })
      secs.addEventListener('change', () =>
        this.replace(handle, {
          ...desc,
          when: { event: 'interval', everySeconds: Math.max(0.01, Number(secs.value) || 1) },
        }),
      )
      secs.addEventListener('keydown', (e) => e.stopPropagation())
      card.append(el('div', { class: 'grid2' }, [el('span', { class: 'muted', text: 'every (s)' }), secs]))
    } else {
      const a = el('input', { type: 'text', value: desc.when.a, placeholder: 'tag a' })
      const b = el('input', { type: 'text', value: desc.when.b, placeholder: 'tag b' })
      const commit = (): void =>
        this.replace(handle, {
          ...desc,
          when: { event: desc.when.event as 'contact' | 'sensor', a: a.value, b: b.value },
        })
      for (const input of [a, b]) {
        input.addEventListener('change', commit)
        input.addEventListener('keydown', (e) => e.stopPropagation())
      }
      card.append(el('div', { class: 'grid2' }, [a, b]))
    }

    card.append(el('div', { class: 'muted', text: 'then' }))
    desc.then.forEach((action, ai) => {
      const row = el('div', { class: 'grid2' })
      const kind = el('select', { 'data-testid': `rule-${index}-action-${ai}` })
      for (const k of ACTIONS) kind.append(el('option', { value: k, text: k }))
      kind.value = action.do
      kind.addEventListener('change', () => {
        const next = [...desc.then]
        next[ai] = defaultAction(kind.value as RuleAction['do'])
        this.replace(handle, { ...desc, then: next })
      })
      row.append(kind)
      row.append(this.actionDetail(handle, desc, action, ai))
      card.append(row)
    })

    const add = el('button', { class: 'small', text: '+ action' })
    add.addEventListener('click', () =>
      this.replace(handle, { ...desc, then: [...desc.then, { do: 'score', amount: 1 }] }),
    )
    const info = el('span', { class: 'muted', text: `${desc.then.length} action(s)` })
    card.append(el('div', { class: 'grid2' }, [add, info]))
    return card
  }

  private actionDetail(
    handle: string,
    desc: RuleDesc,
    action: RuleAction,
    ai: number,
  ): HTMLElement {
    const update = (next: RuleAction): void => {
      const then = [...desc.then]
      then[ai] = next
      this.replace(handle, { ...desc, then })
    }
    const numberInput = (value: number, apply: (v: number) => RuleAction): HTMLElement => {
      const input = el('input', { type: 'number', step: '1', value: String(value) })
      input.addEventListener('change', () => update(apply(Number(input.value) || 0)))
      input.addEventListener('keydown', (e) => e.stopPropagation())
      return input
    }
    const textInput = (value: string, apply: (v: string) => RuleAction): HTMLElement => {
      const input = el('input', { type: 'text', value })
      input.addEventListener('change', () => update(apply(input.value)))
      input.addEventListener('keydown', (e) => e.stopPropagation())
      return input
    }
    const targetSelect = (value: 'a' | 'b', apply: (v: 'a' | 'b') => RuleAction): HTMLElement => {
      const sel = el('select')
      sel.append(el('option', { value: 'a', text: 'target a' }))
      sel.append(el('option', { value: 'b', text: 'target b' }))
      sel.value = value
      sel.addEventListener('change', () => update(apply(sel.value as 'a' | 'b')))
      return sel
    }

    switch (action.do) {
      case 'score':
        return numberInput(action.amount, (v) => ({ do: 'score', amount: v }))
      case 'emit':
        return textInput(action.name, (v) => ({ do: 'emit', name: v }))
      case 'destroy':
        return targetSelect(action.target, (t) => ({ do: 'destroy', target: t }))
      case 'setMaterial':
        return textInput(action.material, (v) => ({
          do: 'setMaterial',
          target: action.target,
          material: v,
        }))
      case 'applyImpulse':
        return textInput(`${action.impulse.x},${action.impulse.y}`, (v) => {
          const [x, y] = v.split(',').map((n) => Number(n.trim()) || 0)
          return { do: 'applyImpulse', target: action.target, impulse: { x, y } }
        })
      case 'spawn':
        return el('span', { class: 'muted', text: 'circle r=0.15 at contact' })
    }
  }
}

function defaultAction(kind: RuleAction['do']): RuleAction {
  switch (kind) {
    case 'score':
      return { do: 'score', amount: 1 }
    case 'emit':
      return { do: 'emit', name: 'event' }
    case 'destroy':
      return { do: 'destroy', target: 'b' }
    case 'applyImpulse':
      return { do: 'applyImpulse', target: 'b', impulse: { x: 0, y: 5 } }
    case 'setMaterial':
      return { do: 'setMaterial', target: 'b', material: 'rubber' }
    case 'spawn':
      return {
        do: 'spawn',
        at: 'contact',
        body: {
          shape: { kind: 'circle', radius: 0.15 },
          position: { x: 0, y: 0.3 },
          material: 'rubber',
          lifetime: 4,
          tags: ['spawned'],
        },
      }
  }
}
