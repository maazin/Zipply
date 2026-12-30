import { describe, it, expect } from 'vitest'
import { permits, sameApplication, type AutoScope } from '@/core/autofill'
import { applicationRoot } from '@/content/detect'

describe('automatic filling', () => {
  const url = 'https://jobs.example.com/apply?id=123'
  const target = 'https://apply.example.org/123'
  const scope: AutoScope = { url, topUrl: url, frameId: 0, at: Date.now(), resumeId: null }
  it('requires a matching application address, top frame and expiry', () => {
    expect(permits(scope, 0, url, url)).toBe(true)
    expect(permits(scope, 0, url + '4', url + '4')).toBe(false)
    expect(permits(scope, 0, url + '#other', url + '#other')).toBe(false)
    expect(permits(scope, 4, url, url)).toBe(false)
    expect(permits({ ...scope, frameId: 4 }, 4, url, target)).toBe(false)
    expect(permits({ ...scope, at: Date.now() - 3600001 }, 0, url, url)).toBe(false)
  })
  it('permits only exact approved Apply destinations for five minutes', () => {
    const armed = { ...scope, targets: [target] }
    expect(permits(armed, 0, target, target)).toBe(true)
    expect(permits(scope, 0, target, target)).toBe(false)
    expect(permits(armed, 0, target + '/other', target + '/other')).toBe(false)
    expect(permits({ ...armed, at: Date.now() - 300001 }, 0, target, target)).toBe(false)
  })
  it('allows wizard steps for the same ATS and job only', () => {
    const base = 'https://globex.wd5.myworkdayjobs.com/jobs/Analyst_R-123/apply/'
    expect(sameApplication(base + '1', base + '2')).toBe(true)
    expect(sameApplication(base + '1', base.replace('123', '456') + '2')).toBe(false)
    expect(sameApplication(base + '1', base.replace('globex', 'initech') + '2')).toBe(false)
  })
  it('checks form contents again after an in-place page change', () => {
    document.body.innerHTML = '<form><input type="email"><input name="name"></form>'
    expect(applicationRoot(document)).toBeNull()
    document.body.insertAdjacentHTML('beforeend', '<form id="job"><input type="file" name="resume"><input type="email"></form>')
    expect(applicationRoot(document)).toBe(document.getElementById('job'))
    document.getElementById('job')!.remove()
    expect(applicationRoot(document)).toBeNull()
  })
})
