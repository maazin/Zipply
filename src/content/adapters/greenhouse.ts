import type { Adapter } from './types'
import { genericConfirmation, mapBy, markerConfirmation } from './types'
import { textAt } from '../posting'

// Modern hosted forms may omit the employer from visible markup. Read only
// the JSON payload for this exact posting. Never execute embedded scripts.
function hostedCompany(doc: Document, url: URL): string {
  if (!/(^|\.)greenhouse\.io$/.test(url.hostname)) return ''
  for (const script of Array.from(doc.scripts)) {
    const payload = script.textContent?.trim().match(/^window\.__remixContext\s*=\s*(\{[\s\S]*\});?$/)?.[1]
    if (!payload) continue
    try {
      const routes = JSON.parse(payload)?.state?.loaderData
      for (const route of Object.values(routes ?? {})) {
        const job = (route as { jobPost?: { public_url?: string; company_name?: string } })?.jobPost
        if (!job?.public_url || typeof job.company_name !== 'string') continue
        const source = new URL(job.public_url)
        if (source.origin === url.origin && source.pathname === url.pathname) return job.company_name.trim()
      }
    } catch {
      // A changed payload format falls back to the regular board name.
    }
  }
  return ''
}

export const greenhouse: Adapter = {
  name: 'Greenhouse',
  hosts: /(^|\.)greenhouse\.io$/,
  detect: (url, doc) =>
    /(^|\.)greenhouse\.io$/.test(url.hostname) ||
    Boolean(doc.querySelector('#application_form, #grnhse_app, script[src*="boards.greenhouse.io/embed"]')),

  explicit: (fields) => {
    const mapped = mapBy(
      fields,
      [
        [/^first_name$/, 'firstName'],
        [/^last_name$/, 'lastName'],
        [/^preferred_name$/, 'preferredName'],
        [/^email$/, 'email'],
        [/^phone$/, 'phone'],
        [/^resume$/, 'resume'],
        [/^cover_letter$/, 'coverLetter'],
        [/^(candidate-location|job_application_location|location)$/, 'location'],
        [/^country$/, 'country'],
        [/^(gender|job_application\[gender\])$/, 'gender'],
        [/^(hispanic_ethnicity|job_application\[hispanic_ethnicity\])$/, 'hispanic'],
        [/^(race|job_application\[race\])$/, 'race'],
        [/^(veteran_status|job_application\[veteran_status\])$/, 'veteran'],
        [/^(disability_status|job_application\[disability_status\])$/, 'disability'],
      ],
      (c) => c.el.id || c.desc.name.replace(/^job_application\[(\w+)\]$/, '$1'),
    )
    // Paste-in and upload controls can coexist, in either order.
    for (const c of fields) if (c.el.id === 'resume_text' || /^(?:job_application\[resume_text\]|resume_text)$/.test(c.desc.name)) mapped.set(c.desc.zid, 'resume')
    return mapped
  },

  posting: (doc, url) => {
    // {boards,job-boards}.greenhouse.io/{company}/jobs/{id}, or /embed/job_app?for={company}&token={id}
    const m = url.pathname.match(/^\/([\w-]+)\/jobs\/(\d+)/)
    const tokenFromQuery = url.searchParams.get('for') ?? ''
    const company =
      doc.querySelector('.company-name')?.textContent?.replace(/^\s*at\s+/i, '').trim() ||
      doc.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ||
      hostedCompany(doc, url) ||
      (m?.[1] ?? tokenFromQuery).replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    return {
      title: doc.querySelector('.app-title, h1.section-header, .job__title h1, h1')?.textContent?.trim() ?? '',
      company,
      location: doc.querySelector('.location, .job__location')?.textContent?.trim() ?? '',
      description: textAt(doc, ['#content', '.job__description', '.job-post-content', '[class*="job-description" i]']),
      jobId: m?.[2] ?? url.searchParams.get('token') ?? url.searchParams.get('gh_jid') ?? '',
    }
  },

  isConfirmation: (doc, url) =>
    /\/confirmation\b/.test(url.pathname) || markerConfirmation(doc, '#application_confirmation, .application-confirmation') || genericConfirmation(doc),
}
