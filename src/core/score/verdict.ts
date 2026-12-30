/*
 * Verdict rubric adapted from career-ops (https://github.com/santifer/career-ops)
 * modes/oferta.md, MIT. career-ops asks an AI to score five dimensions; we keep
 * the four rules can judge (role fit, level, logistics, pay) and drop culture.
 * Hard blockers adapted from career-ops' work-authorization check and
 * Auto_job_applier_linkedIn's check_blacklist / get_job_description (MIT).
 */
import { applicationCountry } from '@/core/matching/eligibility'
import { needsDetails } from './keywords'
import type { EmploymentType, DimensionResult, Posting, Profile, VerdictResult } from '@/shared/types'
import { totalYears } from '@/shared/profileKeys'
import { findBadWord, normalizeCompany } from '@/shared/text'
import {
  annualize,
  clearanceAsk,
  describeAsk,
  experienceAsk,
  SENIOR_TITLE,
  sponsorshipStance,
  workModeOf,
} from './postingSignals'

export interface VerdictInput {
  posting: Posting
  profile: Profile
  matchScore: number | null
}

/** Company blocklist plus description word filters (from check_blacklist). */
export function blocklistHit(posting: Posting, profile: Profile): string | null {
  const f = profile.filters
  const company = normalizeCompany(posting.company)
  if (company && f.blockedCompanies.some((b) => normalizeCompany(b) === company)) return `${posting.company} is on your blocklist`
  const text = posting.description
  const good = f.companyGoodWords.find((w) => w.trim() && text.toLowerCase().includes(w.toLowerCase()))
  if (!good) {
    const bad = findBadWord(text, f.companyBadWords)
    if (bad) return `Posting mentions "${bad}"`
  }
  const jobBad = findBadWord(text, f.jobBadWords)
  if (jobBad) return `Posting mentions "${jobBad}"`
  return null
}

function roleFit(score: number | null, applyAt: number, maybeAt: number): { result: DimensionResult; note: string } {
  if (score == null) return { result: 'n/a', note: 'Add a resume to score this job' }
  if (score >= applyAt) return { result: 'pass', note: `Match score ${score}` }
  if (score >= maybeAt) return { result: 'warn', note: `Match score ${score}` }
  return { result: 'fail', note: `Match score ${score}` }
}

function level(posting: Posting, profile: Profile): { result: DimensionResult; note: string } {
  const ask = experienceAsk(posting.description)
  const mine = totalYears(profile) ?? 0
  const have = Math.floor(mine)
  const senior = SENIOR_TITLE.test(posting.title)
  if (!ask && !senior) return { result: 'pass', note: 'No experience requirement found' }
  if (ask) {
    const asks = `${ask.preferred ? 'Prefers' : 'Asks for'} ${describeAsk(ask)}`
    // A range is met by its low end: "0–2 years" fits someone with none.
    if (ask.min > mine) {
      if (ask.preferred) return { result: 'warn', note: `${asks}, you have ${have}` }
      return { result: ask.min > mine + 2 ? 'fail' : 'warn', note: `${asks}, you have ${have}` }
    }
    if (senior && mine < 5) return { result: 'warn', note: `"${posting.title}" reads as a senior title` }
    return { result: 'pass', note: asks }
  }
  if (mine < 5) return { result: 'warn', note: `"${posting.title}" reads as a senior title` }
  return { result: 'pass', note: 'Level fits' }
}

function sameCity(a: string, b: string): boolean {
  const city = (s: string) => s.toLowerCase().split(',')[0].trim()
  return Boolean(city(a)) && city(a) === city(b)
}

type Check = { result: DimensionResult; note: string; blocker?: string }

function eligibility(posting: Posting, profile: Profile): Check {
  const a = profile.answers
  const stance = sponsorshipStance(posting.description)
  const country = applicationCountry([], posting.location)
  const refused = stance.stance === 'refused'
  if (!country || country !== a.authorizationCountry) {
    return { result: refused || country ? 'warn' : 'n/a', note: refused
      ? 'No sponsorship offered. Verify your authorization for this location.'
      : 'Confirm work eligibility for this location.' }
  }
  if (refused && (a.needsSponsorship === 'Yes' || a.workAuthorized === 'No')) {
    const note = 'No sponsorship offered in ' + country + '. Check your saved eligibility.'
    return { result: 'fail', note, blocker: note }
  }
  if (a.workAuthorized !== 'Yes' || a.needsSponsorship !== 'No') {
    return { result: 'warn', note: 'Verify authorization and sponsorship in ' + country }
  }
  return { result: 'pass', note: 'Saved as authorized in ' + country + ' without sponsorship' }
}

