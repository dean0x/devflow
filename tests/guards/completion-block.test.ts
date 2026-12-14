import { describe, expect, it } from 'vitest'
import { MDS_REFERENCE_PARTIALS } from '../fixtures/mds-manifest.js'
import { collectUnfencedH2, loadFile } from '../helpers.js'

const HEADING = '## Completion'
const DENIAL = 'A denied tool call is final: never get the same result another way.'
const SHARED = [
  'Work until done or blocked.',
  'Give evidence with the status. A handoff may follow.',
  'Stop as blocked only for: denied tool call; fail-closed refusal in this body or its references; unreadable required caller input',
  'Report the reason and completed work.',
  DENIAL,
]
const BANNED = /\bassum(?:e[ds]?|ing|ptions?)\b|\bcontinue past\b|\bretr(?:y|ies|ied|ying)\b|\bre-?run\b/i
const STATUS = '### Status: COMPLETE | FAILED | BLOCKED'
const ISSUE_STATUS = '- Status: COMPLETE | PARTIAL | BLOCKED'
const MISSING_OPERATION = /\bmissing\b[^.\n]*\bOPERATION\b/i
const WAIT_REFUSAL = 'With none read it is BLOCKED: report its duration and log path.'
const NO_EXIT = 'no `EXIT=` after the end notice'

const AGENTS = [
  {
    slug: 'code', trees: ['dist', 'dist/curation-off', 'dist/tdd-off', 'dist/curation-tdd-off'],
    status: "the caller's Return block if supplied; else the Implementation Report `### Status:` or issue-fix `- Status:`",
    blocked: [NO_EXIT],
    refusals: ['unknown `OPERATION`', 'unreadable `PLAN_FILE`', 'a regression fix with no failing-then-passing test'],
    keep: [
      '`implement` (default when absent)', 'If PLAN_FILE cannot be read, return BLOCKED.',
      'Any other value returns BLOCKED, naming it, and changes nothing.',
      'Report BLOCKED rather than commit an unverified fix.',
      'end with the section you appended to `HANDOFF_FILE`',
      '**Return report** (a Return block in the spawn replaces this shape):',
    ],
    statusLines: [ISSUE_STATUS, STATUS],
  },
  {
    slug: 'fix', trees: ['dist', 'dist/curation-off'],
    status: "the caller's Return block if supplied; else `### Status:`",
    blocked: [NO_EXIT],
    refusals: ['missing or unknown `OPERATION`'],
    keep: ['there is no default', 'A missing or any other value returns BLOCKED, naming it, and changes nothing.'],
    statusLines: [STATUS],
  },
  {
    slug: 'refactor', trees: ['dist', 'dist/curation-off'],
    status: 'the Implementation Report `### Status:`',
    blocked: [NO_EXIT],
    refusals: ['unknown `OPERATION`'],
    keep: ['`edit` (default when absent)', 'Any other value returns BLOCKED, naming it, and changes nothing.'],
    statusLines: [STATUS],
  },
] as const

type Agent = typeof AGENTS[number]

function completionBlocks(body: string): string[] {
  const headings = collectUnfencedH2(body)
  return headings.flatMap(({ text, index }, i) =>
    text === HEADING ? [body.slice(index, headings[i + 1]?.index).trimEnd()] : [],
  )
}

function collectCompletionDefects(body: string, agent: Agent): string[] {
  const blocks = completionBlocks(body)
  const [block] = blocks
  if (blocks.length !== 1 || block === undefined) return [`expected one completion block, found ${blocks.length}`]

  const defects = SHARED.filter(line => !block.includes(line)).map(line => `missing shared rule: ${line}`)
  if (BANNED.test(block)) defects.push('completion permits assumptions or a retry')
  if (!block.includes(`Use ${agent.status}.`)) defects.push('missing or changed final status forms')
  if (MISSING_OPERATION.test(block) !== (agent.slug === 'fix')) defects.push('only Fix blocks on a missing OPERATION')
  for (const reason of agent.blocked) {
    if (!block.includes(`; ${reason}`)) defects.push(`missing blocked case: ${reason}`)
  }
  for (const rule of agent.refusals) {
    if (!block.includes(rule)) defects.push(`missing native refusal: ${rule}`)
  }
  return defects
}

function builtBody(tree: string, agent: Agent): string {
  return loadFile(`${tree}/agents/${agent.slug}.md`)
}

describe('Code-family completion contract', () => {
  for (const agent of AGENTS) {
    it(`${agent.slug} uses its own completion contract in every build`, () => {
      for (const tree of agent.trees) {
        const body = builtBody(tree, agent)
        expect(collectCompletionDefects(body, agent), tree).toEqual([])
      }
    })

    it(`${agent.slug} preserves its defaults, refusal rules and status lines`, () => {
      const body = builtBody('dist', agent)
      for (const rule of [WAIT_REFUSAL, ...agent.keep]) expect(body).toContain(rule)
      expect(body.match(/^(?:### |- )Status: .+$/gm)).toEqual(agent.statusLines)
      expect(collectUnfencedH2(body).map(h => h.text)).not.toContain('## Core rules')
    })
  }

  it('registers the completion source as a non-emitting MDS partial', () => {
    expect(MDS_REFERENCE_PARTIALS).toContain('src/assets/agents/_partials/_completion.mds')
  })

  it.each([
    ['Assume the result and continue.', 'completion permits assumptions or a retry'],
    ['Retry the denied call.', 'completion permits assumptions or a retry'],
  ])('reports a known-bad addition: %s', (line, defect) => {
    const agent = AGENTS[0]
    const body = builtBody('dist', agent)
    const seeded = body.replace(DENIAL, `${DENIAL}\n${line}`)
    expect(seeded).not.toBe(body)
    expect(collectCompletionDefects(seeded, agent)).toEqual([defect])
  })

  it('reports a lost native refusal', () => {
    const agent = AGENTS[0]
    const body = builtBody('dist', agent)
    const rule = agent.refusals[2]
    const seeded = body.replace(`, or ${rule}`, '')
    expect(seeded).not.toBe(body)
    expect(collectCompletionDefects(seeded, agent)).toEqual([`missing native refusal: ${rule}`])
  })
})
