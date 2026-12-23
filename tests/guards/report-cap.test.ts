/**
 * Report-cap guard (D-REPORT-CAP).
 *
 * An agent's final message is read by the orchestrator that spawned it, and every
 * token of it stays in that orchestrator's context for the rest of the run. Each
 * roster agent's Output section ends with a `Report cap:` line. Report agents
 * return the complete report without a cap or a file. For other agents the line
 * sets a token limit and names its exempt fields and where longer material goes.
 *
 * An exempt field is one a command or test parses, or an orchestrator passes to
 * another agent. Moving it to a file would break its reader, so it stays inline in
 * full and is never truncated. The exempt sets were taken from the commands that
 * spawn each agent, not from the agent's own template; the table in this file is
 * the record of what each line must name.
 *
 * The roster is DERIVED from DEVFLOW_PLUGINS, never listed here, so a new agent
 * without a cap line fails the guard instead of slipping past a stale list.
 * Two agents are excluded, each by name and for a stated reason: `curate` and
 * `setup` are spawned by the session-start hook and are never roster members of a
 * command or workflow. `git` was a third until the Git agent split (#425) gave it
 * an `## Output` section that ends in a cap line and paid for it out of that
 * split's byte cut; its per-operation Output templates stay where they are.
 *
 * Sections are read fence-aware: the Design, Review and Debug templates carry
 * `## ` lines inside fenced blocks, and those are template payload, not section
 * boundaries. A section ends at the next UNFENCED `## ` heading.
 *
 * Every arm runs through a named collector, and the known-bad probes feed the same
 * collectors synthetic agents, so a collector that stopped seeing defects fails its
 * own probe instead of passing the guard vacuously.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { createRequire } from 'module'
import * as path from 'path'
import { isScalar, isSeq, parseDocument } from 'yaml'
import {
  ROOT, collectUnfencedH2, compiledBuilds, parseFences, readAgentReference,
  resolveAgentSource, seedOnce, splitFrontmatter, walkFiles,
} from '../helpers.js'
import { DEVFLOW_PLUGINS } from '../../src/core/plugins.js'

interface ReportFormat {
  readonly start: readonly (string | RegExp)[]
  readonly end: string
}

const REPORT_AGENTS = ['review', 'debug', 'research', 'synthesize'] as const
type ReportAgent = typeof REPORT_AGENTS[number]

interface ReportScript {
  readonly REPORT_FORMATS: Readonly<
    Record<'review' | 'bug-analysis', ReportFormat>
    & { research: Readonly<Record<string, ReportFormat>> }
  >
}

const { REPORT_FORMATS } = createRequire(import.meta.url)(
  path.join(ROOT, 'src', 'assets', 'scripts', 'plan-files.cjs'),
) as ReportScript

const UNCAPPED_REPORTS = new Set<string>(REPORT_AGENTS)
const NO_REPORT_FILE = new Set<string>(['knowledge', ...REPORT_AGENTS])

/** Agents outside the roster, with the reason each is out. */
const EXCLUDED: Readonly<Record<string, string>> = {
  curate: 'hook-spawned by the session-start curation directive, never a roster member',
  setup: 'hook-spawned by the session-start tracker-setup directive, never a roster member',
}

/** The Output heading each agent uses when it is not `## Output`. */
const OUTPUT_HEADING: Readonly<Record<string, string>> = { research: '## Output Format' }

/**
 * What each agent's cap line must name. Substrings of the line, taken from the
 * fields the spawning commands parse or hand on (see the header).
 */
