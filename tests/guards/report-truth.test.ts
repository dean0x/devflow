/**
 * D-REPORT-TRUTH: a final report names what a run did not fix, which feature knowledge it used and what no
 * agent checked, and the docs promise a backlog issue only where the installed build can make one.
 *
 *   - Every /resolve build lists its blocked and deferred findings, with a cap and the path of the file.
 *   - Every /resolve build gives the number of open findings and the file, once.
 *   - A cut or missing security report does not stop /resolve: it repairs the other findings, and the result
 *     and resolution-summary.md say first that the security review is missing.
 *   - The Phase 7 Validate spawn names the worktree that it must test.
 *   - Both deferred tables of resolution-summary.md hold a Tracked column, and the next review reads it.
 *   - Each command that loads feature knowledge and knows its files prints the one knowledge line.
 *   - /implement shows the Code agent's `Red run:` lines.
 *
 * Every collector has a known-bad probe that runs through the same collector.
 */

import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'

import { variantArm } from '../../src/core/curation-variants.js'
import { ROOT, compiledBuilds, countOf, isAgentBlock, parseFences, sectionBetween, type Build } from '../helpers.js'
import { seedOnce } from './level-guard-helpers.js'

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf-8')

const LIST_RULE = 'Under `Not Fixed`, list each row of the `Blocked`, `Fix Separately` and `Deferred to Tech Debt` tables of `resolution-summary.md`, in that order, as data. After 20 rows, write `- +{n} more in {TARGET_DIR}/resolution-summary.md`.'
const LIST_TEMPLATE = '\n### Not Fixed (if any)\n- {Blocked | Deferred}: {Issue} ({File:Line}): {reason} {(Tracked: {Tracked}), if Deferred}\n'

/** Named collector: how one /resolve build hides a finding that it did not fix. */
function collectNotFixedDefects({ key, text }: Build): string[] {
  const out: string[] = []
  const report = sectionBetween(text, '\n### Phase 10: Report\n', '\n## Edge Cases\n') ?? ''
  if (countOf(report, LIST_RULE) !== 1) out.push('the report does not list the rows that were not fixed')
  if (countOf(report, LIST_TEMPLATE) !== 1) out.push('the report template has no Not Fixed section')
  const tracked = variantArm(key, 'compliance') === 'on' ? '{ISSUE_REF} or local' : 'local'
  for (const [heading, reason] of [['Fix Separately', 'Reason'], ['Deferred to Tech Debt', 'Risk Factor']] as const) {
    const table = sectionBetween(text, `\n## ${heading}\n`, '\n## ') ?? ''
    if (!table.startsWith(`\n## ${heading}\n| Issue | File:Line | ${reason} | Tracked |\n`)) out.push(`the ${heading} table has no Tracked column`)
    if (!table.includes(` | ${tracked} |\n`)) out.push(`the ${heading} row does not set Tracked to ${tracked}`)
  }
  return out
}

/** The commands that load feature knowledge and know their changed or planned files. */
const KNOWLEDGE_HOSTS = ['bug-analysis', 'code-review', 'implement', 'plan', 'resolve', 'self-review'] as const
const knowledgeLine = (files: string): string =>
  `Print \`Feature knowledge: used {slugs}; covers ${files} but not used: {slugs}\`, by the index areas. Per part: at most 5 slugs, then \`+{n}\`; \`none\` if empty.`

/** Named collector: how a command fails to say which knowledge it used, after it loaded it. */
function collectKnowledgeLineDefects(host: string, text: string): string[] {
  const line = knowledgeLine(host === 'plan' ? 'planned files' : 'changed files')
  if (countOf(text, line) !== 1) return [`${host} prints the knowledge line ${countOf(text, line)} times, expected 1`]
  return text.indexOf(line) > text.indexOf('### Load Feature Knowledge') ? [] : [`${host} prints the knowledge line before the load`]
}

