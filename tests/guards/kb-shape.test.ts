/**
 * D-KB-RULES-SHAPE and D-KB-LEGACY-FALLBACK (#427): the shape a feature knowledge base is written in.
 *
 * Readers reproduce KB-specific content from anti-pattern, gotcha and invariant bullets far more
 * than from architecture prose, so every KB leads with a `## Rules` section of one-line bullets
 * under stable IDs, and the budget is a byte count that is curated to, never cut to. This
 * guard holds the wording in the two files that write KBs (the `feature-knowledge` skill and the
 * Knowledge agent) and in the write-back prompt that registers the index line:
 *
 *   - the template and the Worked Example (in the new-KB reference) put `## Rules` first, and the skill states
 *     the 3-5K size, the `KB-AP-n` / `KB-INV-n` IDs, ID stability, retirement and the citation form;
 *   - the skill and the agent state no volatile numbers (naming the pinning test), a 30,000-character
 *     target, a 40,000-character ceiling, a 300-character cap for new or changed index lines,
 *     descriptions of at most 220 characters, and "curate, never truncate"; the write-back prompt
 *     states the 300 cap;
 *   - neither file tells the agent to truncate, cut or drop KB content to meet a budget;
 *   - the 500-line cap and the split rule are replaced by the budget, with splitting kept only as the
 *     fallback when curation cannot reach the ceiling;
 *   - the legacy fallback and the refresh rule are stated, and the agent states the refresh rule once,
 *     inside its Direct Write Protocol paragraph and nowhere under Responsibilities.
 *
 * Each arm runs through a named collector and each has a known-bad probe over the same collector.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import * as path from 'path'

import { ROOT, collectUnfencedH2, requireDistFile, resolveAgentSource, resolveCurationOffSource } from '../helpers.js'

const SKILL = readFileSync(path.join(ROOT, 'src', 'assets', 'skills', 'feature-knowledge', 'SKILL.md'), 'utf-8')
/** The new-KB reference: a run reads it only when it creates a KB, and it holds the Worked Example. */
const NEW_KB = readFileSync(path.join(ROOT, 'src', 'assets', 'skills', 'feature-knowledge', 'references', 'new-kb.md'), 'utf-8')
const agentBody = (): string => resolveAgentSource('knowledge').content

/** Byte ceilings (numeric-floors.json): every Knowledge spawn loads the body and the skill, on every turn. */
const KNOWLEDGE_BODY_MAX_BYTES = 8_501
const KNOWLEDGE_BODY_CURATION_OFF_MAX_BYTES = 8_118
const FEATURE_KNOWLEDGE_SKILL_MAX_BYTES = 7_580

/** The `knowledge_writeback` prompt as the implement command compiles it. */
function writebackPrompt(): string {
  const text = requireDistFile('implement.md')
  const start = text.indexOf('Feature Knowledge Write-Back (Conditional)')
  if (start === -1) throw new Error('implement.md carries no write-back section')
  return text.slice(start)
}

// ---------------------------------------------------------------------------
// Rules first (AC-201)
// ---------------------------------------------------------------------------

/** The `## ` headings of a markdown fence's body, in order. */
function fenceHeadings(body: string): string[] {
  return body.split('\n').filter(l => l.startsWith('## ')).map(l => l.slice(3).trim())
}

