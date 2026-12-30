import { expect, it, vi } from 'vitest'
import { draftAnswer } from '@/background/ai/tasks'
import { runAiJson } from '@/background/ai/router'
import { profile } from './helpers'

vi.mock('@/background/ai/router', () => ({
  runAi: async () => ({ text: 'I built dashboards.', model: 'test' }),
  runAiJson: vi.fn(),
}))

it.each([
  [null, 'unavailable', []],
  [{ unsupported: [1] }, 'unavailable', []],
  [{ unsupported: [] }, 'checked', []],
  [{ unsupported: ['dashboards'] }, 'checked', ['dashboards']],
] as const)('reports fact check result for %j', async (data, grounding, warnings) => {
  vi.mocked(runAiJson).mockResolvedValueOnce(data && { data, model: 'test' })
  expect(await draftAnswer('What did you build?', null, profile())).toMatchObject({ grounding, warnings })
})

it('keeps the draft when fact checking fails', async () => {
  vi.mocked(runAiJson).mockRejectedValueOnce(new Error('offline'))
  expect(await draftAnswer('What did you build?', null, profile())).toMatchObject({ text: 'I built dashboards.', grounding: 'unavailable' })
})