const EXEMPT_MARKERS: Readonly<Record<string, readonly string[]>> = {
  code: ['`## Verification` block'],
  // D-CODE-VARIANTS: the variants share Code's Output section from one partial, so they name the same exempt fields.
  fix: ['`## Verification` block'],
  refactor: ['`## Verification` block'],
  validate: ['`HEAD:` line', '`Passed alone:` line', '| Command | Status | Exit | Duration |', '`Lint pack:` line', '30 lines per failing command'],
  // `### Blockers` carries the cause and log path that /implement reports when the Test agent reports BLOCKED.
  test: ['Deferred TPs:', '### Test Plan Evidence', '| ID | TP | Type |', '### Blockers', '### Evidence Log'],
  harden: ['`### Status` line'],
  polish: ['completion status', 'commits'],
  evaluate: ['`### Status` line', '`### Misalignments Found`'],
  design: ['`## Findings` list'],
  // D-DESIGN-VARIANTS: Architect shares Design's Output section from one partial, so it names the same exempt field.
  architect: ['`## Findings` list'],
  skim: ['`### Relevant Files for Task`'],
  explore: [],
  plan: [],
  knowledge: ['`KB_*` status block'],
  review: [],
  debug: [],
  research: [],
  triage: ['whole ledger'],
  synthesize: [],
  track: [
    '`TRACEABILITY: DEGRADED ({reason})`',
    '`**Status**:`',
    '`### Status:`',
    '`### TRACE_MAP`',
    'issue references',
    '`<untrusted-issue-body>`',
    'acceptance criteria',
    '`- **Issue ID**:`',
    '`- **PR link line**:`',
    '`- **Issue type**:`',
    '`- **Issue slug**:`',
    '`issueId`',
    '`prLinkLine`',
    '`SCRUB:`',
    '`SECRET-EXPOSED:`',
  ],
  // The fields the commands parse from Git's per-operation templates, the ones the
  // Git agent split's sweep found beyond the ticket's list included: resolve-review-threads'
  // `### Status:` and `THREAD_MAP`, the validate-branch and ensure-pr-ready returns,
  // check-merge-readiness' `- Test plan:` line, the `cannot push to fork` degradation
  // that sets `fork_no_push`, and the wave-2 merge and undo returns. check-ci-status'
  // `**Status**:` is exempt as the enum `ci-wait.cjs` is pinned to, not as a field a
  // command reads.
  git: [
    '`TRACEABILITY: DEGRADED ({reason})`',
    '`cannot push to fork`',
    '`**Status**:`',
    '`### Status:`',
    '`**Publication**:`',
    '`- Test plan:`',
    '`ci-wait.cjs`',
    '`THREAD_MAP`',
    '`**PR**: #{number}`',
    '`- **Branch name**:`',
    '`## PR Evidence`',
    '`branch`',
    '`base_branch`',
    '`base_ref`',
    '`branch_slug`',
    '`pr_number`',
    '`review_count`',
    '`diff_files`',
    '`merged`',
    '`mergeSha`',
    '`treeEqual`',
    '`undone`',
  ],
}

/** What every capped agent's line states. */
const COMMON_CLAUSES: readonly string[] = [
  'about 1,500 tokens',
  'Exempt',
]

/** The roster: every plugin-declared agent that is not excluded, each once. */
function rosterOf(plugins: ReadonlyArray<{ agents: readonly string[] }>): string[] {
  const names = new Set<string>()
  for (const plugin of plugins) for (const agent of plugin.agents) names.add(agent)
  return [...names].filter(name => !(name in EXCLUDED))
}

/**
 * An agent's output section: from its heading to the next UNFENCED `## ` heading
 * (or the end), or null when the heading is absent.
 */
function outputSection(content: string, heading: string): string | null {
  const headings = collectUnfencedH2(content)
  const at = headings.findIndex(h => h.text === heading)
  if (at === -1) return null
  const end = at + 1 < headings.length ? headings[at + 1].index : content.length
  return content.slice(headings[at].index, end)
}

