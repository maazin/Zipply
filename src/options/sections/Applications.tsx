import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowDownToLine, ChevronDown, Search, CalendarClock, BriefcaseBusiness, MessagesSquare, Trophy } from 'lucide-react'
import Fuse from 'fuse.js'
import Papa from 'papaparse'
import { liveQuery } from 'dexie'
import { listResumes } from '@/lib/repo'
import { STATUSES } from '@/core/sheets/layout'
import { editApplication, readTracker, syncLabels, type Application } from '@/lib/tracker'
import { todayISO } from '@/shared/text'
import type { AppStatus } from '@/shared/types'
import { send } from '@/shared/messages'
import { Button, Card, Chip, Input, Select, TextArea } from '@/ui/kit'

export function exportCsv(rows: Application[]) {
  return Papa.unparse(rows.map(a => ({
    Company: a.company, Title: a.title, 'Job ID': a.jobId, Applied: a.dateApplied, Status: a.status,
    Resume: a.resumeConfirmed ? a.resumeUsed : '', 'Unverified resume': a.resumeConfirmed ? '' : a.resumeUsed || '', 'Score at logging': a.matchScore ?? '', Verdict: a.verdict || '', URL: a.url,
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
  const [resume, setResume] = useState(app.resumeConfirmed ? app.resumeUsed || '' : '')
  const [choices, setChoices] = useState<string[]>([])
  useEffect(() => { void listResumes().then(rows => setChoices(rows.map(r => r.name))) }, [])
  const changed = resume.trim() !== (app.resumeConfirmed ? app.resumeUsed || '' : '')
  const [notes, setNotes] = useState(app.notes)
  const [date, setDate] = useState(app.followUp)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await editApplication(app, status, notes, date, changed ? resume : undefined)
      if ((app.status !== status || changed) && app.sync !== 'local') void send({ type: 'queue:flush' }).catch(() => undefined)
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save')
    } finally {
      setSaving(false)
    }
  }
  return <div className="space-y-3 bg-sunken p-4">
    <p>{app.jobId && '#' + app.jobId + ' · '}{app.resumeConfirmed ? app.resumeUsed : 'Resume unknown'} · {typeof app.matchScore === 'number' ? app.matchScore + ' match at logging' : 'No score recorded'} {app.verdict}</p>
    <p className="text-xs text-muted">Updated {app.lastStatusChange || '—'} · First reply {app.firstReply || '—'}</p>
    {/^https?:\/\//i.test(app.url) && <a className="text-accent underline" href={app.url} target="_blank" rel="noreferrer">Open posting</a>}
    {app.description && <details><summary className="cursor-pointer">Saved job description</summary>
      <p className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words">{app.description}</p></details>}
    <div className="grid gap-3 sm:grid-cols-2">
      <label>Application status<Select value={status} onChange={e => setStatus(e.target.value as AppStatus)}>{STATUSES.map(s => <option key={s}>{s}</option>)}</Select></label>
      <label>Follow up on<Input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
    </div>
    <div className="space-y-1">
      <label className="block">Confirmed resume used<Input list="resume-choices" value={resume} maxLength={255} placeholder="Unknown" onChange={e => setResume(e.target.value)} /></label>
      <datalist id="resume-choices">{choices.map((name, i) => <option key={i} value={name} />)}</datalist>
      {app.recommendedTag && <p className="text-xs">Recommended · {app.recommendedTag}</p>}
      {app.selectedTag && <p className="text-xs">Selected when logged · {app.selectedTag}</p>}
      {app.attachment && <div className="flex flex-wrap items-center gap-2 text-xs">
        <span>Last attached by Zipply · {app.attachment.name}</span>
        <Button size="sm" onClick={() => setResume(app.attachment!.name)}>Use this filename</Button>
      </div>}
      {!app.resumeConfirmed && app.resumeUsed && <p className="text-xs">Unverified earlier record · {app.resumeUsed}</p>}
      <p className="text-xs text-muted">Only enter the file you submitted. Saving confirms it for results and Sheets. Clear a confirmed file to mark it unknown.</p>
    </div>
    {app.beforeGmail && <div className="text-xs">Gmail updated this status. <Button size="sm" onClick={() => setStatus(app.beforeGmail!)}>Restore {app.beforeGmail}</Button></div>}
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
  const confirmed = rows.filter(a => a.resumeConfirmed)
  const resumes = new Set(confirmed.map(a => a.resumeUsed).filter(Boolean))
  const clear = () => { setQuery(''); setStatus(''); setDue(false) }
  const filters = [
    { label: 'Total', count: rows.length, icon: BriefcaseBusiness, filter: '' },
    { label: 'Interview', count: rows.filter(r => r.status === 'Interview').length, icon: MessagesSquare, filter: 'Interview' },
    { label: 'Offer', count: rows.filter(r => r.status === 'Offer').length, icon: Trophy, filter: 'Offer' },
    { label: 'Due now', count: rows.filter(dueNow).length, icon: CalendarClock, filter: 'due' },
  ]
  return <main id="applications" className="mx-auto max-w-5xl space-y-5 px-4 py-7 sm:px-8 text-sm">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <a className="flex items-center gap-1 font-medium text-accent" href="#basics"><ArrowLeft size={16} /> Profile</a>
      <Button disabled={!results.length} onClick={() => download(results)}><ArrowDownToLine size={15} /> Export CSV ({results.length})</Button>
    </header>
    <h1 className="text-[32px] font-bold">Applications</h1>
    <p className="text-muted">Saved in this browser · Google Sheets is optional. Open a job to edit its status or add a note.</p>
    {error && <p role="alert">Unable to read applications. Unlock your profile and reload.</p>}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {filters.map(({ label, count, icon: Symbol, filter }) => <button key={label} aria-pressed={filter === 'due' ? due : !due && status === filter}
        className="rounded-2xl border border-line bg-surface p-4 text-left shadow-xs hover:border-accent/50 aria-pressed:border-accent/40 aria-pressed:bg-accent/10 aria-pressed:text-accent"
        onClick={() => { clear(); if (filter === 'due') setDue(true); else setStatus(filter) }}>
        <span className="flex items-center justify-between font-medium">{label}<Symbol size={17} /></span>
        <span className="mt-1 block text-3xl font-semibold tabular-nums">{count}</span>
      </button>)}
    </div>
    {resumes.size > 0 && <details><summary className="cursor-pointer font-medium">Results by resume</summary>
      <p className="mt-2 text-xs text-muted">Only applications with a confirmed resume are included.</p>
      {[...resumes].map(name => {
        const group = confirmed.filter(a => a.resumeUsed === name)
        const count = group.filter(a => a.status === 'Interview' || a.status === 'Offer').length
        return <p key={name} className="mt-2">{name} · {count} of {group.length} currently at interview or offer ({Math.round(count * 100 / group.length)}%)</p>
      })}
    </details>}
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-[180px] flex-1"><Search className="absolute top-2.5 left-3 text-muted" size={16} />
      <Input className="bg-surface pl-9" aria-label="Search applications" placeholder="Company, role, job ID, resume or notes" value={query} onChange={e => setQuery(e.target.value)} /></div>
      <Select className="sm:w-40" aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">All statuses</option>{STATUSES.map(s => <option key={s}>{s}</option>)}
      </Select>
      <label><input type="checkbox" checked={due} onChange={e => setDue(e.target.checked)} /> Follow-ups due ({rows.filter(dueNow).length})</label>
    </div>
    {(query || due || status) && <button className="font-medium text-accent" onClick={clear}>Clear filters</button>}
    {!results.length && <Card className="p-6 text-center">{rows.length ? 'No matches. Try clearing the filters.' : 'Log a job from the Zipply panel to start your tracker.'}</Card>}
    <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
      {results.map(a => <li key={a.key}>
        <button className="grid w-full items-center gap-2 p-4 text-left hover:bg-sunken sm:grid-cols-[1fr_9rem_10rem]" aria-expanded={selected?.key === a.key}
          onClick={() => setSelected(selected?.key === a.key ? null : a)}>
          <span className="min-w-0 break-words"><strong>{a.title || 'Untitled role'}</strong><span className="block text-muted">{a.company} · {a.dateApplied || 'Undated'} {a.jobId && '· #' + a.jobId}</span></span>
          <span><Chip tone={a.status === 'Offer' ? 'ok' : a.status === 'Interview' ? 'accent' : 'muted'}>{a.status}</Chip>{a.followUp && <span className={dueNow(a) ? 'block text-warn' : 'block text-muted'}>Follow up {a.followUp}</span>}</span>
          <span className="flex items-center justify-between text-xs text-muted">{syncLabels[a.sync]} <ChevronDown className={selected?.key === a.key ? 'rotate-180' : ''} size={16} /></span>
        </button>
        {selected?.key === a.key && <Editor app={selected} close={() => setSelected(null)} />}
      </li>)}
    </ul>
  </main>
}
