import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import data from './fixtures/context-budget-scenario.json' with { type: 'json' }

const script = new URL('../scripts/context-budget.ts', import.meta.url)
const before = new URL('./fixtures/context-budget-before.md', import.meta.url)
const commands = ['implement', 'code-review', 'resolve', 'plan']

function runBudget(args: string[] = []) {
  return spawnSync(process.execPath, ['--import', 'tsx', script.pathname, ...args], {
    encoding: 'utf-8',
  })
}

function totals(table: string): Map<string, number> {
  const result = new Map<string, number>()
  for (const [, command, rows] of table.matchAll(/^### \/([^\n]+)\n([\s\S]*?)(?=^### |(?![\s\S]))/gm)) {
    for (const [, name, bytes] of rows.matchAll(/^\| Total \| ([^|]+) \| — \| ([0-9]+) \|/gm)) {
      result.set(`${command} / ${name}`, Number(bytes))
    }
  }
  return result
}

const floors = [
  ['implement', 'small', 15],
  ['implement', 'large, with Overview', 30],
  ['plan', 'small', 11],
  ['plan', 'large', 30],
  ['code-review', '8 focuses', 10],
  ['resolve', 'lean, 3 focuses', 10],
] as const

const baseline = totals(readFileSync(before, 'utf-8'))
const currentRun = runBudget(['--current-only'])
const current = totals(currentRun.stdout)

describe('static context budget', () => {
  it.each(floors)('/%s, %s saves at least %i percent', (command, scenario, floor) => {
    expect(currentRun.status, currentRun.stderr).toBe(0)
    const key = `${command} / ${scenario}`
    const baseBytes = baseline.get(key) ?? 0
    const currentBytes = current.get(key) ?? 0
    expect(baseBytes, key).toBeGreaterThan(0)
    expect(currentBytes, key).toBeGreaterThan(0)
    const savedPercent = 100 * (baseBytes - currentBytes) / baseBytes
    expect(savedPercent, `${key}: ${baseBytes} → ${currentBytes} B`).toBeGreaterThanOrEqual(floor)
  })

  it('separates the eligible large plan from the legacy whole Read', () => {
    expect(currentRun.status, currentRun.stderr).toBe(0)
    expect(baseline.get('implement / large, with Overview')).toBe(234259)
    expect(currentRun.stdout).toContain('| Plan (large, legacy) | file read | 104098 | whole |')
    expect(currentRun.stdout).toContain('| Plan Overview (large, with Overview) | file read | 3931 | range: Read each present range once | 93283 |')
    const legacy = current.get('implement / large, legacy') ?? 0
    expect(legacy).toBeGreaterThan(104098)
    expect(current.get('implement / large, legacy, render counted')).toBe(legacy + 2 * 30615)
    expect(currentRun.stdout).not.toContain('| Evidence Test Plan (large) | Write payload |')
    expect(currentRun.stdout).not.toContain('| Test Plan paste (large) | prompt |')
  })

  it('charges each small plan range and carries earlier reads into its fallback', () => {
    expect(currentRun.status, currentRun.stderr).toBe(0)
    const { locate, prefix, sections, total } = data.artifacts.small
    const parts = [
      ['prefix', prefix], ['Problem Statement', sections['Problem Statement']],
      ['Acceptance Criteria', sections['Acceptance Criteria']], ['Subtask Breakdown', sections['Subtask Breakdown']],
      ['PR Description Guidance', sections['PR Description Guidance']],
    ] as const
    let fallback = total.bytes + locate.bytes
    const rows = currentRun.stdout.split('\n').filter(line => line.includes('(small) | file read |'))
    expect(rows).toHaveLength(parts.length)
    for (const [i, [part, size]] of parts.entries()) {
      fallback += size.bytes
      expect(rows[i]).toContain(`| Plan ${part} (small) | file read | ${size.bytes} |`)
      expect(rows[i]).toMatch(new RegExp(`\\| ${fallback} \\|$`))
    }
  })

  it('counts the seed, measured lean locator, guidance, and single plan Write', () => {
    expect(currentRun.status, currentRun.stderr).toBe(0)
    expect(currentRun.stdout).toContain('| Evidence seed call | prompt | 560 |')
    expect(currentRun.stdout).toContain('| Evidence seed reply | locator output | 84 |')
    expect(currentRun.stdout).toContain('| Review anchors (lean) | locator output | 5310 |')
    expect(currentRun.stdout).toContain('| PR guidance | file read | 1117 | range:')
    expect(currentRun.stdout).toContain('| Final DRAFT artifact (large) | Write payload | 104098 |')
    expect(currentRun.stdout).toContain('| Approve artifact (large) | Edit payload | 90 |')
    expect(currentRun.stdout).not.toContain('| Temporary Test Plan (large) |')
    expect(currentRun.stdout).not.toContain('| Temporary artifact (large) |')
  })
  it('prints a frozen before table and a table from the current build for each command', () => {
    const run = runBudget()
    expect(run.stdout).toContain('## Current build')
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain(readFileSync(before, 'utf-8'))
    for (const command of commands) {
      expect(run.stdout.match(new RegExp(`^### /${command}$`, 'gm'))).toHaveLength(2)
      const body = readFileSync(new URL(`../dist/commands/${command}.md`, import.meta.url))
      expect(run.stdout.split('## Current build')[1]).toContain(`| /${command} body | command body | ${body.length} |`)
    }
    expect(run.stdout).toContain('| Phase | Item | Kind | Bytes | Bound | Fallback |')
  })

  it('charges copies of content as separate main-session entries', () => {
    const stdout = readFileSync(before, 'utf-8')
    expect(stdout).toContain('| Evidence Test Plan (large) | Write payload | 30561 |')
    expect(stdout).toContain('| Test Plan paste (large) | prompt | 30561 |')
    expect(stdout).toContain('| Render stdout (large) | agent reply | 30615 |')
    expect(stdout).toContain('| Git render paste (large) | prompt | 30615 |')
    expect(stdout).toContain('| PR body | file read | 1262 |')
    expect(stdout).toContain('| PR body paste | prompt | 1262 |')
    expect(stdout).toContain('| Known limits paste | prompt | 12 |')
    expect(stdout).toContain('| Final artifact (large) | Write payload | 104098 |')
    expect(stdout).toContain('| Decisions slices | prompt |')
    expect(stdout).toContain('| Pasted replies | prompt |')
    expect(stdout).toContain('| Focus spawn payloads (8) | prompt |')
  })

  it('charges the locate and ranges before the whole-file fallback', () => {
    const { stdout } = runBudget(['--current-only'])
    expect(stdout).toContain('| Rules locate | locator output | 1000 | whole |')
    expect(stdout).toContain('| Rules range 1 | file read | 5408 | range: Read the `## Rules` range | 32321 |')
    expect(stdout).toContain('| Rules range 2 | file read | 4157 | range: Read the `## Rules` range | 26143 |')
    expect(stdout).toContain('| Rules range 3 | file read | 9841 | range: Read the `## Rules` range | 55730 |')
  })

  it('holds numeric UTF-8 estimates and measured section intervals', () => {
    function checkNumbers(value: unknown): number {
      if (typeof value === 'number') {
        expect(Number.isSafeInteger(value) && value >= 0).toBe(true)
        return 0
      }
      expect(value).not.toBeNull()
      expect(typeof value).toBe('object')
      if (typeof value !== 'object' || value === null) return 0
      if ('bytes' in value) {
        expect(typeof value.est4).toBe('number')
        expect(value.est4).toBeGreaterThanOrEqual(value.bytes as number)
      }
      return Number('bytes' in value) + Object.values(value).reduce((count, child) => count + checkNumbers(child), 0)
    }
    expect(checkNumbers(data)).toBeGreaterThan(50)
    for (const [artifact, length] of [
      [data.artifacts.small, 24595],
      [data.artifacts.large, 104098],
      [data.artifacts.overview, 88711],
    ] as const) {
      const sections = Object.values(artifact.sections)
      expect(sections.length).toBeGreaterThan(0)
      expect(artifact.total.bytes).toBe(length)
      expect(artifact.prefix.bytes + sections.reduce((sum, part) => sum + part.bytes, 0)).toBe(length)
      let previousEnd = artifact.prefix.end
      for (const { start, end } of sections) {
        expect(start).toBe(previousEnd + 1)
        expect(end).toBeGreaterThanOrEqual(start)
        expect(end).toBeLessThanOrEqual(artifact.lines)
        previousEnd = end
      }
      expect(previousEnd).toBe(artifact.lines)
    }
    expect(data.reviewSets.lean.reports.map(report => report.bytes)).toEqual([5119, 12499, 5163])
    expect(data.reviewSets.median.reports).toHaveLength(10)
    expect(data.reviewSets.median.reports.reduce((sum, report) => sum + report.bytes, 0)).toBe(82837)
  })
})
