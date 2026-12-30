// Inspired by Chromium's FormFiller and FormAutofillHistory. State stays
// with the live controls in this frame and never goes to extension storage.
import { isOn, readValue, type Collected } from './collect'
import { commit, setChecked, setSelect, setText } from './setValue'

// One trusted edit per control group per fill. Synthetic input/change events
// from the extension or site do not count as user corrections.
const corrections = new WeakMap<Element, () => void>()
export function countCorrection(group: Element[], increment: () => void) {
  const once = () => {
    group.forEach(el => corrections.delete(el))
    increment()
  }
  group.forEach(el => corrections.set(el, once))
}

const touched = new WeakSet<Element>()
export const edited = (el: Element) => touched.has(el)
const observed = new WeakSet<Document>()
export function observeEdits(doc: Document) {
  if (observed.has(doc)) return
  observed.add(doc)
  const changed = (e: Event) => {
    const el = e.composedPath()[0]
    if (e.isTrusted && el instanceof Element) {
      touched.add(el)
      corrections.get(el)?.()
    }
  }
  doc.addEventListener('input', changed, true)
  doc.addEventListener('change', changed, true)
}

const members = (c: Collected) => c.members ?? [c.el]
export function hasAnswer(c: Collected): boolean {
  if (members(c).some(el => touched.has(el))) return true
  if (c.members) return c.members.some(isOn)
  const v = readValue(c)
  if (c.desc.kind === 'select' || c.desc.kind === 'combobox') {
    return Boolean(v) && !/^\s*(?:[-–—]+|(?:please )?(?:select|choose|pick)(?: one| an option)?[.… ]*)$/i.test(v)
  }
  return Boolean(v)
}

interface State {
  value: string
  files?: FileList | null
  restore?: () => void
}

function snapshot(el: HTMLElement): State {
  if (el instanceof HTMLSelectElement) {
    const index = el.selectedIndex
    return { value: index + ':' + el.value, restore: () => setSelect(el, index) }
  }
  if (el instanceof HTMLInputElement && el.type === 'file') {
    const files = el.files
    return { value: el.value, files, restore: () => {
      if (files?.length) el.files = files
      else el.value = ''
      el.dispatchEvent(new Event('input', { bubbles: true }))
      commit(el)
    } }
  }
  if (el instanceof HTMLInputElement && /^(checkbox|radio)$/.test(el.type)) {
    const checked = el.checked
    return { value: String(checked), restore: () => {
      if (el.type === 'checkbox' || checked) setChecked(el, checked)
      else {
        el.checked = false
        el.dispatchEvent(new Event('input', { bubbles: true }))
        commit(el)
      }
    } }
  }
  // Custom listboxes and button radios may keep private framework state.
  // Don't pretend that changing their displayed text would undo a selection.
  if (el.matches('[role="combobox"], [aria-autocomplete="list"], button, [role="radio"], [role="checkbox"]')) {
    return { value: JSON.stringify([isOn(el), el.textContent, (el as HTMLInputElement).value]) }
  }
  const value = el.isContentEditable || el.getAttribute('contenteditable') === 'true' ? el.textContent ?? '' : (el as HTMLInputElement).value
  return { value, restore: () => setText(el, value) }
}

const same = (a: State, b: State) => a.value === b.value && (a.files === b.files || (!a.files?.length && !b.files?.length))
type Entry = { el: HTMLElement; before: State; after: State }
let last: FillHistory | undefined
export const canUndo = () => Boolean(last?.changes.length)

export class FillHistory {
  changes: Entry[][] = []
  private readonly address = location.href
  private cancelled = false
  constructor(private readonly stopRequested: () => boolean = () => false, readonly replace: Set<string> = new Set()) {}

  stopped = () => this.cancelled || this.stopRequested() || location.href !== this.address

  cancel() {
    this.cancelled = true
  }

  keep(c: Collected) {
    return this.stopped() || (!this.replace.has(c.desc.zid) && hasAnswer(c))
  }

  // Start immediately before writing, after any model calls. A user edit
  // while a draft is pending must never become part of the fill.
  capture(elements: HTMLElement[]) {
    const initial = elements.map(el => ({ el, before: snapshot(el) }))
    return () => {
      const entries = initial.map(e => ({ ...e, after: snapshot(e.el) }))
      if (!entries.some(e => !same(e.before, e.after))) return
      for (const { el } of entries) touched.delete(el)
      this.changes.push(entries)
      last = this
    }
  }

  date(el: HTMLInputElement, value: string) {
    if (this.stopped() || touched.has(el) || el.value) return
    const record = this.capture([el])
    setText(el, value)
    record()
  }
}

export function undoFill() {
  let restored = 0
  let skipped = 0
  const history = last
  last = undefined
  history?.cancel()
  for (const group of history?.changes.reverse() ?? []) {
    if (group.some(e => !e.el.isConnected || touched.has(e.el) || !e.before.restore || !same(snapshot(e.el), e.after))) {
      skipped++
      continue
    }
    for (const e of group) corrections.delete(e.el)
    for (const e of group) if (!same(e.before, e.after)) e.before.restore!()
    if (group.every(e => same(snapshot(e.el), e.before))) restored++
    else skipped++
  }
  return { restored, skipped }
}
