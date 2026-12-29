/**
 * D-REPORT-TRUTH: a final report names what a run did not fix, which feature knowledge it used and what no
 * agent checked, and the docs promise a backlog issue only where the installed build can make one.
 *
 *   - Every /resolve build lists its blocked and deferred findings, with a cap and the path of the file.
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
import { ROOT, compiledBuilds, countOf, sectionBetween, type Build } from '../helpers.js'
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

const TRACKED_RULE = 'Parse the Fix Separately and Deferred to Tech Debt tables — do not re-raise a row whose Tracked cell names an issue, unless the code there changed since then or it is a security finding. `local`, or a value that starts with `(pending`, names no issue: report that row again if it fits your focus and the fault is still in the code, also when the diff does not touch it.'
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

describe('a later review and a deferred finding', () => {
  it.each(compiledBuilds('agents', 'review'))('$label drops only a row with an issue, and never a security finding', ({ text }) => {
    const section = sectionBetween(text, '\n## Cross-Cycle Awareness\n', '\n## Issue Categories\n') ?? ''
    expect(countOf(section, TRACKED_RULE)).toBe(1)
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
