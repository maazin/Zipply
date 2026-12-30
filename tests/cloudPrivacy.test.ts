import { beforeEach, expect, it, vi } from 'vitest'
import { installChrome, resetStores } from './chromeMock'
import { profile, posting } from './helpers'
import { tailoringPrompt } from '@/core/ai/prompts'
import { redactContacts } from '@/core/ai/redact'

installChrome()
vi.mock('@/background/ai/gemini', async orig => ({
  ...await orig<typeof import('@/background/ai/gemini')>(), geminiGenerate: vi.fn(),
}))
const { geminiGenerate } = await import('@/background/ai/gemini')
const { runAi } = await import('@/background/ai/router')
const { db } = await import('@/lib/db')
const { saveProfile, setGeminiKey, updateSettings } = await import('@/lib/repo')
const details = 'Ada Lovelace, ada@example.com, +44 20 7946 0958, example.org/cv, 1 Main St, $95,000'
const p = profile()
p.answers.salaryExpectation = '$95,000'
p.work[0].description = 'Used SQL. ' + details

beforeEach(async () => {
  resetStores()
  await Promise.all(db.tables.map(t => t.clear()))
  await saveProfile(p)
  await setGeminiKey('test')
  vi.mocked(geminiGenerate).mockReset().mockResolvedValue('ok')
  Object.assign(globalThis, { LanguageModel: undefined })
})

it('scrubs embedded contact details before constructing a tailoring request', () => {
  const { prompt } = tailoringPrompt(posting(), p.work[0].description, ['SQL'])
  expect(prompt).not.toMatch(/example|7946/)
  expect(redactContacts(prompt, p)).not.toMatch(/Ada|Lovelace|Main St|95,000/)
  expect(prompt).toContain('Used SQL')
})

it.each(['write', 'check', 'map'] as const)('filters the final %s payload including retry calls', async job => {
  vi.mocked(geminiGenerate).mockRejectedValueOnce(new Error('503 UNAVAILABLE'))
  await runAi(job, 'Instructions ' + details, 'Job and question ' + details)
  expect(geminiGenerate).toHaveBeenCalledTimes(2)
  for (const [req] of vi.mocked(geminiGenerate).mock.calls) {
    expect(req.system + req.prompt).not.toMatch(/Ada|Lovelace|example|7946|Main St|95,000/)
    expect(req.prompt).toContain('Job and question')
  }
}, 10000)

it('blocks every cloud route with on-device AI only, even with email fallback enabled', async () => {
  await updateSettings({ localAiOnly: true, cloudEmailFallback: true })
  for (const job of ['write', 'check', 'map', 'private'] as const) await runAi(job, 'instructions', details)
  expect(geminiGenerate).not.toHaveBeenCalled()
})
