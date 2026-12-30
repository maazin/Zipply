import { useRef, useState } from 'react'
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
  return <Card className="space-y-3 p-4 text-sm">
    <h2 className="font-semibold">Get started without an account</h2>
    <ol className="list-decimal space-y-1 pl-5">
      <li>Import a resume below or enter your <a className="text-accent underline" href="#basics">Basics</a>. Check your name, email and work dates.</li>
      <li>Confirm your country and work eligibility in <a className="text-accent underline" href="#answers">Standard answers</a>. Leave uncertain answers blank.</li>
      <li>Practice here, then open Zipply on a job form. You always submit yourself.</li>
    </ol>
    <details onToggle={e => {
      if (!e.currentTarget.open) {
        form.current?.querySelectorAll('input').forEach(input => { input.value = '' })
        setMessage('')
      }
    }}>
      <summary className="cursor-pointer font-medium text-accent">Try a sample application</summary>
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