/** Named collector: how an agent's output section fails to end in a conforming cap line. */
function collectCapDefects(name: string, content: string): string[] {
  const heading = OUTPUT_HEADING[name] ?? '## Output'
  const section = outputSection(content, heading)
  if (section === null) return [`${name}: no "${heading}" section`]
  const lines = section.split('\n').filter(l => l.trim() !== '')
  const last = lines[lines.length - 1] ?? ''
  if (!last.startsWith('Report cap:')) return [`${name}: the "${heading}" section does not end with a "Report cap:" line`]
  const defects: string[] = []
  const fileClauses = NO_REPORT_FILE.has(name) ? ['No report file.'] : ['`mktemp', 'gives its path']
  const capClauses = UNCAPPED_REPORTS.has(name) ? ['Report cap: none.'] : COMMON_CLAUSES
  for (const clause of [...capClauses, ...fileClauses]) {
    if (!last.includes(clause)) defects.push(`${name}: the cap line lacks "${clause}"`)
  }
  if (NO_REPORT_FILE.has(name) && last.includes('`mktemp')) defects.push(`${name}: the cap line permits a report file`)
  for (const marker of EXEMPT_MARKERS[name] ?? []) {
    if (!last.includes(marker)) defects.push(`${name}: the cap line does not name its exempt field "${marker}"`)
  }
  return defects
}

function restrictsFileTools(name: ReportAgent, content: string): boolean {
  const split = splitFrontmatter(content)
  if (!split) return false
  const doc = parseDocument(split.inner)
  if (doc.errors.length > 0) return false
  const deny = name === 'research'
  const list = doc.get(deny ? 'disallowedTools' : 'tools')
  if (!isSeq(list) || list.items.length === 0 || doc.has(deny ? 'tools' : 'disallowedTools')) return false
  const tools = list.items.flatMap(item => isScalar(item) && typeof item.value === 'string' ? [item.value] : [])
  return tools.length === list.items.length && ['Write', 'Edit'].every(tool =>
    deny ? tools.includes(tool) : !tools.some(entry => entry === tool || entry.startsWith(`${tool}(`)),
  )
}

function collectTemplateDefects(name: Exclude<ReportAgent, 'synthesize'>, section: string, body: string): string[] {
  const templates = parseFences(section)
  if (templates.length !== 1) return [`${name}: expected one report template`]
  const lines = templates[0].split('\n').slice(1, -1)
  const variants = name === 'research'
    ? Object.entries(REPORT_FORMATS.research)
    : [[name, REPORT_FORMATS[name === 'review' ? 'review' : 'bug-analysis']]] as const
  const defects: string[] = []
  for (const [kind, format] of variants) {
    const tier = body.split('\n').find(line => line.startsWith(`| \`${kind}\` |`))?.split('|')[3]?.trim()
    if ((name === 'research' && !tier) || !format.start.every((token, index) => {
      const line = (lines[index] ?? '').replace('{tier}', tier ?? '')
      return typeof token === 'string' ? line === token : token.test(line)
    })) defects.push(`${kind}: template starts with the wrong line`)
    if (lines.at(-1) !== format.end) defects.push(`${kind}: template ends with the wrong line`)
  }
  return defects
}

/** Check the report contract on the agent as installed, not on the MDS steering block. */
function collectReportDefects(name: ReportAgent, content: string): string[] {
  const defects = collectCapDefects(name, content)
  if (!restrictsFileTools(name, content)) defects.push(`${name}: file tools are not restricted`)
  const heading = OUTPUT_HEADING[name] ?? '## Output'
  const section = outputSection(content, heading)
  if (section === null) return defects
  if (/\b(?:Write tool|OUTPUT_PATH|output path|mkdir)\b/i.test(section)) {
    defects.push(`${name}: output still directs a file save`)
  }
  const capLine = section.trimEnd().split('\n').at(-1) ?? ''
  if (!/\bReturn the whole report\b[^.\n]*\bzero findings\b/.test(capLine)) {
    defects.push(`${name}: return the whole report even with zero findings`)
  }
  // Synthesize gets its report template from the selected mode reference.
  return name === 'synthesize' ? defects : [...defects, ...collectTemplateDefects(name, section, content)]
}

const roster = rosterOf(DEVFLOW_PLUGINS)

