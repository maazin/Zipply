import { useEffect, useState } from 'react'
import { liveQuery } from 'dexie'
import { enableQuality, quality, type Quality as Stats } from '@/lib/quality'
import { Toggle } from '@/ui/kit'
import { Section } from '../App'

export function Quality() {
  const [stats, setStats] = useState<Stats>()
  const [error, setError] = useState(false)
  useEffect(() => {
    const sub = liveQuery(quality).subscribe({ next: setStats, error: () => setError(true) })
    return () => sub.unsubscribe()
  }, [])
  const seconds = Math.max(1, Math.round((stats?.firstFillMs ?? 0) / 1000))
  return <Section id="quality" title="Fill quality" intro="See how much of each application Zipply handles and where you need to make corrections.">
    <Toggle checked={!!stats} label="Keep local fill statistics"
      hint="Only totals and time to first fill stay in this browser. No answers, company names or URLs. Turning this off deletes the statistics."
      onChange={on => enableQuality(on).catch(() => setError(true))} />
    {error && <p role="alert">Couldn’t access statistics. Reload and try again.</p>}
    {stats && <div className="mt-5 space-y-4 border-t border-line pt-4">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {Object.entries({ 'Fields corrected': stats.corrected, 'Unexpected fills': stats.unexpected,
          'Files attached': stats.attachments, 'Gmail reversals': stats.reversed }).map(([name, count]) =>
          <div key={name}><dt className="text-xs text-muted">{name}</dt><dd className="text-2xl font-semibold tabular-nums">{count}</dd></div>)}
      </dl>
      <p className="text-sm font-medium">{stats.firstFillMs == null ? 'Waiting for your first successful fill' :
        'First successful fill after ' + seconds.toLocaleString() + (seconds === 1 ? ' second' : ' seconds')}</p>
      {Object.entries(stats.coverage).map(([platform, row]) => row.seen > 0 && <div key={platform}>
        <p className="mb-1 flex justify-between text-sm"><span>{platform}</span>
          <span className="tabular-nums">{row.filled} of {row.seen} · {Math.round(100 * row.filled / row.seen)}%</span></p>
        <progress aria-label={platform} value={row.filled} max={row.seen} className="block h-2 w-full accent-accent" />
        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
          {!!row.required && <span>{row.missing ?? 0} of {row.required} required fields left empty after autofill</span>}
          {!!row.fileAttempts && <span>{row.attached ?? 0} of {row.fileAttempts} resume attachments accepted by the file input</span>}
        </div>
      </div>)}
      <p className="text-xs text-muted">Coverage counts fields attempted on each fill. Corrections count the first edit to a filled field. Mark unexpected answers in the panel. Restoring the status before a Gmail update counts as a reversal.</p>
    </div>}
  </Section>
}
