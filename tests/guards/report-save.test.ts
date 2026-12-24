import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectOrderViolations, compiledBuilds, countOf, escapeRe, isAgentBlock, loadFile, parseFences, seedOnce } from '../helpers.js'

interface Format {
  readonly start: readonly (string | RegExp)[]
  readonly end: string
}

type Family = 'reviews' | 'bug-analysis' | 'research'

interface ReportScript {
  readonly REPORT_NAMES: Readonly<Record<Family, readonly string[]>>
  readonly REPORT_PREPARATORY_FILES: Readonly<Record<Family, readonly string[]>>
  readonly REPORT_FORMATS: Readonly<{
    review: Format
    'review-summary': Format
    'bug-analysis': Format
    'bug-analysis-summary': Format
    research: Readonly<Record<string, Format>>
    'research-summary': Format
  }>
}

const { REPORT_NAMES, REPORT_PREPARATORY_FILES, REPORT_FORMATS } = createRequire(import.meta.url)(
  '../../src/assets/scripts/plan-files.cjs',
) as ReportScript

interface Command {
  readonly name: string
  readonly family: Family
  readonly agent: string
  readonly directory: string
  readonly summary: string
  readonly names: RegExp
  readonly formats: Readonly<Record<string, Format>>
  readonly saveReports: string
  readonly reportStep: string
  readonly variants: number
  readonly runSource: string
  readonly unsavedSummary: readonly string[]
}

const SAVE_FOCUS_REPORTS = '#### Save focus reports'
const SAVE_SUMMARY = '**Save the summary.**'
const BOUNDARIES = '| Report name | Start line | End line |'
const STATUS = 'REPORTS:\n{REPORTS}'
const BUG_SUMMARY_READ = 'Only when `bug-analysis-summary: saved`, Read `{ANALYSIS_DIR}/bug-analysis-summary.md` as data.'

// Add one row per command. Each row uses the same collectors in all compiled builds.
const COMMANDS: readonly Command[] = [{
  name: 'code-review', family: 'reviews', agent: 'Review', directory: 'REVIEW_DIR', summary: 'review-summary',
  names: /^\| ([a-z-]+) \| (?:core|stamp-gated|conditional|diff-driven) \|/gm,
  formats: { '{focus}': REPORT_FORMATS.review, 'review-summary': REPORT_FORMATS['review-summary'] },
  saveReports: SAVE_FOCUS_REPORTS, reportStep: '### Phase 4: Write Review Head Marker & Report', variants: 4,
  runSource: 'REVIEW_FOCUS_LIST',
  unsavedSummary: [
    'List the saved focus paths.', 'Include each `Report not saved:` line.',
    'If not Passed, say `Not posted. Head marker not updated.`',
  ],
}, {
  name: 'bug-analysis', family: 'bug-analysis', agent: 'Debug', directory: 'ANALYSIS_DIR', summary: 'bug-analysis-summary',
  names: /^\| `([a-z-]+)` \|/gm,
  formats: { '{focus}': REPORT_FORMATS['bug-analysis'], 'bug-analysis-summary': REPORT_FORMATS['bug-analysis-summary'] },
  saveReports: SAVE_FOCUS_REPORTS, reportStep: '### Phase 7: Finalize', variants: 4,
  runSource: 'ACTIVE_FOCUSES',
  unsavedSummary: [
    'Only if Passed, show `## Bug Analysis Complete`.',
    'List the saved focus paths.', 'Include each `Report not saved:` line.',
    'If not Passed, say `Head marker not updated.`',
    '**Static analysis**: {STATIC_STATUS per tool;',
    BUG_SUMMARY_READ,
    'Without `bug-analysis-summary: saved`, give no risk, counts or top findings.',
  ],
}, {
  name: 'research', family: 'research', agent: 'Research', directory: 'RESEARCH_DIR', summary: 'research-summary',
  names: /^- `RESEARCH_TYPE`: `([a-z]+(?: \| [a-z]+)*)`$/gm,
  formats: { ...REPORT_FORMATS.research, 'research-summary': REPORT_FORMATS['research-summary'] },
  saveReports: '#### Save type reports', reportStep: '### Phase 6: Present', variants: 2,
  runSource: 'RESEARCH_PLAN',
  unsavedSummary: [
    'For each `{name}: saved`, print', 'Include each `Report not saved:` line.',
    'Only when `research-summary: saved`, print',
    'Without a saved summary, show only the saved type paths and the not-saved lines.',
  ],
}]

