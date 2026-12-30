// Before-you-apply checks for one posting. All rules, all in the browser: no AI calls.
import type { AppliedCheck, AtsReport, MatchResult, Posting, Profile, RedFlagResult, VerdictResult } from '@/shared/types'
import { extractKeywords, needsDetails, MIN_KEYWORDS } from '@/core/score/keywords'
import { rankResumes } from '@/core/score/matchScore'
import { compareResumes, type ResumeComparison } from '@/core/score/compare'
import { computeVerdict } from '@/core/score/verdict'
import { computeRedFlags } from '@/core/score/redFlags'
import { checkApplied } from '@/core/score/applied'
import { atsReport } from '@/core/score/atsCheck'
import { db } from './db'
import { getResumeTexts } from './repo'

export interface ChecksResult {
  matches: (MatchResult & { tag: string; name: string; ats: AtsReport })[]
  best: (MatchResult & { tag: string; name: string; ats: AtsReport }) | null
  /** Too few skills in the posting to score it (a clipped or vague description). */
  thin: boolean
  /** All your resumes side by side, best first. */
  comparison: ResumeComparison
  verdict: VerdictResult
  redFlags: RedFlagResult
  applied: AppliedCheck
}

export async function runChecks(posting: Posting, profile: Profile): Promise<ChecksResult> {
  const [resumes, applied] = await Promise.all([getResumeTexts(), db.applied.toArray()])
  const keywords = extractKeywords(posting.description)
  const thin = keywords.filter(k => k.tech).length < MIN_KEYWORDS
  const ranked = !thin ? rankResumes(resumes.map((r) => ({ id: r.id, text: r.text })), posting.description, profile, posting.title) : []
  const matches = ranked.map((m) => {
    const r = resumes.find((x) => x.id === m.resumeId)!
    return { ...m, tag: r.tag, name: r.name, ats: atsReport(r.content, keywords) }
  })
  const best = matches[0] ?? null
  return {
    matches,
    best,
    thin,
    comparison: compareResumes(matches),
    verdict: computeVerdict({ posting, profile, matchScore: thin ? null : (best?.score ?? null) }),
    redFlags: computeRedFlags(posting, profile, applied),
    applied: checkApplied(posting, applied),
  }
}

/** Rank your resumes against any job description you paste in. */
export async function compareDescription(description: string, profile: Profile) {
  if (needsDetails(description)) return { thin: true, matches: [], comparison: compareResumes([]) }
  const resumes = await getResumeTexts()
  const ranked = rankResumes(resumes.map((r) => ({ id: r.id, text: r.text })), description, profile)
  const matches = ranked.map((m) => {
    const r = resumes.find((x) => x.id === m.resumeId)!
    return { ...m, tag: r.tag, name: r.name }
  })
  return { thin: false, matches, comparison: compareResumes(matches) }
}