/** Named collector: the template (skill) and the Worked Example (new-KB reference), and what each puts first after the title. */
export function collectRulesFirstDefects(skill: string, newKb: string): string[] {
  const out: string[] = []
  const template = /### KNOWLEDGE\.md Structure\n\n```markdown\n([\s\S]*?)\n```/.exec(skill)?.[1]
  const example = /````markdown\n([\s\S]*?)\n````/.exec(newKb)?.[1]
  if (template === undefined) out.push('no KNOWLEDGE.md template fence')
  else if (fenceHeadings(template)[0] !== 'Rules') out.push(`the template opens with "${fenceHeadings(template)[0]}", not Rules`)
  if (example === undefined) out.push('no Worked Example fence')
  else if (fenceHeadings(example)[0] !== 'Rules') out.push(`the Worked Example opens with "${fenceHeadings(example)[0]}", not Rules`)
  for (const [label, literal] of [
    ['the 3-5K size', 'about 3–5K characters'],
    ['the anti-pattern ID', '`KB-AP-n`'],
    ['the invariant ID', '`KB-INV-n`'],
    ['ID stability across rewrites', 'A bullet keeps its ID across rewrites'],
    ['ID retirement', "a removed bullet's ID is retired and never reused"],
    ['the citation form', 'as `{slug} KB-AP-n`; a bare ID is never cited'],
    ['the one-line grammar', 'A bullet fits one line and never starts with `## `'],
  ] as const) if (!skill.includes(literal)) out.push(`does not state ${label}`)
  return out
}

describe('Rules come first and their IDs are stable (D-KB-RULES-SHAPE)', () => {
  it('the template and the Worked Example open with Rules, and the skill states size, IDs, stability and citation', () => {
    expect(SKILL.length, 'nothing read').toBeGreaterThan(5000)
    expect(NEW_KB.length, 'reference: nothing read').toBeGreaterThan(3000)
    expect(collectRulesFirstDefects(SKILL, NEW_KB)).toEqual([])
  })

  it.each([
    ['template', /### KNOWLEDGE\.md Structure\n\n```markdown\n([\s\S]*?)\n```/.exec(SKILL)?.[1]],
    ['example', /````markdown\n([\s\S]*?)\n````/.exec(NEW_KB)?.[1]],
  ])('the %s starts with Open Knowledge Format metadata', (_label, text) => {
    expect(text).toMatch(/^---\ntype: Feature Knowledge\ntitle: [^\n]+\ndescription: [^\n]+\ntags: \[[^\n]+\]\nfeature: [^\n]+\ndirectories: [^\n]+\ncreated: [^\n]+\nupdated: [^\n]+\n---\n/)
  })

  it('known-bad probe: Rules moved down, in either fence, and each lost rule are reported', () => {
    const movedTemplate = SKILL.replace('## Rules\n- **KB-AP-1** [one-line', '## Overview\n- **KB-AP-1** [one-line')
    expect(movedTemplate, 'the seed must land').not.toBe(SKILL)
    expect(collectRulesFirstDefects(movedTemplate, NEW_KB)).toEqual(['the template opens with "Overview", not Rules'])
    const movedExample = NEW_KB.replace('## Rules\n\n- **KB-AP-1** Fetch logic', '## Overview\n\n- **KB-AP-1** Fetch logic')
    expect(movedExample, 'the seed must land').not.toBe(NEW_KB)
    expect(collectRulesFirstDefects(SKILL, movedExample)).toEqual(['the Worked Example opens with "Overview", not Rules'])
    expect(collectRulesFirstDefects(SKILL.replace('never reused', 'reused freely'), NEW_KB)).toEqual(['does not state ID retirement'])
    expect(collectRulesFirstDefects(SKILL.replaceAll('`KB-INV-n`', 'an ID'), NEW_KB)).toEqual(['does not state the invariant ID'])
  })
})

// ---------------------------------------------------------------------------
// The budget (AC-202, AC-203, AC-204)
// ---------------------------------------------------------------------------

/** The budget elements both writers state, each with the regex that finds it. */
const BUDGET_ELEMENTS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: 'no volatile numbers, naming the pinning test or constant', re: /volatile numbers?[\s\S]{0,400}(?:pinning test|test or constant that pins)/i },
  { label: 'the 30,000-byte target', re: /target 30,000 bytes/ },
  { label: 'the 40,000-byte ceiling', re: /ceiling 40,000/ },
  { label: 'new or changed index lines of at most 300 characters', re: /new or changed index line[s]? (?:is|are) at most 300 characters/i },
  { label: 'the byte-identical index line exemption', re: /A byte-identical line is exempt\./ },
  { label: 'descriptions of at most 220 characters', re: /at most 220/ },
  { label: 'curate, never truncate', re: /[Cc]urate, never truncate/ },
]

