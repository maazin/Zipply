import { describe, expect, it, vi } from 'vitest'
import { planFields, resolveValue } from '@/core/matching/plan'
import { fallback } from '@/content/adapters'
import { askable, fillPage } from '@/content/fill'
import { profile, field } from './helpers'

const choice = (label: string, zid = 'z1') => field({ zid, label, kind: 'select', options: ['Select', 'Yes', 'No'] })
const answer = (label: string, p = profile(), location = 'Tampa, United States') =>
  planFields([choice(label)], p, { threshold: 0.75, location })[0]

describe('Eligibility is scoped to the country of the application', () => {
  it('handles opposite wording even on the same form', () => {
    const result = planFields([
      choice('Are you legally authorized to work in the U.S.?'),
      choice('Will you require visa sponsorship?', 'z2'),
      choice('Are you able to work without visa sponsorship?', 'z3'),
    ], profile(), { threshold: 0.75 })
    expect(result.map(r => r.value)).toEqual(['Yes', 'No', 'Yes'])
    expect(result.map(r => r.optionIndex)).toEqual([1, 2, 1])
    expect(result.every(r => r.status === 'low')).toBe(true)
    const p = profile()
    p.answers.needsSponsorship = 'Yes'
    expect(answer('Can you work without sponsorship?', p).value).toBe('No')
    p.answers.workAuthorized = ''
    expect(answer('Can you work without sponsorship?', p).action).toBe('skip')
  })
  it('does not use a home address as permission, including on older profiles', () => {
    const p = profile()
    p.answers.authorizationCountry = ''
    expect(answer('Are you eligible to work in the US?', p).action).toBe('skip')
    p.answers.authorizationCountry = 'CA'
    expect(answer('Are you eligible to work in Canada?', p, 'Toronto').value).toBe('Yes')
    expect(answer('Are you eligible to work in the US?', p, '').action).toBe('skip')
    expect(answer('Will you need sponsorship?', p, 'Remote').action).toBe('skip')
    expect(answer('Will you need sponsorship?', p, 'Canada or United States').action).toBe('skip')
  })
  it.each([
    'Are you authorized to work in Canada?',
    'Are you authorized to work in the United States or Canada?',
    'Do you NOT need sponsorship?',
    'Are you authorized to work and will you need sponsorship?',
    'Are you a citizen or eligible to work?',
    'Explain your work permit status',
    'Can you work without visa sponsorship for the next year?',
  ])('leaves ambiguous or mismatched wording for review: %s', label => {
    expect(answer(label).action).toBe('skip')
    expect(askable({ desc: choice(label), el: document.createElement('select') })).toBeNull()
  })
  it('rejects ambiguous options, indirect AI mappings and misleading adapter keys', () => {
    const f = choice('Will you need sponsorship?')
    f.options = ['Yes, now', 'Yes, later', 'No']
    expect(planFields([f], profile(), { threshold: 0.75, location: 'United States' })[0].action).toBe('skip')
    expect(resolveValue(choice('Can we contact you?'), 'workAuthorized', profile(), 1, 'ai-map', true).action).toBe('skip')
    expect(planFields([choice('Are you authorized to work in Japan?')], profile(), {
      threshold: 0.75, explicit: new Map([['z1', 'workAuthorized']]),
    })[0].action).toBe('skip')
  })
})

it('keeps ambiguous questions out of the mapper and the AI answer path', async () => {
  const send = vi.fn(async () => ({ mappings: [{ id: 'z1', key: 'needsSponsorship' }] }))
  vi.stubGlobal('chrome', { runtime: { sendMessage: send } })
  try {
    document.body.innerHTML = '<label>Do you have a right to work in Canada? <select><option value="">Select</option><option>Yes</option><option>No</option></select></label>'
    const reports = await fillPage(fallback, { profile: profile(), threshold: 0.75, resume: null, posting: null, autoDraft: true, aiReady: true })
    expect(reports[0].status).toBe('skipped')
    expect(document.querySelector('select')!.value).toBe('')
    expect(send).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})