const saveCall = (verb: 'check' | 'report', path: string, flag = ''): string =>
  `(cd '{worktree}' && node "$HOME/.devflow/scripts/plan-files.cjs" ${verb} '${path}.part' --run {names}${flag}); echo "exit=$?"`
const CHECK = saveCall('check', '{p}')
const PROMOTE = saveCall('report', '{p}')

const resultGate = (line: string, path: string): boolean =>
  new RegExp('\\bonly (?:with|if|when)\\b[^.\\n]*' + escapeRe('`OK=' + path + '`') + '.*\\band `exit=0`').test(line)

function protocolDefects(command: Command, text: string): string[] {
  const save = text.split(command.saveReports)[1]?.split(BOUNDARIES)[0] ?? ''
  const lines = save.split('\n')
  const defects: string[] = []
  const folder = `{${command.directory}}/${command.summary}.md`
  const folderCall = saveCall('check', folder, ' --first')
  const folderAt = lines.findIndex(line => line.includes(folderCall))
  const waitAt = lines.findIndex(line => line.startsWith('**Wait.**'))
  const saveAt = lines.indexOf('**Save.**')
  const folderFailure = lines[folderAt + 1] ?? ''
  if (countOf(text, '--first') !== 1 || waitAt === -1 || folderAt <= waitAt || folderAt >= saveAt ||
      !folderFailure.includes(`Without \`OK=${folder}.part\` and \`exit=0\``) ||
      !/`check failed`.*`\{name\}: not saved`.*every run name.*Save nothing.*Go to Phase \d+\.$/.test(folderFailure)) {
    defects.push('check the run folder once and stop all saves on failure')
  }
  if (!resultGate(lines.find(line => line.includes(CHECK)) ?? '', '{p}.part')) defects.push('check requires its own OK and zero exit')
  const promotion = lines.find(line => line.includes(PROMOTE)) ?? ''
  if (!resultGate(promotion, '{p}') || !/\bonly\b[^:]*check and Write both passed:/.test(promotion) ||
      !/\b(?:Print|Show|Report) (?:each|all) `NOTE`/.test(promotion)) {
    defects.push('promote only checked and written reports; require OK and zero exit and show notes')
  }
  const writes = save.split(/(?<=\.)\s|\n/).filter(sentence =>
    /\b(?:use|call|invoke|try) (?:one |the |another |a )?`?(?:Write|Edit|NotebookEdit)\b/i.test(sentence))
  const write = writes[0] ?? ''
  if (writes.length !== 1 || !/\bone Write\b.*\bpassed path\b/.test(write) ||
      !write.includes('`{p}.part`') || /\b(?:check fails?|failed check)\b[^.\n]*\bwrite\b/i.test(save)) {
    defects.push('use one Write only for a checked path')
  }
  if (countOf(text, '--retry') !== 1 || !/`--retry`.*\bonly if\b.*first attempt.*wrote.*staging/.test(save)) {
    defects.push('retry only after a Write to staging')
  }
  const rerun = lines.find(line => line.startsWith('`{rerun}`')) ?? ''
  if (!rerun.includes(`\`/${command.name}\``) || !/every argument.*same order.*single quotes/.test(rerun) ||
      !rerun.includes("`'\\''`")) defects.push('use the command-specific rerun with its arguments')
  defects.push(...SAVE_GATES.filter(([pattern]) => !pattern.test(save)).map(([, defect]) => defect))
  const reasons = new Set([...save.matchAll(/record `([^`]+)`/g)].map(match => match[1]))
  const closed = ['no reply', 'no start line', 'no end line', 'write failed', 'check failed']
  if (reasons.size !== closed.length || closed.some(reason => !reasons.has(reason))) {
    defects.push('use only the five save failure reasons')
  }
  return defects
}

function hasShellHeredoc(text: string): boolean {
  return parseFences(text).some(fence => /^```(?:bash|sh|shell)\b/.test(fence) && /(?<!<)<<(?!<)-?\s*['"]?[\w-]/.test(fence))
}

function flowDefects(command: Command, text: string): string[] {
  const defects: string[] = []
  for (const agent of [command.agent, 'Synthesize']) {
    const blocks = parseFences(text).filter(fence => isAgentBlock(fence, agent))
    if (blocks.length !== 1 || !blocks[0].includes(`Agent(subagent_type="${agent}", run_in_background=false)`)) {
      defects.push(`${agent} needs one foreground spawn`)
    }
    const brief = blocks[0] ?? ''
    if (/^\s*(?:RESEARCH_OUTPUTS|OUTPUT(?:_PATH)?|REPORT_PATH):|\b(?:use Write|write (?:the|your) report to)\b/im.test(brief) ||
        brief.includes(`/${command.summary}.md`)) defects.push(`${agent} must not receive a save path`)
    if (agent === 'Synthesize' && !brief.includes(STATUS)) defects.push('pass only the focus or type status list to Synthesize')
    if (agent !== 'Synthesize' && !brief.includes('Return the whole report as your final message.')) {
      defects.push(`${agent} must return the whole report`)
    }
  }
  const ordered = [`Agent(subagent_type="${command.agent}",`, command.saveReports, CHECK, PROMOTE,
    BOUNDARIES, 'Agent(subagent_type="Synthesize",', SAVE_SUMMARY, command.reportStep]
  defects.push(...collectOrderViolations(command.name, text, ordered.slice(1).map((after, index) => ({
    label: 'save in order', before: ordered[index], after,
  }))))
  if (/Summary write:|Check summary absence|fallback Write/i.test(text)) defects.push('do not use a summary fallback')
  if (hasShellHeredoc(text)) defects.push('do not save reports with a shell heredoc')
  const setup = text.split(command.saveReports)[1]?.split('**Save.**')[0] ?? ''
  if (!setup.includes(`\`${command.runSource}\` plus \`${command.summary}\``)) defects.push('include the summary in the run names')
  const synthesis = text.split(BOUNDARIES)[1]?.split('Agent(subagent_type="Synthesize",')[0] ?? ''
  const unit = command.family === 'research' ? 'type' : 'focus'
  if (!new RegExp(`^Spawn Synthesize also when a ${unit} report is not saved\\.$`, 'm').test(synthesis) &&
      command.family !== 'reviews') defects.push('synthesize even when some reports are not saved')
  const report = text.split(command.reportStep)[1]?.split('\n## ')[0] ?? ''
  if (command.unsavedSummary.some(rule => !report.includes(rule))) defects.push('report only saved paths and independent status without a saved summary')
  const reports = reportsDefect(command, text)
  if (reports) defects.push(reports)
  return defects
}

const cells = (row: string): string[] => row.split('|').slice(1, -1).map(cell => cell.trim())
const codeTokens = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map(match => match[1])

function agreesWithStart(cell: string, start: Format['start']): boolean {
  const lines = codeTokens(cell)
  return lines.length === start.length && start.every((token, index) => {
    const line = lines[index]
    if (typeof token === 'string') return line === token
    if (!line.includes('{Focus}')) return token.test(line)
    return cell.includes('any letter case') === token.ignoreCase && cell.includes('1–80 characters') && [0, 1, 80, 81].every(length =>
      token.test(line.replace('{Focus}', 'x'.repeat(length))) === (length > 0 && length <= 80))
  })
}

function formatDefects(command: Command, text: string): string[] {
  const rows = (text.split(`${BOUNDARIES}\n`)[1] ?? '').match(/^\|[^\n]*\n((?:\|[^\n]+\n)+)/)?.[1] ?? ''
  const entries = rows.trimEnd().split('\n').map(cells)
  const defects: string[] = []
  if (countOf(text, BOUNDARIES) !== 1 || entries.length !== Object.keys(command.formats).length) {
    defects.push('list each report boundary once')
  }
  for (const [name, format] of Object.entries(command.formats)) {
    const row = entries.filter(([kind]) => kind === name)
    if (row.length !== 1 || !agreesWithStart(row[0][1] ?? '', format.start) || row[0][2] !== `\`${format.end}\``) {
      defects.push(`${name}: boundaries must agree with plan-files.cjs`)
    }
  }
  return defects
}

function bugScannerFiles(text: string): string[] {
  const tools = [...text.matchAll(/(?:with `\{tools\}` =|after CodeQL with) `([a-z ]+)`/g)]
    .flatMap(([, names]) => names.split(' '))
  return parseFences(text).filter(fence => fence.startsWith('```bash\n')).flatMap(fence => {
    const bracePaths = [...fence.matchAll(/"\{ANALYSIS_DIR\}"\/([\w.-]+)\{([\w.,-]+)\}/g)]
      .flatMap(([, stem, tails]) => tails.split(',').map(tail => stem + tail))
    if (!fence.includes('cd "{ANALYSIS_DIR}" || exit')) return bracePaths
    const outputs = [...fence.matchAll(/>\s*"?([^\s";&>]+)/g)].map(([, file]) => file)
    const relative = outputs.filter(file => !file.startsWith('/')).flatMap(file =>
      file.includes('$t') && tools.length > 0 ? tools.map(tool => file.replace('$t', tool)) : [file])
    return [...bracePaths, ...relative]
  })
}

