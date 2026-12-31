/*
 * Ported from Resume-Matcher (https://github.com/srbhr/Resume-Matcher)
 * File: apps/backend/app/services/ats.py (compute_ats_score, WEIGHTS,
 * _compute_skills_coverage, _compute_title_match, _compute_section_completeness,
 * _compute_date_consistency, _generate_recommendations) and text_match.py
 * (keyword_in_text). License: Apache-2.0. Modified: translated to TypeScript;
 * keywords come from a skills dictionary instead of an LLM pipeline; required
 * terms count double; seniority words ("Junior", "II") are left out of the title
 * match. Zipply also scores examples of skill use and distinguishes
 * terms seen in other materials from terms missing everywhere.
 */
import type { MatchResult, Profile } from '@/shared/types'
import { extractKeywords, hasSkill, skillDef, type Keyword } from './keywords'
import { assessSkills } from './evidence'
import { byFit } from './compare'

// Required skills count double within coverage and examples. Formatting
// remains a separate readability check. These are Zipply's own weights.
export const WEIGHTS = { keywordMatch: 0.6, examples: 0.25, titleMatch: 0.15 }

// Section heading patterns (Resume-Matcher's _SECTION_PATTERNS).
export const SECTION_PATTERNS: Record<'summary' | 'experience' | 'education' | 'skills', string[]> = {
  summary: ['summary', 'objective', 'profile', 'about'],
  experience: ['experience', 'work history', 'employment'],
  education: ['education', 'academic', 'degree'],
  skills: ['skills', 'technologies', 'competencies', 'technical'],
}

/** Which sections a resume's text has, by heading-like lines first, then anywhere. */
export function detectSections(text: string): Record<keyof typeof SECTION_PATTERNS, boolean> {
  const lines = text.split(/\n+/).map((l) => l.trim().toLowerCase())
  const headingLines = lines.filter((l) => l.length > 0 && l.length < 40)
  const out = {} as Record<keyof typeof SECTION_PATTERNS, boolean>
  for (const [section, pats] of Object.entries(SECTION_PATTERNS) as [keyof typeof SECTION_PATTERNS, string[]][]) {
    out[section] = headingLines.some((l) => pats.some((p) => l.includes(p)))
  }
  if (!Object.values(out).some(Boolean)) {
    const lower = text.toLowerCase()
    for (const [section, pats] of Object.entries(SECTION_PATTERNS) as [keyof typeof SECTION_PATTERNS, string[]][]) {
      out[section] = pats.some((p) => lower.includes(p))
    }
  }
  return out
}

/** The four sections and a way to reach you (an email or a phone number), out of five. */
export function sectionCompleteness(text: string): number {
  const found = Object.values(detectSections(text)).filter(Boolean).length
  const contact = /[\w.+-]+@[\w-]+\.[\w.]+|(?:\+?\d{1,2}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(text) ? 1 : 0
  return ((found + contact) / (Object.keys(SECTION_PATTERNS).length + 1)) * 100
}

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?'
/** Date styles, most specific first (Resume-Matcher's _DATE_PATTERNS). */
const DATE_STYLES: [string, RegExp][] = [
  ['iso', /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])\b/gi],
  ['numeric', /\b(?:0?[1-9]|1[0-2])\/(?:19|20)\d{2}\b/gi],
  ['name_year', new RegExp(`\\b${MONTH}\\s+(?:19|20)\\d{2}\\b`, 'gi')],
  ['name_short_year', new RegExp(`\\b${MONTH}\\s+['’]\\d{2}\\b`, 'gi')],
  ['year', /\b(?:19|20)\d{2}\b/gi],
]

