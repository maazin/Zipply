import { hasSkill, skillDef, type Keyword } from './keywords'

export interface SkillEvidence {
  term: string
  tier: Keyword['tier']
  level: 'example' | 'mention' | 'missing'
}

// Keep resume excerpts out of session storage. Only the classification travels
// with the score. Match a skill and an action in the same short clause.
const action = /\b(build|built|create|created|implement|implemented|developed|designed|maintained|delivered|reduced|increased|improved|deployed|automated|integrated|analy[sz]ed|optimized|managed|migrated|configured|tested|wrote|using|used|manage|develop|design|deploy|automate|maintain|integrate|optimize|led|trained|supported|processed|debugged|refactored|scaled|modeled|engineered|launched|architected|monitored|shipped|audited|produced|programmed|visuali[sz]ed)\b/i
const section = /^(?:(?:technical|professional|relevant|work|selected|personal|academic|employment|core|key)\s+)*(skills|competencies|technologies|tools|education|certifications?|summary|objective|experience|projects?|employment history)\s*:?$/i
const negative = /\b(no (?:prior )?(?:experience|knowledge|exposure)|never used|unfamiliar with|without (?:any )?experience)\b/i

export function assessSkills(keywords: Keyword[], text: string) {
  let list = false
  const examples: string[] = []
  const mentions: string[] = []
  for (const line of text.normalize('NFKC').split(/[\n•●▪;]+|(?<=[.!?])\s+(?=[A-Z])/)) {
    const heading = section.exec(line.trim())
    if (heading) {
      list = !/experience|project|employment history/i.test(heading[1])
      continue
    }
    if (negative.test(line)) continue
    mentions.push(line)
    if (!list && line.trim().split(/\s+/).length >= 2 && action.test(line) && !/^\s*(?:technical )?(skills|tools|technologies)\s*:/i.test(line)) examples.push(line)
  }
  const listed = mentions.join('\n')
  const applied = examples.join('\n')
  const evidence: SkillEvidence[] = []
  let total = 0, found = 0, demonstrated = 0
  for (const { term, tier } of keywords) {
    const def = skillDef(term)
    const weight = (tier === 'required' ? 2 : 1) * (def?.weight ?? 1)
    const level = !hasSkill(def ?? term, listed) ? 'missing'
      : hasSkill(def ?? term, applied) ? 'example' : 'mention'
    total += weight
    if (level !== 'missing') found += weight
    if (level === 'example') demonstrated += weight
    evidence.push({ term, tier, level })
  }
  return {
    evidence,
    coverage: total ? 100 * found / total : null,
    examples: total ? 100 * demonstrated / total : null,
  }
}
