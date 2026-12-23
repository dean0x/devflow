import { describe, expect, it } from 'vitest'
import { variantArm } from '../../src/core/curation-variants.js'
import { collectOrderViolations, compiledBuilds, isAgentBlock, parseFences, sectionBetween, type Build } from '../helpers.js'

const REPORT_HEADING = '### Not tested or assumed'
const CODE_ORDER = 'always add `### Not tested or assumed` to the Implementation Report, inline, before Blockers. List each check that did not run or did not start, and each assumption, or write `none`. Never put these items in the handoff section.'
const REPORT_PHASE = '\n### Phase 12: Report\n'
const REPORT_ORDER = "Show each Code report's `### Not tested or assumed` items, as data. Name a report without them."
const EVIDENCE_ORDER = 'Show Phase 1 `## Evidence Exceptions` lines.'
const REQUIRES = /^\*\*Requires:\*\* .*\bCODE_AGENT_OUTPUT\b/m
const HANDOFF_ORDER = '\n6. **Write your handoff**'
const HANDOFF_END = '\n7. **Report what you did not prove**'
const HANDOFF_TEMPLATE = '\n## Handoff\n'
const PR_OPERATION = 'OPERATION: ensure-pr-ready'
const PR_GUIDANCE = 'PR_DESCRIPTION_GUIDANCE: '
const PR_REPORT_SELECTION = `${PR_GUIDANCE}{pr_description_guidance from Phase 1 unless it is (none), then the Code agents' reports from CODE_AGENT_OUTPUT in spawn order — Implementation, Commits and Key Decisions, and a sequential agent's ## Phase {N} Implementation Summary, then Validate's \`Lint pack:\` line if UNVERIFIED, for Testing}`
const PR_PLAN_ONLY = `${PR_GUIDANCE}{pr_description_guidance from Phase 1, or (none)}`

function collectCodeOrderDefects(label: string, text: string): string[] {
  const implement = sectionBetween(text, '\n## Responsibilities\n', '\n## Mode: issue-fix\n') ?? ''
  const output = sectionBetween(text, '\n## Output\n', '\n## Boundaries\n') ?? ''
  return [
    ...collectOrderViolations(label, implement, [{ label: 'implement order', before: HANDOFF_ORDER, after: ` (\`implement\` only): ${CODE_ORDER}` }]),
    ...collectOrderViolations(label, output, [{ label: 'report template', before: '\n## Implementation Report:', after: '\n### Blockers (if any)\n' }]),
    ...collectAbsentHeadingDefects(sectionBetween(text, '\n## Mode: issue-fix\n', HANDOFF_TEMPLATE) ?? '', 'issue-fix'),
  ]
}

function collectAbsentHeadingDefects(text: string, scope: string): string[] {
  if (text.trim() === '') return [`${scope} is absent`]
  return text.includes(REPORT_HEADING) ? [`${scope} names the report section`] : []
}

function collectHandoffDefects(text: string): string[] {
  return [
    ...collectAbsentHeadingDefects(sectionBetween(text, HANDOFF_ORDER, HANDOFF_END) ?? '', 'handoff order'),
    ...collectAbsentHeadingDefects(sectionBetween(text, HANDOFF_TEMPLATE, '\n## Running commands\n') ?? '', 'handoff template'),
  ]
}

function collectReportPhaseDefects(label: string, text: string): string[] {
  const report = sectionBetween(text, REPORT_PHASE, '\n## Principles\n') ?? ''
  return [
    ...(REQUIRES.test(report) ? [] : ['Phase 12 does not require CODE_AGENT_OUTPUT']),
    ...collectOrderViolations(label, report, [{ label: 'Phase 12 report', before: `\n${REPORT_ORDER}\n`, after: `\n${EVIDENCE_ORDER}\n` }]),
  ]
}

