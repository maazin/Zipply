/** A tab or opener alone never authorizes writing to a page. */
export interface AutoScope {
  resumeId: string | null
  at: number
  frameId: number
  url: string
  topUrl: string
  /** Present only while waiting for an Apply link shown in the panel. */
  targets?: string[]
}

export const HANDOFF_MS = 5 * 60_000
const AUTO_TTL = 60 * 60_000

export function liveScope(scope?: AutoScope, now = Date.now()): scope is AutoScope {
  return Boolean(scope?.url && scope.topUrl && now - scope.at < (scope.targets ? HANDOFF_MS : AUTO_TTL))
}

/** Keep exact addresses (including query and fragment) unless a known ATS
 * identifies the same application across multiple wizard routes. */
export function sameApplication(previous: string, next: string): boolean {
  if (!previous || !next) return false
  if (previous === next) return true
  const a = new URL(previous)
  const b = new URL(next)
  if (a.origin !== b.origin || a.search !== b.search || a.hash !== b.hash) return false
  const prefix = /(^|\.)myworkdayjobs\.com$/i.test(a.hostname) ? /^(.*_[\w-]*\d[\w-]*\/apply)(?:\/|$)/i
    : /(^|\.)oraclecloud\.com$/i.test(a.hostname) ? /^(.*\/job\/\d+\/apply)(?:\/|$)/i
    : /(^|\.)icims\.com$/i.test(a.hostname) ? /^(.*\/jobs\/\d+\/[^/]+\/(?:apply|application))(?:\/|$)/i
    : null
  const id = prefix && a.pathname.match(prefix)?.[1]
  return Boolean(id && prefix && id === b.pathname.match(prefix)?.[1])
}

export function permits(scope: AutoScope, frameId: number, url: string, topUrl: string): boolean {
  if (!liveScope(scope) || scope.frameId !== frameId) return false
  if (frameId === 0 && scope.targets?.includes(url)) return topUrl === url
  return sameApplication(scope.url, url) && sameApplication(scope.topUrl, topUrl)
}