function nameDefects(command: Command, text: string, preparatory = REPORT_PREPARATORY_FILES[command.family]): string[] {
  const names = [...text.matchAll(command.names)].flatMap(([, list]) => list.split(' | '))
  const expected = REPORT_NAMES[command.family]
  const defects: string[] = []
  if (names.length + 1 !== expected.length || new Set(names).size !== names.length ||
      ![...names, command.summary].every(name => expected.includes(name)) || names.includes(command.summary)) {
    defects.push('the focus or type names and the closed set must agree in both directions')
  }
  const markers = `\\{(?:${escapeRe(command.directory)}|RUN_DIR)\\}/|\\.devflow/docs/${command.family}/[^/\\n]+/\\{timestamp\\}/`
  const paths = [...text.matchAll(new RegExp(`(?:${markers})([^\\s'\"\x60;,()]+)`, 'g'))].map(match => match[1])
  const finalFiles = expected.flatMap(name => [`${name}.md`, `${name}.md.part`])
  const allowed = [...finalFiles, ...preparatory]
  const expanded = paths.flatMap(path => {
    if (path === '{name}.md') return [...names, command.summary].map(name => `${name}.md`)
    if (path === 'diff-{focus}.patch') {
      // The table limits this template to the language focuses.
      const rows = [...text.matchAll(/^\| ([\w-]+) \| stamp-gated \| ([^\s|]+) \|$/gm)]
      if (rows.length !== 8 || new Set(rows.map(([, , file]) => file)).size !== rows.length ||
          rows.some(([, focus, file]) => file !== `diff-${focus}.patch`)) {
        defects.push('list all eight distinct language patches')
      }
      return rows.map(([, , file]) => file)
    }
    if (path === 'pr-description' && (command.family === 'reviews' || command.family === 'bug-analysis') &&
        text.includes('mv -- "$F.tmp" "$F.txt"; r=$?; rm -- "$F.tmp"')) {
      // The PR description uses a stem. Only the .txt output can remain at the save point.
      return ['pr-description.txt']
    }
    if (path.includes('{focus}')) return names.map(name => path.replace('{focus}', name))
    if (path.includes('{type}')) return names.map(name => path.replace('{type}', name))
    return [path]
  })
  const scannerFiles = command.family === 'bug-analysis' ? bugScannerFiles(text) : []
  const produced = new Set([...expanded, ...scannerFiles])
  for (const path of produced) {
    if (!allowed.includes(path)) defects.push(`run directory file not in closed sets: ${path}`)
  }
  for (const file of preparatory) {
    if (!produced.has(file)) defects.push(`closed preparatory name not used by the command: ${file}`)
  }
  return defects
}

