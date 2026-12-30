import { describe, expect, it } from 'vitest'
import { compiledBuilds, resolveAgentSource } from '../helpers.js'
import type { Build } from '../helpers.js'

interface DuplicateOrder {
  readonly removed: string
  readonly body: readonly string[]
}

interface SpawnSpec {
  readonly command: string
  readonly agent: string
  readonly handAuthored?: true
  readonly kept: readonly string[]
  readonly closesWith?: string
  readonly duplicates: readonly DuplicateOrder[]
}

const TASK_AND_FILES = ['"TASK_DESCRIPTION: {task_description}', 'FILES_CHANGED: {files_changed}']
const FEATURE_SKILL = '  - devflow:apply-feature-knowledge'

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
    kept: TASK_AND_FILES,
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
        removed: 'Follow devflow:apply-feature-knowledge for FEATURE_KNOWLEDGE. Skip if (none).',
        body: [FEATURE_SKILL,
          '- **FEATURE_KNOWLEDGE** (optional): Rules bullets and KB path, no heading index. Check each bullet against the changes. Follow `devflow:apply-feature-knowledge`.',
        ],
      },
    ],
  },
  {
    command: 'bug-analysis', agent: 'Debug',
    kept: [],
    duplicates: [{ removed: 'Follow devflow:apply-feature-knowledge for FEATURE_KNOWLEDGE.', body: [FEATURE_SKILL] }],
  },
]

function spawnBodies(text: string, spec: SpawnSpec): string[] {
  const isCall = (line: string) => line.startsWith(`Agent(subagent_type="${spec.agent}"`) && line.endsWith('):')
  return text.split('\n').flatMap((line, index, lines) => isCall(line)
    ? [lines.slice(index + 1).join('\n').split(/\n(?:\n|```)/, 1)[0] ?? ''] : [])
}

function collectSpawnDefects(spawn: string, spec: SpawnSpec): string[] {
  const lines = spawn.split('\n')
  const defects = spec.kept.flatMap(line => lines.includes(line) ? [] : [`missing kept line: ${line}`])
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
  it.each(compiledBuilds('commands', spec.command))('$label keeps the required spawn lines without duplicate orders', ({ text }) => {
    const spawns = spawnBodies(text, spec)
    expect(spawns).toHaveLength(1)
    const [spawn = ''] = spawns
    expect(spawn).not.toBe('')
    expect(collectSpawnDefects(spawn, spec)).toEqual([])

    const firstLineEnd = spawn.indexOf('\n') + 1
    const insertLine = (line: string) => `${spawn.slice(0, firstLineEnd)}${line}\n${spawn.slice(firstLineEnd)}`
    for (const { removed } of spec.duplicates) {
      expect(collectSpawnDefects(insertLine(removed), spec)).toContain(`duplicate spawn order: ${removed}`)
    }
    for (const line of spec.kept) {
      expect(collectSpawnDefects(spawn.replace(line, ''), spec)).toContain(`missing kept line: ${line}`)
    }
    if (spec.closesWith) {
      expect(collectSpawnDefects(spawn.replace(`${spec.closesWith}"`, spec.closesWith), spec))
        .toContain(`expected the closing quote after: ${spec.closesWith}`)
    }
  })

  const name = spec.agent.toLowerCase()
  const builds: Build[] = spec.handAuthored
    ? [{ label: spec.agent, key: 'on', text: resolveAgentSource(name).content }]
    : compiledBuilds('agents', name)

  it.each(builds)('$label carries each order in its body', ({ text }) => {
    expect(text).toContain(`# ${spec.agent} Agent`)
    const orders = spec.duplicates.flatMap(duplicate => duplicate.body)
    expect(orders.length).toBeGreaterThan(0)
    expect(collectBodyOrderDefects(text, orders)).toEqual([])
    for (const order of orders) {
      expect(collectBodyOrderDefects(text.replace(order, ''), orders)).toContain(`missing agent order: ${order}`)
    }
  })
})
