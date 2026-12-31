// Fill one page: adapter mappings, repeating sections, profile rules, then
// the AI field mapper for leftovers (labels only), then AI answers for the
// questions left: picks for multiple-choice ones, drafts for written ones.
// Never clicks Next or Submit.
import type { FieldReport, FillSource, FieldStatus } from '@/shared/types'
import type { AiText, FillContext, Proposal } from '@/shared/messages'
import { isError, send } from '@/shared/messages'
import { KEY_DEF, type ProfileKey } from '@/shared/profileKeys'
import { eligibilityField, eligibilityKey } from '@/core/matching/eligibility'
import { planFields, resolveValue, type PlanItem } from '@/core/matching/plan'
import { collectFields, findByZid, isOn, readValue, type Collected } from './dom/collect'
import { edited, FillHistory, hasAnswer, observeEdits } from './dom/history'
import { comboboxOptions, humanPause, sleep, setCheckboxGroup, setChecked, setCombobox, setFile, setRadio, setSelect, setText } from './dom/setValue'
import type { Adapter } from './adapters'

const MAX_DRAFTS_PER_PAGE = 5
const MAX_CHOICES_PER_PAGE = 8
/** The AI gets this long per call; a slow or stuck model never holds up the fill. */
const AI_MAP_MS = 20_000
const AI_CHOOSE_MS = 20_000
const AI_DRAFT_MS = 60_000
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, sleep(ms).then(() => null)])
/** Questions being drafted right now, so pressing Fill again doesn't draft them twice. */
const drafting = new Set<string>()

export interface Tracked {
  c: Collected
  key?: ProfileKey
  source: FillSource
}

/** Fields we filled or left for the user, by zid. Used to refresh the report. */
export const tracked = new Map<string, Tracked>()
export let lastReports: FieldReport[] = []

const labelOf = (c: Collected) => c.desc.label || c.desc.ariaLabel || c.desc.placeholder

/** A written question: any text area, or a text box whose label asks something. */
function isQuestion(c: Collected): boolean {
  const label = labelOf(c)
  if (c.desc.kind === 'textarea') return label.length > 3
  return c.desc.kind === 'text' && (label.trim().endsWith('?') || label.trim().split(/\s+/).length >= 4)
}

const CHOICE_KINDS = new Set(['select', 'radio', 'checkbox-group', 'combobox'])
/** "Select…", "-- Choose --" and empty first options aren't answers. */
const PLACEHOLDER = /^\s*$|^[-–—\s]*(select|choose|pick|please (select|choose)|none selected)\b/i

/** Questions never answered by AI. Whole words, so "managed" or "page" don't count as "age". */
export const SENSITIVE_Q = /\b(salary|salaries|compensation|pay|pay rate|sponsor\w*|visa|authori[sz]ed|authori[sz]ation|citizen\w*|gender|race|ethnicity|ethnic|veteran|disabilit\w*|criminal|convicted|conviction|age|date of birth|birth|ssn|social security)\b/i
/** AI answers application questions only; a cover letter box is left for you. */
export const COVER_LETTER = /\b(cover ?letter|motivation letter|letter of (motivation|interest))\b/i

/** How the AI may answer this field: write it, choose an option, or not at all (sensitive, or not a question). */
export function askable(c: Collected): 'write' | 'choose' | null {
  const label = labelOf(c).trim()
  if (!label || eligibilityField(c.desc) || SENSITIVE_Q.test(label) || COVER_LETTER.test(label)) return null
  if (isQuestion(c)) return 'write'
  return CHOICE_KINDS.has(c.desc.kind) && label.split(/\s+/).length >= 2 ? 'choose' : null
}

/** The field has an answer (a select showing "Select…" doesn't). */
const answered = hasAnswer

