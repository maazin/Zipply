import { useEffect, useMemo, useState } from 'react'
import Fuse from 'fuse.js'
import Papa from 'papaparse'
import { liveQuery } from 'dexie'
import { STATUSES } from '@/core/sheets/layout'
import { editApplication, readTracker, syncLabels, type Application } from '@/lib/tracker'
import { todayISO } from '@/shared/text'
import type { AppStatus } from '@/shared/types'
import { send } from '@/shared/messages'
import { Button, Card, Input, Select, TextArea } from '@/ui/kit'

export function exportCsv(rows: Application[]) {
  return Papa.unparse(rows.map(a => ({
    Company: a.company, Title: a.title, 'Job ID': a.jobId, Applied: a.dateApplied, Status: a.status,
    Resume: a.resumeUsed || '', Score: a.matchScore ?? '', Verdict: a.verdict || '', URL: a.url,
    Updated: a.lastStatusChange, 'Follow up': a.followUp, Notes: a.notes, Sync: syncLabels[a.sync],
  })), { escapeFormulae: /^[\t\r\n]|^\s*[=+@-]/ })
}

function download(rows: Application[]) {
  const url = URL.createObjectURL(new Blob([exportCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'applications-' + todayISO() + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Editor({ app, close }: { app: Application; close: () => void }) {
  const [status, setStatus] = useState(app.status)
  const [notes, setNotes] = useState(app.notes)
  const [date, setDate] = useState(app.followUp)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await editApplication(app, status, notes, date)
      if (app.status !== status && app.sync !== 'local') void send({ type: 'queue:flush' }).catch(() => undefined)
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save')
    } finally {
      setSaving(false)
    }
  }
  return <div className="space-y-3 bg-sunken p-4">
    <p>{app.jobId && '#' + app.jobId + ' · '}{app.resumeUsed || 'Resume unknown'} · {typeof app.matchScore === 'number' ? app.matchScore + ' match' : 'Need more job details'} {app.verdict}</p>
    <p className="text-xs text-muted">Updated {app.lastStatusChange || '—'} · First reply {app.firstReply || '—'}</p>
    {/^https?:\/\//i.test(app.url) && <a className="text-accent underline" href={app.url} target="_blank" rel="noreferrer">Open posting</a>}
    {app.description && <details><summary className="cursor-pointer">Saved job description</summary>
      <p className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words">{app.description}</p></details>}
    <div className="grid gap-3 sm:grid-cols-2">
      <label>Application status<Select value={status} onChange={e => setStatus(e.target.value as AppStatus)}>{STATUSES.map(s => <option key={s}>{s}</option>)}</Select></label>
      <label>Follow up on<Input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
    </div>
    <label className="block">Private notes<TextArea value={notes} onChange={e => setNotes(e.target.value)} /></label>
    <p className="text-xs text-muted">Notes and follow-up dates stay here and are included in CSV exports. Status syncs when you connect Sheets.</p>
    {error && <p role="alert" className="text-bad">{error}</p>}
    <Button variant="primary" onClick={save} disabled={saving}>Save changes</Button> <Button onClick={close}>Cancel</Button>
  </div>
}

export function Applications() {
  const [rows, setRows] = useState<Application[]>([])
  const [error, setError] = useState(false)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [due, setDue] = useState(false)
  const [selected, setSelected] = useState<Application | null>(null)
  useEffect(() => {
    const sub = liveQuery(readTracker).subscribe({ next: setRows, error: () => setError(true) })
    return () => sub.unsubscribe()
  }, [])
  const search = useMemo(() => new Fuse(rows, {
    keys: ['company', 'title', 'jobId', 'resumeUsed', 'notes'], threshold: 0.25, ignoreLocation: true,
  }), [rows])
  const today = todayISO()
  const dueNow = (a: Application) => a.followUp && a.followUp <= today
  const results = (query.trim() ? search.search(query.trim()).map(m => m.item) : rows)
    .filter(a => (!status || a.status === status) && (!due || dueNow(a)))
  const resumes = new Set(rows.map(a => a.resumeUsed).filter(Boolean))
  return <main id="applications" className="mx-auto max-w-5xl space-y-5 p-6 text-sm">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <a className="text-accent" href="#basics">← Profile</a>
      <Button disabled={!results.length} onClick={() => download(results)}>Export CSV ({results.length})</Button>
    </header>
    <h1 className="text-2xl font-semibold">Applications</h1>
    <p className="text-muted">Saved in this browser · Google Sheets is optional. Open a job to edit its status or add a note.</p>
    {error && <p role="alert">Unable to read applications. Unlock your profile and reload.</p>}
    <div className="grid grid-cols-3 gap-3">
      {['Total', 'Interview', 'Offer'].map(s => <Card key={s} className="p-4">{s}<div className="text-2xl font-semibold">{rows.filter(a => s === 'Total' || a.status === s).length}</div></Card>)}
    </div>
    {resumes.size > 0 && <details><summary className="cursor-pointer font-medium">Results by resume</summary>
      {[...resumes].map(name => {
        const group = rows.filter(a => a.resumeUsed === name)
        const count = group.filter(a => a.status === 'Interview' || a.status === 'Offer').length
        return <p key={name} className="mt-2">{name} · {count} of {group.length} currently at interview or offer ({Math.round(count * 100 / group.length)}%)</p>
      })}
    </details>}
    <div className="flex flex-wrap items-center gap-3">
      <Input className="flex-1" aria-label="Search applications" placeholder="Company, role, job ID, resume or notes" value={query} onChange={e => setQuery(e.target.value)} />
      <Select className="sm:w-40" aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">All statuses</option>{STATUSES.map(s => <option key={s}>{s}</option>)}
      </Select>
      <label><input type="checkbox" checked={due} onChange={e => setDue(e.target.checked)} /> Follow-ups due ({rows.filter(dueNow).length})</label>
    </div>
    {!results.length && <Card className="p-6 text-center">{rows.length ? 'No matches. Try clearing the filters.' : 'Log a job from the Zipply panel to start your tracker.'}</Card>}
    <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
      {results.map(a => <li key={a.key}>
        <button className="grid w-full items-center gap-2 p-4 text-left hover:bg-sunken sm:grid-cols-[1fr_9rem_10rem]" aria-expanded={selected?.key === a.key}
          onClick={() => setSelected(selected?.key === a.key ? null : a)}>
          <span className="min-w-0 break-words"><strong>{a.title || 'Untitled role'}</strong><span className="block text-muted">{a.company} · {a.dateApplied || 'Undated'} {a.jobId && '· #' + a.jobId}</span></span>
          <span>{a.status}{a.followUp && <span className={dueNow(a) ? 'block text-warn' : 'block text-muted'}>Follow up {a.followUp}</span>}</span>
          <span className="text-xs text-muted">{syncLabels[a.sync]}</span>
        </button>
        {selected?.key === a.key && <Editor app={selected} close={() => setSelected(null)} />}
      </li>)}
    </ul>
  </main>
}
