import type {
  AppliedCheck,
  AtsName,
  FieldReport,
  MatchResult,
  Posting,
  Profile,
  RedFlagResult,
  VerdictResult,
} from './types'
import type { MapField } from '@/core/ai/prompts'

/** What the panel knows about the job in a tab. Kept in session storage per tab. */
export interface JobContext {
  posting: Posting
  ats: AtsName
  resumeId: string | null
  resumeTag: string
  recommendedTag?: string
  /** Historical attachment only. A site can replace it before submission. */
  attachment?: { id: string; name: string; addedAt: number }
  manualResume?: boolean
  match: MatchResult | null
  verdict: VerdictResult | null
  redFlags: RedFlagResult | null
  applied: AppliedCheck | null
  filledAt?: number
  loggedAppId?: string
  /** When this tab last saw the job (a posting page or a step of its application). */
  at?: number
  /** The page where it was last seen, such as the form after "Apply". */
  lastUrl?: string
}

export interface FrameInfo {
  frameId: number
  ats: AtsName
  fields: number
  confirmation: boolean
  url: string
}

export interface FillContext {
  profile: Profile
  resume: { id: string; name: string; mime: string; data: string } | null
  threshold: number
  autoDraft: boolean
  autoChoose?: boolean
  measureCorrections?: boolean
  aiReady: boolean
  posting: Posting | null
}

export interface ScanResult {
  url: string
  application: boolean
  targets: string[]
  canUndo: boolean
  reports?: FieldReport[]
  ats: AtsName
  fields: number
  confirmation: boolean
  posting: Posting | null
}

export interface LogResult {
  ok: boolean
  appId?: string
  duplicate?: boolean
  queued?: boolean
  error?: string
}

export interface Proposal {
  text: string
  model: string
  choice: boolean
  grounding?: 'checked' | 'unavailable'
  warnings: string[]
}

export interface AiText {
  grounding?: 'checked' | 'unavailable'
  text: string
  warnings: string[]
  model: string
}

// Content script → service worker
export type ContentToBg =
  | { type: 'frame:status'; ats: AtsName; fields: number; confirmation: boolean; posting: Posting | null }
  | { type: 'fill:context'; resumeId: string | null }
  | { type: 'ai:map'; fields: MapField[] }
  | { type: 'ai:answer'; question: string; maxWords: number }
  /** A multiple-choice question: which option you'd pick (-1 when unsure). */
  | { type: 'ai:choose'; question: string; options: string[] }
  | { type: 'submit:confirmed'; ats: AtsName; url: string; posting: Posting | null }
  | { type: 'quality:corrected' }
  | { type: 'quality:approved'; ats: AtsName }
  | { type: 'fill:done'; attachedId?: string; reports: FieldReport[]; auto: boolean; ats: AtsName; posting: Posting | null }
  | { type: 'score:posting'; posting: Posting }
  /** Field states changed after a fill (you edited something); not a fill. */
  | { type: 'job:seen'; posting: Posting }
  /** Have you applied to this posting? For the line beside the page's Zipply tab. */
  | { type: 'applied:lookup'; posting: Posting }
  /** The site says you applied (Handshake's "Applied on …", its list of your applications). */
  | { type: 'job:applied'; jobs: { posting: Posting; date: string }[] }
  | { type: 'auto:get' }
  | { type: 'auto:set'; resumeId: string | null }
  | { type: 'auto:clear' }
  | { type: 'report:update'; reports: FieldReport[] }
  /** The Zipply tab on the page was clicked. */
  | { type: 'panel:open' }

// Panel / options → service worker
export type PageToBg =
  | { type: 'tab:state'; tabId: number }
  | { type: 'job:set'; tabId: number; job: JobContext }
  | { type: 'log:manual'; tabId: number }
  | { type: 'ai:tips'; tabId: number; approved?: string }
  | { type: 'google:connect' }
  | { type: 'sheet:create' }
  | { type: 'auto:arm'; tabId: number; resumeId: string | null; url: string; targets: string[] }
  /** Pause: stop the fill under way in this tab, and don't fill its next steps. */
  | { type: 'auto:stop'; tabId: number }
  | { type: 'sheet:check' }
  | { type: 'build' }
  | { type: 'google:disconnect' }
  | { type: 'gmail:enable'; enabled: boolean }
  | { type: 'gmail:sync' }
  | { type: 'gmail:message'; messageId: string }
  | { type: 'status:assign'; messageId: string; appId: string; status: string }
  | { type: 'log:unlogged'; id: string }
  | { type: 'queue:flush' }
  | { type: 'health' }
  | { type: 'diagnostics' }
  | { type: 'errors:clear' }
  | { type: 'applied:refresh' }

// Panel → content script
export type PageToContent =
  | { type: 'scan' }
  | { type: 'fill'; resumeId: string | null; url?: string; replace?: string[] }
  | { type: 'armed' }
  | { type: 'undo' }
  | { type: 'review'; zid: string; label: string }
  | { type: 'focus'; zid: string }
  | { type: 'stop' }
  /** "Ask AI" on one question in the panel. */
  | { type: 'proposal'; zid: string; id: string; action: 'read' | 'insert' | 'dismiss' }
  | { type: 'ask'; zid: string }
  | { type: 'capture' }

export type Msg = ContentToBg | PageToBg

export function send<T = unknown>(msg: Msg): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>
}

export function sendToFrame<T = unknown>(tabId: number, frameId: number, msg: PageToContent): Promise<T> {
  return chrome.tabs.sendMessage(tabId, msg, { frameId }) as Promise<T>
}

/** Errors cross message boundaries as { error } objects. */
export interface ErrorReply {
  error: string
  locked?: boolean
}

export function isError<T>(x: T): x is Extract<T, { error: string }> {
  return typeof x === 'object' && x !== null && 'error' in x
}