async function apply(c: Collected, item: PlanItem, ctx: FillContext, history: FillHistory): Promise<{ status: FieldStatus; reason?: string }> {
  const el = c.el as HTMLElement
  const kind = c.desc.kind
  if (kind === 'file') {
    if (item.key !== 'resume' || /cover[ _-]?letter|transcript|portfolio|reference letter/i.test([c.desc.label, c.desc.ariaLabel, c.desc.name].join(' '))) return { status: 'skipped', reason: 'Attach this file yourself' }
    if (!ctx.resume) return { status: 'skipped', reason: 'Add a resume on the Profile page' }
    return setFile(el as HTMLInputElement, ctx.resume) ? { status: 'filled' } : { status: 'skipped', reason: "Couldn't attach the file" }
  }
  switch (kind) {
    case 'select':
      if (item.optionIndex == null) return { status: 'skipped', reason: 'No matching option' }
      setSelect(el as HTMLSelectElement, item.optionIndex)
      break
    case 'radio':
      if (item.optionIndex == null || !c.members) return { status: 'skipped', reason: 'No matching option' }
      setRadio(c.members, item.optionIndex)
      break
    case 'checkbox-group':
      if (item.optionIndex == null || !c.members) return { status: 'skipped', reason: 'No matching option' }
      setCheckboxGroup(c.members, item.optionIndex)
      break
    case 'checkbox':
      setChecked(el as HTMLInputElement, Boolean(item.checked))
      break
    case 'combobox': {
      const chosen = await setCombobox(el, item.value ?? '', { boolean: item.key ? KEY_DEF[item.key]?.boolean : false, stopped: () => history.stopped() || (!history.replace.has(item.zid) && edited(el)) })
      if (!chosen) return { status: 'skipped', reason: 'No option matches the saved answer' }
      return { status: item.status === 'filled' && item.source !== 'ai-map' ? 'filled' : 'low' }
    }
    default:
      // input[type=month] only accepts YYYY-MM.
      setText(el, (el as HTMLInputElement).type === 'month' ? (item.value ?? '').slice(0, 7) : item.value ?? '')
  }
  return { status: item.status === 'skipped' ? 'low' : item.status }
}

function report(c: Collected, status: FieldStatus, source: FillSource, extra: Partial<FieldReport> = {}): FieldReport {
  return {
    zid: c.desc.zid,
    label: (c.desc.label || c.desc.ariaLabel || c.desc.placeholder || c.desc.name || 'Unlabeled field').replace(/\s*[*✱]\s*$/, '').trim(),
    status,
    source,
    required: c.desc.required,
    missing: false,
    ...extra,
  }
}

/** Mark required fields that are still empty. */
export function refreshMissing(reports: FieldReport[], doc: Document = document): FieldReport[] {
  return reports.map((r) => {
    const t = tracked.get(r.zid)
    if (!t || !r.required) return r
    const el = findByZid(r.zid, doc)
    if (!el) return r
    return { ...r, missing: !readValue(t.c) }
  })
}

export interface FillOptions {
  replace?: Set<string>
  /** Restrict automatic passes to the application's own form. */
  root?: ParentNode
  /**
   * Draft answers to open questions after returning, calling this as each one
   * lands. Drafts take several AI calls each: the fill shouldn't wait on them.
   */
  onDrafts?: (reports: FieldReport[]) => void
  /** True once you pause: the fields not reached yet are left as they are. */
  stopped?: () => boolean
}