/** Named collector: the budget elements a writer's text does not state. */
export function collectBudgetDefects(label: string, text: string): string[] {
  return BUDGET_ELEMENTS.filter(({ re }) => !re.test(text)).map(e => `${label} does not state ${e.label}`)
}

/**
 * Named collector (AC-203): sentences that tell the writer to truncate, cut, drop or trim content in
 * connection with a budget. A sentence that carries a negation ("never", "nothing", "not") is the
 * rule itself, not an instruction to cut.
 */
export function collectTruncationInstructions(label: string, text: string): string[] {
  const out: string[] = []
  for (const sentence of text.split(/(?<=[.;:])\s+|\n+/)) {
    const cuts = /\b(?:truncat\w*|cut|drop(?:ped)?|trim(?:med)?)\b/i.test(sentence)
    const budget = /budget|ceiling|30,000|40,000|\bcharacters?\b/i.test(sentence)
    const negated = /\b(?:never|nothing|not|no)\b/i.test(sentence)
    if (cuts && budget && !negated) out.push(`${label}: ${sentence.trim().slice(0, 100)}`)
  }
  return out
}

/** Named collector (AC-204): the retired size rule, wherever a writer still states it. */
export function collectSizeRuleResidue(label: string, text: string): string[] {
  const out: string[] = []
  if (/\b500[ -]lines?\b|500\+ lines/i.test(text)) out.push(`${label}: the 500-line cap`)
  if (/split (?:it )?into (?:focused )?sub-knowledge bases/i.test(text) && !/only when curation cannot bring/.test(text)) {
    out.push(`${label}: the split rule without the curation condition`)
  }
  return out
}

describe('the budget is a byte count that is curated to (D-KB-RULES-SHAPE)', () => {
  it('the skill, the Knowledge agent and the write-back prompt state their halves of the budget', () => {
    const agent = agentBody()
    expect(agent.length, 'agent: nothing read').toBeGreaterThan(5000)
    expect(collectBudgetDefects('the skill', SKILL)).toEqual([])
    expect(collectBudgetDefects('the agent', agent)).toEqual([])
    expect(writebackPrompt()).toContain('at most 300 characters, the description at most 220')
  })

  it('neither the skill nor the agent tells the writer to truncate, cut or drop content to meet a budget', () => {
    expect(collectTruncationInstructions('the skill', SKILL)).toEqual([])
    expect(collectTruncationInstructions('the agent', agentBody())).toEqual([])
  })

  it('the 500-line cap is gone, and splitting survives only when curation cannot reach the ceiling', () => {
    expect(collectSizeRuleResidue('the skill', SKILL)).toEqual([])
    expect(collectSizeRuleResidue('the agent', agentBody())).toEqual([])
    for (const text of [SKILL, agentBody()]) expect(text).toMatch(/only when curation cannot bring a KB under the ceiling/)
  })

  it('known-bad probe: a lost value, a truncation instruction and the old cap are each reported', () => {
    expect(collectBudgetDefects('s', SKILL.replace('ceiling 40,000', 'ceiling 50,000'))).toEqual(['s does not state the 40,000-byte ceiling'])
    expect(collectBudgetDefects('s', SKILL.replace(/[Cc]urate, never truncate/g, 'Keep it short'))).toEqual(['s does not state curate, never truncate'])
    expect(collectBudgetDefects('s', SKILL.replaceAll('at most 300 characters', 'short'))).toEqual(['s does not state new or changed index lines of at most 300 characters'])
    expect(collectBudgetDefects('s', SKILL.replace('A byte-identical line is exempt.', 'Reword a longer one.'))).toEqual(['s does not state the byte-identical index line exemption'])
    expect(collectTruncationInstructions('s', 'Truncate the file to fit the ceiling.')).toHaveLength(1)
    expect(collectTruncationInstructions('s', 'Drop the oldest sections when over budget.')).toHaveLength(1)
    expect(collectTruncationInstructions('s', 'Curate, never truncate: nothing is cut to meet the budget.')).toEqual([])
    expect(collectSizeRuleResidue('s', 'The file stays under 500 lines (split if necessary)')).toEqual(['s: the 500-line cap'])
    expect(collectSizeRuleResidue('s', '| 500+ lines in a single file | split |')).toEqual(['s: the 500-line cap'])
    expect(collectSizeRuleResidue('s', 'split into sub-knowledge bases (each with its own entry)')).toEqual(['s: the split rule without the curation condition'])
  })
})

