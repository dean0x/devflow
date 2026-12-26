/** The shared setup contract, per-provider issue facts and the shipped criteria recipe. */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { spawnSync } from 'child_process'
import * as path from 'path'

import { compiledSkillRefsDir } from '../../src/core/assets.js'
import { requireDistFile, resolveAgentSource } from '../helpers.js'
import { operationReferenceRel, TRACKER_OPS } from '../../src/core/mds-variants.js'

const REFS_DIR = compiledSkillRefsDir()
const ROOT = path.resolve(import.meta.dirname, '../..')
const PROVIDERS = ['github', 'jira', 'linear'] as const

function requireRef(rel: string): string {
  const file = path.join(REFS_DIR, ...rel.split('/'))
  try {
    return readFileSync(file, 'utf-8')
  } catch {
    throw new Error(`${rel} is absent — run \`npm run build\` first (this guard reads built artifacts)`)
  }
}

/** The canonical gate phrase for each mechanism input — one spelling, so guards can collect it. */
const APPLY_CONVENTIONS_GATE = 'only when `APPLY_CONVENTIONS` is `true`'
const ISSUE_REQUIRED_GATE = 'only when `ISSUE_REQUIRED` is `true`'

/** One built setup-task reference, by provider. */
interface SetupRef {
  readonly name: string
  readonly content: string
}

/**
 * A numbered step's block: its own line plus the three-space sub-bullets under it.
 * Null when no line starts with `label`.
 */
function stepBlock(text: string, label: string): { head: string; block: string } | null {
  const lines = text.split('\n')
  const at = lines.findIndex(l => l.startsWith(label))
  if (at === -1) return null
  let end = at + 1
  while (end < lines.length && /^ {3}- /.test(lines[end])) end++
  return { head: lines[at], block: lines.slice(at, end).join('\n') }
}

/**
 * Named collector: a step whose gate is missing from its own first line, or stated
 * only after the action it gates. The rule is positional on purpose — a gate that
 * trails the action reads as an afterthought to the agent executing top to bottom,
 * which is the failure #362 fixed.
 */
function collectUngatedStep(
  refs: readonly SetupRef[],
  label: string,
  gate: string,
  action: string,
): string[] {
  const out: string[] = []
  for (const ref of refs) {
    const step = stepBlock(ref.content, label)
    if (step === null) {
      out.push(`${ref.name}: no \`${label}\` step`)
      continue
    }
    const acted = step.block.indexOf(action)
    if (acted === -1) {
      out.push(`${ref.name}: \`${label}\` never names ${action} — not the step this guard is about`)
      continue
    }
    const gated = step.head.indexOf(gate)
    if (gated === -1) out.push(`${ref.name}: \`${label}\` does not state "${gate}" on its own line`)
    else if (gated > acted) out.push(`${ref.name}: \`${label}\` states its gate only after ${action}`)
  }
  return out
}

/** Named collector: conventions steps that read or learn the file without stating `APPLY_CONVENTIONS` first. */
export function collectUngatedConventionsSteps(refs: readonly SetupRef[]): string[] {
  return collectUngatedStep(refs, '1b. **Branch convention:**', APPLY_CONVENTIONS_GATE, '`learn-conventions`')
}

/** Named collector: issue-first steps that reach `ensure-traceable-issue` without stating `ISSUE_REQUIRED` first. */
export function collectUngatedIssueFirstSteps(refs: readonly SetupRef[]): string[] {
  return collectUngatedStep(refs, '1c. ', ISSUE_REQUIRED_GATE, '`ensure-traceable-issue`')
}

/** The three setup-task steps as they shipped on `825077e`, before #362 — the regression's own text. */
const UNGATED_825077E = {
  conventions:
    "1b. **Branch convention:** read `.devflow/conventions.md`'s Branch Naming section (absent ⇒ run " +
    '`learn-conventions` first, then read it); step 3 MUST follow it.',
  githubIssueFirst: [
    '1c. Issue-first: before branch derivation, ensure a GitHub issue exists for this task:',
    '   - Otherwise: invoke `ensure-traceable-issue` with `TASK_DESCRIPTION` (and `PLAN_ARTIFACT_PATH` if provided) to create or find an issue. Capture the returned issue number.',
  ].join('\n'),
  jiraIssueFirst:
    '1c. Issue-first, if `ISSUE_INPUT` is absent: invoke `ensure-traceable-issue` with `TASK_DESCRIPTION` ' +
    "(and `PLAN_ARTIFACT_PATH` if provided) and capture the returned key for step 3's `{type}/{KEY}-{slug}`.",
} as const