export async function fillPage(adapter: Adapter, ctx: FillContext, doc: Document = document, skip: Set<string> = new Set(), opts: FillOptions = {}): Promise<FieldReport[]> {
  if (!skip.size && !opts.replace?.size) proposals.clear()
  else for (const [zid, p] of proposals) if (p.url !== location.href || !p.c.el.isConnected || opts.replace?.has(zid)) proposals.delete(zid)
  const reports: FieldReport[] = []

  observeEdits(doc)
  const history = new FillHistory(opts.stopped, opts.replace)
  const repeat = adapter.fillRepeating ? await adapter.fillRepeating(ctx.profile, opts.root ?? doc, skip, history) : null
  if (repeat) reports.push(...repeat.reports)

  const controls = collectFields(opts.root ?? doc)
  const all = controls.filter((c) => !skip.has(c.desc.zid) && !repeat?.handled.has(c.desc.zid))
  const byZid = new Map(all.map((c) => [c.desc.zid, c]))
  const explicit = adapter.explicit?.(all)
  const plan = planFields(
    all.map((c) => c.desc),
    ctx.profile,
    { threshold: ctx.threshold, location: ctx.posting?.location, explicit, excludeKeys: repeat?.excludeKeys },
  )

  // AI field mapper for leftovers: labels and options only, never values.
  const leftovers = plan.filter((p) => (!history.replace.size || history.replace.has(p.zid)) && p.action === 'unresolved' && byZid.get(p.zid)?.desc.kind !== 'file')
  // Never use profile-key mapping to bypass approval for generated choices.
  const mappable = leftovers.filter(p => {
    const c = byZid.get(p.zid)!
    return !CHOICE_KINDS.has(c.desc.kind) && !isQuestion(c)
  })
  if (ctx.aiReady && mappable.length) {
    const res = await within(
      send<{ mappings: { id: string; key: string }[] } | { error: string }>({
        type: 'ai:map',
        fields: mappable.map((p) => {
          const d = byZid.get(p.zid)!.desc
          return { id: p.zid, label: d.label || d.ariaLabel || d.placeholder || d.name, kind: d.kind, options: d.options }
        }),
      }),
      AI_MAP_MS,
    ).catch(() => null)
    if (res && !isError(res)) {
      const usedKeys = new Set(plan.filter((p) => p.key && p.action === 'fill').map((p) => p.key))
      for (const m of res.mappings) {
        if (eligibilityKey(m.key) || m.key === 'none' || usedKeys.has(m.key as ProfileKey)) continue
        const i = plan.findIndex((p) => p.zid === m.id)
        const c = byZid.get(m.id)
        if (i < 0 || !c || !mappable.includes(plan[i])) continue
        plan[i] = resolveValue(c.desc, m.key as ProfileKey, ctx.profile, 0.7, 'ai-map', false)
        if (plan[i].action === 'fill') plan[i].status = 'low'
        usedKeys.add(m.key as ProfileKey)
      }
    }
  }

  // Adapters assign a key once, so the plan alone hides duplicate inputs.
  // Include controls already processed on previous passes of a changing form.
  const uploads = new Set(controls.filter(({ desc: d }) => d.kind === 'file' &&
    (/r[eé]sum[eé]|curriculum vitae|\bcv\b/i.test([d.label, d.ariaLabel, d.name, d.idAttr].join(' ')) ||
      plan.some(item => item.zid === d.zid && item.key === 'resume'))).map(c => c.desc.zid))
  const toAsk: Ask[] = []
  const count = (kind: Ask['kind']) => toAsk.filter((a) => a.kind === kind).length
  for (const item of plan) {
    if (history.replace.size && !history.replace.has(item.zid)) continue
    const c = byZid.get(item.zid)!
    if (opts.stopped?.()) {
      reports.push(report(c, 'skipped', 'none', { key: item.key, reason: 'Paused' }))
      continue
    }
    if (uploads.size > 1 && uploads.has(item.zid) && !history.replace.has(item.zid)) {
      tracked.set(c.desc.zid, { c, key: item.key, source: item.source })
      reports.push(report(c, 'skipped', item.source, { key: item.key, reason: 'Multiple resume fields. Attach your file manually.' }))
      continue
    }
    if (item.action === 'fill') {
      if (history.keep(c)) {
        tracked.set(c.desc.zid, { c, key: item.key, source: item.source })
        reports.push(report(c, 'skipped', item.source, { key: item.key, reason: 'Kept existing answer', canReplace: true }))
        continue
      }
      const record = history.capture(c.members ?? [c.el])
      const r = await apply(c, item, ctx, history)
      const file = c.desc.kind === 'file' ? (c.el as HTMLInputElement).files?.[0] : undefined
      record()
      await humanPause()
      if (r.status !== 'skipped' && !edited(c.el)) {
        const el = c.el
        const invalid = el.getAttribute('aria-invalid') === 'true' ||
          ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && !el.validity.valid)
        const lost = c.desc.kind === 'file' ? !file || (el as HTMLInputElement).files?.[0] !== file
          : c.desc.kind === 'checkbox' ? isOn(el) !== Boolean(item.checked)
          : c.desc.kind === 'select' ? (el as HTMLSelectElement).selectedIndex !== item.optionIndex
          : c.members && item.optionIndex != null ? !c.members[item.optionIndex] || !isOn(c.members[item.optionIndex])
          : !readValue(c).trim()
        if (!el.isConnected || invalid || lost) {
          r.status = 'skipped'
          r.reason = 'The page changed or rejected this answer. Check it manually.'
        }
      }
      tracked.set(c.desc.zid, { c, key: item.key, source: item.source })
      reports.push(report(c, r.status, c.desc.kind === 'file' && item.key === 'resume' ? 'file' : item.source, { key: item.key, confidence: item.confidence, reason: r.reason ?? item.reason }))
      continue
    }

    const kind = item.action === 'unresolved' && !answered(c) ? askable(c) : null
    const room = kind === 'write' ? count('write') < MAX_DRAFTS_PER_PAGE : count('choose') < MAX_CHOICES_PER_PAGE
    tracked.set(c.desc.zid, { c, key: item.key, source: 'none' })
    if (kind && room && (kind === 'choose' ? ctx.autoChoose : ctx.autoDraft) && ctx.aiReady && !drafting.has(c.desc.zid)) {
      toAsk.push({ c, kind, at: reports.length })
      reports.push(report(c, 'skipped', 'none', { reason: kind === 'write' ? 'Writing a draft…' : 'Choosing an answer…' }))
      continue
    }
    reports.push(report(c, 'skipped', item.source, { key: item.key, reason: item.reason, askAi: Boolean(kind) }))
  }

  if (history.replace.size) {
    const updated = new Map(reports.map(r => [r.zid, r]))
    lastReports = refreshMissing(lastReports.map(r => updated.get(r.zid) ?? r), doc)
    return refreshMissing(reports, doc)
  }
  // Incremental scans return only newly processed fields to the caller.
  // Keep the full review separately, including previous controls still present.
  const retained = skip.size ? lastReports.filter(r => skip.has(r.zid) && tracked.get(r.zid)?.c.el.isConnected) : []
  const remember = () => {
    const current = refreshMissing(reports, doc)
    lastReports = retained.length ? [...refreshMissing(retained, doc), ...current] : current
    return current
  }
  const current = remember()
  if (!toAsk.length) return current
  const answers = askAll(toAsk, reports, history, doc, opts.onDrafts)
  if (opts.onDrafts) return current
  await answers
  return refreshMissing(reports, doc)
}