// ---------------------------------------------------------------------------
// Legacy KBs and the refresh rule (AC-205)
// ---------------------------------------------------------------------------

/** Named collector: how a writer's text leaves the legacy fallback unstated. */
export function collectLegacyDefects(label: string, text: string): string[] {
  const out: string[] = []
  if (!/without `## Rules`|no `## Rules` section/.test(text)) out.push(`${label} does not say a KB without Rules is valid`)
  if (!/one to three entries from its Anti-Patterns or Gotchas/.test(text)) out.push(`${label} does not state the one-to-three fallback`)
  if (!/cited by section name/.test(text)) out.push(`${label} does not state citation by section name`)
  if (!/path and heading index/.test(text)) out.push(`${label} does not state the path and heading index`)
  return out
}

/** The `## Direct Write Protocol` section of the agent, and everything else of it. */
function agentSections(body: string): { direct: string; responsibilities: string } {
  const h2 = collectUnfencedH2(body)
  const slice = (name: string): string => {
    const i = h2.findIndex(h => h.text === `## ${name}`)
    if (i === -1) return ''
    return body.slice(h2[i].index, i + 1 < h2.length ? h2[i + 1].index : body.length)
  }
  return { direct: slice('Direct Write Protocol'), responsibilities: slice('Responsibilities') }
}

/** Named collector: how the refresh rule is stated in the skill and the agent. */
export function collectRefreshRuleDefects(skill: string, agent: string): string[] {
  const out: string[] = []
  for (const literal of ['change only the sections the new work touches', 'Never renumber', 'never rewrite untouched sections to meet the budget', 'written as it stands']) {
    if (!skill.includes(literal)) out.push(`the skill does not state "${literal}"`)
  }
  const count = agent.split('never renumber').length - 1
  if (count !== 1) out.push(`the agent states "never renumber" ${count} times, expected once`)
  const { direct, responsibilities } = agentSections(agent)
  if (!direct.includes('never renumber')) out.push('the agent does not state the refresh rule in the Direct Write Protocol paragraph')
  if (!direct.includes('only the sections the new work touches')) out.push('the Direct Write Protocol paragraph does not limit a refresh to the touched sections')
  if (/renumber|untouched sections/.test(responsibilities)) out.push('the agent states the refresh rule under Responsibilities')
  return out
}

describe('the legacy fallback and the refresh rule are stated once each (D-KB-LEGACY-FALLBACK)', () => {
  it('the skill and the agent state the legacy fallback', () => {
    expect(collectLegacyDefects('the skill', SKILL)).toEqual([])
    expect(collectLegacyDefects('the agent', agentBody())).toEqual([])
  })

  it('the skill states the refresh rule and the agent states it once, in the Direct Write Protocol paragraph', () => {
    expect(collectRefreshRuleDefects(SKILL, agentBody())).toEqual([])
  })

  it('known-bad probe: a lost fallback, a second statement and a misplaced rule are each reported', () => {
    expect(collectLegacyDefects('s', SKILL.replace('cited by section name', 'cited somehow'))).toEqual([
      's does not state citation by section name',
    ])
    expect(collectLegacyDefects('s', 'nothing')).toHaveLength(4)
    const agent = agentBody()
    const doubled = agent.replace('3. **Follow the feature-knowledge skill**', '3. **Follow the feature-knowledge skill** (never renumber)')
    expect(doubled, 'the seed must land').not.toBe(agent)
    expect(collectRefreshRuleDefects(SKILL, doubled)).toEqual([
      'the agent states "never renumber" 2 times, expected once',
      'the agent states the refresh rule under Responsibilities',
    ])
    const lost = agent.replace('never renumber, ', '')
    expect(collectRefreshRuleDefects(SKILL, lost)).toContain('the agent states "never renumber" 0 times, expected once')
    expect(collectRefreshRuleDefects(SKILL.replace('Never renumber', 'Renumber freely'), agent)).toEqual(['the skill does not state "Never renumber"'])
  })
})

