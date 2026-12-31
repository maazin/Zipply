import { beforeEach, describe, expect, it } from 'vitest'
import { posting, profile } from './helpers'
import { installChrome } from './chromeMock'
import { totalYears, valueFor } from '@/shared/profileKeys'
import { computeMatch } from '@/core/score/matchScore'
import { computeVerdict } from '@/core/score/verdict'
import { matchApplication } from '@/core/gmail/rules'
import { entryFromRecord, parseRows, toRow } from '@/core/sheets/layout'
import Papa from 'papaparse'

installChrome()
const { db } = await import('@/lib/db')
const { compareDescription, runChecks } = await import('@/lib/checks')
const { bareContext, recordFrom } = await import('@/background/log')
const { editApplication, readTracker, syncState } = await import('@/lib/tracker')
const { setPassphrase, removePassphrase } = await import('@/lib/keys')
const { saveResume } = await import('@/lib/repo')
const { exportCsv } = await import('@/options/sections/Applications')

const vague = 'We want someone to help our team.'
const description = 'Requirements:\nSQL, Python and Tableau'
const strong = posting({ description })
const rec = () => recordFrom({ ...bareContext('Other', '', strong), resumeTag: 'Data' })
beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
})

describe('honest fit and eligibility', () => {
  it('suppresses weak recommendations in checks, comparison and logs even with a saved resume', async () => {
    const p = profile()
    const job = posting({ description: vague })
    await saveResume({ name: 'Ada.pdf', tag: 'Data', mime: 'application/pdf', size: 1, data: '', content: { text: 'Data Analyst SQL Python Tableau' } })
    expect(await runChecks(job, p)).toMatchObject({ thin: true, best: null, matches: [], verdict: { reason: 'Need more job details' } })
    expect(await compareDescription(vague, p)).toMatchObject({ thin: true, comparison: { rows: [] } })
    expect(computeVerdict({ posting: job, profile: p, matchScore: 91 }).reason).toBe('Need more job details')
    const rich = await runChecks(strong, p)
    expect(rich.best?.score).toBeGreaterThan(70)
    expect(recordFrom({ ...bareContext('Other', '', job), match: rich.best, verdict: rich.verdict })).toMatchObject({ matchScore: '', verdict: '' })
    p.filters.blockedCompanies = ['Globex']
    expect((await runChecks(job, p)).verdict.verdict).toBe('Skip')
  })

  it('does not award fit points for dates or section headings', () => {
    const fit = (resumeText: string) => computeMatch({ resumeId: '1', profile: profile(), posting: description, resumeText })
    const plain = fit('SQL Python')
    expect(plain.requiredMissing).toContain('Tableau')
    expect(fit('SQL Python\nSummary\nExperience\nJan 2023 - May 2024\nEducation\nSkills').score).toBe(plain.score)
    expect(fit('Education\nSkills').score).toBe(0)
  })

  it('unions nested and overlapping experience and requires a current role', () => {
    const p = profile()
    p.answers.yearsExperience = null
    const work = { ...p.work[0], start: '2024-01', end: '2025-01' }
    p.work = [work, work, { ...work, start: '2024-02', end: '2024-03' }]
    expect(totalYears(p)).toBe(1)
    expect(valueFor(p, 'currentCompany')).toBe('')
    expect(valueFor(p, 'currentTitle')).toBe('')
    p.work.push({ ...work, start: '2024-09', end: '2025-07' })
    expect(totalYears(p)).toBe(1.5)
    p.work.push({ ...work, current: true, company: 'Now', title: 'Engineer' })
    expect(valueFor(p, 'currentCompany')).toBe('Now')
    expect(valueFor(p, 'currentTitle')).toBe('Engineer')
    p.answers.yearsExperience = 4
    expect(totalYears(p)).toBe(4)
  })

  it('warns on a job type mismatch and only blocks it when strict', () => {
    const p = profile()
    p.answers.employmentTypes = ['internship']
    const verdict = () => computeVerdict({ posting: strong, profile: p, matchScore: 90 })
    expect(verdict().verdict).toBe('Maybe')
    expect(verdict().reason).toMatch(/full-time/)
    p.answers.strictPreferences = ['type']
    expect(verdict().verdict).toBe('Skip')
  })

  it('never applies a sponsorship blocker saved for a different country', () => {
    const p = profile()
    p.answers.needsSponsorship = 'Yes'
    const check = (location: string) => computeVerdict({ posting: posting({ description: description + '\nWe do not sponsor visas.', location }), profile: p, matchScore: 98 })
    expect(check('Canada').verdict).toBe('Maybe')
    expect(check('').blockers).toEqual([])
    expect(check('United States').verdict).toBe('Skip')
  })
})