interface Ask {
  c: Collected
  kind: 'write' | 'choose'
  /** Its place in the reports. */
  at: number
}

/** Answer one question with AI: pick an option, or write a draft. Never overwrites an answer you gave meanwhile. */
async function askOne(c: Collected, kind: Ask['kind'], history = new FillHistory()): Promise<FieldReport> {
  const label = labelOf(c)
  if (kind === 'choose') {
    const all = c.desc.kind === 'combobox' ? await comboboxOptions(c.el as HTMLElement) : c.desc.options
    // Keep each option's place on the page, without the "Select…" ones.
    const options = all.map((text, i) => ({ text, i })).filter((o) => !PLACEHOLDER.test(o.text))
    if (options.length < 2) return report(c, 'skipped', 'none', { reason: 'No options to choose from' })
    const ai = await within(send<{ index: number; model: string } | { error: string }>({ type: 'ai:choose', question: label, options: options.map((o) => o.text) }), AI_CHOOSE_MS).catch(() => null)
    if (!ai) return report(c, 'skipped', 'none', { reason: 'No answer this time', askAi: true })
    if (isError(ai)) return report(c, 'skipped', 'none', { reason: ai.error, askAi: true })
    if (ai.index < 0) return report(c, 'skipped', 'none', { reason: "Your profile doesn't say. Answer this one yourself." })
    if (history.stopped() || answered(c)) return report(c, 'skipped', 'none', { reason: 'You answered it' })
    const pick = options[ai.index]
    if (!pick) return report(c, 'skipped', 'none', { reason: 'No valid option' })
    return propose(c, { text: pick.text, model: ai.model, choice: true, warnings: [] }, pick.i)
  }

  const maxWords = (c.el as HTMLTextAreaElement).maxLength > 0 ? Math.max(20, Math.floor((c.el as HTMLTextAreaElement).maxLength / 7)) : c.desc.kind === 'text' ? 40 : 150
  const ai = await within(send<AiText | { error: string }>({ type: 'ai:answer', question: label, maxWords }), AI_DRAFT_MS).catch(() => null)
  // You may have typed an answer while it was drafting.
  if (history.stopped() || answered(c)) return report(c, 'skipped', 'none', { reason: 'You answered it' })
  if (!ai || isError(ai) || !ai.text) return report(c, 'skipped', 'none', { reason: ai && isError(ai) ? ai.error : 'No draft this time', askAi: true })
  return propose(c, { text: ai.text, model: ai.model, choice: false, warnings: ai.warnings, grounding: ai.grounding ?? 'unavailable' })
}

// Suggestions live only in this frame. Only an opaque handle goes into reports.
const proposals = new Map<string, { id: string; c: Collected; url: string; preview: Proposal; index?: number }>()
function propose(c: Collected, preview: Proposal, index?: number) {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  proposals.set(c.desc.zid, { id, c, preview, index, url: location.href })
  return report(c, 'skipped', 'ai-draft', { proposalId: id, reason: 'Review suggestion' })
}

export function discardProposals() {
  proposals.clear()
  lastReports = lastReports.map(r => r.proposalId ? { ...r, proposalId: undefined, reason: 'Suggestion cleared', askAi: true } : r)
}

function updateReport(r: FieldReport, doc: Document) {
  const at = lastReports.findIndex(x => x.zid === r.zid)
  lastReports = refreshMissing(at < 0 ? [...lastReports, r] : lastReports.map((x, i) => i === at ? r : x), doc)
  return lastReports.find(x => x.zid === r.zid) ?? r
}

