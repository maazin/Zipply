import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import type { Profile } from '@/shared/types'
import { getProfile, saveProfile } from '@/lib/repo'
import { isLocked, unlock } from '@/lib/keys'
import { Button, Card, Input, Logo, Spinner, cx } from '@/ui/kit'
import { ResumeDrop } from './sections/ResumeDrop'
import { Basics } from './sections/Basics'
import { Experience } from './sections/Experience'
import { Education } from './sections/Education'
import { SkillsLinks } from './sections/SkillsLinks'
import { Resumes } from './sections/Resumes'
import { StandardAnswers } from './sections/StandardAnswers'
import { Filters } from './sections/Filters'
import { Writing } from './sections/Writing'
import { Connections } from './sections/Connections'
import { Privacy } from './sections/Privacy'
import { Quality } from './sections/Quality'
import { Activity, UserRound, BriefcaseBusiness, GraduationCap, Link2, Files, ListChecks, SlidersHorizontal, PencilLine, Plug, ShieldCheck, ChartNoAxesCombined, LayoutList, ArrowUpRight, LockKeyhole } from 'lucide-react'
import { QuickStart } from './sections/QuickStart'
import { Status } from './sections/Status'

const Applications = lazy(() => import('./sections/Applications').then(m => ({ default: m.Applications })))

export type Update = (fn: (p: Profile) => Profile) => void

const NAV = [
  ['basics', 'Basics', UserRound],
  ['experience', 'Experience', BriefcaseBusiness],
  ['education', 'Education', GraduationCap],
  ['skills', 'Skills and links', Link2],
  ['resumes', 'Resumes', Files],
  ['answers', 'Standard answers', ListChecks],
  ['filters', 'Filters', SlidersHorizontal],
  ['writing', 'Writing samples', PencilLine],
  ['status', 'Status', Activity],
  ['quality', 'Fill quality', ChartNoAxesCombined],
  ['connections', 'Connections', Plug],
  ['privacy', 'Privacy and data', ShieldCheck],
] as const

