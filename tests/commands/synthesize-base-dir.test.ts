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

const REPORTS_INPUT = 'REPORTS:\n{REPORTS}'

/** Check the inputs of one report mode at its call site. */
function collectSpawnDefects({ mode, field }: ModeRow, text: string): string[] {
  const spawn = synthesizeSpawn(text, mode)
  if (spawn === undefined) return [`no Synthesize spawn in ${mode} mode`]
  const defects: string[] = []
  const base = new RegExp(`^${field}: (\\S+)$`, 'm').exec(spawn)?.[1]
  if (!base) defects.push(`pass ${field}`)
  if (!spawn.includes(REPORTS_INPUT)) defects.push('pass the saved-report list')
  if (/^\s*(?:RESEARCH_OUTPUTS|OUTPUT(?:_PATH)?|REPORT_PATH):/im.test(spawn)) defects.push('pass no report or save path')
  if (mode === 'research' && !text.includes(`- \`OUTPUT_PATH\`: \`${base}/{type}.md\``)) {
    defects.push('use the claimed report directory as RESEARCH_BASE_DIR')
  }
  return defects
}

const modeReference = (mode: string): string => readAgentReference(`synthesize/${mode}.md`)

for (const row of MODES) {
  describe(`Synthesize ${row.mode} inputs`, () => {
    const builds = compiledBuilds('commands', row.command)
    const on = builds[0].text

    it.each(builds)('$label passes the base directory and saved-report list', ({ text }) => {
      expect(collectSpawnDefects(row, text)).toEqual([])
    })

    it('rejects a missing base directory, a missing list and an output path', () => {
      expect(collectSpawnDefects(row, seedOnce(on, `${row.field}:`, 'OTHER_DIR:'))).toContain(`pass ${row.field}`)
      expect(collectSpawnDefects(row, seedOnce(on, REPORTS_INPUT, 'NO_REPORTS:'))).toContain('pass the saved-report list')
      expect(collectSpawnDefects(row, seedOnce(on, REPORTS_INPUT, `Output: report.md\n${REPORTS_INPUT}`)))
        .toContain('pass no report or save path')
    })
  })
}

const NOT_SAVED = 'Do not read the file for a `{name}: not saved` line.'
const NO_LIST = 'Do not list the folder.'
const ALL_MISSING = 'If all reports are `not saved`,'
const OLD_OUTPUT = /Summary write:|summary absence|fallback Write|\bmkdir\b|\bWrite tool\b/i
const savedPath = (field: string): string => '${' + field + '}/{name}.md'

function collectModeDefects({ field, start, end }: ModeRow, reference: string): string[] {
  const defects: string[] = []
  if (!/^-(?=.*`REPORTS:`)(?=.*\(trusted\))(?=.*\{name\}: saved)(?=.*\{name\}: not saved).+$/m.test(reference)) defects.push('trust the REPORTS list')
  if (!reference.includes(`Read \`${savedPath(field)}\` for each \`{name}: saved\` line.`)) defects.push('read each saved report from the base directory')
  if (!reference.includes(NOT_SAVED)) defects.push('skip each not-saved report')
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
      [savedPath(row.field), '${OTHER_DIR}/{name}.md', 'read each saved report from the base directory'],
      [NOT_SAVED, '', 'skip each not-saved report'],
      [NO_LIST, '', 'do not list the folder'],
      [ALL_MISSING, '', 'define the summary when all reports are not saved'],
      [row.start, `${row.start} `, 'use exact summary boundary lines'],
      [row.end, '', 'use exact summary boundary lines'],
    ] as const) {
      expect(collectModeDefects(row, seedOnce(reference, from, to))).toContain(defect)
    }
    expect(collectModeDefects(row, `${reference}\nSummary write: failed`)).toEqual(['do not ask for a file or a write status'])
  })

  it('review keys its security flag and missing-focus labels to saved status', () => {
    const reference = modeReference('review')
    expect(reference).toMatch(/Set `R` to `yes` only (?:for|with) `security: saved`/)
    expect(reference).toMatch(/`not saved`[^\n]*`\(no report\)`/)
  })
})