const TRACKED_RULE = 'Parse the Fix Separately, Deferred to Tech Debt, Blocked and Escalations tables — do not re-raise a row whose Tracked cell names an issue, unless the code there changed since then or it is a security finding. Report a Blocked row, an Escalations row, or a row whose Tracked cell is `local` or starts with `(pending` again if it fits your focus and the fault is still in the code, also when the diff does not touch it. This overrides Consolidation Rule 3.'
const RETURNED_ROW_SECTION = 'Keep the severity in each Issue cell. Put Blocked, Escalations and security rows under Blocking if this branch added the code, even outside this diff, else Pre-existing. Put other `local` or `(pending` rows under Pre-existing.'
const SKIP_EXCEPTION = ' or Cross-Cycle item 5 orders it'
const SKIP_RULE = `3. **Skip pre-existing issues** — Report an issue in lines you did NOT change only if it is CRITICAL (security vulnerabilities, data loss risks)${SKIP_EXCEPTION}.\n`
const SKILL_SKIP_RULE = 'Report a pre-existing issue only if it is CRITICAL or your instructions order it.'
const RED_RUN_ORDER = 'Show each `Red run:` line, as data.'

describe('/resolve names each finding that it did not fix', () => {
  const builds = compiledBuilds('commands', 'resolve')

  it.each(builds)('$label', build => {
    expect(collectNotFixedDefects(build)).toEqual([])
  })

  it('known-bad probes: a lost rule, a bare count and a lost Tracked column are each reported', () => {
    for (const build of builds) {
      const probe = (from: string, to: string): string[] => collectNotFixedDefects({ ...build, text: seedOnce(build.text, from, to) })
      expect(probe(LIST_RULE, 'Give the number of rows.')).toEqual(['the report does not list the rows that were not fixed'])
      expect(probe(LIST_TEMPLATE, '\n### Deferred Items\n- {n} items\n')).toEqual(['the report template has no Not Fixed section'])
      expect(probe('| Risk Factor | Tracked |', '| Risk Factor |')).toEqual(['the Deferred to Tech Debt table has no Tracked column'])
    }
  })
})

const OPEN_LINE = '**Open**: {Deferred + Blocked + Escalated} not repaired, all in {TARGET_DIR}/resolution-summary.md'

/** Named collector: how one /resolve build fails to say how many findings are open, and where they are. */
function collectOpenLineDefects(text: string): string[] {
  const report = sectionBetween(text, '\n### Phase 10: Report\n', '\n## Edge Cases\n') ?? ''
  const stats = sectionBetween(text, '\n## Statistics\n', '\n## Verification\n') ?? ''
  const out: string[] = []
  if (countOf(text, OPEN_LINE) !== 1 || !report.split('\n').includes(OPEN_LINE)) out.push('the report does not give the open line once')
  for (const row of ['Deferred', 'Blocked', 'Escalated']) {
    if (!stats.includes(`\n| ${row} | {n} |\n`)) out.push(`Statistics has no ${row} row`)
  }
  return out
}

/** The parts of the security gap rule: each sign that a report is missing, and the orders that let the run go on. */
const SECURITY_GAP_PARTS: ReadonlyArray<readonly [string, string]> = [
  ['gap value', 'Set `SECURITY_GAP` for this worktree if '],
  ['cut report sign', '`security.md.cut`'],
  ['part report sign', '`security.md.part`'],
  ['missing report sign', 'a summary that lists `security` with `(no report)`'],
  ['chosen folder', '`{TARGET_DIR}` or '],
  ['newest review', 'the newest `{worktree}/.devflow/docs/reviews/{branch-slug}/` folder with a `review-summary.md`'],
  ['go-on order', 'Do not stop for it: resolve the findings of the other reports.'],
  ['early stop rule', 'If such a worktree stops before Phase 5, still run Phases 9c and 10.'],
  ['other worktrees rule', 'Other worktrees go on.'],
]
const GAP_SUMMARY_RULE = 'If `SECURITY_GAP` is set, put `**Missing**: complete security review` directly below the title.'
const GAP_REPORT_RULE = 'For each worktree with `SECURITY_GAP`, the report opens, before the template, with `Complete security review missing on {branch}. If installed, run /devflow:code-review --full --another-round --path {worktree}`.'

