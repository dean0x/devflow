/** A Synthesize mode reads only reports its command saved, from the base directory the command passes. */

import { describe, it, expect } from 'vitest'

import { compiledBuilds, isAgentBlock, parseFences, readAgentReference, seedOnce } from '../helpers.js'

interface ModeRow {
  readonly mode: string
  readonly command: string
  readonly field: string
  readonly start: string
  readonly end: string
}

const MODES: readonly ModeRow[] = [
  { mode: 'review', command: 'code-review', field: 'REVIEW_BASE_DIR', start: '# Code Review Summary', end: '<!-- end of review summary -->' },
  { mode: 'bug-analysis', command: 'bug-analysis', field: 'ANALYSIS_BASE_DIR', start: '# Bug Analysis Summary', end: '<!-- end of bug analysis summary -->' },
  { mode: 'research', command: 'research', field: 'RESEARCH_BASE_DIR', start: '# Research Summary', end: '<!-- end of research summary -->' },
]

/** The Synthesize spawn fence of a mode in a command's text, or undefined. */
function synthesizeSpawn(command: string, mode: string): string | undefined {
  return parseFences(command).find(f => isAgentBlock(f, 'Synthesize') && new RegExp(`^"?Mode: ${mode}\\b`, 'm').test(f))
}

/** Check the base directory at each report mode call site. */
function collectSpawnDefects({ mode, field }: ModeRow, text: string): string[] {
  const spawn = synthesizeSpawn(text, mode)
  if (spawn === undefined) return [`no Synthesize spawn in ${mode} mode`]
  const defects: string[] = []
  const base = `{${field.replace('_BASE', '')}}`
  if (!spawn.split('\n').includes(`${field}: ${base}`)) defects.push(`pass ${field}`)
  if (modeReference(mode).includes('{branch} -> {base}') && !spawn.split('\n').includes(BRANCH_LINE)) defects.push('pass BRANCH')
  return defects
}

const modeReference = (mode: string): string => readAgentReference(`synthesize/${mode}.md`)
const BRANCH_LINE = 'BRANCH: {branch} -> {base_branch}'

for (const row of MODES) {
  describe(`Synthesize ${row.mode} inputs`, () => {
    const builds = compiledBuilds('commands', row.command)

    it.each(builds)('$label passes the exact report base directory', ({ text }) => {
      expect(collectSpawnDefects(row, text)).toEqual([])
      const field = `${row.field}:`
      const fault = seedOnce(text, `${field} {${row.field.replace('_BASE', '')}}`, `${field} {worktree}`)
      expect(collectSpawnDefects(row, fault)).toEqual([`pass ${row.field}`])
      if (row.mode !== 'research') {
        expect(collectSpawnDefects(row, seedOnce(text, BRANCH_LINE, ''))).toEqual(['pass BRANCH'])
      }
    })
  })
}

const SAVED_ONLY = 'only for `{name}: saved` lines in `REPORTS:`'
const NO_LIST = 'Do not list the folder.'
const ALL_MISSING = 'If all reports are `not saved`,'
const OLD_OUTPUT = /Summary write:|summary absence|fallback Write|\bmkdir\b|\bWrite tool\b/i
const savedPath = (field: string): string => '${' + field + '}/{name}.md'

function collectModeDefects({ field, start, end }: ModeRow, reference: string): string[] {
  const defects: string[] = []
  if (!/^-(?=.*`REPORTS:`)(?=.*\(trusted\))(?=.*\{name\}: saved)(?=.*\{name\}: not saved).+$/m.test(reference)) defects.push('trust the REPORTS list')
  const read = reference.split('\n').find(line => line.includes(`Read \`${savedPath(field)}\``)) ?? ''
  if (!read.includes(SAVED_ONLY)) defects.push('read only saved reports from the base directory')
  if (!reference.includes(NO_LIST)) defects.push('do not list the folder')
  if (!reference.includes(ALL_MISSING)) defects.push('define the summary when all reports are not saved')
  if (OLD_OUTPUT.test(reference)) defects.push('do not ask for a file or a write status')
  const template = parseFences(reference).find(fence => fence.startsWith('```markdown\n')) ?? ''
  if (!template.startsWith(`\`\`\`markdown\n${start}\n`) || !template.endsWith(`\n${end}\n\`\`\``)) defects.push('use exact summary boundary lines')
  return defects
}

describe('Synthesize report modes read only saved reports and define a complete summary', () => {
  it.each(MODES)('$mode follows the saved-report and summary contracts', row => {
    expect(collectModeDefects(row, modeReference(row.mode))).toEqual([])
  })

  it.each(MODES)('$mode detects a broken report or summary contract', row => {
    const reference = modeReference(row.mode)
    for (const [from, to, defect] of [
      ['`REPORTS:` (trusted)', '`REPORTS:`', 'trust the REPORTS list'],
      [savedPath(row.field), '${OTHER_DIR}/{name}.md', 'read only saved reports from the base directory'],
      [SAVED_ONLY, 'for every line in `REPORTS:`', 'read only saved reports from the base directory'],
      [NO_LIST, '', 'do not list the folder'],
      [ALL_MISSING, '', 'define the summary when all reports are not saved'],
      [row.start, `${row.start} `, 'use exact summary boundary lines'],
      [row.end, '', 'use exact summary boundary lines'],
    ] as const) {
      expect(collectModeDefects(row, seedOnce(reference, from, to))).toContain(defect)
    }
    expect(collectModeDefects(row, `${reference}\nSummary write: failed`)).toEqual(['do not ask for a file or a write status'])
  })

  it('research names each missing type under Limitations', () => {
    const reference = modeReference('research')
    const namesEachGap = (text: string): boolean => /\bName each `not saved` type\b[^.\n]*\bLimitations\b/.test(text)
    expect(namesEachGap(reference)).toBe(true)
    expect(namesEachGap(seedOnce(reference, 'Name each `not saved` type', 'Mention incomplete coverage'))).toBe(false)
  })

  it('review labels missing focuses from saved status', () => {
    expect(modeReference('review')).toMatch(/`not saved`[^\n]*`\(no report\)`/)
  })
})