/** The rules of step 3 that make a branch name from `TASK_DESCRIPTION`, in the order an agent applies them. */
const DESCRIPTION_NAME_RULES = [
  'Infer type from keywords only for the description name, then drop a leading type label such as `fix:` from its text.',
  'Lowercase text, replace non-alphanumeric runs with `-`, cap at 40 and trim hyphens.',
  'If the cap cuts a word, drop that word, unless it is the only one.',
] as const

/** Named collector: name rules that step 3 lost, or states before the rule they depend on. */
export function collectDescriptionNameGaps(ref: string): string[] {
  const step = stepBlock(ref, '3. ')
  if (step === null) return ['no step 3']
  const out: string[] = []
  let from = 0
  for (const rule of DESCRIPTION_NAME_RULES) {
    const at = step.head.indexOf(rule, from)
    if (at === -1) out.push(rule)
    else from = at + rule.length
  }
  return out
}

describe('Track prepares issue facts and Git uses them to set up the branch', () => {
  it('spawns prepare-task-issue before setup-task, which accepts facts but does not read the tracker', () => {
    expect(TRACKER_OPS).toContain('prepare-task-issue')
    expect(operationReferenceRel('setup-task', 'jira')).toBe('setup-task.md')
    const setup = requireRef('setup-task.md')
    const implement = requireDistFile('implement.md')
    const track = implement.indexOf('Agent(subagent_type="Track"):\n"OPERATION: prepare-task-issue')
    const git = implement.indexOf('Agent(subagent_type="Git"):\n"OPERATION: setup-task')
    expect(track).toBeGreaterThanOrEqual(0)
    expect(git).toBeGreaterThan(track)
    expect(setup).not.toMatch(/prepare-task-issue|ISSUE_PR_LINK|ISSUE_REQUIRED/)
    expect(setup).toContain('`ISSUE_ID`, `ISSUE_TYPE`, `ISSUE_SLUG` (optional): Issue facts from the caller')
    expect(setup).toContain('For absent or invalid facts, leave the template file empty')
    expect(setup).toContain('{prefix}{ISSUE_ID}{sep}{ISSUE_SLUG}')
  })

  it('a labelled task description gives one type prefix and whole words in the branch name', () => {
    const setup = requireRef('setup-task.md')
    expect(collectDescriptionNameGaps(setup)).toEqual([])
    expect(requireDistFile('debug.md'), 'the debug fix is the caller that sends the label')
      .toContain('\nTASK_DESCRIPTION: fix: {the cause:')
  })

  it('known-bad probe: a name rule that is lost or out of order is reported', () => {
    const setup = requireRef('setup-task.md')
    for (const rule of DESCRIPTION_NAME_RULES) {
      expect(collectDescriptionNameGaps(setup.replace(rule, ''))).toContain(rule)
    }
    const [label, slug, whole] = DESCRIPTION_NAME_RULES
    expect(collectDescriptionNameGaps(`3. ${slug} ${whole} ${label}`)).toEqual([slug, whole])
    expect(collectDescriptionNameGaps('no numbered step')).toEqual(['no step 3'])
  })

  it.each(PROVIDERS)('%s returns the facts and no branch token', provider => {
    const ref = requireRef(`tracker/${provider}/prepare-task-issue.md`)
    const output = ref.match(/\*\*Output:\*\*\n```markdown\n([\s\S]+?)\n```/)?.[1] ?? ''
    for (const field of ['Issue ID', 'PR link line', 'Issue type', 'Issue slug']) {
      expect(output).toContain(`- **${field}**:`)
    }
    expect(output).toContain('<untrusted-issue-body>')
    expect(output).not.toMatch(/branch (?:name|token)/i)
    expect(ref).not.toContain('.devflow/conventions.md')
    expect(ref).toContain('Without a valid reference from step 1 or 1c, skip fetch and transition')
  })

  it('Linear keeps internal ids out of both handoff fields when no team key exists', () => {
    const ref = requireRef('tracker/linear/prepare-task-issue.md')
    expect(ref).toContain('Return only a team-key ID')
    expect(ref).toContain('No team key ⇒ both fields `(none)` and `TRACEABILITY: DEGRADED (no team key)`')
  })
})

