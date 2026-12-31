import type { AppliedEntry, AppStatus, JobRecord, QueueItem } from '@/shared/types'
import { todayISO } from '@/shared/text'
import { measure } from './quality'
import { db } from './db'
import { getKey } from './keys'
import { open, seal } from './crypto'

export interface Details {
  selectedTag?: string
  recommendedTag?: string
  attachment?: import('@/shared/messages').JobContext['attachment']
  description: string
  notes: string
  followUp: string
}

export const syncLabels = {
  local: 'Saved locally',
  pending: 'Waiting to sync',
  failed: 'Sync failed · saved locally',
  synced: 'Synced to Sheets',
}

export function syncState(entry: AppliedEntry, queue: QueueItem[]): keyof typeof syncLabels {
  const jobs = queue.filter(q => (q.payload as JobRecord).appId === entry.appId)
  if (jobs.some(q => q.state === 'failed')) return 'failed'
  if (jobs.some(q => q.state === 'local')) return 'local'
  if (jobs.length) return 'pending'
  return entry.synced || entry.row ? 'synced' : 'local'
}

export async function readTracker() {
  const [entries, queue, details] = await Promise.all([
    db.applied.orderBy('dateApplied').reverse().toArray(), db.queue.toArray(), db.details.toArray(),
  ])
  const key = await getKey()
  const byId = new Map(details.map(d => [d.appId, d]))
  return Promise.all(entries.map(async entry => {
    const detail = byId.get(entry.appId)
    const fields: Details = detail ? await open<Details>(key, detail) : { description: '', notes: '', followUp: '' }
    const pending = queue.find(q => q.op === 'append' && (q.payload as JobRecord).appId === entry.appId)
    return { ...(pending ? { resumeUsed: (pending.payload as JobRecord).resumeUsed, matchScore: (pending.payload as JobRecord).matchScore } : {}),
      ...entry, ...fields, sync: syncState(entry, queue) }
  }))
}

export type Application = Awaited<ReturnType<typeof readTracker>>[number]

export async function editApplication(app: Application, status: AppStatus, notes: string, followUp: string, confirmedResume?: string) {
  const { appId, description } = app
  const sealed = await seal(await getKey(), { description, attachment: app.attachment, selectedTag: app.selectedTag, recommendedTag: app.recommendedTag, notes, followUp })
  await db.transaction('rw', db.applied, db.details, db.queue, db.quality, async () => {
    const current = await db.applied.get(app.key)
    if (!appId || current?.appId !== appId) throw new Error('Application changed. Reopen it and try again.')
    await db.details.put({ appId, ...sealed })
    if (confirmedResume !== undefined) {
      if (current.resumeUsed !== app.resumeUsed || current.resumeConfirmed !== app.resumeConfirmed)
        throw new Error('Resume changed. Reopen this application to review it.')
      const resumeUsed = confirmedResume.trim()
      await db.applied.update(app.key, { resumeUsed, resumeConfirmed: Boolean(resumeUsed) })
      await db.queue.filter(q => q.op === 'resume' && (q.payload as JobRecord).appId === appId).delete()
      await db.queue.add({ op: 'resume', payload: { appId, resumeUsed }, attempts: 0, lastError: '', createdAt: Date.now(),
        state: app.sync === 'local' ? 'local' : 'pending' })
    }
    if (app.status === status || status === current.status) return
    if (current.status !== app.status) throw new Error('Status changed. Reopen this application to review it.')
    const update = { appId, status, firstReply: current.firstReply, lastStatusChange: todayISO() }
    if (current.beforeGmail === status) await measure('reversed')
    await db.applied.update(app.key, { ...update, beforeGmail: undefined })
    // A lost append response can mean the original row is already in Sheets.
    // Keep the status write separate so a retry still updates that row.
    await db.queue.filter(q => q.op === 'status' && (q.payload as JobRecord).appId === appId).delete()
    await db.queue.add({ op: 'status', payload: update, attempts: 0, lastError: '', createdAt: Date.now(),
      state: app.sync === 'local' ? 'local' : 'pending' })
  })
}
