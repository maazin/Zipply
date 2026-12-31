// Your resumes ranked for one job: scores, what each covers that the best
// doesn't, and a line on why the best one wins. Click a row to use that resume.
import type { ResumeComparison } from '@/core/score/compare'
import { useState } from 'react'
import { Check } from 'lucide-react'

/** Rows shown before "Show all". */
const TOP = 3

export function ResumeRanking({ comparison, selected, onSelect }: { comparison: ResumeComparison; selected?: string | null; onSelect?: (id: string) => void }) {
  const { bestId, close, why } = comparison
  const [all, setAll] = useState(false)
  // The top few, plus the one you picked if it's further down.
  const rows = all ? comparison.rows : comparison.rows.filter((r, i) => i < TOP || r.resumeId === selected)
  const hidden = comparison.rows.length - rows.length
  return (
    <div className="flex flex-col gap-2" data-testid="resume-ranking">
      <ul className="divide-y divide-line">
        {rows.map((r) => {
          const isBest = r.resumeId === bestId
          const isSel = r.resumeId === (selected ?? bestId)
          const body = (
            <>
              <span className="flex items-center gap-2">
                {onSelect && <Check size={14} aria-hidden className={isSel ? 'text-accent' : 'invisible'} />}
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{r.label}</span>
                {isBest && <span className="text-xs text-ok">{close ? 'Best, narrowly' : 'Best match'}</span>}
                <span className="w-7 text-right text-[13px] font-semibold tabular-nums">{r.score}</span>
              </span>
              {!isBest && (r.edge.length > 0 || r.lacks.length > 0) && (
                <span className="mt-1 block text-xs text-muted">
                  {r.edge.length > 0 && <>Has {r.edge.slice(0, 3).join(', ')}{r.lacks.length > 0 ? '; ' : ''}</>}
                  {r.lacks.length > 0 && <>missing {r.lacks.slice(0, 3).join(', ')}</>}
                </span>
              )}
            </>
          )
          return (
            <li key={r.resumeId}>
              {onSelect ? (
                <button
                  onClick={() => onSelect(r.resumeId)}
                  aria-pressed={isSel}
                  className="block w-full py-2 text-left hover:bg-sunken"
                >
                  {body}
                </button>
              ) : (
                <div className="px-0.5 py-1.5">{body}</div>
              )}
            </li>
          )
        })}
      </ul>
      {(hidden > 0 || all) && comparison.rows.length > TOP && (
        <button className="self-start text-xs text-muted hover:text-ink" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${comparison.rows.length}`}
        </button>
      )}
      {why && comparison.rows.length > 1 && <details className="text-xs text-muted"><summary>Why this match?</summary><p className="mt-1">{why}</p></details>}
    </div>
  )
}