export async function reviewProposal(zid: string, id: string, action: 'read' | 'insert' | 'dismiss', stopped = () => false): Promise<Proposal | FieldReport | { error: string }> {
  const pending = proposals.get(zid)
  const expired = { error: 'The form changed. Fill again to review it.' }
  if (!pending || pending.id !== id || pending.url !== location.href || stopped()) return expired
  const { c, preview, index } = pending
  const doc = c.el.ownerDocument
  if (action === 'read') return preview
  proposals.delete(zid)
  if (action === 'dismiss') return updateReport(report(c, 'skipped', 'none', { askAi: true, reason: 'Dismissed' }), doc)
  // Re-read the question and options. A site may reuse an input for a new step.
  const live = collectFields(doc).find(x => x.el === c.el && x.desc.zid === zid)
  if (action !== 'insert' || !live || answered(live) || live.desc.kind !== c.desc.kind ||
      labelOf(live) !== labelOf(c) || askable(live) !== (preview.choice ? 'choose' : 'write') ||
      live.el.matches(':disabled, [readonly], [aria-disabled=true]')) return expired
  const el = live.el
  const history = new FillHistory(stopped)
  const record = history.capture(live.members ?? [el])
  if (!preview.choice) {
    const limit = (el as HTMLInputElement).maxLength
    if (limit >= 0 && preview.text.length > limit) return { error: 'Draft exceeds the field limit. Enter a shorter answer yourself.' }
    setText(el, preview.text)
  } else if (live.desc.kind === 'combobox') {
    if (!await setCombobox(el, preview.text, { exact: true, stopped: () => history.stopped() || edited(el) || !el.isConnected })) return expired
  } else {
    if (index == null || live.desc.options[index] !== preview.text) return expired
    if (live.desc.kind === 'select') {
      if ((el as HTMLSelectElement).options[index]?.matches(':disabled')) return expired
      setSelect(el as HTMLSelectElement, index)
    } else if (live.members && !live.members[index]?.matches(':disabled, [aria-disabled=true]')) {
      if (live.desc.kind === 'radio') setRadio(live.members, index)
      else setCheckboxGroup(live.members, index)
    } else return expired
  }
  record()
  tracked.set(zid, { c: live, source: 'ai-draft' })
  return updateReport(report(live, 'draft', 'ai-draft', { reason: 'Approved by you' }), doc)
}

/** "Ask AI" from the panel, for one question the fill left. */
export async function askField(zid: string, doc: Document = document, stopped?: () => boolean): Promise<FieldReport | { error: string }> {
  const c = collectFields(doc).find((x) => x.desc.zid === zid)
  if (!c) return { error: 'That question is no longer on the page.' }
  const kind = askable(c)
  if (!kind) return { error: "Zipply doesn't answer this one for you." }
  if (answered(c)) return { error: 'This question already has an answer.' }
  if (drafting.has(zid)) return { error: 'Already working on it.' }
  drafting.add(zid)
  try {
    const r = await askOne(c, kind, new FillHistory(stopped))
    if (stopped?.()) return { error: 'Request cancelled' }
    return updateReport(r, doc)
  } finally {
    drafting.delete(zid)
  }
}

/** Answer each question in turn (quick picks first), replacing its "Writing a draft…" report. */
async function askAll(items: Ask[], reports: FieldReport[], history: FillHistory, doc: Document, onEach?: (reports: FieldReport[]) => void) {
  items.forEach(({ c }) => drafting.add(c.desc.zid))
  const ordered = [...items].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'choose' ? -1 : 1))
  for (const { c, kind, at } of ordered) {
    try {
      reports[at] = history.stopped() ? report(c, 'skipped', 'none', { reason: 'Paused', askAi: true }) : await askOne(c, kind, history)
    } finally {
      drafting.delete(c.desc.zid)
    }
    if (history.stopped()) continue
    reports[at] = updateReport(reports[at], doc)
    onEach?.([reports[at]])
  }
}

export function clearReports() {
  proposals.clear()
  tracked.clear()
  lastReports = []
}

/** Tell the panel when you change a field, so the "still empty" marks stay true. */
export function watchChanges(doc: Document = document, onChange: () => void) {
  doc.addEventListener('change', onChange, true)
  // "change" never leaves a shadow root; leaving the field does.
  doc.addEventListener('focusout', (e) => (e.composedPath()[0] as Node | undefined)?.getRootNode() instanceof ShadowRoot && onChange(), true)
}
