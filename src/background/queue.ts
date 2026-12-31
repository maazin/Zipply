// Failed sheet writes wait here and retry on browser start and every 15 minutes.
import type { JobRecord, QueueItem } from '@/shared/types'
import { db } from '@/lib/db'
import { logError } from '@/lib/errlog'
import { appendRecord, MissingRowError, NoSheetError, SheetMissingError, sheetAppIds, writeStatus, type StatusUpdate } from './sheets'
import { NotConnectedError } from './google'

export function failureState(e: unknown): QueueItem['state'] {
  if (e instanceof NotConnectedError || /bad client id|oauth client id|invalid_client/i.test(String(e))) return 'local'
  if (e instanceof TypeError || !navigator.onLine) return 'pending'
  return 'failed'
}

export async function enqueue(op: QueueItem['op'], payload: unknown, error: string, state: QueueItem['state'] = 'pending'): Promise<void> {
  await db.queue.add({ op, payload, state, attempts: 1, lastError: error, createdAt: Date.now() })
}

export async function queueSize(): Promise<number> {
  return db.queue.count()
}

let flushing = false

/** Retry every queued write in order. Stops early when offline or signed out. */
export async function flushQueue(): Promise<{ done: number; left: number }> {
  if (flushing) return { done: 0, left: await db.queue.count() }
  flushing = true
  let done = 0
  try {
    const items = await db.queue.orderBy('createdAt').toArray()
    // A retried write may have reached the sheet even though the reply didn't
    // reach us; check first so the row isn't added twice.
    let inSheet: Set<string> | null = null
    for (const item of items) {
      try {
        if (item.op === 'append') {
          const rec = item.payload as JobRecord
          // Every queued append was already tried once, so always check.
          // No sheet yet means nothing can be in it; the append below makes it.
          inSheet ??= await sheetAppIds().catch((e) => {
            if (e instanceof NoSheetError) return new Set<string>()
            throw e
          })
          const row = inSheet.has(rec.appId) ? undefined : await appendRecord(rec)
          inSheet.add(rec.appId)
          const entry = await db.applied.where('appId').equals(rec.appId).first()
          if (entry) await db.applied.update(entry.key, { row: row ?? entry.row, synced: true })
        } else if (item.op === 'resume') {
          await writeStatus(item.payload as Pick<JobRecord, 'appId' | 'resumeUsed'>)
        } else await writeStatus(item.payload as StatusUpdate)
        await db.queue.delete(item.id!)
        done++
      } catch (e) {
        // A status update for a row you deleted from the sheet can never land.
        const appending = items.some((q) => q.op === 'append' && (q.payload as JobRecord).appId === (item.payload as StatusUpdate).appId)
        if (e instanceof MissingRowError && !appending) {
          await db.applied.where('appId').equals((item.payload as StatusUpdate).appId).modify({ synced: false, row: undefined })
          await db.queue.delete(item.id!)
          continue
        }
        void logError(`queue ${item.op}`, e)
        await db.queue.update(item.id!, {
          state: failureState(e),
          attempts: item.attempts + 1,
          lastError: e instanceof Error ? e.message : String(e),
        })
        // Signed out, offline, or the sheet is gone (you decide what happens): stop for now.
        if (e instanceof NotConnectedError || e instanceof SheetMissingError || !navigator.onLine) break
      }
    }
  } finally {
    flushing = false
  }
  return { done, left: await db.queue.count() }
}
