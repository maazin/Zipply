import { useCallback, useEffect, useState } from 'react'
import { liveQuery } from 'dexie'
import { db } from '@/lib/db'
import type { JobRecord, Settings } from '@/shared/types'
import { send } from '@/shared/messages'
import { getGeminiKey, getSettings, setGeminiKey, updateSettings } from '@/lib/repo'
import { usageToday } from '@/lib/usage'
import { nanoStatus, type NanoStatus } from '@/lib/nano'
import { local } from '@/lib/store'
import { Button, Field, Input, Spinner, Toggle } from '@/ui/kit'
import { Section } from '../App'

const NANO_TEXT: Record<NanoStatus, string> = {
  available: 'Ready on this device',
  downloadable: 'Available; Chrome downloads it on first use',
  downloading: 'Downloading',
  unavailable: "This laptop can't run it; those jobs use rules and your review instead",
  unsupported: 'Not in this Chrome version',
}

export function Connections() {
  const [s, setS] = useState<Settings | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof usageToday>>>([])
  const [nano, setNano] = useState<NanoStatus>('unsupported')
  const [queue, setQueue] = useState<{ id: number; label: string; attempts: number; lastError: string }[]>([])
  const [hiddenOn, setHiddenOn] = useState<string[]>([])

  const refresh = useCallback(async () => {
    setS(await getSettings())
    setKey(await getGeminiKey().catch(() => ''))
    setUsage(await usageToday())
    setNano(await nanoStatus())
    setHiddenOn((await local.get<string[]>('sideTabHidden')) ?? [])
  }, [])
  useEffect(() => {
    refresh()
    // Logging and retries also happen while this page is already open.
    const sub = liveQuery(async () => (await db.queue.orderBy('createdAt').toArray()).map(q => {
      const job = q.payload as JobRecord
      const label = q.op === 'append' ? job.company + ': ' + job.title : q.op === 'resume' ? 'Resume correction' : 'Status update'
      return { id: q.id!, label, attempts: q.attempts, lastError: q.lastError }
    })).subscribe(setQueue)
    return () => sub.unsubscribe()
  }, [refresh])

  const patch = async (p: Partial<Settings>) => setS(await updateSettings(p))

  async function run(label: string, fn: () => Promise<unknown>) {
    type R = { error?: string } | null | undefined
    setBusy(label)
    setMsg('')
    try {
      const r = (await fn()) as R
      if (r?.error) setMsg(r.error)
      await refresh()
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  if (!s) return null
  return (
    <Section id="connections" title="Connections" intro="Google holds your tracker sheet and (optionally) reads recruiting email. Gemini's free tier writes drafts. Nothing here costs money.">
      <div className="flex flex-col gap-6">
        <div>
          <h3 className="text-sm font-semibold">Google Sheets</h3>
          {s.sheetMissing && (
            <div className="mt-2 rounded-lg border border-warn/40 p-3 text-sm" role="alert">
              <p className="text-warn">Your Zipply sheet can't be found. It may have been deleted or moved to Drive's trash.</p>
              <p className="mt-1 text-xs text-muted">If it's in the trash, restore it and press Check again. Zipply won't make a new sheet unless you ask. New applications wait here meanwhile.</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" disabled={!!busy} onClick={() => run('check', () => send({ type: 'sheet:check' }))}>
                  {busy === 'check' && <Spinner />} Check again
                </Button>
                <Button size="sm" variant="primary" disabled={!!busy} onClick={() => run('create', () => send({ type: 'sheet:create' }))}>
                  {busy === 'create' && <Spinner />} Create a new sheet
                </Button>
              </div>
            </div>
          )}
          {s.googleEmail ? (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
              <span className="text-muted">Signed in as {s.googleEmail}</span>
              {s.sheetUrl && <a className="text-accent underline" href={s.sheetUrl} target="_blank" rel="noreferrer">Open your sheet</a>}
              <Button size="sm" variant="ghost" onClick={() => run('disconnect', () => send({ type: 'google:disconnect' }))}>Disconnect</Button>
            </div>
          ) : (
            <div className="mt-2 flex items-center gap-3">
              <Button variant="primary" disabled={!!busy} onClick={() => run('connect', () => send({ type: 'google:connect' }))}>
                {busy === 'connect' && <Spinner />} Sign in with Google
              </Button>
              <span className="text-xs text-muted">{s.sheetId ? 'Uses your existing sheet.' : 'Creates one sheet.'} Zipply can only touch files it created.</span>
              {s.sheetUrl && <a className="text-sm text-accent underline" href={s.sheetUrl} target="_blank" rel="noreferrer">Open your sheet</a>}
            </div>
          )}
        </div>

        {queue.length > 0 && (
          <div className="rounded-lg border border-warn/40 p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium text-warn">
                {queue.length} {queue.length === 1 ? 'change' : 'changes'} {s.googleEmail ? 'waiting to sync' : 'saved locally'}
              </span>
              <Button size="sm" disabled={!!busy} onClick={() => run('flush', () => send({ type: 'queue:flush' }))}>
                {busy === 'flush' && <Spinner />} Retry now
              </Button>
            </div>
            <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
              {queue.map((q) => (
                <li key={q.id}>
                  <span className="text-ink">{q.label}</span> · tried {q.attempts}× · {q.lastError}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <Toggle
            checked={s.gmailEnabled}
            label="Update statuses from Gmail"
            hint="Read-only. Every 2 hours, recent mail from ATS senders and companies in your sheet. Only the status and date are kept."
            onChange={(v) => run('gmail', () => send({ type: 'gmail:enable', enabled: v }))}
          />
          {s.gmailEnabled && (
            <div className="mt-2 flex items-center gap-3 pl-12 text-xs text-muted">
              <span>Last checked {s.lastGmailSync ? new Date(s.lastGmailSync).toLocaleString() : 'never'}</span>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => run('sync', () => send({ type: 'gmail:sync' }))}>
                {busy === 'sync' && <Spinner />} Check now
              </Button>
            </div>
          )}
          <div className="mt-3 pl-12">
            <Toggle
              disabled={s.localAiOnly}
              checked={!s.localAiOnly && s.cloudEmailFallback}
              label="Let Gemini's free API classify unclear emails"
              hint="Off by default. When off, email content never leaves this laptop."
              onChange={(v) => patch({ cloudEmailFallback: v })}
            />
          </div>
        </div>

        <div className="border-t border-line pt-6">
          <h3 className="text-sm font-semibold">AI (free only)</h3>
          <Toggle checked={s.localAiOnly} label="On-device AI only" hint="Blocks all cloud AI requests, including email classification. If Gemini Nano is unavailable, answer manually." onChange={(v) => patch({ localAiOnly: v })} />
          <p className="mt-2 text-xs text-muted">Cloud AI may receive questions, options, postings, work and education history, and writing samples. Contact details are filtered, but free text can still identify you.</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field label="Gemini API key" hint={<>From <a className="underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>, in a project with no billing account.</>}>
              <Input type="password" value={key} placeholder="AIza…" onChange={(e) => setKey(e.target.value)} onBlur={() => setGeminiKey(key)} autoComplete="off" />
            </Field>
            <Field label="Gemini Nano (on device)">
              <span className="flex h-9 items-center text-sm text-muted">{NANO_TEXT[nano]}</span>
            </Field>
            <Field label="Writing model"><Input value={s.models.flash} onChange={(e) => patch({ models: { ...s.models, flash: e.target.value } })} /></Field>
            <Field label="Light model (field mapping, checks)"><Input value={s.models.flashLite} onChange={(e) => patch({ models: { ...s.models, flashLite: e.target.value } })} /></Field>
            <Field label="Daily limit, writing model"><Input type="number" min={0} value={s.dailyLimits.flash} onChange={(e) => patch({ dailyLimits: { ...s.dailyLimits, flash: Number(e.target.value) || 0 } })} /></Field>
            <Field label="Daily limit, light model"><Input type="number" min={0} value={s.dailyLimits.flashLite} onChange={(e) => patch({ dailyLimits: { ...s.dailyLimits, flashLite: Number(e.target.value) || 0 } })} /></Field>
          </div>
          <div className="mt-4 space-y-3">
            <Toggle checked={s.autoDraft} label="Draft open-ended answers while filling" hint="Review each draft in the panel before inserting it." onChange={(v) => patch({ autoDraft: v })} />
            <Toggle checked={s.autoChoose} label="Suggest multiple-choice answers" hint="Choose whether to insert each suggestion. You can also use Ask AI for a single question." onChange={(v) => patch({ autoChoose: v })} />
          </div>
          <div className="mt-3">
            <Toggle checked={s.listingScores} label="Show match scores on LinkedIn and Indeed" hint="When you open a job in the results, a small score appears by its title and on its card. Scored on this laptop; nothing is fetched in the background." onChange={(v) => patch({ listingScores: v })} />
          </div>
          <div className="mt-3">
            <Toggle checked={s.sideTab} label="Show the Zipply tab on job pages" hint="A small tab at the right edge that opens this panel. Drag it up or down; its × hides it on one site." onChange={(v) => patch({ sideTab: v })} />
            {s.sideTab && hiddenOn.length > 0 && (
              <div className="mt-1 flex flex-wrap items-center gap-2 pl-12 text-xs text-muted">
                <span>Hidden on {hiddenOn.join(', ')}</span>
                <Button size="sm" variant="ghost" onClick={async () => (await local.remove('sideTabHidden'), setHiddenOn([]))}>
                  Show everywhere
                </Button>
              </div>
            )}
          </div>
          <div className="mt-4">
            <div className="text-[13px] font-medium">Calls today</div>
            <ul className="mt-1 flex flex-col gap-0.5 text-sm text-muted">
              {usage.map((u) => (
                <li key={u.model} className="tabular-nums">{u.model}: {u.count}{u.limit != null ? ` of ${u.limit}` : ''}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="border-t border-line pt-6">
          <Field label="Fill confidence threshold" hint="Rule matches below this go to the AI mapper, or stay blank and flagged.">
            <Input type="number" min={0.5} max={0.95} step={0.05} value={s.fillThreshold} onChange={(e) => patch({ fillThreshold: Number(e.target.value) || 0.75 })} className="w-28" />
          </Field>
        </div>
        {msg && <p className="text-sm text-bad">{msg}</p>}
      </div>
    </Section>
  )
}