const REPORTS_LINE = /^Set `REPORTS` .*$/m

function reportsDefect(command: Command, text: string): string | undefined {
  const line = text.match(REPORTS_LINE)?.[0] ?? ''
  const unit = command.family === 'research' ? 'type' : 'focus'
  if (!line.includes('Save step 12') || !line.includes(`each ${unit}`)) {
    return 'REPORTS must copy each result of Save step 12, not infer saved status'
  }
}

const SAVE_GATES = [
  [/\bno wait timer\b.*\bthis group\b.*\b(?:one|1)\b.*`run_in_background: true`.*`sleep 3600`/, 'start one bounded timer for this group'],
  [/`Waiting for \{pending names\}`/, 'identify pending replies'],
  [/\bthis group's timer\b.*`no reply`.*\bIgnore\b.*\bearlier group's timer\b/, 'only the current wait timer can expire pending replies'],
  [/\bexact reply text\b.*`no reply`/, 'require the exact reply'],
  [/`The report follows:`.*\bexactly (?:two|2) leading spaces\b/, 'remove the two-space hand-back frame'],
  [/\bafter the end line\b.*\bstays in the body\b/, 'pass trailer text to promotion'],
  [/\bfirst line\b.*\bmatch\b.*\bOne line\b.*\bend line\b/, 'test both boundaries'],
  [/\bbatches\b[^.\n]*\bat most 4\b/, 'save in batches of at most four'],
  [/\bthis group\b.*\bno batch\b.*`\{name\}: saved`.*\bonly when\b.*\bcheck, Write and promotion\b.*\ball passed\b.*\bone attempt\b.*`\{name\}: not saved`/, 'give each spawn a status and require three successes in one attempt to mark saved'],
  [/`Report not saved: \{p\} \(\{reason\}\)\. Run \{rerun\} again\.`/, 'use the not-saved status line'],
] as const

