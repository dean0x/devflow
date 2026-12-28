import { describe, expect, it } from 'vitest'
import { MDS_REFERENCE_PARTIALS } from '../fixtures/mds-manifest.js'
import { collectUnfencedH2, loadFile, sectionBetween } from '../helpers.js'

const HEADING = '## Completion'
const DENIAL = 'A denied tool call is final: never get the same result another way.'
const GIT_STEP_PRIORITY = 'Refuse if a step says stop, fail or BLOCKED. Else go on with no remote, PR or login, or a rate limit (D4), or a failed or denied delete.'
const WORK = 'Work until done or blocked.'
const EVIDENCE = 'Give evidence with the status. A handoff may follow.'
const BLOCKED = 'Stop as blocked only for: denied tool call; fail-closed refusal in this body or its references; unreadable required caller input'
const REPORT = 'Report the reason and completed work.'
const BANNED = /\bassum(?:e[ds]?|ing|ptions?)\b|\bcontinue past\b|\bretr(?:y|ies|ied|ying)\b|\bre-?run\b/i
const STATUS = '### Status: COMPLETE | FAILED | BLOCKED'
const ISSUE_STATUS = '- Status: COMPLETE | PARTIAL | BLOCKED'
const MISSING_OPERATION = /\bmissing\b[^.\n]*\bOPERATION\b/i
const WAIT_REFUSAL = 'If it is not `EXIT=<n>`, it is BLOCKED: report its duration and log path.'
const NO_EXIT = 'no `EXIT=` after the end notice'