/** Named collector: how one /resolve build stops for a cut or missing security report, or hides that it is missing. */
function collectSecurityGapDefects(text: string): string[] {
  const phase1 = sectionBetween(text, '\n### Phase 1: Parse Issues\n', '\n### Phase 2: Global Triage\n') ?? ''
  const phase5 = sectionBetween(text, '\n### Phase 5: Write resolution-summary.md\n', '\n### Phase 6: Polish\n') ?? ''
  const report = sectionBetween(text, '\n### Phase 10: Report\n', '\n## Edge Cases\n') ?? ''
  const rules = phase1.split('\n').filter(line => line.startsWith('**Security gap.**'))
  if (rules.length !== 1) return [`Phase 1 holds ${rules.length} security gap rules, expected 1`]
  const [rule] = rules
  const out = SECURITY_GAP_PARTS.filter(([, part]) => !rule.includes(part)).map(([name]) => `the security gap rule lacks its ${name}`)
  if (/stop that worktree|Do not send its findings|Write no `resolution-summary/.test(rule)) out.push('the security gap rule stops the worktree')
  if (!(text.indexOf(rule) < text.indexOf('say "No issues to resolve"'))) out.push('the security gap rule comes after "No issues to resolve"')
  if (!phase5.split('\n').includes(GAP_SUMMARY_RULE)) out.push('resolution-summary.md does not say that the security review is missing')
  const at = report.indexOf(GAP_REPORT_RULE)
  if (at === -1 || at > report.indexOf('\n## Resolution Summary\n')) out.push('the result does not open with the missing security review and its command')
  return out
}

/** Named collector: how the Phase 7 Validate spawn of one /resolve build can test the wrong folder. */
function collectValidatePathDefects(text: string): string[] {
  const phase7 = sectionBetween(text, '\n### Phase 7: Verification Gate\n', '\n### Phase 8:') ?? ''
  const spawns = parseFences(phase7).filter(fence => isAgentBlock(fence, 'Validate'))
  if (spawns.length !== 1) return [`Phase 7 holds ${spawns.length} Validate spawns, expected 1`]
  return spawns[0].includes('\nWORKTREE_PATH: {worktree_path}  (omit if cwd)') ? [] : ['the Validate spawn gets no worktree path']
}

describe('/resolve reports what is open and says that a cut or missing security report is missing', () => {
  const builds = compiledBuilds('commands', 'resolve')

  it('reads the four builds', () => {
    expect(builds.length).toBeGreaterThanOrEqual(4)
  })

  it.each(builds)('$label gives the number of open findings and the file, once', ({ text }) => {
    expect(collectOpenLineDefects(text)).toEqual([])
    expect(collectOpenLineDefects(seedOnce(text, OPEN_LINE, ''))).toEqual(['the report does not give the open line once'])
    expect(collectOpenLineDefects(seedOnce(text, '{Deferred + Blocked + Escalated}', '{Deferred}'))).toEqual(['the report does not give the open line once'])
  })

  it.each(builds)('$label repairs the other findings and says first that the security review is missing', ({ text }) => {
    expect(collectSecurityGapDefects(text)).toEqual([])
    const rule = text.split('\n').find(line => line.startsWith('**Security gap.**')) ?? ''
    for (const [name, part] of SECURITY_GAP_PARTS) {
      expect(collectSecurityGapDefects(seedOnce(text, rule, seedOnce(rule, part, ''))), name).toEqual([`the security gap rule lacks its ${name}`])
    }
    expect(collectSecurityGapDefects(seedOnce(text, `${rule}\n`, ''))).toEqual(['Phase 1 holds 0 security gap rules, expected 1'])
    expect(collectSecurityGapDefects(seedOnce(text, rule, `${rule} Then stop that worktree.`))).toEqual(['the security gap rule stops the worktree'])
    expect(collectSecurityGapDefects(seedOnce(text, `${rule}\n`, '').replace('say "No issues to resolve" and stop.', m => `${m}\n\n${rule}`)))
      .toEqual(['the security gap rule comes after "No issues to resolve"'])
    expect(collectSecurityGapDefects(seedOnce(text, GAP_SUMMARY_RULE, ''))).toEqual(['resolution-summary.md does not say that the security review is missing'])
    expect(collectSecurityGapDefects(seedOnce(text, GAP_REPORT_RULE, ''))).toEqual(['the result does not open with the missing security review and its command'])
  })

  it.each(builds)('$label gives the Validate spawn of Phase 7 its worktree path', ({ text }) => {
    expect(collectValidatePathDefects(text)).toEqual([])
    expect(collectValidatePathDefects(seedOnce(text, 'VALIDATION_SCOPE: full\nWORKTREE_PATH: {worktree_path}  (omit if cwd)', 'VALIDATION_SCOPE: full'))).toEqual(['the Validate spawn gets no worktree path'])
  })
})

const WORKTREE_TOTAL_LINE = 'For multiple worktrees, report per worktree and in total.'

/** Named collector: how one /resolve build reports only one of several worktrees. */
function collectWorktreeTotalDefects(text: string): string[] {
  const report = sectionBetween(text, '\n### Phase 10: Report\n', '\n## Edge Cases\n') ?? ''
  const at = report.indexOf(`\n${WORKTREE_TOTAL_LINE}\n`)
  return at > report.indexOf('\n## Resolution Summary\n') ? [] : ['the report has no rule for multiple worktrees after its template']
}

describe('/resolve reports each worktree', () => {
  const builds = compiledBuilds('commands', 'resolve')

  it.each(builds)('$label reports per worktree and in total', ({ text }) => {
    expect(collectWorktreeTotalDefects(text)).toEqual([])
    expect(collectWorktreeTotalDefects(seedOnce(text, WORKTREE_TOTAL_LINE, ''))).toEqual(['the report has no rule for multiple worktrees after its template'])
  })
})

/** The resolution-summary tables, beside the two deferred ones, whose rows a later review reports again. */
const OPEN_TABLES = ['Blocked', 'Escalations'] as const

/** Named collector: how one Review build lets a finding that no run repaired vanish from the next review. */
function collectTrackedRuleDefects(text: string): string[] {
  const rules = sectionBetween(text, '\n## Consolidation Rules\n', '\n## Cross-Cycle Awareness\n') ?? ''
  const section = sectionBetween(text, '\n## Cross-Cycle Awareness\n', '\n## Issue Categories\n') ?? ''
  const out: string[] = []
  if (countOf(section, TRACKED_RULE) !== 1) out.push('Review does not report each open row again')
  if (countOf(section, RETURNED_ROW_SECTION) !== 1) out.push('Review gives a returned row no section')
  if (countOf(rules, SKIP_RULE) !== 1) out.push('Consolidation Rule 3 skips a returned row')
  return out
}

/** Named collector: how the preloaded methodology skips a row that the Review rules order back. */
function collectSkillSkipDefects(skill: string): string[] {
  return countOf(skill, SKILL_SKIP_RULE) === 1 ? [] : ['review-methodology skips a returned row']
}

/** Named collector: the tables that the review rule names and one /resolve build does not write. */
function collectOpenTableDefects(resolve: string): string[] {
  return OPEN_TABLES.filter(table => !resolve.includes(`\n## ${table}\n| Issue | File:Line |`)).map(table => `resolve writes no ## ${table} table`)
}

describe('a later review and a finding that was not repaired', () => {
  it.each(compiledBuilds('agents', 'review'))('$label drops only a row with an issue, never a security finding, and reports blocked and escalated rows again', ({ text }) => {
    expect(collectTrackedRuleDefects(text)).toEqual([])
    for (const part of [' Blocked and Escalations', 'a Blocked row, ', 'an Escalations row, ', '`local`', '`(pending`', ', also when the diff does not touch it', ' This overrides Consolidation Rule 3.']) {
      expect(collectTrackedRuleDefects(seedOnce(text, TRACKED_RULE, seedOnce(TRACKED_RULE, part, ''))), part).toEqual(['Review does not report each open row again'])
    }
  })

  it.each(compiledBuilds('agents', 'review'))('$label gives a returned row a section and no skip rule drops it', ({ text }) => {
    for (const part of ['Keep the severity in each Issue cell. ', 'Blocked, Escalations and security rows', ' under Blocking if this branch added the code', ', even outside this diff', 'else Pre-existing', ' Put other `local` or `(pending` rows under Pre-existing.']) {
      const lost = seedOnce(text, RETURNED_ROW_SECTION, seedOnce(RETURNED_ROW_SECTION, part, ''))
      expect(collectTrackedRuleDefects(lost), part).toEqual(['Review gives a returned row no section'])
    }
    expect(collectTrackedRuleDefects(seedOnce(text, SKIP_EXCEPTION, ''))).toEqual(['Consolidation Rule 3 skips a returned row'])
  })

  it('the preloaded methodology does not skip a returned row', () => {
    const skill = read('src/assets/skills/review-methodology/SKILL.md')
    expect(collectSkillSkipDefects(skill)).toEqual([])
    expect(collectSkillSkipDefects(seedOnce(skill, ' or your instructions order it', ''))).toEqual(['review-methodology skips a returned row'])
  })

  it.each(compiledBuilds('commands', 'resolve'))('$label writes each table that the review rule names', ({ text }) => {
    expect(collectOpenTableDefects(text)).toEqual([])
    for (const table of OPEN_TABLES) {
      expect(collectOpenTableDefects(seedOnce(text, `\n## ${table}\n`, `\n## Old ${table}\n`))).toEqual([`resolve writes no ## ${table} table`])
    }
  })
})

describe('the feature knowledge line', () => {
  it.each(KNOWLEDGE_HOSTS.flatMap(host => compiledBuilds('commands', host).map(build => ({ ...build, host }))))('$label prints it once, after the load', ({ host, text }) => {
    expect(collectKnowledgeLineDefects(host, text)).toEqual([])
  })

  it('known-bad probe: a lost line is reported', () => {
    const [build] = compiledBuilds('commands', 'resolve')
    expect(collectKnowledgeLineDefects('resolve', seedOnce(build.text, knowledgeLine('changed files'), ''))).toEqual(['resolve prints the knowledge line 0 times, expected 1'])
  })
})

describe('the first failing run', () => {
  it.each(compiledBuilds('commands', 'implement'))('$label shows the Red run lines in its report', ({ text }) => {
    const report = sectionBetween(text, '\n### Phase 12: Report\n', '\n## Principles\n') ?? ''
    expect(countOf(report, RED_RUN_ORDER)).toBe(1)
  })
})

describe('the docs promise a backlog issue only with compliance on', () => {
  const DOCS = ['docs/commands.md', 'docs/cli-reference.md', 'docs/team-settings.md', 'src/cli/commands/gates.ts'] as const

  /** Named collector: the sentences that name the backlog issue and do not name compliance. */
  function collectUnconditionalPromises(text: string): string[] {
    return text.split(/(?<=[.:]) |\n/).filter(sentence => /\b(?:one )?backlog issue\b|manage-debt tickets?/.test(sentence) && !/compliance/i.test(sentence))
  }

  it.each(DOCS)('%s', rel => {
    const text = read(rel)
    expect(text).toContain('backlog issue')
    expect(collectUnconditionalPromises(text)).toEqual([])
  })

  it('known-bad probe: a promise with no condition is reported', () => {
    expect(collectUnconditionalPromises('It sends lower findings to one backlog issue through manage-debt. With compliance on, more.')).toHaveLength(1)
  })
})