/** The share of the resume's dates written in its most common style; null under two dates. */
export function dateConsistency(text: string): number | null {
  let rest = text
  const counts: Record<string, number> = {}
  for (const [style, re] of DATE_STYLES) {
    const hits = rest.match(re) ?? []
    if (hits.length) counts[style] = hits.length
    // Each date counts once, in its most specific style.
    rest = rest.replace(re, ' ')
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  return total < 2 ? null : (Math.max(...Object.values(counts)) / total) * 100
}

/** Words that say how senior, not what the job is. */
const SENIORITY = /\b(junior|jr|senior|sr|lead|principal|staff|entry[- ]level|associate|intern(ship)?|new grad(uate)?|i{1,3}|iv|[1-4])\b\.?/gi
const STOPWORDS = new Set(['a', 'an', 'and', 'the', 'of', 'for', 'in', 'to', 'at', '&'])
const titleWords = (s: string) =>
  s
    .toLowerCase()
    .replace(SENIORITY, ' ')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .split(' ')
    .filter((w) => w && !STOPWORDS.has(w))

/**
 * Resume-Matcher's _compute_title_match: the role in your headline (the top of the
 * resume, or your profile's headline) is 100, in the summary 75, else the share of
 * its words there, times 50. Null with no job title.
 */
export function titleMatch(jobTitle: string, resumeText: string, headline = ''): number | null {
  const want = titleWords(jobTitle)
  if (!want.length) return null
  const lines = resumeText.split(/\n+/).map((l) => l.trim()).filter(Boolean)
  const top = [headline, ...lines.slice(0, 3)].join(' ')
  const summaryAt = lines.findIndex((l) => l.length < 40 && SECTION_PATTERNS.summary.some((p) => l.toLowerCase().includes(p)))
  const summary = summaryAt >= 0 ? lines.slice(summaryAt + 1, summaryAt + 6).join(' ').split(/\b(?:experience|education|skills|projects)\b/i)[0] : ''
  const phrase = want.join(' ')
  const containsTitle = (text: string) => (' ' + titleWords(text).join(' ') + ' ').includes(' ' + phrase + ' ')
  if (containsTitle(top)) return 100
  if (lines.slice(3).some(line => line.length < 110 && containsTitle(line) && !summary.includes(line))) return 85
  if (containsTitle(summary)) return 75
  const have = new Set(titleWords(`${top} ${summary}`))
  return (want.filter((w) => have.has(w)).length / want.length) * 50
}

/** All the text we know about you, outside the resume being scored. */
export function profileText(p: Profile): string {
  return [
    p.basics.headline,
    p.basics.summary,
    p.skills.join(', '),
    ...p.work.map((w) => `${w.title} ${w.company} ${w.description}`),
    ...p.education.map((e) => `${e.degree} ${e.major} ${e.school}`),
  ].join('\n')
}

function recommendations(kw: number, sk: number, sec: number, title: number | null, dates: number | null, canAdd: string[], realGap: string[], mentions: string[]): string[] {
  const tips: string[] = []
  if (mentions.length) tips.push(`If you used ${mentions.slice(0, 3).join(', ')} in a job or project, describe what you did and the result.`)
  if (canAdd.length) tips.push(`Check these terms from your profile or other resumes: ${canAdd.slice(0, 5).join(', ')}.`)
  if (sk < 60 && canAdd.length) tips.push('Move the tools you already use into the Skills section, using the posting’s wording.')
  if (title !== null && title < 50) tips.push('Put the job’s title, or the closest one you can honestly claim, in the headline at the top.')
  if (sec < 80) tips.push('Make sure the resume has Summary, Experience, Education and Skills headings, and your email or phone.')
  if (dates !== null && dates < 80) tips.push('Write every date the same way (for example "May 2025").')
  if (kw >= 80 && sk >= 80) tips.push('Strong keyword fit. Quantify a few achievements with numbers.')
  if (!tips.length && realGap.length) tips.push('Some terms were absent from your materials. Mention related work if you have it.')
  if (!tips.length) tips.push('This resume is well aligned with the posting.')
  return tips.slice(0, 3)
}

export interface ScoreInput {
  resumeId: string
  resumeText: string
  posting: string
  profile: Profile
  /** Text of your other resumes, for "Can add". */
  otherResumeTexts?: string[]
  keywords?: Keyword[]
  /** The job's title, for the title match; without one that part is left out. */
  jobTitle?: string
}

export function computeMatch(input: ScoreInput): MatchResult {
  const keywords = input.keywords ?? extractKeywords(input.posting)
  const { coverage: kw, examples, evidence } = assessSkills(keywords, input.resumeText)
  const matched = evidence.filter(e => e.level !== 'missing')
  const missing = evidence.filter(e => e.level === 'missing')
  const tech = keywords.filter(k => k.tech)
  const qualified = tech.filter(k => k.tier !== 'other')
  const pool = qualified.length ? qualified : tech
  const hits = new Set(matched.map(e => e.term))
  const sk = pool.length ? 100 * pool.filter(k => hits.has(k.term)).length / pool.length : null
  const title = titleMatch(input.jobTitle ?? '', input.resumeText)
  const sec = sectionCompleteness(input.resumeText)
  const dates = dateConsistency(input.resumeText)
  // Resume-Matcher's compute_ats_score: a weighted mean over the parts that could be measured.
  const parts: [number | null, number][] = [
    [kw, WEIGHTS.keywordMatch],
    [examples, WEIGHTS.examples],
    [title, WEIGHTS.titleMatch],
  ]
  const measured = parts.filter((p): p is [number, number] => p[0] !== null)
  const overall = kw == null ? 0 : measured.reduce((sum, [v, w]) => sum + v * w, 0) / measured.reduce((sum, [, w]) => sum + w, 0)

  const elsewhere = [profileText(input.profile), ...(input.otherResumeTexts ?? [])].join('\n')
  const listed = new Set(input.profile.skills.map((s) => s.toLowerCase()))
  const canAdd: string[] = []
  const realGap: string[] = []
  for (const k of missing) {
    if (listed.has(k.term.toLowerCase()) || hasSkill(skillDef(k.term) ?? k.term, elsewhere)) canAdd.push(k.term)
    else realGap.push(k.term)
  }

  return {
    resumeId: input.resumeId,
    score: Math.round(overall),
    evidence,
    exampleMatch: Math.round(examples ?? 0),
    keywordMatch: Math.round(kw ?? 0),
    skillsCoverage: Math.round(sk ?? 0),
    sectionCompleteness: Math.round(sec),
    titleMatch: title === null ? null : Math.round(title),
    dateConsistency: dates === null ? null : Math.round(dates),
    requiredMissing: missing.filter(k => k.tier === 'required').map(k => k.term),
    matched: matched.map((k) => k.term),
    canAdd,
    realGap,
    tips: recommendations(kw ?? 0, sk ?? 0, sec, title, dates, canAdd, realGap, matched.filter(e => e.level === 'mention').map(e => e.term)),
  }
}

/** Score every resume and return them best first. */
export function rankResumes(
  resumes: { id: string; text: string }[],
  posting: string,
  profile: Profile,
  jobTitle = '',
): MatchResult[] {
  const keywords = extractKeywords(posting)
  return resumes
    .map((r) =>
      computeMatch({
        resumeId: r.id,
        resumeText: r.text,
        posting,
        profile,
        keywords,
        jobTitle,
        otherResumeTexts: resumes.filter((o) => o.id !== r.id).map((o) => o.text),
      }),
    )
    .sort(byFit)
}
