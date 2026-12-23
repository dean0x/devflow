import { describe, expect, it } from 'vitest'
import { variantArm } from '../../src/core/curation-variants.js'
import { collectUnfencedLines, compiledBuilds, parseFences, resolveAgentSource } from '../helpers.js'
import type { Build } from '../helpers.js'

interface SpawnLine {
  readonly text: string
  readonly curationOnly?: true
}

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

const TASK_AND_FILES = [
  { text: '"TASK_DESCRIPTION: {task_description}' },
  { text: 'FILES_CHANGED: {files_changed}' },
]

const SPAWNS: readonly SpawnSpec[] = [
  {
    command: 'self-review', agent: 'Polish', handAuthored: true,
    kept: TASK_AND_FILES,
    closesWith: 'Commit any improvements with a conventional-commit message.',
    duplicates: [{
      removed: 'Polish and refine the code for clarity and consistency while preserving functionality.',
      body: [{ text: 'You refine recently changed code for clarity, consistency and maintainability, and keep its behavior exactly.' }],
    }],
  },
  {
    command: 'self-review', agent: 'Harden',
    kept: [...TASK_AND_FILES, { text: 'DECISIONS_CONTEXT: {decisions_context}', curationOnly: true }],
    closesWith: 'FEATURE_KNOWLEDGE: {feature_knowledge_rules}',
    duplicates: [
      {
        removed: 'Evaluate against 9-pillar framework. Fix P0/P1 issues. Return structured report.',
        body: [
          { text: '  - devflow:quality-gates' },
          { text: '2. Check all P0 pillars.' },
          { text: '3. Check all P1 pillars. Check P2 and fix if straightforward.' },
          { text: 'FIXED if you committed fixes and none of P0 or P1 remain' },
          { text: '## Self-Review Report\n\n### Status: PASS | FIXED | BLOCKED' },
        ],
      },
      {
        removed: 'Follow devflow:apply-decisions to scan DECISIONS_CONTEXT and Read full ADR/PF bodies on demand. Skip if (none).',
        body: [
          { text: 'Use `devflow:apply-decisions` to Read full bodies on demand.', curationOnly: true },
          { text: 'Skip when `DECISIONS_CONTEXT` is empty or `(none)`.', curationOnly: true },
        ],
      },
      {
        removed: 'Follow devflow:apply-feature-knowledge for FEATURE_KNOWLEDGE. Skip if (none).',
        body: [
          { text: '  - devflow:apply-feature-knowledge' },
          { text: '- **FEATURE_KNOWLEDGE** (optional): Rules bullets and KB path, no heading index. Check each bullet against the changes. Follow `devflow:apply-feature-knowledge`.' },
        ],
      },
    ],
  },
  {
    command: 'bug-analysis', agent: 'Debug',
    kept: [
      { text: 'FEATURE_KNOWLEDGE: {FEATURE_KNOWLEDGE}' },
      { text: 'PR_DESCRIPTION: {PR_DESCRIPTION}' },
      { text: 'OUTPUT_PATH: {ANALYSIS_DIR}/{focus}.md' },
      { text: 'Follow devflow:apply-decisions to Read full ADR/PF bodies on demand.', curationOnly: true },
    ],
    closesWith: 'IMPORTANT: Write the report to OUTPUT_PATH using the Write tool',
    duplicates: [{
      removed: 'Follow devflow:apply-feature-knowledge for FEATURE_KNOWLEDGE.',
      body: [
        { text: '  - devflow:apply-feature-knowledge' },
        { text: '- **FEATURE_KNOWLEDGE** (optional): Per KB, the Rules bullets most relevant to the diff, the KB path and a heading index; read a section on demand. Follow `devflow:apply-feature-knowledge`.' },
      ],
    }],
  },
  {
    command: 'resolve', agent: 'Triage',
    kept: [
      { text: '"ISSUES: {all_issues}' },
      { text: 'DIFF_FILES: {diff_files}' },
      { text: 'WORKTREE_PATH: {worktree_path}  (omit if cwd)' },
      { text: 'DECISIONS_CONTEXT: {decisions_context}', curationOnly: true },
      { text: 'FEATURE_KNOWLEDGE: {feature_knowledge}' },
    ],
    duplicates: [
      {
        removed: 'Follow devflow:apply-decisions to Read full ADR/PF bodies on demand.',
        body: [{ text: 'Use `devflow:apply-decisions` to Read full bodies on demand.', curationOnly: true }],
      },
      {
        removed: 'Follow devflow:apply-feature-knowledge for FEATURE_KNOWLEDGE.',
        body: [
          { text: '  - devflow:apply-feature-knowledge' },
          { text: '- **FEATURE_KNOWLEDGE** (optional): Per KB, the Rules bullets most relevant to the issues, the KB path and a heading index; read a section on demand. Follow `devflow:apply-feature-knowledge`.' },
        ],
      },
    ],
  },
]

function applies(line: SpawnLine, key: Build['key']): boolean {
  return !line.curationOnly || variantArm(key, 'curation') === 'on'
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
  const defects = spec.kept.flatMap(line => {
    if (applies(line, key) === lines.includes(line.text)) return []
    return [`${applies(line, key) ? 'missing' : 'unexpected'} kept line: ${line.text}`]
  })
  if (spec.closesWith && !spawn.endsWith(`\n${spec.closesWith}"`)) defects.push(`expected the closing quote after: ${spec.closesWith}`)
  for (const { removed } of spec.duplicates) {
    if (lines.some(line => line === removed || line === `${removed}"`)) defects.push(`duplicate spawn order: ${removed}`)
  }
  return defects
}

function collectBodyOrderDefects(text: string, orders: readonly SpawnLine[], key: Build['key']): string[] {
  return orders.filter(line => applies(line, key) && !text.includes(line.text))
    .map(line => `missing agent order: ${line.text}`)
}

describe.each(SPAWNS)('/$command → $agent', spec => {
  it.each(compiledBuilds('commands', spec.command))('$label keeps the required spawn lines without duplicate orders', ({ key, text }) => {
    const spawns = spawnBodies(text, spec)
    expect(spawns).toHaveLength(1)
    const [spawn = ''] = spawns
    expect(spawn).not.toBe('')
    expect(collectSpawnDefects(spawn, spec, key)).toEqual([])

    const insertLine = (line: string) => spawn.replace('\n', `\n${line}\n`)
    for (const { removed } of spec.duplicates) {
      expect(collectSpawnDefects(insertLine(removed), spec, key)).toContain(`duplicate spawn order: ${removed}`)
    }
    for (const line of spec.kept) {
      const expected = applies(line, key)
      const bad = expected ? spawn.replace(line.text, '') : insertLine(line.text)
      expect(collectSpawnDefects(bad, spec, key)).toContain(`${expected ? 'missing' : 'unexpected'} kept line: ${line.text}`)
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
    const orders = spec.duplicates.flatMap(duplicate => duplicate.body).filter(line => applies(line, key))
    expect(orders.length).toBeGreaterThan(0)
    expect(collectBodyOrderDefects(text, orders, key)).toEqual([])
    for (const { text: order } of orders) {
      expect(collectBodyOrderDefects(text.replace(order, ''), orders, key)).toContain(`missing agent order: ${order}`)
    }
  })
})