// ---------------------------------------------------------------------------
// A refresh never weakens a guard rule
// ---------------------------------------------------------------------------

/** The refresh exception of the agent body. It binds each refresh, with or without claims. */
const REFRESH_GUARD_RULE = 'Even there, a refresh never removes, weakens or reverses a security, trust-boundary, data-loss or fail-closed rule: keep it and report the mismatch.'

/** Named collector: an Orient step that lets a refresh drop a guard rule that the code breaks. */
export function collectRefreshGuardDefects(agent: string): string[] {
  const orient = agentSections(agent).responsibilities.split('\n').find(l => l.startsWith('1. **Orient**')) ?? ''
  return orient.includes(REFRESH_GUARD_RULE) ? [] : ['the Orient step does not keep a guard rule that the code breaks']
}

describe('a refresh keeps a guard rule that the code breaks', () => {
  const builds = [
    ['curation on', agentBody()],
    ['curation off', resolveCurationOffSource('agents', 'knowledge') ?? ''],
  ] as const
  const defect = ['the Orient step does not keep a guard rule that the code breaks']

  it.each(builds)('%s states the exception in the Orient step', (_label, text) => {
    expect(collectRefreshGuardDefects(text)).toEqual([])
  })

  it.each(builds)('known-bad probe (%s): a lost, a claim-only and a moved exception are each reported', (_label, text) => {
    const lost = text.replace(` ${REFRESH_GUARD_RULE}`, '')
    expect(lost, 'the seed must land').not.toBe(text)
    expect(collectRefreshGuardDefects(lost)).toEqual(defect)
    const claimOnly = text.replace('a refresh never removes', 'a claim never removes')
    expect(claimOnly, 'the seed must land').not.toBe(text)
    expect(collectRefreshGuardDefects(claimOnly)).toEqual(defect)
    const moved = lost.replace('2. **Refresh**:', `2. **Refresh**: ${REFRESH_GUARD_RULE}`)
    expect(moved, 'the seed must land').not.toBe(lost)
    expect(collectRefreshGuardDefects(moved)).toEqual(defect)
  })
})

// ---------------------------------------------------------------------------
// Size ceilings and the new-KB branch (#722)
// ---------------------------------------------------------------------------

/** Named collector: a text over its byte ceiling. */
export function collectSizeDefects(label: string, text: string, ceiling: number): string[] {
  const bytes = Buffer.byteLength(text)
  return bytes > ceiling ? [`${label} is ${bytes} bytes, ceiling ${ceiling}`] : []
}

/** Named collector: how the skill's create branch fails to reach the new-KB reference. */
export function collectNewKbBranchDefects(skill: string, newKb: string): string[] {
  const out: string[] = []
  const branch = skill.split('\n').find(l => l.startsWith('**New KB only**')) ?? ''
  if (!branch) return ['no new-KB branch line']
  if (!branch.includes('`ok (new)`')) out.push('the branch does not require the new-KB check result')
  if (!branch.includes('Read `<that directory>/skills/devflow:feature-knowledge/references/new-kb.md` once')) out.push('the branch does not name the full reference path')
  if (!branch.includes('If the Read fails')) out.push('the branch has no failed-Read fallback')
  for (const heading of ['## Category', '## Category Templates', '## Worked Example']) {
    if (!newKb.split('\n').includes(heading)) out.push(`the reference has no "${heading}" heading`)
  }
  return out
}

