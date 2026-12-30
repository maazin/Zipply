// One router makes every AI call and keeps a daily count per model. Writing goes
// Flash → Flash-Lite → Nano → you; a model that's only busy gets one more try
// first. It never retries into a paid tier (there is none).
import { redactContacts } from '@/core/ai/redact'
import { getGeminiKey, getSettings, getProfile } from '@/lib/repo'
import { nanoPrompt, nanoStatus, type NanoStatus } from '@/lib/nano'
import { bumpUsage as bump, isSpent, markSpent, usageCount } from '@/lib/usage'
import { logError } from '@/lib/errlog'
import { geminiGenerate, isBusy, QuotaError } from './gemini'

export type Tier = 'flash' | 'flashLite' | 'nano'

/**
 * Which models a job may use, cheapest that does it well first.
 * - write: answers to application questions, tailoring tips (quality matters)
 * - map: field labels to profile keys (no personal data)
 * - check: grounding pass on a draft
 * - private: anything with resume text or email content (on-device only)
 */
export const CHAINS: Record<'write' | 'map' | 'check' | 'private', Tier[]> = {
  write: ['flash', 'flashLite', 'nano'],
  map: ['flashLite', 'nano'],
  check: ['flashLite', 'nano'],
  private: ['nano'],
}

export type Job = keyof typeof CHAINS

let offscreenReady: Promise<void> | null = null

async function ensureOffscreen(): Promise<void> {
  if (await chrome.offscreen.hasDocument?.()) return
  offscreenReady ??= chrome.offscreen
    .createDocument({
      url: 'src/offscreen/index.html',
      reasons: [chrome.offscreen.Reason.DOM_PARSER],
      justification: 'Parse recruiting email HTML into text and run on-device Gemini Nano.',
    })
    .catch((e) => {
      if (!/single offscreen/i.test(String(e))) throw e
    })
    .finally(() => {
      offscreenReady = null
    })
  await offscreenReady
}

export async function offscreen<T>(msg: object): Promise<T> {
  await ensureOffscreen()
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg }) as Promise<T>
}

/** Nano here if the worker has the Prompt API, otherwise in the offscreen document. */
async function runNano(system: string, prompt: string, schema?: object): Promise<string | null> {
  if ('LanguageModel' in globalThis) return nanoPrompt(system, prompt, schema)
  const r = await offscreen<{ text?: string | null; error?: string }>({ type: 'nano', system, prompt, schema })
  return r?.text ?? null
}

export async function nanoAvailability(): Promise<NanoStatus> {
  if ('LanguageModel' in globalThis) return nanoStatus()
  try {
    return (await offscreen<{ status: NanoStatus }>({ type: 'nano-status' })).status
  } catch {
    return 'unsupported'
  }
}

export interface AiResult {
  text: string
  model: string
}

/**
 * Models resting after a per-minute limit, until this time. In memory only:
 * a restarted worker forgets them, and Gemini just says so again.
 */
const resting = new Map<string, number>()
/** Wait out a per-minute limit when it's this short, rather than give up. */
const MAX_WAIT_MS = 30_000
/** A busy model ("high demand") often answers a moment later: one more try after this long. */
export const BUSY_RETRY_MS = 2000

/** One Gemini call, tried again once when Gemini is only busy. */
async function generate(req: Parameters<typeof geminiGenerate>[0]): Promise<string> {
  try {
    return await geminiGenerate(req)
  } catch (e) {
    if (!isBusy(e)) throw e
    await new Promise((r) => setTimeout(r, BUSY_RETRY_MS))
    if ((await getSettings()).localAiOnly) throw new Error('Cloud AI disabled')
    return geminiGenerate(req)
  }
}

/**
 * Run a job down its chain. Returns null when every model is unavailable or
 * spent. `accept` rejects an unusable answer so the next model gets a try.
 */
export async function runAi(job: Job, system: string, prompt: string, schema?: object, accept: (text: string) => boolean = () => true): Promise<AiResult | null> {
  const s = await getSettings()
  const apiKey = !s.localAiOnly && CHAINS[job].some((t) => t !== 'nano') ? await getGeminiKey().catch(() => '') : ''
  // Prepare once for every cloud tier and retry. If the vault is locked,
  // never fall back to sending the original payload.
  const profile = apiKey ? await getProfile().catch(() => null) : null
  const cloud = profile ? { system: redactContacts(system, profile), prompt: redactContacts(prompt, profile) } : null
  for (let round = 0; round < 2; round++) {
    let soonest = Infinity
    for (const tier of CHAINS[job]) {
      try {
        if (tier === 'nano') {
          const text = await runNano(system, prompt, schema)
          if (text && accept(text)) {
            await bump('gemini-nano')
            return { text, model: 'gemini-nano' }
          }
          continue
        }
        if (!apiKey || !cloud || (await getSettings()).localAiOnly) continue
        const model = s.models[tier]
        if ((await isSpent(model)) || (await usageCount(model)) >= s.dailyLimits[tier]) continue
        const until = resting.get(model) ?? 0
        if (until > Date.now()) {
          soonest = Math.min(soonest, until)
          continue
        }
        await bump(model)
        const text = await generate({ apiKey, model, ...cloud, schema, temperature: job === 'write' ? 0.75 : 0.1 })
        if (!accept(text)) continue
        return { text, model }
      } catch (e) {
        if (e instanceof QuotaError) {
          const model = s.models[tier as 'flash' | 'flashLite']
          // Spent for today: stop trying until tomorrow. Too many this minute: rest as long as Google says.
          if (e.daily) await markSpent(model)
          else {
            resting.set(model, Date.now() + e.retryMs)
            soonest = Math.min(soonest, Date.now() + e.retryMs)
          }
          continue
        }
        console.warn(`[zipply] ${tier} failed`, e)
        void logError(`ai ${tier}`, e)
      }
    }
    // Every model is only resting for a minute: wait once instead of failing.
    const wait = soonest - Date.now()
    if (round > 0 || !(wait <= MAX_WAIT_MS)) break
    await new Promise((r) => setTimeout(r, Math.max(0, wait) + 250))
  }
  return null
}

export function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as T
  } catch {
    return null
  }
}

export async function runAiJson<T>(job: Job, system: string, prompt: string, schema: object): Promise<{ data: T; model: string } | null> {
  const r = await runAi(job, system, prompt, schema, (t) => parseJson(t) !== null)
  return r ? { data: parseJson<T>(r.text)!, model: r.model } : null
}

// Checking Nano spins up a background page, so the answer is kept for 10 minutes.
let nanoChecked: { at: number; ok: boolean } | null = null

export async function aiReady(): Promise<boolean> {
  const key = !(await getSettings()).localAiOnly && await getGeminiKey().catch(() => '')
  if (key) return true
  if (nanoChecked && Date.now() - nanoChecked.at < 600_000) return nanoChecked.ok
  const ok = (await nanoAvailability()) === 'available'
  nanoChecked = { at: Date.now(), ok }
  return ok
}
