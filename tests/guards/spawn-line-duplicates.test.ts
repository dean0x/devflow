import { describe, expect, it } from 'vitest'
import { variantArm } from '../../src/core/curation-variants.js'
import { collectUnfencedLines, compiledBuilds, parseFences, resolveAgentSource } from '../helpers.js'
import type { Build } from '../helpers.js'

type SpawnLine = string | { readonly curationOnly: string }

interface DuplicateOrder {
  readonly removed: string
  readonly body: readonly SpawnLine[]
}

interface SpawnSpec {
  readonly command: string
  readonly agent: string
  readonly handAuthored?: true
  readonly kept: readonly SpawnLine[]
  readonly closesWith?: string
  readonly duplicates: readonly DuplicateOrder[]
}

const TASK_AND_FILES = ['"TASK_DESCRIPTION: {task_description}', 'FILES_CHANGED: {files_changed}']
const DECISIONS_FIELD = { curationOnly: 'DECISIONS_CONTEXT: {decisions_context}' }
const DECISIONS_ORDER = 'Follow devflow:apply-decisions to Read full ADR/PF bodies on demand.'
const DECISIONS_BODY = { curationOnly: 'Use `devflow:apply-decisions` to Read full bodies on demand.' }
const FEATURE_SKILL = '  - devflow:apply-feature-knowledge'

function featureOrder(subject: 'diff' | 'issues'): DuplicateOrder {
  return {
    removed: 'Follow devflow:apply-feature-knowledge for FEATURE_KNOWLEDGE.',
    body: [FEATURE_SKILL,
      `- **FEATURE_KNOWLEDGE** (optional): Per KB, the Rules bullets most relevant to the ${subject}, the KB path and a heading index; read a section on demand. Follow \`devflow:apply-feature-knowledge\`.`,
    ],
  }
}

const SPAWNS: readonly SpawnSpec[] = [
  {
    command: 'self-review', agent: 'Polish', handAuthored: true,
    kept: TASK_AND_FILES,
    closesWith: 'Commit any improvements with a conventional-commit message.',
    duplicates: [{
      removed: 'Polish and refine the code for clarity and consistency while preserving functionality.',
      body: ['You refine recently changed code for clarity, consistency and maintainability, and keep its behavior exactly.'],
    }],
  },
  {
    command: 'self-review', agent: 'Harden',
    kept: [...TASK_AND_FILES, DECISIONS_FIELD],
    closesWith: 'FEATURE_KNOWLEDGE: {feature_knowledge_rules}',
    duplicates: [
      {
        removed: 'Evaluate against 9-pillar framework. Fix P0/P1 issues. Return structured report.',
        body: [
          '  - devflow:quality-gates',
          '2. Check all P0 pillars.',
          '3. Check all P1 pillars. Check P2 and fix if straightforward.',
          'FIXED if you committed fixes and none of P0 or P1 remain',
          '## Self-Review Report\n\n### Status: PASS | FIXED | BLOCKED',
        ],
      },
      {
        removed: 'Follow devflow:apply-decisions to scan DECISIONS_CONTEXT and Read full ADR/PF bodies on demand. Skip if (none).',
        body: [DECISIONS_BODY, { curationOnly: 'Skip when `DECISIONS_CONTEXT` is empty or `(none)`.' }],
      },
      {
        removed: 'Follow devflow:apply-feature-knowledge for FEATURE_KNOWLEDGE. Skip if (none).',
        body: [FEATURE_SKILL,
          '- **FEATURE_KNOWLEDGE** (optional): Rules bullets and KB path, no heading index. Check each bullet against the changes. Follow `devflow:apply-feature-knowledge`.',
        ],
      },
    ],
  },
  {
    command: 'bug-analysis', agent: 'Debug',
    kept: [
      'FEATURE_KNOWLEDGE: {FEATURE_KNOWLEDGE}',
      'PR_DESCRIPTION: {PR_DESCRIPTION}',
      'OUTPUT_PATH: {ANALYSIS_DIR}/{focus}.md',
      { curationOnly: DECISIONS_ORDER },
    ],
    closesWith: 'IMPORTANT: Write the report to OUTPUT_PATH using the Write tool',
    duplicates: [featureOrder('diff')],
  },
  {
    command: 'resolve', agent: 'Triage',
    kept: [
      '"ISSUES: {all_issues}',
      'DIFF_FILES: {diff_files}',
      'WORKTREE_PATH: {worktree_path}  (omit if cwd)',
      DECISIONS_FIELD,
      'FEATURE_KNOWLEDGE: {feature_knowledge}',
    ],
    duplicates: [{ removed: DECISIONS_ORDER, body: [DECISIONS_BODY] }, featureOrder('issues')],
  },
]