describe('application identity and persistence', () => {
  it('requires unique evidence for the same role and employer', () => {
    const rows = ['10001', '10002'].map(jobId => entryFromRecord({ ...rec(), jobId }))
    const email = { from: 'jobs@globex.com', subject: 'Data Analyst I', body: 'Thank you for applying.' }
    expect(matchApplication(email, rows).entry).toBeNull()
    expect(matchApplication({ ...email, subject: 'Data Analyst I #10002' }, rows).entry?.jobId).toBe('10002')
    expect(matchApplication(email, rows.map(r => ({ ...r, jobId: '' }))).entry).toBeNull()
  })

  it('distinguishes local, pending, failed and confirmed per application', () => {
    const payload = rec()
    const row = entryFromRecord(payload)
    const queued = { payload, op: 'append' as const, attempts: 1, createdAt: 10, lastError: '' }
    expect(syncState(row, [])).toBe('local')
    expect(syncState(row, [queued])).toBe('pending')
    expect(syncState(row, [{ ...queued, state: 'failed' }])).toBe('failed')
    const [remote] = parseRows([toRow(payload).map(String)])
    expect(remote.resumeUsed).toBe('') // Selected only, never confirmed
    expect(syncState(remote, [{ ...queued, payload: rec() }])).toBe('synced')
  })

  it('only credits confirmed files and queues corrections separately from status', async () => {
    await db.applied.put(entryFromRecord(rec()))
    const [row] = await readTracker()
    expect(row.resumeUsed).toBe('')
    await editApplication(row, 'Interview', 'note', '', 'A.pdf')
    const [first] = await readTracker()
    expect(first).toMatchObject({ resumeUsed: 'A.pdf', resumeConfirmed: true })
    await editApplication(first, 'Interview', 'note', '', 'B.pdf')
    await expect(editApplication(first, 'Interview', 'note', '', 'stale.pdf')).rejects.toThrow('Resume changed')
    const [second] = await readTracker()
    expect(second.resumeUsed).toBe('B.pdf')
    expect(exportCsv([second])).toContain('B.pdf')
    await editApplication(second, 'Interview', 'note', '', '')
    expect((await readTracker())[0]).toMatchObject({ resumeUsed: '', resumeConfirmed: false })
    expect((await db.queue.toArray()).map(q => q.op).sort()).toEqual(['resume', 'status'])
  })

  it('keeps notes private across rekeying and coalesces offline status changes', async () => {
    await db.applied.put(entryFromRecord(rec()))
    const note = '=1+2, contact\nnext week'
    await editApplication((await readTracker())[0], 'Interview', note, '2026-10-25')
    await editApplication((await readTracker())[0], 'Offer', note, '2026-10-26')
    expect(await db.queue.count()).toBe(1)
    expect(JSON.stringify([await db.details.toArray(), await db.queue.toArray()])).not.toContain('next week')
    await setPassphrase('test only')
    const rows = await readTracker()
    expect(rows[0]).toMatchObject({ notes: note, status: 'Offer', followUp: '2026-10-26', firstReply: '' })
    const csv = Papa.parse<{ Notes: string }>(exportCsv(rows), { header: true })
    expect(csv.data[0].Notes).toBe("'" + note)
    await removePassphrase()
    expect((await readTracker())[0].notes).toBe(note)
  })
})
