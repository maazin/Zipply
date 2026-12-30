// Service worker: talks to Google, runs AI calls, logs submissions and keeps
// per-tab state. No server; data stays in this browser and your Google account.
import type { AppStatus, AtsName, Posting } from '@/shared/types'
import { liveScope, permits, sameApplication, type AutoScope } from '@/core/autofill'
import { continuesJob, JOB_TTL, mergePostingInto, samePosting } from '@/core/jobContext'
import { appliedLine, canonicalUrl, checkApplied } from '@/core/score/applied'
import type { ContentToBg, FillContext, FrameInfo, JobContext, PageToBg, PageToContent } from '@/shared/messages'
import { LockedError } from '@/lib/keys'
import { getProfile, getResume, getSettings, listResumes, updateSettings } from '@/lib/repo'
import { clearOldLimitMarks } from '@/lib/usage'
import { db } from '@/lib/db'
import { session } from '@/lib/store'
import { tailoringPrompt, redactContacts } from '@/core/ai/prompts'
import { aiReady } from './ai/router'
import { chooseOption, draftAnswer, mapFields, tailoringTips } from './ai/tasks'
import { getToken, NotConnectedError, SCOPES, signOut, userEmail } from './google'
import { ensureSheet, NoSheetError, refreshApplied } from './sheets'
import { flushQueue, queueSize } from './queue'
import { bareContext, logApplied, logJob } from './log'
import { assignEmail, messageSummary, syncGmail } from './gmail'
import { diagnostics, healthChecks } from './health'
import { runChecks } from '@/lib/checks'
import { clearErrors, logError } from '@/lib/errlog'
import { BUILD } from '@/shared/build'
import { isExcluded } from '@/shared/excluded'
import contentScript from '@/content/index.ts?script'
import { reloadIfNewBuildOnDisk } from '@/lib/selfUpdate'

const QUEUE_ALARM = 'zipply-queue'
const GMAIL_ALARM = 'zipply-gmail'
const BUILD_ALARM = 'zipply-build'

// ---------- Lifecycle ----------

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'profile', title: 'Profile', contexts: ['action'] })
  })
  await chrome.alarms.create(QUEUE_ALARM, { periodInMinutes: 15 })
  await chrome.alarms.create(GMAIL_ALARM, { periodInMinutes: 120, delayInMinutes: 1 })
  // Unpacked (developer) installs pick up a rebuild within a minute.
  if ((await chrome.management.getSelf()).installType === 'development') await chrome.alarms.create(BUILD_ALARM, { periodInMinutes: 1 })
  // Chrome doesn't put an updated content script into tabs that were already
  // open, and the old copy there can't reach the extension any more.
  if (reason === 'install' || reason === 'update') await injectIntoOpenTabs()
  // Earlier builds took a per-minute AI limit for the daily one and shut the model off until tomorrow.
  if (reason === 'update') {
    const { models, dailyLimits } = await getSettings()
    await clearOldLimitMarks({ [models.flash]: dailyLimits.flash, [models.flashLite]: dailyLimits.flashLite }).catch(() => undefined)
  }
  if (reason === 'install') await chrome.runtime.openOptionsPage()
})

chrome.runtime.onStartup.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  await backgroundRefresh()
  // Also check Gmail when the browser opens, not only every 2 hours.
  await syncGmail().catch((e) => logError('gmail sync', e))
})

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'profile') chrome.runtime.openOptionsPage()
})

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === BUILD_ALARM) return void (await reloadIfNewBuildOnDisk())
  if (alarm.name === QUEUE_ALARM) await flushQueue().catch((e) => logError('queue', e))
  if (alarm.name === GMAIL_ALARM) await syncGmail().catch((e) => logError('gmail sync', e))
})

async function backgroundRefresh() {
  // Retry queued writes even if sign-in never finished; a silent token works
  // once you've granted access, and otherwise they keep waiting.
  await flushQueue().catch((e) => logError('queue', e))
  const s = await getSettings()
  if (s.googleEmail || s.sheetId) await refreshApplied().catch((e) => {
      if (!(e instanceof NoSheetError)) return logError('refresh sheet', e)
    })
}

