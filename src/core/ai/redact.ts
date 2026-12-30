import { findPhoneNumbersInText } from 'libphonenumber-js/min'
import { find } from 'linkifyjs'
import type { Profile } from '@/shared/types'

/** Scrub the final text, including job descriptions, options, samples and email.
 * This reduces exposure, but free text can still identify someone by context. */
export function redactContacts(text: string, p?: Profile): string {
  let out = text
  for (const link of find(text).reverse()) {
    out = out.slice(0, link.start) + (link.type === 'email' ? '[email]' : '[link]') + out.slice(link.end)
  }
  for (const phone of findPhoneNumbersInText(out, 'US').reverse()) {
    out = out.slice(0, phone.startsAt) + '[phone]' + out.slice(phone.endsAt)
  }
  // Also cover fictitious numbers, unrecognized domains and local mail hosts.
  out = out.replace(/[\w.+-]+@[\w.-]+/g, '[email]')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[phone]')
  if (!p) return out
  const b = p.basics
  const a = p.answers
  const privateValues = [
    b.addressLine1, b.postalCode, b.email, b.phone, ...Object.values(p.links),
    a.salaryExpectation, a.gender, a.race, a.veteran, a.disability,
  ]
  function remove(value: string, replacement: string) {
    if (!value?.trim()) return
    const literal = value.trim().replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    out = out.replace(new RegExp('(?<![\\p{L}\\p{N}])' + literal + '(?![\\p{L}\\p{N}])', 'giu'), replacement)
  }
  for (const v of privateValues) if (v?.length >= 3 && !/^(yes|no|decline to answer)$/i.test(v)) remove(v, '[private]')
  for (const name of [b.firstName, b.lastName, b.preferredName]) remove(name, '[name]')
  return out
}
