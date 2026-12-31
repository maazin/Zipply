import { expect, it } from 'vitest'
import { computeMatch, rankResumes } from '@/core/score/matchScore'
import { profile } from './helpers'

const posting = 'Required: Python, SQL\nPreferred: Tableau'
const match = (resumeText: string) => computeMatch({ resumeId: 'r', resumeText, posting, profile: profile() })

it('ranks demonstrated use above identical skill lists and ignores repetition', () => {
  const text = 'Skills\nSQL, Python, Tableau'
  const examples = 'Experience\nBuilt SQL pipelines using Python.\nProjects\nDesigned Tableau dashboards.'
  const [best, second] = rankResumes([{ id: 'list', text }, { id: 'work', text: examples }], posting, profile())
  expect(best.resumeId).toBe('work')
  expect(best.score).toBe(100)
  expect(second.score).toBe(71)
  expect(match(text + '\nSQL Python Tableau'.repeat(10)).score).toBe(second.score)
  expect(best.keywordMatch).toBe(second.keywordMatch)
  expect(second.exampleMatch).toBe(0)
})

it('retains inline requirements, distinguishes mentions and rejects explicit negation', () => {
  const result = match('Projects\nBuilt reports with Python.\nSkills\nTableau\nNo experience with SQL')
  expect(result.evidence).toEqual(expect.arrayContaining([
    { term: 'Python', tier: 'required', level: 'example' },
    { term: 'SQL', tier: 'required', level: 'missing' },
    { term: 'Tableau', tier: 'preferred', level: 'mention' },
  ]))
  expect(result.requiredMissing).toEqual(['SQL'])
  expect(match('Used Python').score).toBeGreaterThan(match('Used Tableau').score)
})

it('gives no title-only score and does not borrow proof from the profile', () => {
  const result = computeMatch({ resumeId: 'x', resumeText: 'Engineer', jobTitle: 'Engineer', posting: '', profile: profile() })
  expect(result.score).toBe(0)
  expect(match('Education').score).toBe(0)
})

it('splits pasted descriptions with inline required and preferred sections', () => {
  const fit = computeMatch({ resumeId: 'r', resumeText: 'Used SQL.', profile: profile(),
    posting: 'Data Analyst. Requirements: Python, SQL. Nice to have: Tableau.' })
  expect(fit.requiredMissing).toEqual(['Python'])
  expect(fit.evidence).toContainEqual({ term: 'Tableau', tier: 'preferred', level: 'missing' })
})
