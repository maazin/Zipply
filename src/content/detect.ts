// Cheap check, run on every page: does this look like a job application?
// Only when it does does Zipply read the form, show the toolbar dot and watch
// for the confirmation page. The panel can always scan a page on request.
import { ADAPTERS } from './adapters'
import { queryDeep } from './dom/collect'

const CONTROLS = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]):not([type=search]), textarea, select'
const APPLY_WORDS = /\b(apply|application|applicant|candidate|career|careers|job|jobs|position|opening|vacanc|hiring|recruit)/i
const FIELD_WORDS = /\b(resume|résumé|cv|cover letter|linkedin|portfolio|work authori[sz]ation|sponsorship|years of experience|desired salary)\b/i
const NAME_WORDS = /\b(first name|last name|full name|given name|surname|legal name)\b|first_?name|last_?name|full_?name/i

export interface Detection {
  isApplication: boolean
  score: number
  fields: number
}

function attrText(el: Element): string {
  return [el.getAttribute('name'), el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('autocomplete')]
    .filter(Boolean)
    .join(' ')
}

function labelText(doc: Document): string {
  return queryDeep(doc, 'label, legend, [class*="label" i]')
    .slice(0, 200)
    .map((l) => l.textContent ?? '')
    .join(' ')
    .slice(0, 20000)
}

export function detectApplication(doc: Document = document, url: URL = new URL(location.href)): Detection {
  if (ADAPTERS.some((a) => a.hosts?.test(url.hostname))) return { isApplication: true, score: 99, fields: queryDeep(doc, CONTROLS).length }

  const controls = queryDeep(doc, CONTROLS)
  const fields = controls.length
  if (fields < 3) return { isApplication: false, score: 0, fields }

  const attrs = controls.slice(0, 300).map(attrText).join(' ')
  const labels = labelText(doc)
  const fieldText = `${attrs} ${labels}`
  const pageText = [
    url.pathname,
    doc.title,
    ...Array.from(doc.querySelectorAll('h1, h2, h3, button, [type=submit]'))
      .slice(0, 60)
      .map((n) => (n.textContent ?? '') + ' ' + ((n as HTMLInputElement).value ?? '')),
  ].join(' ')

  let score = 0
  const fileInputs = controls.filter((c) => (c as HTMLInputElement).type === 'file')
  if (fileInputs.some((f) => /resume|résumé|cv/i.test(attrText(f) + ' ' + (f.closest('label, div')?.textContent ?? '')))) score += 3
  else if (fileInputs.length) score += 1
  if (FIELD_WORDS.test(fieldText)) score += 2
  if (APPLY_WORDS.test(pageText)) score += 1
  if (APPLY_WORDS.test(url.hostname)) score += 1
  if (controls.some((c) => (c as HTMLInputElement).type === 'email') || /\be-?mail\b/i.test(fieldText)) score += 1
  if (NAME_WORDS.test(fieldText)) score += 1

  // A password box means sign-in or sign-up, unless there's a resume upload too.
  if (controls.some((c) => (c as HTMLInputElement).type === 'password') && score < 5) score = Math.min(score, 1)

  return { isApplication: score >= 4, score, fields }
}

/** Only arm visible, direct HTTPS Apply links, never a wildcard for the next tab. */
export function applyLinks(doc: Document): string[] {
  const links = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(a =>
    a.protocol === 'https:' && a.getClientRects().length &&
    /^apply(?: now| for (?:this )?(?:job|role|position)| in (?:a )?new tab)?$/i.test((a.textContent || a.ariaLabel || '').trim()))
  const targets = [...new Set(links.map(a => a.href))]
  // Multiple distinct postings should be opened and filled individually.
  return targets.length <= 2 && new Set(links.map(a => a.host)).size === 1 ? targets : []
}

/** Automatic passes need fresh form evidence. An ATS host, page title or
 * previous fill does not make a checkout or a newsletter an application. */
export function applicationRoot(doc: Document): ParentNode | null {
  const roots: ParentNode[] = doc.forms.length ? Array.from(doc.forms) : [doc]
  const matches = roots.filter(root => {
    const inputs = queryDeep(root, CONTROLS)
    if (inputs.length < 2 || inputs.some(el => el.matches('[type=password], [autocomplete^="cc-"]'))) return false
    const attrs = inputs.map(attrText).join(' ')
    const labels = queryDeep(root, 'label, legend').map(el => el.textContent).join(' ')
    const evidence = attrs + ' ' + labels
    return /\b(resume|résumé|cv|cover letter|work authori[sz]ation|sponsorship|years of experience|desired salary)\b/i.test(evidence) ||
      Boolean(root.querySelector('[data-automation-id="applyFlowPage"], [data-automation-id="workExperienceSection"], [data-automation-id="educationSection"]')) ||
      /\b(submit application|apply for (this )?job|work experience|employment history)\b/i.test(labels + ' ' + Array.from(root.querySelectorAll('button,h2,h3')).map(el => el.textContent).join(' '))
  })
  return matches.length === 1 ? matches[0] : null
}