/** Put the content script into every open web tab (it skips tabs where a live copy runs). */
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ['https://*/*', 'http://*/*'] })
  await Promise.all(
    tabs
      .filter((t) => t.id != null && t.url && !t.discarded && !isExcluded(t.url))
      .map((t) => chrome.scripting.executeScript({ target: { tabId: t.id!, allFrames: true }, files: [contentScript] }).catch(() => undefined)),
  )
}

// ---------- Per-tab state ----------

const framesKey = (tabId: number) => `frames:${tabId}`
const jobKey = (tabId: number) => `job:${tabId}`

async function getFrames(tabId: number): Promise<FrameInfo[]> {
  return (await session.get<FrameInfo[]>(framesKey(tabId))) ?? []
}

export async function getJob(tabId: number): Promise<JobContext | null> {
  return (await session.get<JobContext>(jobKey(tabId))) ?? null
}

async function setJob(tabId: number, job: JobContext | null) {
  if (job) await session.set(jobKey(tabId), { ...job, at: Date.now() })
  else await session.remove(jobKey(tabId))
}

/**
 * A page in this tab shows a posting. If it continues the job you were on
 * (the application form after "Apply", often on another site), keep that job
 * and fill in what's missing; if it's a different posting, it becomes the job.
 */
async function rememberJob(tabId: number, ats: AtsName, p: Posting | null) {
  const prev = await getJob(tabId)
  if (prev && continuesJob(prev, p)) {
    await setJob(tabId, { ...prev, ats: ats !== 'Other' ? ats : prev.ats, posting: mergePostingInto(prev.posting, p), lastUrl: p?.url ?? prev.lastUrl })
    return
  }
  if (p && (p.company || p.title)) await setJob(tabId, { ...bareContext(ats, p.url, p), lastUrl: p.url })
}

const autoKey = (tabId: number) => `auto:${tabId}`

async function getAuto(tabId: number): Promise<AutoScope | null> {
  const a = await session.get<AutoScope>(autoKey(tabId))
  if (liveScope(a)) return a
  if (a) await session.remove(autoKey(tabId))
  return null
}

async function autoForFrame(tab: chrome.tabs.Tab, sender: chrome.runtime.MessageSender) {
  const frameId = sender.frameId ?? 0
  const url = sender.url ?? ''
  const topUrl = tab.url ?? ''
  const id = tab.id!
  let scope = await getAuto(id)
  // A new tab may claim only an explicitly armed link, once. Never copy
  // an active fill into every child tab or into unrelated embedded frames.
  if (!scope && frameId === 0 && tab.openerTabId != null) {
    const opener = await getAuto(tab.openerTabId)
    if (opener?.targets?.includes(url) && url === topUrl) {
      scope = opener
      await session.remove(autoKey(tab.openerTabId))
    }
  }
  if (!scope || !permits(scope, frameId, url, topUrl)) return null
  if (scope.targets && url !== scope.url) {
    scope = { frameId, url, topUrl, resumeId: scope.resumeId, at: Date.now() }
    await session.set(autoKey(id), scope)
  }
  return { resumeId: scope.resumeId, url, at: scope.at }
}

async function updateBadge(tabId: number) {
  const frames = await getFrames(tabId)
  const on = frames.some((f) => f.fields >= 3)
  await chrome.action.setBadgeText({ tabId, text: on ? ' ' : '' }).catch(() => undefined)
  if (on) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#16a34a' }).catch(() => undefined)
}

/**
 * You filled a form, then closed the tab or went elsewhere without a confirmed
 * submit. Nothing pops up; the panel lists it under "Since last time" so you
 * can log it or dismiss it.
 */
