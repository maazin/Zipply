import type { MatchResult } from '@/shared/types'
import { WEIGHTS } from '@/core/score/matchScore'

export function MatchEvidence({ match }: { match: MatchResult }) {
  if (!match.evidence?.length) return null
  const parts = [
    ['Skill coverage', match.keywordMatch, WEIGHTS.keywordMatch],
    ['Skills used in examples', match.exampleMatch, WEIGHTS.examples],
    ['Job title', match.titleMatch, WEIGHTS.titleMatch],
  ] as const
  const total = parts.reduce((sum, [, score, weight]) => sum + (score == null ? 0 : weight), 0)
  return <details className="my-2 rounded-lg bg-sunken p-3 text-xs">
    <summary className="cursor-pointer font-medium">How this resume scored · {match.score}/100</summary>
    {parts.map(([label, score, weight]) => score != null && <div key={label} className="mt-2 flex justify-between gap-2">
      <span>{label} · {Math.round(weight * 100 / total)}% weight</span><strong>{score}/100</strong>
    </div>)}
    <p className="mt-3 text-muted">Required terms count twice. Examples pair a skill with an action in the same passage. This estimate can miss context and does not predict interviews.</p>
    {(['required', 'preferred', 'other'] as const).map(tier => {
      const terms = match.evidence!.filter(e => e.tier === tier)
      return terms.length > 0 && <div key={tier} className="mt-3 border-t border-line pt-2">
        <strong>{{ required: 'Required', preferred: 'Preferred', other: 'Other posting terms' }[tier]}</strong>
        {terms.map(e => <div key={e.term} className="mt-1 flex justify-between gap-2">
          <span>{e.term}</span><span className={e.level === 'example' ? 'text-ok' : 'text-muted'}>
            {{ example: 'Example found', mention: 'Mention only', missing: 'Not found' }[e.level]}
          </span>
        </div>)}
      </div>
    })}
  </details>
}
