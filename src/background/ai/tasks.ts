import type { AppStatus, Posting, Profile } from '@/shared/types'
import type { AiText } from '@/shared/messages'
import { PROFILE_KEYS } from '@/shared/profileKeys'
import {
  answerPrompt,
  choicePrompt,
  emailClassifyPrompt,
  fieldMapPrompt,
  groundingPrompt,
  type MapField,
} from '@/core/ai/prompts'
import { revisionPrompt, styleIssues, tidy } from '@/core/ai/style'
import { runAi, runAiJson } from './router'

/** Labels in, profile key names out. No personal values are sent. */
export async function mapFields(fields: MapField[]): Promise<{ id: string; key: string }[]> {
  if (!fields.length) return []
  const { system, prompt, schema } = fieldMapPrompt(fields)
  const r = await runAiJson<{ mappings: { id: string; key: string }[] }>('map', system, prompt, schema)
  const allowed = new Set<string>(PROFILE_KEYS)
  const ids = new Set(fields.map((f) => f.id))
  // Only keys from the fixed list survive, whatever the model says.
  return (r?.data.mappings ?? []).filter((m) => ids.has(m.id) && allowed.has(m.key))
}

/** Second pass: flag claims the draft makes that the profile doesn't support. */
async function ground(draft: string, profile: Profile): Promise<Pick<AiText, "grounding" | "warnings">> {
  const { system, prompt, schema } = groundingPrompt(draft, profile)
  const r = await runAiJson<{ unsupported: unknown }>('check', system, prompt, schema).catch(() => null)
  const list = r?.data?.unsupported
  if (!Array.isArray(list) || !list.every(s => typeof s === 'string' && s.trim())) {
    return { grounding: 'unavailable', warnings: [] }
  }
  return { grounding: 'checked', warnings: list.slice(0, 5) }
}

/**
 * Clean up a draft so it reads like a person wrote it: mechanical fixes first,
 * then one rewrite if chatbot habits remain. The rewrite is kept only if it's
 * cleaner and still within the length limit.
 */
export async function polish(draft: string, maxWords: number, opts: { bullets?: boolean } = {}): Promise<string> {
  const first = tidy(draft, opts)
  const issues = styleIssues(first, opts)
  if (!issues.length) return first
  const { system, prompt } = revisionPrompt(first, issues, maxWords)
  const r = await runAi('write', system, prompt)
  if (!r) return first
  const second = tidy(r.text, opts)
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length
  return second && styleIssues(second, opts).length < issues.length && words(second) <= Math.ceil(maxWords * 1.15) ? second : first
}

export async function draftAnswer(question: string, posting: Posting | null, profile: Profile, maxWords = 150): Promise<AiText | null> {
  const { system, prompt } = answerPrompt(question, posting, profile, maxWords)
  const r = await runAi('write', system, prompt)
  if (!r) return null
  const text = await polish(r.text, maxWords)
  return { text, ...await ground(text, profile), model: r.model }
}

/** Which option of a multiple-choice question you'd pick, or -1 when your profile can't tell. */
export async function chooseOption(question: string, options: string[], posting: Posting | null, profile: Profile, foundOn = ''): Promise<{ index: number; model: string } | null> {
  const { system, prompt, schema } = choicePrompt(question, options, posting, profile, foundOn)
  const r = await runAiJson<{ index: number }>('map', system, prompt, schema)
  if (!r) return null
  const i = r.data?.index
  return { index: Number.isInteger(i) && i >= 0 && i < options.length ? i : -1, model: r.model }
}

export async function tailoringTips(system: string, prompt: string): Promise<AiText | null> {
  const r = await runAi('write', system, prompt)
  return r ? { text: await polish(r.text, 90, { bullets: true }), warnings: [], model: r.model } : null
}

/** On-device only, unless you turned on the cloud fallback for email. */
export async function classifyEmailAi(subject: string, body: string, allowCloud: boolean): Promise<AppStatus | null> {
  const { system, prompt, schema } = emailClassifyPrompt(subject, body)
  const r =
    (await runAiJson<{ status: string }>('private', system, prompt, schema)) ??
    (allowCloud ? await runAiJson<{ status: string }>('check', system, prompt, schema) : null)
  const s = r?.data.status
  return s && s !== 'Unclear' && ['Received', 'Assessment', 'Interview', 'Offer', 'Rejected'].includes(s) ? (s as AppStatus) : null
}