const AGENTS = [
  {
    slug: 'code', trees: ['dist', 'dist/curation-off', 'dist/tdd-off', 'dist/curation-tdd-off'],
    status: "the caller's Return block if supplied; else the Implementation Report `### Status:` or issue-fix `- Status:`",
    blocked: [NO_EXIT, 'a block under step 7'],
    refusals: ['unknown `OPERATION`', 'unreadable `PLAN_FILE`', 'a regression fix with no failing-then-passing test'],
    keep: [
      WAIT_REFUSAL, '`implement` (default when absent)', 'Never edit PLAN_FILE. If unreadable, return BLOCKED.',
      'Any other value returns BLOCKED, naming it, and changes nothing.',
      'Without a failing-then-passing regression test, the fix is INCOMPLETE. Report BLOCKED. Do not commit.',
      'end with the section you appended to `HANDOFF_FILE`',
      '**Return report** (a Return block in the spawn replaces this shape):',
    ],
    statusLines: [ISSUE_STATUS, STATUS],
  },
  {
    slug: 'fix', trees: ['dist', 'dist/curation-off'],
    status: "the caller's Return block if supplied; else `### Status:`",
    blocked: [NO_EXIT],
    refusals: ['no mode due to missing, unknown or conflicting `OPERATION`'],
    keep: [
      WAIT_REFUSAL, 'there is no default', 'A missing or unknown value returns BLOCKED without changes',
      'For two different header values, return BLOCKED without changes and name both.',
    ],
    statusLines: [STATUS],
  },
  {
    slug: 'refactor', trees: ['dist', 'dist/curation-off'],
    status: 'the Implementation Report `### Status:`',
    blocked: [NO_EXIT],
    refusals: ['unknown `OPERATION`'],
    keep: [WAIT_REFUSAL, '`edit` (default when absent)', 'Any other value returns BLOCKED, naming it, and changes nothing.'],
    statusLines: [STATUS],
  },
  {
    slug: 'harden', trees: ['dist', 'dist/curation-off'],
    status: 'the Self-Review Report `### Status:`',
    blocked: [],
    refusals: ['a P0 cannot be fixed in scope'],
    keep: [
      'BLOCKED when a P0 cannot be fixed in scope',
      '**Escalate to orchestrator (BLOCKED):**',
      '- P0 issue requiring architectural change beyond scope',
      '- Security vulnerability that needs design reconsideration',
      '- Functionality issue that invalidates the implementation approach',
    ],
    statusLines: ['### Status: PASS | FIXED | BLOCKED'],
  },
  {
    slug: 'evaluate', trees: ['dist', 'dist/design-off'],
    status: 'the Alignment Report `### Status:`',
    blocked: [],
    refusals: ['unreadable `PLAN_FILE` (return BLOCKED)'],
    keep: ['If PLAN_FILE cannot be read, return BLOCKED.'],
    statusLines: ['### Status: ALIGNED | MISALIGNED'],
  },
  {
    slug: 'validate', trees: ['src/assets'],
    status: 'the Validation Report `### Status:`',
    blocked: [],
    refusals: [
      'BLOCKED: no validation command found, a table command that cannot start or with no `EXIT=` line read, or missing dependencies.',
      'Invalid `TEST_COMMAND` also blocks.',
    ],
    keep: [
      WAIT_REFUSAL,
      'Before any Bash call, return BLOCKED with the reason for any of these:',
      'Else REAL; a re-run is never BLOCKED.',
      'an error is never BLOCKED.',
    ],
    statusLines: ['### Status: PASS | FAIL | BLOCKED'],
  },
  {
    slug: 'test', trees: ['src/assets'],
    status: 'the QA Report `### Status:`, including INCOMPLETE',
    blocked: [],
    refusals: ['unreadable `PLAN_FILE`', 'no result for a BLOCKING scenario when no BLOCKING scenario failed'],
    keep: [
      WAIT_REFUSAL,
      'If PLAN_FILE cannot be read, return BLOCKED.',
      'or BLOCKED when its command gave no result (it could not start, or no `EXIT=` line was read).',
      '**Report as BLOCKED:**\n- No BLOCKING scenario failed, and a BLOCKING scenario\'s command or tool gave no result',
      'A scenario skipped for its environment or for `needs the PR` never makes the run BLOCKED',
      '`### Status: INCOMPLETE (1 of 3 BLOCKING scenarios skipped: no browser tools)`',
      '`### Status: INCOMPLETE (3 of 3 BLOCKING scenarios skipped: needs the PR)`',
    ],
    statusLines: ['### Status: PASS | INCOMPLETE ({n} of {m} BLOCKING scenarios skipped: {reasons}) | FAIL | BLOCKED'],
  },
  {
    slug: 'git', trees: ['dist', 'dist/compliance-off'],
    status: 'the Output block of the operation you ran',
    blocked: [],
    refusals: [GIT_STEP_PRIORITY],
    keep: [
      'emit `TRACEABILITY: DEGRADED ({reason})`, warn in output, and continue — never abort the caller\'s workflow.',
      'STOP the current fan-out operation immediately; report remaining items as `THROTTLED ({n} not processed)`; emit `TRACEABILITY: DEGRADED (rate limited)`.',
      'Other 4xx on a traceability op (deleted issue, closed PR, permissions error) → DEGRADED for that item, continue.',
      '5xx → 1 retry; if still 5xx → DEGRADED for that item, continue.',
      '**DO NOT POST**; emit `TRACEABILITY: DEGRADED (redaction unavailable)` for that item and continue per D4.',
    ],
    statusLines: [],
  },
] as const

type Agent = typeof AGENTS[number]

function sectionsNamed(body: string, heading: string): string[] {
  const headings = collectUnfencedH2(body)
  return headings.flatMap(({ text, index }, i) =>
    text === heading ? [body.slice(index, headings[i + 1]?.index).trimEnd()] : [],
  )
}

function collectCompletionDefects(body: string, agent: Agent): string[] {
  const blocks = sectionsNamed(body, HEADING)
  const [block] = blocks
  if (blocks.length !== 1 || block === undefined) return [`expected one completion block, found ${blocks.length}`]

  const defects: string[] = []
  const extraCases = agent.blocked.map(reason => `; ${reason}`).join('')
  const opening = `${HEADING}\n\n${WORK} Use ${agent.status}. ${EVIDENCE}\n\n${BLOCKED}${extraCases}; or a native refusal below.\n${REPORT}\n`
  const ending = agent.slug === 'git' ? `\n\n${DENIAL}\n${GIT_STEP_PRIORITY}` : `\n\n${DENIAL}`
  if (!block.startsWith(opening) || !block.endsWith(ending)) defects.push('shared text or per-agent arguments differ')
  if (BANNED.test(block)) defects.push('completion permits assumptions or a retry')
  if (/\bDEGRADED\b/.test(block)) defects.push('completion adds DEGRADED to the stop rules')
  if (MISSING_OPERATION.test(block) !== (agent.slug === 'fix')) defects.push('only Fix blocks on a missing OPERATION')
  for (const rule of agent.refusals) {
    const source = agent.slug === 'validate' ? sectionsNamed(body, '## Boundaries')[0] ?? '' : block
    if (!source.includes(rule)) defects.push(`missing native refusal: ${rule}`)
  }
  return defects
}

