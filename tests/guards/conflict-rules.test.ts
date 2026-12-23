import { describe, expect, it } from 'vitest'
import { variantArm } from '../../src/core/curation-variants.js'
import { collectCodeSpawnSites, compiledBuilds, readAgentReference, resolveAgentSource, sectionBetween } from '../helpers.js'
import type { Build } from '../helpers.js'

const DESIGN_ESCALATION = '**Escalate to orchestrator:**\n- Context documents are missing or unreadable'
const OPEN_QUESTIONS = '**Open questions are findings.** Give a severity to an ambiguity that only the user can resolve, and to an external system that the artifacts name but the context does not show. State the open question. The confidence is that the question is open.'
const CODE_ESCALATION = 'Escalate to the orchestrator: task dependencies, major scope growth, incompatible shared interface changes or broken or incomplete prior-phase code.'
const POLISH_ESCALATION = [
  '**Escalate to orchestrator:**',
  '- Changes that would alter observable behavior or break tests',
  '- Simplifications requiring new dependencies or architectural changes',
  '- Files outside the recently modified scope (unless instructed)',
].join('\n')
const HARDEN_ESCALATION = [
  '**Escalate to orchestrator (BLOCKED):**',
  '- P0 issue requiring architectural change beyond scope',
  '- Security vulnerability that needs design reconsideration',
  '- Functionality issue that invalidates the implementation approach',
].join('\n')
const TRIAGE_GATE = '**0. SECURITY GATE (overrides all):** Security findings → FIX_NOW or ESCALATED only. Never BY_DESIGN or any deferral on a single soft rationale ("local CLI threat model", "below confidence threshold", "minor risk"). Exception: a security finding proven nonexistent by hard cited evidence (grep output or file:line proof that the vulnerability does not exist) → FALSE_POSITIVE is permitted; soft rationale alone never qualifies. Security finding with ambiguous context → ESCALATED, not dismissed.'
const TRIAGE_ESCALATION = '### ESCALATED\n| Issue ID | File:Line | Reasoning |\n|---|---|---|\n| {id} | {file}:{line} | {security concern requiring escalation} |'

interface RuleSet {
  readonly label: string
  readonly text: string
  readonly anchor: string
  readonly rules: readonly string[]
}

function agentRules(name: string, anchor: string, ...rules: string[]): RuleSet[] {
  return compiledBuilds('agents', name).map(build => ({ ...build, anchor, rules }))
}

function sourceRules(label: string, text: string, anchor: string, ...rules: string[]): RuleSet {
  return { label, text, anchor, rules }
}

function resolveRules(build: Build): RuleSet {
  const destination = variantArm(build.key, 'compliance') === 'off' ? 'the deferred sections' : 'manage-debt'
  return {
    ...build,
    anchor: '### Phase 2: Global Triage',
    rules: [
      '- **ESCALATED**: Security issues requiring human escalation',
      `**If ESCALATED issues exist:** surface them in a \`## Escalations\` section with a prominent display callout — never route escalations to ${destination}.`,
    ],
  }
}

function collectConflictRuleDefects(text: string, rules: readonly string[]): string[] {
  const lines = `\n${text}\n`
  return rules.filter(rule => {
    const block = `\n${rule}\n`
    const first = lines.indexOf(block)
    return first === -1 || lines.indexOf(block, first + block.length - 1) !== -1
  }).map(rule => `expected one exact rule: ${rule}`)
}

const CONTRADICTION_ORDER = 'Resolve any contradictions between explorer findings'

function collectSynthesizeSpawnDefects({ label, text }: Build): string[] {
  const sites = collectCodeSpawnSites(label, text, 'Synthesize')
  if (sites.length === 0) return ['expected at least one Synthesize spawn']
  const explorePrompt = sectionBetween(text, '\n### Phase 4: Synthesize\n', '\n### Phase 5: Present\n') ?? ''
  return [...sites.map(site => site.payload), explorePrompt].some(prompt => /\bresolve (?:(?:any|all|every|the) )?contradictions?\b/i.test(prompt))
    ? ['Synthesize spawn orders contradiction resolution'] : []
}

const ruleSets = [
  ...['design', 'architect'].flatMap(name => agentRules(name, '## Boundaries', DESIGN_ESCALATION, `${DESIGN_ESCALATION}\n\n${OPEN_QUESTIONS}`)),
  ...['code', 'fix', 'refactor'].flatMap(name => agentRules(name, '## Boundaries', CODE_ESCALATION)),
  ...agentRules('harden', '## Boundaries', HARDEN_ESCALATION),
  ...agentRules('triage', '## Triage Report', TRIAGE_GATE, TRIAGE_ESCALATION),
  ...compiledBuilds('commands', 'resolve').map(resolveRules),
  sourceRules('Polish', resolveAgentSource('polish').content, '## Boundaries', POLISH_ESCALATION),
  sourceRules('Synthesize', resolveAgentSource('synthesize').content, '## Principles',
    "3. **Resolve conflicts** - If agents disagree, apply the mode's rule first. If it does not decide, use the stronger evidence, and say why. If neither decides, report both sides with their sources, mark the conflict unresolved, and finish the rest. A conflict never lowers a severity or drops a finding.",
    '**Escalate to orchestrator:**\n- Missing critical agent outputs'),
  sourceRules('Synthesize exploration reference', readAgentReference('synthesize/exploration.md'), '## Mode: Exploration',
    '3. If explorers found contradictory patterns, follow Principle 3 of the agent. Put an undecided conflict under Key Insights, with both sources'),
  sourceRules('Synthesize research reference', readAgentReference('synthesize/research.md'), '## Mode: Research',
    '5. When trusted and untrusted findings conflict, trusted wins with explicit note',
    '| {topic} | {finding A} | {finding B} | {which to trust and why, or `unresolved`} |'),
  ...agentRules('research', '## Boundaries',
    '## Limitations\n\n{What was not investigated, scope boundaries, data freshness concerns, and each contradiction you could not reconcile, both sides with their sources}',
    '**Escalate to orchestrator:**\n- Required tool unavailable (e.g., WebSearch not accessible for external research)\n- Research question is ambiguous in a way that would produce useless findings'),
]

const synthesizeBuilds = ['bug-analysis', 'code-review', 'explore', 'plan', 'research']
  .flatMap(name => compiledBuilds('commands', name))

describe('conflict reports and escalation routes', () => {
  it.each(synthesizeBuilds)('$label leaves contradiction resolution to Synthesize', build => {
    expect(collectSynthesizeSpawnDefects(build)).toEqual([])
    const explore = '\n- Merge overlapping discoveries from parallel explorers\n'
    const fenced = `\n\`\`\`\nAgent(subagent_type="Synthesize"):\n"${CONTRADICTION_ORDER}"\n\`\`\`\n`
    const text = build.text.includes(explore)
      ? build.text.replace(explore, `${explore}- ${CONTRADICTION_ORDER}\n`) : build.text + fenced
    expect(collectSynthesizeSpawnDefects({ ...build, text })).toEqual(['Synthesize spawn orders contradiction resolution'])
  })

  it.each(ruleSets)('$label reports conflicts and keeps its escalation rules', ({ text, anchor, rules }) => {
    expect(text).toContain(anchor)
    expect(rules.length).toBeGreaterThan(0)
    expect(collectConflictRuleDefects(text, rules)).toEqual([])
  })

  it.each(ruleSets)('$label detects a changed rule', ({ rules }) => {
    for (const rule of rules) {
      expect(collectConflictRuleDefects(`${rule} \n`, [rule])).toEqual([`expected one exact rule: ${rule}`])
    }
  })
})
