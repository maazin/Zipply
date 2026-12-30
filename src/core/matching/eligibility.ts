import { getNames, registerLocale } from 'i18n-iso-countries'
import en from 'i18n-iso-countries/langs/en.json'
import type { FieldDescriptor, Profile, YesNo } from '@/shared/types'
import { splitIdentifier } from '@/shared/text'

registerLocale(en)
export const countryOptions = Object.entries(getNames('en')).sort((a, b) => a[1].localeCompare(b[1]))
const names = new Map<string, string>()
for (const [code, variants] of Object.entries(getNames('en', { select: 'all' }))) {
  for (const name of variants) if (name.length > 3) names.set(name.toLowerCase(), code)
}
for (const [alias, code] of Object.entries({ us: 'US', usa: 'US', uk: 'GB', uae: 'AE', 'united states of america': 'US' })) names.set(alias, code)
// Prefer the longest name, e.g. South Sudan over Sudan. Two-letter codes
// like CA and IN in addresses are often US states, so don't infer from them.
const countryPattern = new RegExp('\\b(?:' + [...names.keys()].sort((a, b) => b.length - a.length)
  .map(n => n.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('|') + ')\\b', 'gi')

function countries(text: string): string[] {
  const normalized = text.replace(/\bU\.\s*S\.(?:\s*A\.)?/g, 'US').replace(/\bU\.\s*K\./g, 'UK')
  return [...normalized.matchAll(countryPattern)]
    .filter(([word]) => word.length > 3 || word === word.toUpperCase())
    .map(([word]) => names.get(word.toLowerCase())!)
}

export const eligibilityKey = (key?: string) => key === 'needsSponsorship' || key === 'workAuthorized'
const topic = /\b(sponsor\w*|visa\w*|authori[sz]\w*|eligible to work|right to work|work permit|employment eligibility|immigration|h[ -]?1b|legally (?:able to )?work)\b/i
const label = (f: FieldDescriptor) => f.label || f.ariaLabel || f.placeholder || f.nearbyText

export function eligibilityField(f: FieldDescriptor): boolean {
  return topic.test([label(f), f.ariaLabel, splitIdentifier(f.name), splitIdentifier(f.idAttr)].join(' '))
}

export function applicationCountry(fields: FieldDescriptor[], location = ''): string {
  const codes = new Set([...countries(location), ...fields.filter(eligibilityField).flatMap(f => countries(label(f)))])
  return codes.size === 1 ? [...codes][0] : ''
}

type Eligibility = { key: 'workAuthorized' | 'needsSponsorship'; value: YesNo } | { reason: string }

// Resolve only known yes/no wording. No fuzzy matching, AI mapping, or
// assumption that someone's home address gives them work authorization.
export function eligibilityAnswer(f: FieldDescriptor, p: Profile, country: string): Eligibility {
  const review = { reason: 'Review work eligibility and sponsorship yourself' }
  const a = p.answers
  if (!a.authorizationCountry || a.authorizationCountry !== country) {
    return { reason: 'Check the country against your saved work eligibility' }
  }
  if (!['select', 'radio'].includes(f.kind)) return review
  const options = f.options.filter(o => !/^\s*(?:[-–—]+|(?:please )?(?:select|choose).*)?\s*$/i.test(o))
  if (options.length !== 2 || !options.some(o => /^yes$/i.test(o)) || !options.some(o => /^no$/i.test(o))) return review
  const question = label(f).replace(/\bU\.\s*S\.(?:\s*A\.)?/g, 'US').replace(/\bU\.\s*K\./g, 'UK')
    .replace(countryPattern, countryName => names.get(countryName.toLowerCase()) === country ? 'COUNTRY' : 'OTHER')
    .replace(/\b(?:in|within|for) (?:the )?COUNTRY\b/gi, ' ').replace(/[?,.*:]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
  const auth = /^(?:are you |i am )?(?:currently )?(?:legally )?(?:authori[sz]ed|eligible) to work$|^(?:do you have (?:the )?)?(?:legal )?right to work$|^work authori[sz]ation$/
  const need = /^(?:(?:will|do|would) you (?:now or in the future )?(?:require|need) )?(?:(?:employment|work|visa|immigration|employer) )*sponsorship(?: for employment visa status)?(?: now or in the future)?$/
  const without = /^(?:(?:are you (?:legally )?(?:able|authori[sz]ed|eligible) to|can you) work without (?:requiring )?(?:(?:visa|employer|immigration) )?sponsorship)$/
  if (auth.test(question) && a.workAuthorized) return { key: 'workAuthorized', value: a.workAuthorized }
  if (need.test(question) && a.needsSponsorship) return { key: 'needsSponsorship', value: a.needsSponsorship }
  if (without.test(question) && a.workAuthorized && a.needsSponsorship) {
    return { key: 'needsSponsorship', value: a.workAuthorized === 'Yes' && a.needsSponsorship === 'No' ? 'Yes' : 'No' }
  }
  return review
}
