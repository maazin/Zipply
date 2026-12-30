import { beforeEach, expect, it, vi } from 'vitest'
import { fallback } from '@/content/adapters'
import { fillPage, lastReports } from '@/content/fill'
import { canUndo, undoFill } from '@/content/dom/history'
import { profile } from './helpers'

const ctx = { profile: profile(), resume: null, threshold: 0.75, aiReady: false, autoDraft: false, posting: null }
const input = (name: string) => document.querySelector<HTMLInputElement>('#' + name)!
beforeEach(() => {
  undoFill()
  document.body.innerHTML = '<label>First name<input id="first"></label><label>Phone<input type="tel" id="phone"></label>'
})

it('preserves live review rows through empty and partial automatic scans', async () => {
  const first = await fillPage(fallback, ctx)
  const done = new Set(first.map(r => r.zid))
  expect(await fillPage(fallback, ctx, document, done)).toEqual([])
  expect(lastReports).toEqual(first)
  input('phone').remove()
  document.body.insertAdjacentHTML('beforeend', '<label>Last Name<input id="last"></label>')
  const added = await fillPage(fallback, ctx, document, done)
  expect(added.map(r => r.key)).toEqual(['lastName'])
  expect(lastReports.map(r => r.key)).toEqual(['firstName', 'lastName'])
})

it('keeps prefilled values, restores explicitly replaced ones, and preserves later edits', async () => {
  input('phone').value = 'manual'
  const reports = await fillPage(fallback, ctx)
  const phone = reports.find(r => r.key === 'phone')!
  expect(phone.canReplace).toBe(true)
  expect(input('phone').value).toBe('manual')
  expect(input('first').value).toBe('Ada')
  document.body.insertAdjacentHTML('beforeend', '<label>Last Name<input id="new"></label>')
  await fillPage(fallback, ctx, document, new Set(), { replace: new Set([phone.zid]) })
  expect(input('new').value).toBe('')
  expect(input('phone').value).toBe(ctx.profile.basics.phone)
  expect(undoFill().restored).toBe(1)
  expect(input('phone').value).toBe('manual')
  expect(input('first').value).toBe('Ada')
  expect(canUndo()).toBe(false)
})

it('does not lose undo on a no-op refill and never rolls back later user edits', async () => {
  await fillPage(fallback, ctx)
  input('phone').value = 'corrected'
  await fillPage(fallback, ctx)
  expect(input('phone').value).toBe('corrected')
  expect(undoFill()).toEqual({ restored: 1, skipped: 1 })
  expect(input('phone').value).toBe('corrected')
  expect(input('first').value).toBe('')
})

it('preserves manual selections and restores native choices to empty', async () => {
  document.body.innerHTML = `<label>Country<select><option value="">Select</option><option>United States</option></select></label>
    <fieldset><legend>Are you authorized to work in the United States?</legend>
    <label><input type="radio" name="auth" id="yes">Yes</label><label><input type="radio" name="auth" id="no">No</label></fieldset>
    <label>Gender<select id="gender"><option>Female</option><option>Decline to answer</option></select></label>`
  await fillPage(fallback, ctx)
  expect(input('gender').value).toBe('Female')
  expect(input('yes').checked).toBe(true)
  expect(document.querySelector('select')!.value).toBe('United States')
  undoFill()
  expect(input('yes').checked).toBe(false)
  expect(document.querySelector('select')!.value).toBe('')
  expect(input('gender').value).toBe('Female')
})

it('cancels outstanding drafts when the fill is undone', async () => {
  let finish!: (result: object) => void
  const draft = new Promise(resolve => { finish = resolve })
  vi.stubGlobal('chrome', { runtime: { sendMessage: () => draft } })
  try {
    document.body.innerHTML = '<label>First name<input id="first"></label><label>Why join us?<textarea></textarea></label>'
    const onDrafts = vi.fn()
    await fillPage(fallback, { ...ctx, autoDraft: true, aiReady: true }, document, new Set(), { onDrafts })
    expect(input('first').value).toBe('Ada')
    undoFill()
    finish({ text: 'A late response', model: 'mock', warnings: [] })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(document.querySelector('textarea')!.value).toBe('')
    expect(onDrafts).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})
