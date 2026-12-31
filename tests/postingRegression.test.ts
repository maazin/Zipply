import { expect, it, vi } from 'vitest'
import { headerProfiles, itemsToText } from '@/lib/resumeFile'
import { parseResume } from '@/core/resume/parse'
import { collectFields } from '@/content/dom/collect'
import { greenhouse } from '@/content/adapters/greenhouse'
import { lever } from '@/content/adapters/lever'
import { extractKeywords } from '@/core/score/keywords'
import { assessSkills } from '@/core/score/evidence'

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {} }))
const item = (str: string, x: number, y: number) => ({ str, x, y, w: 120, h: 10 })

it('resolves header labels without importing repository links, unrelated domains or tracking data', () => {
  const page = { width: 600, height: 800, items: [item('GitHub | LinkedIn', 20, 700), item('GitHub', 20, 500)] }
  expect(headerProfiles(page, [
    { url: 'https://github.com/other', rect: [20, 499, 140, 510] },
    { url: 'https://github.com/other/repository', rect: [20, 699, 60, 710] },
    { url: 'https://linkedin.com.example.org/in/wrong', rect: [70, 699, 140, 710] },
    { url: 'https://www.linkedin.com/in/example/?source=pdf', rect: [70, 699, 140, 710] },
  ])).toEqual({ linkedin: 'https://linkedin.com/in/example' })
})

it('keeps adjacent PDF columns and wrapped bullets separate in either employer order', () => {
  const text = itemsToText([{ width: 600, height: 800, items: [
    item('Education', 20, 780), item('Example University', 20, 760), item('Example, FL', 490, 760),
    item('Experience', 20, 700), item('Company One', 20, 680), item(' ', 145, 680), item('Austin, TX', 490, 680),
    item('Developer', 20, 660), item('May 2025 – July 2025', 435, 660), item('• Built a', 20, 640), item('pipeline', 20, 620),
    item('Analyst', 20, 600), item('January 2024 – May 2024', 435, 600),
    item('Company Two', 20, 580), item('Remote', 500, 580),
  ] }])
  const parsed = parseResume(text)
  expect(parsed.education[0].school).toBe('Example University')
  expect(parsed.work).toMatchObject([
    { title: 'Developer', company: 'Company One', location: 'Austin, TX', start: '2025-05', end: '2025-07', description: '- Built a\npipeline' },
    { title: 'Analyst', company: 'Company Two', location: 'Remote', start: '2024-01' },
  ])
})

it('reads the group label and required state instead of the Greenhouse attachment button', () => {
  document.body.innerHTML = '<div role="group" aria-required="true" aria-labelledby="upload"><div id="upload">Resume/CV</div><label for="resume">Attach</label><input type="file" id="resume"></div>'
  expect(collectFields(document)[0].desc).toMatchObject({ label: 'Resume/CV', required: true })
})

it('uses a saved GPA for direct Lever prompts only', () => {
  document.body.innerHTML = '<label>What is/was your GPA?✱<input></label><label>Is your GPA above 3.0?<input></label>'
  const fields = collectFields(document)
  expect([...lever.explicit!(fields)]).toEqual([[fields[0].desc.zid, 'gpa']])
  expect(fields[0].desc.required).toBe(true)
})

it('distinguishes required and optional tools, including PDF ligatures', () => {
  const keywords = extractKeywords('What you need\nReact, TypeScript\nOther preferred qualifications include:\nAirflow, Docker')
  const { evidence } = assessSkills(keywords, 'Built Airﬂow jobs')
  expect(evidence).toContainEqual({ term: 'Airflow', tier: 'preferred', level: 'example' })
  expect(evidence).toContainEqual({ term: 'React', tier: 'required', level: 'missing' })
})

it('uses the Greenhouse employer only for the matching hosted job', async () => {
  const url = new URL('https://job-boards.greenhouse.io/exampleco/jobs/123')
  const jobPost = { public_url: url.href, company_name: 'Example Co' }
  const script = document.createElement('script')
  script.type = 'application/json'
  script.textContent = 'window.__remixContext = ' + JSON.stringify({ state: { loaderData: { route: { jobPost } } } }) + ';'
  document.body.replaceChildren(script)
  expect((await greenhouse.posting!(document, url)).company).toBe('Example Co')
  expect((await greenhouse.posting!(document, new URL('../jobs/456', url))).company).toBe('Exampleco')
})