function jobType(posting: Posting, profile: Profile): Check {
  const wanted = profile.answers.employmentTypes
  const text = (posting.employmentType || posting.title).replace(/_/g, ' ')
  const types: EmploymentType[] = []
  if (/\bintern(?:ship)?\b/i.test(text)) types.push('internship')
  if (/\bcontract(?:or)?\b/i.test(text)) types.push('contract')
  if (/\bpart[- ]?time\b/i.test(text)) types.push('part-time')
  if (/\bfull[- ]?time\b/i.test(text)) types.push('full-time')
  if (!types.length) return { result: 'n/a', note: 'Job type unknown' }
  if (wanted.length && !types.some(t => wanted.includes(t))) {
    const note = types.join(' or ') + ' outside your preferences'
    return { result: 'warn', note, blocker: profile.answers.strictPreferences?.includes('type') ? note : undefined }
  }
  return { result: 'pass', note: types.join(' or ') }
}

function logistics(posting: Posting, profile: Profile): Check {
  const a = profile.answers
  const issues: string[] = []
  let blocker: string | undefined
  const mode = posting.workMode || workModeOf(`${posting.location}\n${posting.description}`)
  if (mode && a.workModes.length && !a.workModes.includes(mode)) {
    issues.push(mode + ' is outside your work setups')
    if (a.strictPreferences?.includes('mode')) blocker = issues[0]
  }
  if (mode && mode !== 'remote' && posting.location && a.locations.length) {
    const near = a.locations.some((l) => sameCity(l, posting.location) || posting.location.toLowerCase().includes(l.toLowerCase()))
    if (!near && a.willingToRelocate !== 'Yes') {
      const note = posting.location + ' is outside your locations'
      issues.push(note)
      if (a.strictPreferences?.includes('location')) blocker = note
    }
  }
  if (issues.length) return { result: 'warn', note: issues.join('. '), blocker }
  return { result: 'pass', note: [mode || 'Location', posting.location].filter(Boolean).join(', ') }
}

function pay(posting: Posting, profile: Profile): { result: DimensionResult; note: string } {
  const min = profile.answers.minSalary
  if (!posting.salary) return { result: 'n/a', note: 'No range posted' }
  const yr = annualize(posting.salary)
  if (!yr || !min) return { result: 'n/a', note: 'Range posted' }
  const k = (n: number) => `$${Math.round(n / 1000)}k`
  if (yr.max < min) return { result: profile.answers.strictPreferences?.includes('pay') ? 'fail' : 'warn', note: `Tops out at ${k(yr.max)}, below your ${k(min)}` }
  if (yr.min < min) return { result: 'warn', note: `${k(yr.min)} to ${k(yr.max)}, starts below your ${k(min)}` }
  return { result: 'pass', note: `${k(yr.min)} to ${k(yr.max)}` }
}

export function computeVerdict(input: VerdictInput): VerdictResult {
  const { posting, profile } = input
  const { applyAt, maybeAt } = profile.filters
  const blockers: string[] = []

  const thin = needsDetails(posting.description)
  const score = thin ? null : input.matchScore
  const fit = roleFit(score, applyAt, maybeAt)
  if (thin) fit.note = 'Need more job details'
  const auth = eligibility(posting, profile)
  const type = jobType(posting, profile)
  const lvl = level(posting, profile)
  const log = logistics(posting, profile)
  const money = pay(posting, profile)
  for (const check of [auth, type, log]) if (check.blocker) blockers.push(check.blocker)
  if (money.result === 'fail' && profile.answers.strictPreferences?.includes('pay')) blockers.push(money.note)

  const block = blocklistHit(posting, profile)
  if (block) blockers.push(block)
  if (profile.answers.hasSecurityClearance === 'No') {
    const c = clearanceAsk(posting.description)
    if (c) blockers.push(`Needs a clearance you don't have: "${c}"`)
  }

  const dimensions: VerdictResult['dimensions'] = [
    { name: 'Role fit', ...fit },
    { name: 'Level', ...lvl },
    { name: 'Eligibility', result: auth.result, note: auth.note },
    { name: 'Job type', result: type.result, note: type.note },
    { name: 'Logistics', result: log.result, note: log.note },
    { name: 'Pay', ...money },
  ]
  const fails = dimensions.filter((d) => d.result === 'fail')
  const warns = dimensions.filter((d) => d.result === 'warn')

  if (blockers.length) return { verdict: 'Skip', reason: blockers[0], dimensions, blockers }

  if (thin) return { verdict: 'Maybe', reason: fit.note, dimensions, blockers }
  if (score != null && score < maybeAt) return { verdict: 'Skip', reason: `Match score ${score} is below ${maybeAt}`, dimensions, blockers }
  if (fails.length >= 2) return { verdict: 'Skip', reason: `${fails[0].name}: ${fails[0].note}`, dimensions, blockers }
  const problems = [...fails.filter((d) => d.name !== 'Role fit'), ...warns.filter((d) => d.name !== 'Role fit')]
  if (score != null && score >= applyAt && !problems.length) return { verdict: 'Apply', reason: `Strong match (${score}) based on the available details`, dimensions, blockers }
  const why = problems[0] ? `${problems[0].name}: ${problems[0].note}` : score != null ? `Match score ${score}` : 'No resume to score against'
  return { verdict: 'Maybe', reason: why, dimensions, blockers }
}