describe('D-REPORT-CAP: the report cap on the roster', () => {
  it('derives a roster of at least 21 agents from DEVFLOW_PLUGINS', () => {
    expect(roster.length).toBeGreaterThanOrEqual(21)
    expect(Object.keys(EXEMPT_MARKERS).sort(), 'every roster agent has an exempt-field record').toEqual([...roster].sort())
  })

  it('excludes curate and setup by name, each with a reason; git is on the roster', () => {
    expect(Object.keys(EXCLUDED).sort()).toEqual(['curate', 'setup'])
    expect(roster, 'the Git agent split removed git\'s exclusion').toContain('git')
    for (const [name, reason] of Object.entries(EXCLUDED)) {
      expect(reason.length, `${name} needs a stated reason`).toBeGreaterThan(20)
      expect(roster, `${name} is out of the roster`).not.toContain(name)
    }
  })

  it('every roster agent\'s output section ends with a conforming Report cap line', () => {
    for (const name of roster) expect(collectCapDefects(name, resolveAgentSource(name).content)).toEqual([])
  })

  it.each(REPORT_AGENTS)('%s returns the full report without a file in every build', name => {
    const builds = name === 'synthesize'
      ? [{ key: 'on', label: name, text: resolveAgentSource(name).content }]
      : compiledBuilds('agents', name)
    expect(builds.map(b => b.key)).toEqual(name === 'synthesize' ? ['on'] : ['on', 'curation-off'])
    expect(Object.keys(REPORT_FORMATS.research)).toHaveLength(5)
    for (const { label, text } of builds) expect(collectReportDefects(name, text), label).toEqual([])
  })

  it('Review states decision rules in findings and omits ledger IDs', () => {
    const review = compiledBuilds('agents', 'review')[0].text
    const scopesRuleToFindings = (text: string): boolean => /\bIn a finding, state[^.\n]*in words[^.\n]*never by its ID/.test(text)
    expect(scopesRuleToFindings(review)).toBe(true)
    expect(scopesRuleToFindings(seedOnce(review, 'In a finding, state', 'In every report, list'))).toBe(false)
  })

  it.each(['review', 'debug'])('%s reserves Confidence metadata for finding titles in both builds', name => {
    const rule = 'Write `Confidence: {n}%` once per finding, on its title line only, never in code blocks.'
    const builds = compiledBuilds('agents', name)
    expect(builds.map(build => build.key)).toEqual(['on', 'curation-off'])
    const hasRule = (text: string): boolean => (outputSection(text, '## Output') ?? '').includes(rule)
    for (const { label, text } of builds) {
      expect(hasRule(text), label).toBe(true)
      expect(hasRule(seedOnce(text, ', never in code blocks', '')), label).toBe(false)
    }
  })

  it('known-bad probes: a report loses its boundaries, gains a save instruction or gets a file tool', () => {
    const real = compiledBuilds('agents', 'review')[0].text
    const { end } = REPORT_FORMATS.review
    expect(collectReportDefects('review', seedOnce(real, '# {Focus} Review Report\n', '# Review\n')))
      .toEqual(['review: template starts with the wrong line'])
    expect(collectReportDefects('review', seedOnce(real, `${end}\n\`\`\``, `${end} \n\`\`\``)))
      .toEqual(['review: template ends with the wrong line'])
    expect(collectReportDefects('review', seedOnce(real, 'No report file.', 'Use the Write tool.')))
      .toEqual(['review: the cap line lacks "No report file."', 'review: output still directs a file save'])
    expect(collectReportDefects('review', seedOnce(real, 'Return the whole report, even with zero findings.', 'Return a short summary.')))
      .toEqual(['review: return the whole report even with zero findings'])
    expect(collectReportDefects('review', seedOnce(real, '  - Read\n', '  - Read\n  - Write\n')))
      .toEqual(['review: file tools are not restricted'])
  })

  it('known-bad probes: Research loses a deny entry or uses the wrong trust tier', () => {
    const real = compiledBuilds('agents', 'research')[0].text
    expect(collectReportDefects('research', seedOnce(real, '  - Edit\n', '')))
      .toEqual(['research: file tools are not restricted'])
    expect(collectReportDefects('research', seedOnce(real,
      '| `codebase` | `devflow:research-codebase` | trusted |',
      '| `codebase` | `devflow:research-codebase` | mixed |',
    ))).toEqual(['codebase: template starts with the wrong line'])
  })

  it('Evaluate keeps both design summary lines inline under the cap in the design-on build', () => {
    const defects = (text: string) => [
      'Design screens:', 'Design files not read:', 'Keep both design lines inline under the cap.',
    ].filter(marker => !text.includes(marker))
    const builds = compiledBuilds('agents', 'evaluate')
    expect(builds.map(b => b.key)).toEqual(['on', 'design-off'])
    const [on, off] = builds
    expect(collectCapDefects('evaluate', off.text)).toEqual([])
    expect(defects(on.text)).toEqual([])
    expect(defects(on.text.replace('Keep both design lines inline under the cap.', '')))
      .toEqual(['Keep both design lines inline under the cap.'])
  })

  it('synthesize.md has an Output heading before Principles, and its mode templates live in their references (D-MODE-BY-PATH)', () => {
    const headings = collectUnfencedH2(resolveAgentSource('synthesize').content).map(h => h.text)
    expect(headings.indexOf('## Output')).toBeGreaterThan(-1)
    expect(headings.indexOf('## Output')).toBe(headings.indexOf('## Principles') - 1)
    expect(headings.filter(h => h.startsWith('## Mode: ')), 'no mode section stays in the body').toEqual([])
    expect(
      collectUnfencedH2(readAgentReference('synthesize/exploration.md')).map(h => h.text),
      'the exploration template starts the exploration reference',
    ).toEqual(['## Mode: Exploration'])
  })

  it('the Output template in agent-design.md carries the same line', () => {
    const doc = readFileSync(path.join(ROOT, 'docs', 'reference', 'agent-design.md'), 'utf-8')
    const template = doc.slice(doc.indexOf('## Output\n[Simple structured report format]'))
    expect(template.split('\n')[2], 'the line follows the output placeholder').toMatch(/^Report cap: /)
  })

  it('git\'s Output section follows the operations table, precedes Principles, and ends in the cap line', () => {
    const git = resolveAgentSource('git').content
    const headings = collectUnfencedH2(git).map(h => h.text)
    const at = headings.indexOf('## Output')
    expect(at, 'git.md has an unfenced `## Output` heading').toBeGreaterThan(-1)
    // The agent body declares no operation (D-OP-ONE-REF): each operation's Output template is
    // in its own reference, and this section is the generic return that caps them all.
    expect(headings.filter(h => h.startsWith('## Operation: ')), 'no operation section in the agent body').toEqual([])
    expect(headings.indexOf('## Operations'), 'after the operations table').toBeLessThan(at)
    expect(headings[at + 1], 'before Principles').toBe('## Principles')
    expect(collectCapDefects('git', git)).toEqual([])
  })

  it('git: check-ci-status stays defined, and its Status line is exempt as the ci-wait enum, not as a field a command reads', () => {
    const git = resolveAgentSource('git').content
    expect(git, 'the operation is still routed').toMatch(/^\| `check-ci-status` \|/m)
    const capLine = git.split('\n').find(l => l.startsWith('Report cap:')) ?? ''
    expect(
      capLine,
      'the cap line must say why check-ci-status\'s `**Status**:` is exempt: `ci-wait.cjs` is pinned to its enum',
    ).toMatch(/check-ci-status's `\*\*Status\*\*:` being the enum `ci-wait\.cjs` is pinned to/)
    // No command spawns the operation, so the Status line cannot be a field a command reads.
    const commandsDir = path.join(ROOT, 'src', 'assets', 'commands')
    const spawners = walkFiles(commandsDir, f => f.endsWith('.mds'))
      .filter(f => readFileSync(f, 'utf-8').includes('OPERATION: check-ci-status'))
    expect(spawners.map(f => path.relative(commandsDir, f)), 'no command spawns check-ci-status').toEqual([])
  })

  it('known-bad probe: an agent without the line is reported', () => {
    const real = resolveAgentSource('validate').content
    const capLine = real.split('\n').find(l => l.startsWith('Report cap:'))
    expect(capLine, 'the seed must land').toBeDefined()
    const without = real.replace(`${capLine}\n`, '')
    expect(collectCapDefects('validate', without)).toEqual([
      'validate: the "## Output" section does not end with a "Report cap:" line',
    ])
  })

  it('known-bad probe: a cap line that drops its exempt fields or its path clause is reported', () => {
    const real = resolveAgentSource('test').content
    const dropped = real.replace('`### Test Plan Evidence`', '`### Plan`')
    expect(dropped, 'the seed must land').not.toBe(real)
    expect(collectCapDefects('test', dropped)).toContain(
      'test: the cap line does not name its exempt field "### Test Plan Evidence"',
    )
    const pathless = real.replace('gives its path', 'says nothing')
    expect(collectCapDefects('test', pathless)).toContain('test: the cap line lacks "gives its path"')
    const noBlockers = real.replace(', `### Failed Scenarios` and `### Blockers`.', ' and `### Failed Scenarios`.')
    expect(noBlockers, 'the Blockers seed must land').not.toBe(real)
    expect(collectCapDefects('test', noBlockers)).toEqual(['test: the cap line does not name its exempt field "### Blockers"'])
  })

  it('known-bad probe: the Knowledge report cannot write a separate file', () => {
    const real = resolveAgentSource('knowledge').content
    const changed = real.replace('No report file.', 'Put longer material in a `mktemp -d` folder.')
    expect(changed, 'the seed must land').not.toBe(real)
    expect(collectCapDefects('knowledge', changed)).toContain('knowledge: the cap line permits a report file')
  })

  it('known-bad probe: a validate cap line that drops the Passed alone line is reported', () => {
    const real = resolveAgentSource('validate').content
    const dropped = real.replace('`Passed alone:` line, ', '')
    expect(dropped, 'the seed must land').not.toBe(real)
    expect(collectCapDefects('validate', dropped)).toEqual([
      'validate: the cap line does not name its exempt field "`Passed alone:` line"',
    ])
  })

  it('known-bad probe: a ## line inside a fenced template is not a section boundary', () => {
    const cap = 'Report cap: none. No report file.'
    const fenced = `## Output\n\n\`\`\`markdown\n## Findings\n\`\`\`\n\n${cap}\n\n## Principles\n`
    expect(collectCapDefects('debug', fenced)).toEqual([])
    const naive = `## Output\n\n\`\`\`markdown\n## Findings\n${cap}\n\`\`\`\n\n## Principles\n`
    expect(collectCapDefects('debug', naive), 'a cap line inside the fence is not the last line').toEqual([
      'debug: the "## Output" section does not end with a "Report cap:" line',
    ])
  })

  it('known-bad probe: a git.md without its cap line, or with an exempt field dropped, is reported', () => {
    const real = resolveAgentSource('git').content
    const capLine = real.split('\n').find(l => l.startsWith('Report cap:'))
    expect(capLine, 'the seed must land').toBeDefined()
    expect(collectCapDefects('git', real.replace(`${capLine}\n`, ''))).toEqual([
      'git: the "## Output" section does not end with a "Report cap:" line',
    ])
    const dropped = real.replace(capLine!, capLine!.replace('`THREAD_MAP`', '`THREADS`'))
    expect(dropped, 'the seed must land').not.toBe(real)
    expect(collectCapDefects('git', dropped)).toContain('git: the cap line does not name its exempt field "`THREAD_MAP`"')
  })

  it('known-bad probe: a roster that gains an agent without a record is caught by the derivation', () => {
    const grown = rosterOf([...DEVFLOW_PLUGINS, { agents: ['newcomer'] }])
    expect(grown).toContain('newcomer')
    expect(Object.keys(EXEMPT_MARKERS)).not.toContain('newcomer')
  })
})