describe('the Knowledge body and skill sit under their ceilings, and the create branch reads its reference (#722)', () => {
  const builds = [
    ['curation on', agentBody(), KNOWLEDGE_BODY_MAX_BYTES],
    ['curation off', resolveCurationOffSource('agents', 'knowledge') ?? '', KNOWLEDGE_BODY_CURATION_OFF_MAX_BYTES],
    ['feature-knowledge SKILL.md', SKILL, FEATURE_KNOWLEDGE_SKILL_MAX_BYTES],
  ] as const

  it.each(builds)('%s fits its ceiling, and a probe one byte under its size is reported', (label, text, ceiling) => {
    expect(Buffer.byteLength(text), `${label}: nothing read`).toBeGreaterThan(5000)
    expect(collectSizeDefects(label, text, ceiling)).toEqual([])
    const bytes = Buffer.byteLength(text)
    expect(collectSizeDefects(label, text, bytes - 1)).toEqual([`${label} is ${bytes} bytes, ceiling ${bytes - 1}`])
  })

  it('the skill reads the new-KB reference by its full path, once, after the check, with a fallback', () => {
    expect(collectNewKbBranchDefects(SKILL, NEW_KB)).toEqual([])
  })

  it.each(builds.slice(0, 2))('%s requires a successful check before Phase 1 and the write', (_label, text) => {
    const check = text.indexOf('## Knowledge Check')
    const protocol = text.indexOf('## Direct Write Protocol')
    expect(check).toBeGreaterThan(0)
    expect(protocol).toBeGreaterThan(check)
    const gate = text.slice(check, protocol)
    expect(gate).toContain('Before Phase 1')
    expect(gate).toContain('`^[a-z0-9-]{1,50}$`')
    expect(gate).toContain('an apostrophe or a control character')
    expect(gate).toContain('(cd -P \'{worktree}\' && [ "$PWD" = \'{worktree}\' ] && node "$HOME/.devflow/scripts/knowledge-okf.cjs" check \'{slug}\'); echo "exit=$?"')
    expect(gate).toContain('KB_CHECK: ok (…)` and `exit=0`')
    expect(gate).toContain('Run `migrate` only on `KB_CHECK: migrate (…)` and `exit=0`')
    expect(gate).toContain('Only on `KB_MIGRATION: done (…)` and `exit=0`, run `check` once more')
    expect(gate).toContain('KB_COMMIT: skipped (check: <reason>) — paths: <paths>')
    expect(gate).toContain('Never edit a file to convert it.')
  })

  it('the writer matches the slug at the line start and preserves root metadata', () => {
    const { direct } = agentSections(agentBody())
    expect(direct).toContain('Match only at the start of an entry line')
    expect(direct).toContain('Replace the first match. Delete later matches. If none match, append.')
    expect(direct).toContain('`---`, `okf_version: "0.3"`, `---`, a blank line, `# Feature Knowledge`, a blank line, then the entry')
    expect(direct).toContain('leave the root block byte-identical')
  })

  it('known-bad probe: a relative path, a lost fallback and a lost heading are each reported', () => {
    expect(collectNewKbBranchDefects(SKILL.replace('<that directory>/skills/devflow:feature-knowledge/references/new-kb.md', 'references/new-kb.md'), NEW_KB))
      .toEqual(['the branch does not name the full reference path'])
    expect(collectNewKbBranchDefects(SKILL.replace('If the Read fails', 'Then'), NEW_KB)).toEqual(['the branch has no failed-Read fallback'])
    expect(collectNewKbBranchDefects(SKILL, NEW_KB.replace('## Worked Example', '## Example'))).toEqual(['the reference has no "## Worked Example" heading'])
  })
})