describe('each setup step states its own gate (#362)', () => {
  const refs: SetupRef[] = PROVIDERS.map(p => ({
    name: `tracker/${p}/prepare-task-issue.md`,
    content: requireRef(`tracker/${p}/prepare-task-issue.md`),
  }))

  it('the corpus contains all three built prepare-task-issue references', () => {
    expect(refs.map(r => r.name)).toEqual(PROVIDERS.map(p => `tracker/${p}/prepare-task-issue.md`))
    for (const r of refs) expect(r.content.length, `${r.name} is empty`).toBeGreaterThan(500)
  })

  it('step 1b states the APPLY_CONVENTIONS gate before it reads or learns conventions', () => {
    const name = 'setup-task.md'
    expect(collectUngatedConventionsSteps([{ name, content: requireRef(name) }])).toEqual([])
  })

  it('step 1c states the ISSUE_REQUIRED gate before it reaches ensure-traceable-issue', () => {
    expect(collectUngatedIssueFirstSteps(refs)).toEqual([])
  })

  it('the agent no longer states the gate in a second file', () => {
    // The regression's shape was a gate one file away from its step. The sentence
    // is deleted, not retargeted — a retargeted copy is still a second authority.
    expect(resolveAgentSource('git').content).not.toContain('1b/1c are compliance-gated.')
  })

  it('the explicit ISSUE_INPUT pre-flight is an ungated step 1 on every provider', () => {
    for (const p of PROVIDERS) {
      expect(requireRef(`tracker/${p}/prepare-task-issue.md`), `${p}: the pre-flight must not sit inside gated 1c`)
        .toMatch(/^1\. \*\*`ISSUE_INPUT` pre-flight\*\*/m)
    }
  })

  it('known-bad probe: the 825077e steps are reported by the same collectors', () => {
    const conventions = [{ name: '825077e/setup-task.md', content: `${UNGATED_825077E.conventions}\n` }]
    expect(collectUngatedConventionsSteps(conventions)).toEqual([
      '825077e/setup-task.md: `1b. **Branch convention:**` does not state "only when `APPLY_CONVENTIONS` is `true`" on its own line',
    ])
    const issueFirst = [
      { name: '825077e/github', content: UNGATED_825077E.githubIssueFirst },
      { name: '825077e/jira', content: UNGATED_825077E.jiraIssueFirst },
    ]
    expect(collectUngatedIssueFirstSteps(issueFirst)).toHaveLength(2)
  })

  it('known-bad probe: a gate that trails its action, and a missing step, are reported', () => {
    const trailing = [{
      name: 'trailing.md',
      content: '1b. **Branch convention:** run `learn-conventions` first, only when `APPLY_CONVENTIONS` is `true`.\n',
    }]
    expect(collectUngatedConventionsSteps(trailing)).toEqual([
      'trailing.md: `1b. **Branch convention:**` states its gate only after `learn-conventions`',
    ])
    expect(collectUngatedIssueFirstSteps([{ name: 'none.md', content: '### Process\n2. Detect.\n' }]))
      .toEqual(['none.md: no `1c. ` step'])
  })
})

// ---------------------------------------------------------------------------
// The acceptance-criteria recipe, executed.
// ---------------------------------------------------------------------------

/** Named collector: the shipped `CRITERIA=` line of a built reference, or null. */
export function collectCriteriaRecipe(text: string): string | null {
  return text.split('\n').find(line => line.startsWith('CRITERIA=$(')) ?? null
}

/** Run a recipe line under bash with BODY in the environment; stdout is `$CRITERIA`. */
function runRecipe(recipe: string, body: string): { status: number | null; criteria: string } {
  const run = spawnSync('bash', ['-c', `${recipe}\nprintf '%s' "$CRITERIA"`], {
    env: { PATH: process.env.PATH ?? '', BODY: body },
    encoding: 'utf-8',
    timeout: 10_000,
  })
  if (run.error) throw run.error
  return { status: run.status, criteria: run.stdout }
}

/** The recipe #359 replaced — a known-bad sample, quoted so the probe below can run it. */
const RETIRED_RECIPE =
  `CRITERIA=$(echo "$BODY" | sed -n '/## Acceptance Criteria/,/^##/p' | grep -E '^\\s*-\\s*\\[' || true)`