async function noteIfUnlogged(tabId: number, nextUrl?: string) {
  const job = await getJob(tabId)
  if (!job?.filledAt || job.loggedAppId) return
  if (nextUrl && canonicalUrl(nextUrl) === canonicalUrl(job.posting.url)) return
  // The job context stays: a submit often redirects to a confirmation page at
  // another address, and logging it removes this note again.
  await db.unlogged.put({ id: canonicalUrl(job.posting.url), at: Date.now(), job })
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await noteIfUnlogged(tabId)
  await session.remove(framesKey(tabId))
  await session.remove(jobKey(tabId))
  await session.remove(autoKey(tabId))
})

// "Apply" that opens a new tab: the new tab carries on with the same job.
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.id == null || tab.openerTabId == null) return
  const job = await getJob(tab.openerTabId)
  if (!job || (job.at && Date.now() - job.at > JOB_TTL)) return
  await session.set(jobKey(tab.id), { ...job, filledAt: undefined, loggedAppId: undefined, at: Date.now() })
})

chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.url) {
    const scope = await getAuto(tabId)
    if (scope && !sameApplication(scope.topUrl, info.url) && !scope.targets?.includes(info.url)) {
      await session.remove(autoKey(tabId))
    }
    await noteIfUnlogged(tabId, info.url)
  }
  if (info.status === 'loading' && info.url) {
    // New page: frames re-register themselves. The job context survives so a
    // confirmation page that follows a submit can still be logged.
    await session.remove(framesKey(tabId))
    await updateBadge(tabId)
  }
})

// ---------- Messages ----------

/** Listing scores, kept 10 minutes so flipping between jobs is instant. */
const scoreCache = new Map<string, { at: number; result: object }>()

type Reply = (r: unknown) => void

chrome.runtime.onMessage.addListener((msg: (ContentToBg | PageToBg) & { target?: string }, sender, reply: Reply) => {
  if (msg?.target === 'offscreen') return false
  if (msg?.type === 'build') return reply({ build: BUILD }), false
  // Opened right here, not after an await: Chrome only allows it while the click that sent this counts.
  if (msg?.type === 'panel:open') {
    if (sender.tab?.id == null) return reply({ error: 'No tab' }), false
    chrome.sidePanel
      .open({ tabId: sender.tab.id })
      .then(() => reply({ ok: true }))
      .catch((e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }))
    return true
  }
  handle(msg, sender)
    .then(reply)
    .catch((e) => {
      console.warn('[zipply]', msg.type, e)
      if (!(e instanceof LockedError)) void logError(msg.type, e)
      reply({ error: e instanceof Error ? e.message : String(e), locked: e instanceof LockedError })
    })
  return true
})

async function fillContext(tabId: number | undefined, resumeId: string | null): Promise<FillContext> {
  const [profile, settings, metas] = await Promise.all([getProfile(), getSettings(), listResumes()])
  const job = tabId != null ? await getJob(tabId) : null
  const id = resumeId ?? job?.resumeId ?? metas.find((m) => m.isDefault)?.id ?? metas[0]?.id ?? null
  const r = id ? await getResume(id) : null
  return {
    profile,
    resume: r ? { id: r.id, name: r.name, mime: r.mime, data: r.data } : null,
    threshold: settings.fillThreshold,
    autoDraft: settings.autoDraft,
    aiReady: await aiReady(),
    posting: job?.posting ?? null,
  }
}