export function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 border-t border-line pt-6">
      <h2 className="text-base font-semibold">{title}</h2>
      {intro && <p className="mt-1 max-w-2xl text-sm text-muted">{intro}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

export function App() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [locked, setLocked] = useState(false)
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [route, setRoute] = useState(location.hash)
  useEffect(() => {
    const change = () => setRoute(location.hash)
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useEffect(() => {
    if (route === '#applications') window.scrollTo(0, 0)
    else if (profile && route) document.getElementById(route.slice(1))?.scrollIntoView()
  }, [route, Boolean(profile)])
  const [active, setActive] = useState('basics')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useRef<Profile | null>(null)

  const load = useCallback(async () => {
    if (await isLocked()) return setLocked(true)
    setLocked(false)
    const p = await getProfile()
    latest.current = p
    setProfile(p)
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // Saves as you type.
  const update: Update = useCallback((fn) => {
    const prev = latest.current
    if (!prev) return
    const next = fn(prev)
    latest.current = next
    setProfile(next)
    setSaved('saving')
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      await saveProfile(latest.current!)
      setSaved('saved')
    }, 400)
  }, [])

  useEffect(() => {
    const flush = () => latest.current && saved === 'saving' && saveProfile(latest.current)
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [saved])

  // Highlight the section in view.
  useEffect(() => {
    if (!profile) return
    const sections = NAV.map(([id]) => document.getElementById(id)).filter((el): el is HTMLElement => !!el)
    function updateActive() {
      const current = sections.filter(el => el.getBoundingClientRect().top <= 72).at(-1)
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
      setActive((atEnd ? sections.at(-1) : current)?.id ?? 'basics')
    }
    updateActive()
    window.addEventListener('scroll', updateActive, { passive: true })
    window.addEventListener('resize', updateActive)
    return () => {
      window.removeEventListener('scroll', updateActive)
      window.removeEventListener('resize', updateActive)
    }
  }, [Boolean(profile), route])

  if (locked) return <UnlockScreen onUnlocked={load} />
  if (!profile)
    return (
      <div className="flex min-h-screen items-center justify-center text-muted">
        <Spinner />
      </div>
    )

  if (route === '#applications') return <Suspense fallback={<Spinner />}><Applications /></Suspense>

  return (
    <div className="mx-auto flex max-w-5xl gap-12 px-4 sm:px-8">
      <nav className="sticky top-0 hidden h-screen w-52 shrink-0 flex-col overflow-auto border-r border-line pr-5 pt-8 md:flex" aria-label="Sections">
        <div className="wordmark mb-3 flex items-center gap-2 px-3">
          <Logo size={22} />
          Zipply
        </div>
        <a href="#applications" className="flex items-center gap-3 rounded-xl px-3 py-2 font-medium text-accent hover:bg-accent/10"><LayoutList size={17} /> Applications <ArrowUpRight className="ml-auto" size={14} /></a>
        {NAV.map(([id, label, Symbol]) => (
          <div key={id}>
            {(id === 'basics' || id === 'status') && <p className="mb-1 mt-3 px-3 text-xs font-semibold text-muted">{id === 'basics' ? 'Profile' : 'Settings'}</p>}
            <a href={'#' + id} aria-current={active === id ? 'location' : undefined} className={cx('flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px]', active === id ? 'bg-sunken font-medium text-ink' : 'text-muted hover:bg-sunken')}>
              <Symbol size={15} strokeWidth={1.7} /> {label}
            </a>
          </div>
        ))}
        <div className="mt-4 px-2 text-xs text-muted" aria-live="polite">
          {saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'All changes saved' : ''}
        </div>
      </nav>

      <main className="flex min-w-0 flex-1 flex-col gap-6 pt-8">
        <header className="md:flex md:items-center md:justify-between">
          <a href="#applications" className="float-right md:hidden rounded-lg bg-sunken px-3 py-2 text-sm font-medium text-accent">Applications →</a>
          <h1 className="text-[23px] font-semibold leading-tight">Your profile</h1>
          <p className="flex items-center gap-1.5 text-xs text-muted"><LockKeyhole size={14} /> Encrypted in this browser</p>
          <select className="mt-4 w-full rounded-xl bg-surface p-3 md:hidden" aria-label="Jump to section" value={active}
            onChange={e => { location.hash = e.target.value }}>
            {NAV.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </header>

        <QuickStart profile={profile} />
        <ResumeDrop profile={profile} update={update} />
        <Basics profile={profile} update={update} />
        <Experience profile={profile} update={update} />
        <Education profile={profile} update={update} />
        <SkillsLinks profile={profile} update={update} />
        <Resumes />
        <StandardAnswers profile={profile} update={update} />
        <Filters profile={profile} update={update} />
        <Writing profile={profile} update={update} />
        <Status />
        <Quality />
        <Connections />
        <Privacy onChanged={load} />
        <footer className="pb-16 text-xs text-muted md:hidden" aria-live="polite">
          {saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'All changes saved' : ''}
        </footer>
      </main>
    </div>
  )
}

function UnlockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [pass, setPass] = useState('')
  const [bad, setBad] = useState(false)
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-lg font-semibold">Unlock Zipply</h1>
        <p className="mt-1 text-sm text-muted">Enter your passphrase to open your profile.</p>
        <form
          className="mt-4 flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await unlock(pass)) onUnlocked()
            else setBad(true)
          }}
        >
          <Input type="password" autoFocus value={pass} onChange={(e) => { setPass(e.target.value); setBad(false) }} placeholder="Passphrase" />
          {bad && <p className="text-xs text-bad">That passphrase didn't work.</p>}
          <Button variant="primary" type="submit">Unlock</Button>
        </form>
      </Card>
    </div>
  )
}