/** The level-2-only recipe #808 replaced — a known-bad sample for `###` headings. */
const LEVEL_2_ONLY_RECIPE =
  `CRITERIA=$(printf '%s\\n' "$BODY" | tr -d '\\r' | awk 'tolower($0) ~ /^##[[:blank:]]*acceptance criteria:?[[:blank:]]*$/ {f=1; next} /^##[[:blank:]]/ {f=0} f' | grep -E '^[[:space:]]*([-*]|[0-9]+[.)])[[:space:]]+[^[:space:]]' || true)`

const NUMBERED_LOWERCASE = '## acceptance criteria:\n1. first item\n2) second item\n\n## Notes\n- [ ] not a criterion\n'

const LEVEL_3 = '### Cause\nText.\n\n### Acceptance criteria\n\n- [ ] AC-1: one\n- [ ] AC-2: two\n'

describe('fetch-issue: the acceptance-criteria recipe, executed', () => {
  const recipe = collectCriteriaRecipe(requireRef('tracker/github/fetch-issue.md'))

  it('the built reference carries one recipe line', () => {
    expect(recipe, 'no `CRITERIA=` line in tracker/github/fetch-issue.md').not.toBeNull()
  })

  const cases: ReadonlyArray<{ readonly label: string; readonly body: string; readonly expected: string }> = [
    { label: 'checkboxes', body: '## Acceptance Criteria\n- [ ] one\n- [x] two\n', expected: '- [ ] one\n- [x] two' },
    { label: 'numbered and lowercase', body: NUMBERED_LOWERCASE, expected: '1. first item\n2) second item' },
    { label: 'AC section at EOF, no trailing newline', body: 'Intro\n\n## Acceptance Criteria\n* last one', expected: '* last one' },
    {
      label: 'a nested ### stays inside, a following ## ends it',
      body: '## Acceptance Criteria\n- a\n### Detail\n- b\n## Notes\n- [ ] c\n',
      expected: '- a\n- b',
    },
    { label: 'CRLF line endings', body: '## Acceptance Criteria\r\n- [ ] one\r\n- two\r\n', expected: '- [ ] one\n- two' },
    { label: 'no heading', body: 'Nothing here\n- [ ] stray\n', expected: '' },
    { label: 'a ### heading starts the section', body: LEVEL_3, expected: '- [ ] AC-1: one\n- [ ] AC-2: two' },
    {
      label: 'a #### heading with a colon, a nested ##### stays inside, a following ### ends it',
      body: '#### acceptance criteria:\n- a\n##### Detail\n- b\n### Notes\n- [ ] c\n',
      expected: '- a\n- b',
    },
    { label: 'a higher-level # heading ends a ### section', body: '### Acceptance criteria\n- a\n# Top\n- c\n', expected: '- a' },
    { label: 'a # or ##### heading starts no section', body: '# Acceptance criteria\n- a\n##### Acceptance criteria\n- b\n', expected: '' },
    { label: 'a second ### heading ends a ### section', body: '### Acceptance criteria\n- a\n### Notes\n- c\n', expected: '- a' },
    {
      label: 'a # comment inside a code fence does not end the section',
      body: '## Acceptance criteria\n- [ ] AC-1 one\n\n```bash\n# build it\n## step\nnpm run build\n```\n\n~~~\n#\n~~~\n- [ ] AC-2 two\n## Notes\n- c\n',
      expected: '- [ ] AC-1 one\n- [ ] AC-2 two',
    },
    { label: 'no space after the hashes, trailing blanks', body: '##Acceptance criteria \t\n- a\n## Notes\n- c\n', expected: '- a' },
  ]

  for (const { label, body, expected } of cases) {
    it(`${label}`, () => {
      const { status, criteria } = runRecipe(recipe!, body)
      expect(status, 'the recipe must exit 0 whatever the body holds').toBe(0)
      expect(criteria).toBe(expected)
    })
  }

  it('known-bad probe: the retired recipe misses the numbered, lowercase section', () => {
    expect(runRecipe(RETIRED_RECIPE, NUMBERED_LOWERCASE).criteria).toBe('')
    expect(runRecipe(LEVEL_2_ONLY_RECIPE, LEVEL_3).criteria).toBe('')
    expect(collectCriteriaRecipe('BODY=$(x)\n# nothing\n')).toBeNull()
  })
})