function linesInVariant(lines: readonly SpawnLine[], key: Build['key']) {
  const curation = variantArm(key, 'curation') === 'on'
  return lines.map(line => typeof line === 'string'
    ? { text: line, expected: true }
    : { text: line.curationOnly, expected: curation })
}

function spawnBodies(text: string, spec: SpawnSpec): string[] {
  const isCall = (line: string) => line.startsWith(`Agent(subagent_type="${spec.agent}"`) && line.endsWith('):')
  const unfenced = collectUnfencedLines(text, isCall)
    .map(call => text.slice(call.index + call.text.length + 1).split('\n\n', 1)[0] ?? '')
  const fenced = parseFences(text).flatMap(fence => {
    const [, call, ...lines] = fence.split('\n')
    return call !== undefined && isCall(call) ? [lines.slice(0, -1).join('\n')] : []
  })
  return [...unfenced, ...fenced]
}

function collectSpawnDefects(spawn: string, spec: SpawnSpec, key: Build['key']): string[] {
  const lines = spawn.split('\n')
  const defects = linesInVariant(spec.kept, key).flatMap(({ text, expected }) =>
    expected === lines.includes(text) ? [] : [`${expected ? 'missing' : 'unexpected'} kept line: ${text}`])
  if (spec.closesWith && !spawn.endsWith(`\n${spec.closesWith}"`)) defects.push(`expected the closing quote after: ${spec.closesWith}`)
  for (const { removed } of spec.duplicates) {
    if (lines.some(line => line === removed || line === `${removed}"`)) defects.push(`duplicate spawn order: ${removed}`)
  }
  return defects
}

function collectBodyOrderDefects(text: string, orders: readonly string[]): string[] {
  return orders.filter(order => !text.includes(order)).map(order => `missing agent order: ${order}`)
}

describe.each(SPAWNS)('/$command → $agent', spec => {
  it.each(compiledBuilds('commands', spec.command))('$label keeps the required spawn lines without duplicate orders', ({ key, text }) => {
    const spawns = spawnBodies(text, spec)
    expect(spawns).toHaveLength(1)
    const [spawn = ''] = spawns
    expect(spawn).not.toBe('')
    expect(collectSpawnDefects(spawn, spec, key)).toEqual([])

    const firstLineEnd = spawn.indexOf('\n') + 1
    const insertLine = (line: string) => `${spawn.slice(0, firstLineEnd)}${line}\n${spawn.slice(firstLineEnd)}`
    for (const { removed } of spec.duplicates) {
      expect(collectSpawnDefects(insertLine(removed), spec, key)).toContain(`duplicate spawn order: ${removed}`)
    }
    for (const { text: line, expected } of linesInVariant(spec.kept, key)) {
      const bad = expected ? spawn.replace(line, '') : insertLine(line)
      expect(collectSpawnDefects(bad, spec, key)).toContain(`${expected ? 'missing' : 'unexpected'} kept line: ${line}`)
    }
    if (spec.closesWith) {
      expect(collectSpawnDefects(spawn.replace(`${spec.closesWith}"`, spec.closesWith), spec, key))
        .toContain(`expected the closing quote after: ${spec.closesWith}`)
    }
  })

  const name = spec.agent.toLowerCase()
  const builds: Build[] = spec.handAuthored
    ? [{ label: spec.agent, key: 'on', text: resolveAgentSource(name).content }]
    : compiledBuilds('agents', name)

  it.each(builds)('$label carries each applicable order in its body', ({ key, text }) => {
    expect(text).toContain(`# ${spec.agent} Agent`)
    const lines = spec.duplicates.flatMap(duplicate => duplicate.body)
    const orders = linesInVariant(lines, key).flatMap(line => line.expected ? [line.text] : [])
    expect(orders.length).toBeGreaterThan(0)
    expect(collectBodyOrderDefects(text, orders)).toEqual([])
    for (const order of orders) {
      expect(collectBodyOrderDefects(text.replace(order, ''), orders)).toContain(`missing agent order: ${order}`)
    }
  })
})
