/** A Synthesize mode reads only reports its command saved, from the base directory the command passes. */

import { describe, it, expect } from 'vitest'

import { isAgentBlock, parseFences, readAgentReference, requireDistFile, seedOnce } from '../helpers.js'

interface ModeRow {
  readonly mode: string
  readonly command: string
  readonly field: string
  readonly start: string
  readonly end: string
}

const MODES: readonly ModeRow[] = [
  { mode: 'review', command: 'code-review.md', field: 'REVIEW_BASE_DIR', start: '# Code Review Summary', end: '<!-- end of review summary -->' },
  { mode: 'bug-analysis', command: 'bug-analysis.md', field: 'ANALYSIS_BASE_DIR', start: '# Bug Analysis Summary', end: '<!-- end of bug analysis summary -->' },
  { mode: 'research', command: 'research.md', field: 'RESEARCH_BASE_DIR', start: '# Research Summary', end: '<!-- end of research summary -->' },
]

/** The Synthesize spawn fence of a mode in a command's text, or undefined. */
function synthesizeSpawn(command: string, mode: string): string | undefined {
  return parseFences(command).find(f => isAgentBlock(f, 'Synthesize') && new RegExp(`^"?Mode: ${mode}\\b`, 'm').test(f))
}

/** Named collector: a mode whose spawn does not pass its base directory. */
export function collectBaseDirDefects(rows: readonly ModeRow[], readCommand: (file: string) => string): string[] {
  return rows.flatMap(({ mode, command, field }) => {
    const spawn = synthesizeSpawn(readCommand(command), mode)
    if (spawn === undefined) return [`${command}: no Synthesize spawn in ${mode} mode`]
    return new RegExp(`^${field}: \\S`, 'm').test(spawn) ? [] : [`${command}: the ${mode} spawn does not pass ${field}`]
  })
}

const modeReference = (mode: string): string => readAgentReference(`synthesize/${mode}.md`)

describe('each Synthesize spawn passes the directory its mode reads from', () => {
  it('review, bug-analysis and research all pass their base directory', () => {
    expect(collectBaseDirDefects(MODES, requireDistFile)).toEqual([])
  })

  it('known-bad probe: /research without RESEARCH_BASE_DIR is reported', () => {
    const probe = (file: string): string => file === 'research.md'
      ? requireDistFile(file).replace(/^RESEARCH_BASE_DIR: .*\n/m, '')
      : requireDistFile(file)
    expect(collectBaseDirDefects(MODES, probe)).toEqual(['research.md: the research spawn does not pass RESEARCH_BASE_DIR'])
  })
})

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

describe('/research: RESEARCH_BASE_DIR is the directory the Research agents write into', () => {
  const research = requireDistFile('research.md')

  it('the spawn\'s directory is the parent of every OUTPUT_PATH, and the summary sits in it', () => {
    const output = /- `OUTPUT_PATH`: `([^`]+)\/\{type\}\.md`/.exec(research)?.[1]
    const spawn = synthesizeSpawn(research, 'research') ?? ''
    const base = /^RESEARCH_BASE_DIR: (\S+)$/m.exec(spawn)?.[1]
    expect(output, 'OUTPUT_PATH is found').toBeDefined()
    expect(base, 'RESEARCH_BASE_DIR is found').toBe(output)
    expect(spawn).toContain(`Output: ${output}/research-summary.md`)
  })

  it('the spawn passes the Research agents\' output paths', () => {
    expect(synthesizeSpawn(research, 'research')).toMatch(/^RESEARCH_OUTPUTS: \S/m)
  })
})