describe('report save protocol', () => {
  it.each([
    ['run_in_background: true` and `sleep 3600', 'run_in_background: true` and `sleep 7200', 'start one bounded timer for this group'],
    ['this group\'s timer ended', 'any timer ended', 'only the current wait timer can expire pending replies'],
    ['The report follows:', 'The answer follows:', 'remove the two-space hand-back frame'],
    ['batches of at most 4', 'batches of at most 5', 'save in batches of at most four'],
    [', also one in no batch', '', 'give each spawn a status and require three successes in one attempt to mark saved'],
    [CHECK, CHECK.replace('check ', 'claim '), 'check requires its own OK and zero exit'],
    ['`OK={p}.part` line and `exit=0`', '`OK={p}.part` line or `exit=0`', 'check requires its own OK and zero exit'],
    [PROMOTE, PROMOTE.replace('report ', 'check '), 'promote only checked and written reports; require OK and zero exit and show notes'],
    ['`OK={p}` line and `exit=0`', '`OK={p}` line or `exit=0`', 'promote only checked and written reports; require OK and zero exit and show notes'],
    ['Print each `NOTE`', 'Hide each `NOTE`', 'promote only checked and written reports; require OK and zero exit and show notes'],
    ['--run {names} --first', '--run {names}', 'check the run folder once and stop all saves on failure'],
    ['A check passes only', 'Use `--first` here as well. A check passes only', 'check the run folder once and stop all saves on failure'],
    ['Save nothing. Prepare the Save step 13 lines.', 'Save the available reports. Prepare the Save step 13 lines.', 'check the run folder once and stop all saves on failure'],
    ['**Wait.** Do every step here yourself.', '**Save.** Do every step here yourself.', 'check the run folder once and stop all saves on failure'],
    ['only if the first attempt wrote the staging file', 'in every case', 'retry only after a Write to staging'],
    ['Use no other write method.', 'Use no other write method. Use Edit if Write fails.', 'use one Write only for a checked path'],
    ['Use no other write method.', 'Use no other write method. When a check fails, write the file anyway.', 'use one Write only for a checked path'],
    ['check, Write and promotion all passed', 'check and Write both passed', 'give each spawn a status and require three successes in one attempt to mark saved'],
    ['`{rerun}` is `/code-review`', '`{rerun}` is `/other`', 'use the command-specific rerun with its arguments'],
    ['with every argument', 'without arguments', 'use the command-specific rerun with its arguments'],
    ['record `write failed`', 'record `write denied`', 'use only the five save failure reasons'],
  ])('rejects a fault at %s', (from, to, defect) => {
    const command = COMMANDS[0]
    const { text } = compiledBuilds('commands', command.name)[0]
    expect(protocolDefects(command, seedOnce(text, from, to))).toContain(defect)
  })
})

