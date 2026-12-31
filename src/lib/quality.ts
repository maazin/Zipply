import { PLATFORMS, type AtsName, type FieldReport } from '@/shared/types'
import { db } from './db'

export interface Quality {
  id: 'local'
  started?: number
  firstFillMs?: number
  corrected: number
  unexpected: number
  attachments: number
  reversed: number
  coverage: Partial<Record<AtsName, { filled: number; seen: number; required?: number; missing?: number; fileAttempts?: number; attached?: number }>>
}

export const quality = () => db.quality.get('local')

// The single aggregate row doubles as consent. Deleting it also stops late updates.
export async function enableQuality(on: boolean) {
  if (!on) return db.quality.clear()
  await db.transaction('rw', db.quality, async () => {
    if (!await quality()) await db.quality.put({
      id: 'local', started: Date.now(), corrected: 0, unexpected: 0, attachments: 0, reversed: 0, coverage: {},
    })
  })
}

type Event = 'corrected' | 'unexpected' | 'reversed' |
  { ats: AtsName; reports: FieldReport[] } | { approved: AtsName }

export async function measure(event: Event) {
  return db.quality.where('id').equals('local').modify(stats => {
    if (typeof event === 'string') {
      if (event === 'corrected' || event === 'unexpected' || event === 'reversed') stats[event]++
      return
    }
    const platform = 'approved' in event ? event.approved : event.ats
    const key = PLATFORMS.includes(platform) ? platform : 'Other'
    const row = stats.coverage[key] ??= { filled: 0, seen: 0 }
    if ('reports' in event) {
      for (const r of event.reports) {
        if (r.canReplace) continue // Existing answers weren't attempted.
        row.seen++
        if (r.required) {
          row.required = (row.required ?? 0) + 1
          if (r.missing) row.missing = (row.missing ?? 0) + 1
        }
        const file = r.source === 'file'
        if (file) row.fileAttempts = (row.fileAttempts ?? 0) + 1
        if (r.status === 'skipped' || r.missing) continue
        row.filled++
        if (file) {
          stats.attachments++
          row.attached = (row.attached ?? 0) + 1
        }
      }
    } else {
      // Approved suggestions were already counted as seen when proposed.
      row.filled++
      row.seen = Math.max(row.seen, row.filled)
    }
    if (row.filled && stats.started != null) {
      stats.firstFillMs = Math.max(0, Date.now() - stats.started)
      delete stats.started
    }
  })
}
