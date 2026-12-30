import { useRef, useState } from 'react'
import { ArrowRight, Check, Circle, PlayCircle } from 'lucide-react'
import { planFields } from '@/core/matching/plan'
import { collectFields } from '@/content/dom/collect'
import { DEFAULT_SETTINGS } from '@/shared/defaults'
import type { Profile } from '@/shared/types'
import { Button, Card, Input } from '@/ui/kit'

export function QuickStart({ profile }: { profile: Profile }) {
  const form = useRef<HTMLDivElement>(null)
  const [message, setMessage] = useState('')
  function practice() {
    const fields = collectFields(form.current!)
    const plans = planFields(fields.map(f => f.desc), profile, { threshold: DEFAULT_SETTINGS.fillThreshold })
    let count = 0
    for (const { el, desc } of fields) {
      const item = plans.find(p => p.zid === desc.zid)
      if (el instanceof HTMLInputElement && !el.value && item?.action === 'fill' && item.value) {
        el.value = item.value
        count++
      }
    }
    setMessage(count ? 'Filled ' + count + ' fields. Review each answer before submitting a real application.' : 'No empty fields matched. Check your saved Basics.')
  }
  const { basics, answers } = profile
  const steps = [
    { label: 'Contact details', href: '#basics', done: !!(basics.firstName.trim() && basics.lastName.trim() && basics.email.trim()) },
    { label: 'Experience or education', href: profile.education.length ? '#education' : '#experience', done: profile.work.some(w => w.company.trim()) || profile.education.some(e => e.school.trim()) },
    { label: 'Work eligibility', href: '#answers', done: !!(answers.authorizationCountry && answers.workAuthorized && answers.needsSponsorship) },
  ]
  const complete = steps.filter(s => s.done).length
  return <Card className="space-y-4 p-5 text-sm">
    <div className="flex items-center justify-between">
      <h2 className="text-lg font-semibold">Profile checklist</h2>
      <span className="text-sm font-semibold tabular-nums text-accent">{complete} of {steps.length} complete</span>
    </div>
    <div className="grid gap-2 lg:grid-cols-3">
      {steps.map(s => <a key={s.href} href={s.href} className="flex items-center gap-2 rounded-xl bg-sunken/70 px-3 py-3 text-[13px] font-medium hover:bg-accent/10">
        {s.done ? <Check className="shrink-0 rounded-full bg-ok p-0.5 text-surface" size={17} /> : <Circle className="shrink-0 text-faint" size={16} />}
        <span className="sr-only">{s.done ? 'Complete' : 'Incomplete'}</span>{s.label}<ArrowRight className="ml-auto shrink-0 text-muted" size={14} />
      </a>)}
    </div>
    <details className="border-t border-line pt-3"  onToggle={e => {
      if (!e.currentTarget.open) {
        form.current?.querySelectorAll('input').forEach(input => { input.value = '' })
        setMessage('')
      }
    }}>
      <summary className="flex items-center gap-2 font-medium text-accent"><PlayCircle size={17} />Try a sample application</summary>
      <p className="my-2 text-xs text-muted">Uses your profile in this preview only. Closing it clears the fields. Nothing is sent or logged.</p>
      <div ref={form} className="mb-3 grid gap-2 sm:grid-cols-3">
        <label>First name<Input name="first_name" autoComplete="off" /></label>
        <label>Last name<Input name="last_name" autoComplete="off" /></label>
        <label>Email<Input name="email" type="email" autoComplete="off" /></label>
      </div>
      <Button variant="primary" onClick={practice}>Fill sample</Button>
      <p role="status" className="mt-2">{message}</p>
    </details>
  </Card>
}