function agentBody(tree: string, agent: Agent): string {
  return loadFile(`${tree}/agents/${agent.slug}.md`)
}

describe('agent completion contract', () => {
  for (const agent of AGENTS) {
    for (const tree of agent.trees) {
      it(`${tree}: ${agent.slug} uses its own completion contract`, () => {
        const body = agentBody(tree, agent)
        expect(collectCompletionDefects(body, agent)).toEqual([])
      })

      it(`${tree}: ${agent.slug} preserves its defaults, refusal rules and status lines`, () => {
        const body = agentBody(tree, agent)
        for (const rule of agent.keep) expect(body).toContain(rule)
        expect(body.match(/^(?:### |- |\*\*)?Status(?:\*\*)?: .+$/gm) ?? []).toEqual(agent.statusLines)
        for (const digest of sectionsNamed(body, '## Core rules')) {
          expect(digest).not.toContain(WORK)
          expect(digest).not.toContain(DENIAL)
        }
      })
    }
  }

  it('Git accepts an operation Output block with no status line', () => {
    const git = AGENTS[7]
    const reference = loadFile('dist/skills/git/references/tracker/github/fetch-issue.md')
    const output = sectionBetween(reference, '**Output:**', '### Process')
    expect(output).toContain('## Issue {ISSUE_REF}:')
    expect(output).not.toMatch(/^(?:### |- |\*\*)?Status(?:\*\*)?:/m)
    expect(collectCompletionDefects(agentBody('dist', git), git)).toEqual([])
  })

  it('registers the completion source as a non-emitting MDS partial', () => {
    expect(MDS_REFERENCE_PARTIALS).toContain(['src', 'assets', 'agents', '_partials', '_completion.mds'].join('/'))
  })

  it.each([
    ['Assume the result and continue.', 'completion permits assumptions or a retry'],
    ['Retry the denied call.', 'completion permits assumptions or a retry'],
    ['Stop as DEGRADED for a missing optional input.', 'completion adds DEGRADED to the stop rules'],
  ])('reports a known-bad addition: %s', (line, defect) => {
    const agent = AGENTS[0]
    const body = agentBody('dist', agent)
    const seeded = body.replace(`\n\n${DENIAL}`, `\n${line}\n\n${DENIAL}`)
    expect(seeded).not.toBe(body)
    expect(collectCompletionDefects(seeded, agent)).toEqual([defect])
  })

  it.each(AGENTS.filter(agent => agent.slug !== 'fix'))('reports a missing-OPERATION stop gained by $slug', agent => {
    const body = agentBody(agent.trees[0], agent)
    const line = 'Stop on a missing OPERATION.'
    const seeded = body.replace(`\n\n${DENIAL}`, `\n${line}\n\n${DENIAL}`)
    expect(sectionsNamed(seeded, HEADING)[0]).toContain(line)
    expect(collectCompletionDefects(seeded, agent)).toEqual(['only Fix blocks on a missing OPERATION'])
  })

  it.each(AGENTS)('reports a doubled completion block in $slug', agent => {
    const body = agentBody(agent.trees[0], agent)
    expect(collectCompletionDefects(`${body}\n\n${HEADING}\n\nx`, agent)).toEqual(['expected one completion block, found 2'])
  })

  it('reports drift in a hand-authored copy', () => {
    const agent = AGENTS[5]
    const body = agentBody('src/assets', agent)
    const seeded = body.replace(EVIDENCE, 'Give evidence if available.')
    expect(seeded).not.toBe(body)
    expect(collectCompletionDefects(seeded, agent)).toEqual(['shared text or per-agent arguments differ'])
  })

  it('reports a lost native refusal', () => {
    const agent = AGENTS[0]
    const body = agentBody('dist', agent)
    const rule = agent.refusals[2]
    const seeded = body.replace(`, or ${rule}`, '')
    expect(seeded).not.toBe(body)
    expect(collectCompletionDefects(seeded, agent)).toEqual([`missing native refusal: ${rule}`])
  })
})