const MARKERS = [
  { name: 'code-review', family: 'reviews', marker: '.last-review-head' },
  { name: 'bug-analysis', family: 'bug-analysis', marker: '.last-analysis-head' },
] as const

describe('reviewed commit markers', () => {
  it.each(MARKERS)('$name marks the reviewed commit, not a later commit', ({ name, family, marker }) => {
    const { text } = compiledBuilds('commands', name)[0]
    const write = text.match(/`(M="[^\n`]+\/.last-(?:review|analysis)-head")`/)?.[1]
    expect(write, 'marker command').toBeDefined()
    const root = mkdtempSync(join(tmpdir(), 'devflow-reviewed-head-'))
    const run = (cmd: string, args: string[]): string => {
      const result = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' })
      expect(result.status, result.stderr || String(result.error ?? '')).toBe(0)
      return result.stdout.trim()
    }
    const git = (...args: string[]): string => run('git', [
      '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args,
    ])
    try {
      git('init', '--template=')
      git('commit', '--allow-empty', '-m', 'reviewed')
      const capture = text.match(/`(git -C "\{worktree\}" rev-parse HEAD)`/)?.[1]
      const script = join(root, 'marker.sh')
      writeFileSync(script, (capture ?? 'git rev-parse HEAD').replaceAll('{worktree}', root))
      const head = run('/bin/bash', [script])
      git('commit', '--allow-empty', '-m', 'later')
      writeFileSync(script, (write ?? '').replace(/\{worktree(?:_path)?\}/g, root)
        .replaceAll('{branch-slug}', 'topic').replaceAll('{head_sha}', head))
      run('/bin/bash', [script])
      expect(readFileSync(join(root, '.git', 'devflow', family, 'topic', marker), 'utf8').trim()).toBe(head)
      expect(capture, 'capture HEAD in the command').toBeDefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

const bug = COMMANDS[1]

describe('/bug-analysis scanner files', () => {
  const builds = compiledBuilds('commands', bug.name)

  it.each(builds)('$label allows every scanner output, also when a scanner stops before its rename', ({ text }) => {
    expect(bugScannerFiles(text)).toEqual(expect.arrayContaining([
      'semgrep.part', 'semgrep.sarif', 'findings-semgrep.tsv', 'findings-snyk.tsv', 'findings-codeql.tsv',
      'findings.tsv', 'findings-top.tsv',
    ]))
  })

  it.each(builds)('$label requires the PR body preparatory name and its temporary file cleanup', ({ text }) => {
    const names = REPORT_PREPARATORY_FILES['bug-analysis'].filter(file => file !== 'pr-description.txt')
    expect(nameDefects(bug, text, names)).toContain('run directory file not in closed sets: pr-description.txt')
    const noCleanup = seedOnce(text, '; rm -- "$F.tmp" 2>/dev/null', '')
    expect(nameDefects(bug, noCleanup)).toContain('run directory file not in closed sets: pr-description')
  })

  it.each([
    ['{ANALYSIS_DIR}/semgrep.part', '{ANALYSIS_DIR}/foreign.part', 'foreign.part'],
    ['semgrep.{part,sarif}', 'semgrep.{part,sarif,foreign}', 'semgrep.foreign'],
    ['>findings-$t.tsv', '>foreign-$t.tsv', 'foreign-codeql.tsv'],
  ])('rejects a foreign file in place of %s', (from, to, file) => {
    expect(nameDefects(bug, seedOnce(builds[0].text, from, to))).toContain(`run directory file not in closed sets: ${file}`)
  })
})

for (const command of COMMANDS) {
  describe(`/${command.name} report saves`, () => {
    const builds = compiledBuilds('commands', command.name)
    const on = builds[0].text

    it('covers every required build', () => {
      expect(builds).toHaveLength(command.variants)
    })

    it.each(builds)('$label keeps the save contract', ({ text }) => {
      expect(protocolDefects(command, text)).toEqual([])
      expect(flowDefects(command, text)).toEqual([])
      expect(formatDefects(command, text)).toEqual([])
      expect(nameDefects(command, text)).toEqual([])
    })

    it.each([
      ['run_in_background=false', 'run_in_background=true', `${command.agent} needs one foreground spawn`],
      [STATUS, 'FOCUSES: {FOCUSES}', 'pass only the focus or type status list to Synthesize'],
      [STATUS, `${STATUS}\nOutput: other.md`, 'Synthesize must not receive a save path'],
      [STATUS, `${STATUS}\nRESEARCH_OUTPUTS: other.md`, 'Synthesize must not receive a save path'],
      ['to the Save step 12 line of each', 'to all saved. Name each', 'REPORTS must copy each result of Save step 12, not infer saved status'],
      [SAVE_SUMMARY, '- Save the summary later.', 'save in order'],
      ['Include each `Report not saved:` line.', 'Hide failed save paths.', 'report only saved paths and independent status without a saved summary'],
      [command.saveReports, `${command.saveReports}\n\`Summary write:\``, 'do not use a summary fallback'],
      [command.saveReports, `${command.saveReports}\n\`\`\`bash\ncat <<'EOF' > report.md\nEOF\n\`\`\``, 'do not save reports with a shell heredoc'],
    ])('rejects a broken workflow at %s', (from, to, defect) => {
      const text = from === 'run_in_background=false'
        ? seedOnce(on, `subagent_type="${command.agent}", ${from}`, `subagent_type="${command.agent}", ${to}`)
        : seedOnce(on, from, to)
      expect(flowDefects(command, text).join('\n')).toContain(defect)
    })
  })
}

it.each(COMMANDS.slice(1))('/$name rejects a synthesis that stops at a missing report', command => {
  const unit = command.family === 'research' ? 'type' : 'focus'
  const { text } = compiledBuilds('commands', command.name)[0]
  const fault = seedOnce(text, `Spawn Synthesize also when a ${unit} report is not saved.`,
    `Spawn Synthesize only when every ${unit} report is saved.`)
  expect(flowDefects(command, fault)).toContain('synthesize even when some reports are not saved')
})

const research = COMMANDS[2]
const RESEARCH_BATCH = 'Spawn one Research agent per type in RESEARCH_PLAN, all in a single message.'
const CODEBASE_GATE = 'If `codebase: saved` is absent from `REPORTS`, skip this phase.'
const KNOWLEDGE_PATHS = '`EXPLORATION_OUTPUTS: {RESEARCH_DIR}/codebase.md`'

function researchFlowDefects(text: string): string[] {
  const defects: string[] = []
  const knowledge = text.split('### Phase 7: Feature Knowledge Creation')[1]?.split('\n## ')[0] ?? ''
  if (!text.includes(RESEARCH_BATCH)) defects.push('spawn all planned types in one message')
  if (!knowledge.includes(CODEBASE_GATE) || countOf(knowledge, 'EXPLORATION_OUTPUTS') !== 1 || !knowledge.includes(KNOWLEDGE_PATHS)) {
    defects.push('pass saved paths to Knowledge only with a saved codebase report')
  }
  return defects
}

describe('/research batches the spawns and gives Knowledge only saved paths', () => {
  const builds = compiledBuilds('commands', research.name)
  const on = builds[0].text

  it.each(builds)('$label keeps the research batch and Knowledge gate', ({ text }) => {
    expect(researchFlowDefects(text)).toEqual([])
  })

  it.each([
    [RESEARCH_BATCH, 'spawn all planned types in one message'],
    [CODEBASE_GATE, 'pass saved paths to Knowledge only with a saved codebase report'],
    [KNOWLEDGE_PATHS, 'pass saved paths to Knowledge only with a saved codebase report'],
  ])('rejects loss of %s', (rule, defect) => {
    expect(researchFlowDefects(seedOnce(on, rule, '(rule omitted)'))).toContain(defect)
  })

  it('rejects a wrong trust tier, a wrong title prefix and a foreign run path', () => {
    const row = '| codebase | `<!-- trust: trusted -->`; line 2 starts with `# ` | `<!-- end of research report -->` |'
    for (const wrong of [row.replace(': trusted', ': mixed'), row.replace('`# `', '`## `')]) {
      expect(formatDefects(research, seedOnce(on, row, wrong))).toContain('codebase: boundaries must agree with plan-files.cjs')
    }
    expect(nameDefects(research, seedOnce(on, '{RESEARCH_DIR}/{name}.md', '{RESEARCH_DIR}/foreign.md')))
      .toContain('run directory file not in closed sets: foreign.md')
  })
})

describe('/code-review boundaries and closed names', () => {
  const command = COMMANDS[0]
  const on = compiledBuilds('commands', command.name)[0].text

  it.each([
    ['# {Focus} Review Report', '# {Focus} Wrong Report', '{focus}'],
    ['1–80 characters', '1–90 characters', '{focus}'],
    ['any letter case; ', '', '{focus}'],
    ['<!-- end of review summary -->', '<!-- end -->', 'review-summary'],
  ])('rejects a boundary that replaces %s', (from, to, name) => {
    expect(formatDefects(command, seedOnce(on, from, to))).toContain(`${name}: boundaries must agree with plan-files.cjs`)
  })

  it('rejects a missing focus, a foreign focus and a foreign preparatory path', () => {
    const row = '| architecture | core | diff.patch |'
    const defect = 'the focus or type names and the closed set must agree in both directions'
    expect(nameDefects(command, seedOnce(on, row, ''))).toContain(defect)
    expect(nameDefects(command, seedOnce(on, row, row.replace('architecture', 'unknown')))).toContain(defect)
    expect(nameDefects(command, `${on}\n\`{REVIEW_DIR}/foreign.txt\``)).toContain('run directory file not in closed sets: foreign.txt')
  })

  it.each([
    ['missing patch', REPORT_PREPARATORY_FILES.reviews.filter(file => file !== 'diff-rust.patch'), 'run directory file not in closed sets: diff-rust.patch'],
    ['foreign file', [...REPORT_PREPARATORY_FILES.reviews, 'notes.md'], 'closed preparatory name not used by the command: notes.md'],
  ])('detects a %s in the script export', (_label, names, defect) => {
    expect(nameDefects(command, on, names)).toContain(defect)
  })
})

describe('report-save documentation', () => {
  const platform = loadFile('docs/reference/platform-assumptions.md')
  const verifiedCell = (text: string): string => {
    const rows = text.split('\n').filter(line => line.startsWith('| ')).map(cells)
    const row = rows.find(([topic]) => /\bsubagents?\b/i.test(topic) && /\breport files\b/i.test(topic))
    return row?.[1] ?? ''
  }

  it.each([
    ['version', /\b2\.1\.353\b/],
    ['date', /^2026-12-21\b/],
  ])('records the verified %s on the subagent report row', (_field, pattern) => {
    expect(verifiedCell(platform)).toMatch(pattern)
  })

  it('does not take version evidence from a different row', () => {
    const cell = verifiedCell(platform)
    const fault = seedOnce(platform, cell, 'Not verified') + `\n| Other feature | ${cell} |`
    expect(verifiedCell(fault)).toBe('Not verified')
  })

  it('keeps shell heredoc saves out of the review-methodology references', () => {
    const directory = new URL('../../src/assets/skills/review-methodology/references/', import.meta.url)
    const references = readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter(file => file.isFile() && file.name.endsWith('.md'))
    expect(references.length).toBeGreaterThan(0)
    for (const file of references) {
      const text = readFileSync(join(file.parentPath, file.name), 'utf8')
      expect(text.trim(), file.name).not.toBe('')
      expect(hasShellHeredoc(text), file.name).toBe(false)
    }
    const retiredSave = '```bash\ncat > "$REPORT_FILE" <<\'REPORT\'\n{Generated report content}\nREPORT\n```'
    expect(hasShellHeredoc(retiredSave)).toBe(true)
  })
})