async function handle(msg: ContentToBg | PageToBg, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const tabId = sender.tab?.id
  switch (msg.type) {
    // ----- from content scripts -----
    case 'frame:status': {
      if (tabId == null) return null
      const all = await getFrames(tabId)
      const prev = all.find((f) => f.frameId === (sender.frameId ?? 0))
      const frames = all.filter((f) => f !== prev)
      frames.push({ frameId: sender.frameId ?? 0, ats: msg.ats, fields: msg.fields, confirmation: msg.confirmation, url: sender.url ?? '' })
      await session.set(framesKey(tabId), frames)
      await updateBadge(tabId)
      // A new step of a multi-page form (Workday) often keeps the address: tell an open side panel.
      if (prev?.fields !== msg.fields || prev?.confirmation !== msg.confirmation)
        chrome.runtime.sendMessage({ type: 'tab:frames', tabId }).catch(() => undefined)
      // Remember the posting so a later confirmation page can be logged even if
      // the panel was never opened.
      if (!msg.confirmation && (msg.posting || msg.fields > 0)) await rememberJob(tabId, msg.ats, msg.posting)
      return null
    }
    case 'job:seen':
      // A posting page with no form (LinkedIn, Handshake, a careers page): remember it for the "Apply" that follows,
      // and tell an open side panel, since on these sites a new job doesn't load a new page.
      if (tabId != null && (sender.frameId ?? 0) === 0) {
        await rememberJob(tabId, 'Other', msg.posting)
        chrome.runtime.sendMessage({ type: 'tab:job', tabId }).catch(() => undefined)
      }
      return null
    case 'applied:lookup':
      return appliedLine(checkApplied(msg.posting, await db.applied.toArray()))
    case 'job:applied': {
      // Scored the way the panel scores it, from the panel's own pick when it has one.
      const tabJob = tabId != null ? await getJob(tabId) : null
      const host = new URL(sender.url ?? 'about:blank').hostname
      const ats: AtsName = /(^|\.)joinhandshake\.com$/.test(host) ? 'Handshake' : /(^|\.)linkedin\.com$/.test(host) ? 'LinkedIn' : /(^|\.)amazon\.jobs$/.test(host) ? 'Amazon' : 'Other'
      return logApplied(msg.jobs, ats, async (p) => {
        if (tabJob?.match && tabJob.posting.jobId === p.jobId) return tabJob
        if (!p.description) return {}
        const c = await runChecks(p, await getProfile())
        const best = c.thin ? null : c.best
        return { match: best, verdict: c.verdict, redFlags: c.redFlags, resumeId: best?.resumeId ?? null, resumeTag: best?.tag || best?.name || '' }
      })
    }
    case 'auto:get': {
      if (tabId == null) return null
      // Filled in this tab, even after Pause or once auto-fill ran out: its "thank you" page still counts.
      const job = await getJob(tabId)
      return { auto: await autoForFrame(sender.tab!, sender), filled: Boolean(job?.filledAt && Date.now() - job.filledAt < JOB_TTL && !job.loggedAppId) }
    }
    case 'auto:set':
      if (tabId != null && sender.url && sender.tab?.url) await session.set(autoKey(tabId), {
        resumeId: msg.resumeId, at: Date.now(), frameId: sender.frameId ?? 0, url: sender.url, topUrl: sender.tab.url,
      } satisfies AutoScope)
      return null
    case 'auto:arm':
      // "Fill the application when it opens", pressed on a posting page.
      if ((await chrome.tabs.get(msg.tabId)).url !== msg.url) return { error: 'The page changed. Open the panel again.' }
      await session.set(autoKey(msg.tabId), {
        resumeId: msg.resumeId, at: Date.now(), frameId: 0, url: msg.url, topUrl: msg.url, targets: msg.targets,
      } satisfies AutoScope)
      await chrome.tabs.sendMessage(msg.tabId, { type: 'armed' } satisfies PageToContent, { frameId: 0 })
      return { ok: true }
    case 'auto:clear':
      if (tabId != null) await session.remove(autoKey(tabId))
      return null
    case 'auto:stop':
      await session.remove(autoKey(msg.tabId))
      // Every frame: the form may be in one, the next step in another.
      await chrome.tabs.sendMessage(msg.tabId, { type: 'stop' } satisfies PageToContent).catch(() => undefined)
      return { ok: true }
    case 'fill:context':
      return fillContext(tabId, msg.resumeId)
    case 'report:update':
      return null
    case 'score:posting': {
      if (!(await getSettings()).listingScores) return { disabled: true }
      // Keyed by your resumes too, so adding, removing or retagging one rescores.
      // And by the description's length: a clipped description read earlier mustn't stick.
      const key = `${msg.posting.url}|${msg.posting.description.length}|${(await listResumes()).map((m) => `${m.id}:${m.tag}`).join(',')}`
      const hit = scoreCache.get(key)
      if (hit && Date.now() - hit.at < 10 * 60_000) return hit.result
      const c = await runChecks(msg.posting, await getProfile())
      const result = {
        score: c.thin ? null : (c.best?.score ?? null),
        verdict: c.verdict.verdict,
        reason: c.thin ? 'Not enough of the description to score' : c.verdict.reason,
        thin: c.thin,
        applied: Boolean(c.applied.alreadyApplied),
        resumes: c.comparison.rows.map((r) => ({ label: r.label, score: r.score })),
        matched: c.thin ? [] : (c.best?.matched.slice(0, 5) ?? []),
      }
      scoreCache.set(key, { at: Date.now(), result })
      return result
    }
    case 'fill:done': {
      if (tabId == null) return null
      const job = await getJob(tabId)
      const p = msg.posting
      const named = Boolean(p && (p.company || p.title))
      const lastUrl = sender.url ?? job?.lastUrl
      // A fill after the last job was logged is a new application; so is a
      // fill with no job yet (the panel never opened, the posting page wasn't read).
      if (!job || (job.loggedAppId && named && !samePosting(job.posting, p!)))
        await setJob(tabId, named ? { ...bareContext(msg.ats, p!.url, p), filledAt: Date.now(), lastUrl } : null)
      else await setJob(tabId, { ...job, posting: mergePostingInto(job.posting, p), filledAt: Date.now(), loggedAppId: undefined, lastUrl })
      return null
    }
    case 'ai:map':
      return { mappings: await mapFields(msg.fields) }
    case 'ai:answer': {
      const job = tabId != null ? await getJob(tabId) : null
      return (await draftAnswer(msg.question, job?.posting ?? null, await getProfile(), msg.maxWords)) ?? { error: 'No AI model available' }
    }
    case 'ai:choose': {
      const job = tabId != null ? await getJob(tabId) : null
      // Where you found the job answers "How did you hear about us?".
      let foundOn = ''
      try {
        foundOn = job?.posting.url ? new URL(job.posting.url).hostname.replace(/^www\./, '') : ''
      } catch {
        foundOn = ''
      }
      return (await chooseOption(msg.question, msg.options, job?.posting ?? null, await getProfile(), foundOn)) ?? { error: 'No AI model available' }
    }
    case 'submit:confirmed': {
      if (tabId == null) return null
      let job = await getJob(tabId)
      if (job?.loggedAppId) return { ok: true, duplicate: true }
      const p = msg.posting
      // Prefer what the confirmation page says if it names a different job.
      if (p && (p.company || p.title) && (!job || (p.jobId && p.jobId !== job.posting.jobId))) job = { ...(job ?? bareContext(msg.ats, msg.url, p)), posting: { ...(job?.posting ?? p), ...stripEmpty(p) } }
      if (!job) return { ok: false, error: 'No job context' }
      // On sites without an adapter, a "thank you" page only counts after a fill.
      if (msg.ats === 'Other' && !job.filledAt) return { ok: false, error: 'Not filled by Zipply' }
      const res = await logJob(job)
      if (res.ok && res.appId) await setJob(tabId, { ...job, loggedAppId: res.appId })
      chrome.runtime.sendMessage({ type: 'logged', tabId, result: res }).catch(() => undefined)
      return res
    }

    // ----- from the panel and the Profile page -----
    case 'tab:state':
      return { frames: await getFrames(msg.tabId), job: await getJob(msg.tabId), auto: Boolean(await getAuto(msg.tabId)), queue: await queueSize(), settings: await getSettings() }
    case 'job:set': {
      const prev = await getJob(msg.tabId)
      const same = prev && samePosting(prev.posting, msg.job.posting)
      await setJob(msg.tabId, { ...msg.job, filledAt: same ? prev.filledAt : undefined, loggedAppId: same ? prev.loggedAppId : undefined, lastUrl: prev?.lastUrl })
      return { ok: true }
    }
    case 'log:manual': {
      const job = await getJob(msg.tabId)
      if (!job) return { ok: false, error: 'Open the panel on the job page first.' }
      const res = await logJob(job)
      if (res.ok && res.appId) await setJob(msg.tabId, { ...job, loggedAppId: res.appId })
      return res
    }
    case 'ai:tips': {
      const job = await getJob(msg.tabId)
      if (!job?.match?.canAdd.length) return { error: 'Nothing to tailor.' }
      const profile = await getProfile()
      const bullets = profile.work.map((w) => `${w.title}, ${w.company}\n${w.description}`).join('\n\n')
      const request = tailoringPrompt(job.posting, redactContacts(bullets, profile), job.match.canAdd)
      const preview = redactContacts(request.prompt, profile)
      if (msg.approved !== preview) return { preview }
      return (await tailoringTips(request.system, preview)) ?? { error: 'No AI model available right now.' }
    }
    case 'google:connect': {
      const s = await getSettings()
      await getToken(true, s.gmailEnabled ? [SCOPES.drive, SCOPES.gmail] : [SCOPES.drive])
      // Signed in first, so a sheet problem never leaves a "Sign in" button to press again.
      const email = (await userEmail()) || 'Connected'
      await updateSettings({ googleEmail: email })
      const sheetId = await ensureSheet({ create: true, interactive: true })
      await refreshApplied().catch(() => undefined)
      await flushQueue().catch(() => undefined)
      return { email, sheetId, sheetUrl: (await getSettings()).sheetUrl }
    }
    case 'sheet:check':
      // Never creates: clears the warning if the sheet is back (restored from trash).
      return { sheetId: await ensureSheet({ interactive: true }) }
    case 'sheet:create': {
      // You asked for it: replaces a sheet that is gone (never one that still exists).
      const sheetId = await ensureSheet({ force: true, interactive: true })
      await flushQueue().catch(() => undefined)
      return { sheetId, sheetUrl: (await getSettings()).sheetUrl }
    }
    case 'google:disconnect':
      await signOut()
      await updateSettings({ googleEmail: '', gmailEnabled: false })
      return { ok: true }
    case 'gmail:enable': {
      if (msg.enabled) await getToken(true, [SCOPES.drive, SCOPES.gmail])
      await updateSettings({ gmailEnabled: msg.enabled })
      if (msg.enabled) syncGmail().catch((e) => logError('gmail sync', e))
      return { ok: true }
    }
    case 'gmail:sync':
      return syncGmail()
    case 'gmail:message':
      return messageSummary(msg.messageId)
    case 'status:assign':
      await assignEmail(msg.messageId, msg.appId, msg.status as AppStatus)
      return { ok: true }
    case 'log:unlogged': {
      const row = await db.unlogged.get(msg.id)
      if (!row) return { ok: false, error: 'Already handled.' }
      const res = await logJob(row.job)
      if (res.ok) await db.unlogged.delete(msg.id)
      return res
    }
    case 'queue:flush':
      return flushQueue()
    case 'queue:list':
      return (await db.queue.orderBy('createdAt').toArray()).map((q) => ({
        id: q.id,
        op: q.op,
        label: q.op === 'append' ? `${(q.payload as { company: string; title: string }).company}: ${(q.payload as { title: string }).title}` : 'Status update',
        attempts: q.attempts,
        lastError: q.lastError,
      }))
    case 'health':
      return healthChecks()
    case 'diagnostics':
      return diagnostics()
    case 'errors:clear':
      await clearErrors()
      return { ok: true }
    case 'applied:refresh':
      return { rows: (await refreshApplied()).length }
  }
  return null
}

function stripEmpty<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v != null)) as Partial<T>
}

// Surface connection problems as plain errors.
self.addEventListener('unhandledrejection', (e) => {
  if (e.reason instanceof NotConnectedError) e.preventDefault()
})

// Keep the local cache and queue warm when the worker starts.
void backgroundRefresh()
void db.open()
