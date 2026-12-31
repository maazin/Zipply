import { beforeEach, expect, it } from 'vitest'
import { installChrome } from './chromeMock'
import type { FieldReport } from '@/shared/types'
import { entryFromRecord } from '@/core/sheets/layout'
import { posting } from './helpers'

installChrome()
const { db } = await import('@/lib/db')
const { enableQuality, measure, quality } = await import('@/lib/quality')
const { bareContext, recordFrom } = await import('@/background/log')
const { editApplication, readTracker } = await import('@/lib/tracker')

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
})

const field: FieldReport = { zid: 'secret field', label: 'Secret company', status: 'filled', source: 'rules', missing: false, required: true }

it('requires consent and discards all counters and late events when disabled', async () => {
  await measure({ ats: 'Ashby', reports: [field] })
  expect(await quality()).toBeUndefined()
  await enableQuality(true)
  await Promise.all([measure('corrected'), measure('unexpected'), measure('corrected')])
  expect(await quality()).toMatchObject({ corrected: 2, unexpected: 1 })
  await enableQuality(false)
  await measure('unexpected')
  expect(await db.quality.count()).toBe(0)
})

it('counts only successful attachments and keeps the first success time and coverage per platform without values', async () => {
  await enableQuality(true)
  const resume = { ...field, key: 'resume' as const, source: 'file' as const }
  await measure({ ats: 'Ashby', reports: [{ ...resume, status: 'skipped', missing: true }, { ...field, canReplace: true, status: 'skipped' }] })
  expect((await quality())?.firstFillMs).toBeUndefined()
  await measure({ ats: 'Greenhouse', reports: [resume, { ...field, status: 'skipped', proposalId: 'private' }] })
  const first = await quality()
  expect(first?.firstFillMs).toEqual(expect.any(Number))
  expect(first?.started).toBeUndefined()
  await measure({ approved: 'Greenhouse' })
  await measure({ ats: 'secret domain' as 'Other', reports: [field] })
  const stats = await quality()
  expect(stats).toMatchObject({
    attachments: 1, firstFillMs: first!.firstFillMs,
    coverage: { Ashby: { filled: 0, seen: 1, missing: 1, fileAttempts: 1 }, Greenhouse: { filled: 2, seen: 2, attached: 1, fileAttempts: 1 }, Other: { filled: 1, seen: 1 } },
  })
  expect(JSON.stringify(stats)).not.toMatch(/private|secret/i)
})

it('counts a Gmail reversal once, excluding note edits and ordinary status transitions', async () => {
  await enableQuality(true)
  const row = entryFromRecord(recordFrom(bareContext('Other', '', posting())))
  await db.applied.put({ ...row, status: 'Interview', beforeGmail: 'Applied' })
  const save = async (status: 'Applied' | 'Interview' | 'Offer') => editApplication((await readTracker())[0], status, 'private note', '')
  await save('Interview')
  expect((await quality())?.reversed).toBe(0)
  await save('Applied')
  expect((await quality())?.reversed).toBe(1)
  expect((await readTracker())[0].beforeGmail).toBeUndefined()
  await save('Offer')
  await save('Applied')
  expect((await quality())?.reversed).toBe(1)
})