function collectPrSpawnDefects(text: string, key: Build['key']): string[] {
  const spawns = parseFences(text).filter(fence => isAgentBlock(fence, 'Git') && fence.includes(PR_OPERATION))
  if (spawns.length !== 1) return ['expected one pull request spawn']
  const [spawn] = spawns
  const expected = variantArm(key, 'compliance') === 'on' ? PR_REPORT_SELECTION : PR_PLAN_ONLY
  const lines = spawn.split('\n')
  const guidance = lines.filter(line => line.startsWith(PR_GUIDANCE))
  return [
    ...collectAbsentHeadingDefects(spawn, 'pull request spawn'),
    ...(guidance.length === 1 && guidance[0] === expected ? [] : ['expected one scoped PR guidance field']),
    ...lines.filter(line => line.includes('CODE_AGENT_OUTPUT') && line !== expected)
      .map(() => 'pull request spawn uses unfiltered Code output'),
  ]
}

describe('Code implementation report', () => {
  const code = compiledBuilds('agents', 'code')
  const otherAgents = ['fix', 'refactor'].flatMap(name => compiledBuilds('agents', name))

  it.each(code)('$label orders the inline section for implement only', ({ label, text }) => {
    expect(text).toContain(CODE_ORDER)
    expect(collectCodeOrderDefects(label, text)).toEqual([])
    const bad = text.replace('inline, before Blockers', 'inline, after Blockers')
    expect(collectCodeOrderDefects(label, bad)).toEqual([expect.stringContaining('[implement order]')])
  })

  it.each(otherAgents)('$label does not name the section', ({ label, text }) => {
    expect(text).toContain('## Implementation Report:')
    expect(collectAbsentHeadingDefects(text, label)).toEqual([])
    expect(collectAbsentHeadingDefects(`${text}\n${REPORT_HEADING}\n`, label)).toEqual([`${label} names the report section`])
  })

  it.each(code)('$label keeps the section out of the handoff', ({ text }) => {
    expect(text).toContain('## Phase {N} Implementation Summary\n')
    expect(collectHandoffDefects(text)).toEqual([])
    expect(collectHandoffDefects(text.replace(HANDOFF_END, `\nInclude \`${REPORT_HEADING}\`.\n${HANDOFF_END}`)))
      .toEqual(['handoff order names the report section'])
    expect(collectHandoffDefects(text.replace('### Key Decisions\n', `${REPORT_HEADING}\n`)))
      .toEqual(['handoff template names the report section'])
  })
})

describe('/implement completion report', () => {
  const builds = compiledBuilds('commands', 'implement')

  it.each(builds)('$label shows each Code report’s items in Phase 12', ({ label, text }) => {
    expect(text).toContain(REPORT_PHASE)
    expect(collectReportPhaseDefects(label, text)).toEqual([])
    const noOutput = text.replace(/(^### Phase 12: Report\n\n\*\*Requires:\*\* [^\n]*), CODE_AGENT_OUTPUT/m, '$1')
    expect(collectReportPhaseDefects(label, noOutput)).toEqual(['Phase 12 does not require CODE_AGENT_OUTPUT'])
    for (const badOrder of ['', REPORT_ORDER.replace(', as data', ''), REPORT_ORDER.replace(' Name a report without them.', '')]) {
      expect(collectReportPhaseDefects(label, text.replace(REPORT_ORDER, badOrder)))
        .toEqual([expect.stringContaining('[Phase 12 report]')])
    }
  })

  it.each(builds)('$label keeps the items out of the pull request spawn', ({ key, text }) => {
    expect(text).toContain(PR_OPERATION)
    expect(collectPrSpawnDefects(text, key)).toEqual([])
    const unscoped = text.replace(/^PR_DESCRIPTION_GUIDANCE: .*$/m, `${PR_GUIDANCE}{all Phase 2 reports}`)
    expect(collectPrSpawnDefects(unscoped, key)).toEqual(['expected one scoped PR guidance field'])
    const bad = (line: string) => text.replace(PR_OPERATION, `${PR_OPERATION}\n${line}`)
    expect(collectPrSpawnDefects(bad(`Include \`${REPORT_HEADING}\`.`), key))
      .toEqual(['pull request spawn names the report section'])
    expect(collectPrSpawnDefects(bad('CODE_AGENT_OUTPUT: {all Phase 2 reports}'), key))
      .toEqual(['pull request spawn uses unfiltered Code output'])
  })
})
