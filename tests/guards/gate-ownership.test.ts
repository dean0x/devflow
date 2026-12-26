/**
 * Gate-ownership guard (D-GATE-OWNERSHIP).
 *
 * The full test suite has one owner. Before, any agent that "ran the tests" ran
 * whatever the project's test command was, so a single ticket paid for the whole
 * suite from Code, Harden, Test and Validate in turn. Each of the eight agent
 * bodies now carries one `**Gate ownership:**` line that says which checks that
 * agent runs. Only Validate runs the full suite: once per HEAD, at `full` scope.
 * At `changed-only` scope it runs only the tests that cover the changed files.
 *
 * What this holds:
 *
 *   - each body carries exactly one gate line, and its text is the pinned row;
 *   - every body but Validate's also says that only Validate runs the full suite;
 *   - no body but Validate's instructs a full-suite run, and Polish and
 *     Evaluate instruct no build, test or lint command at all;
 *   - Validate orders the full suite only at `full` scope, the default, and says
 *     what `changed-only` runs and how a run with no affected test is reported;
 *   - each /implement and /self-review prompt gives the scope before the file list,
 *     and a `changed-only` prompt asks for the tests that cover the files, deleted ones too;
 *   - the TDD skill defines affected tests and orders one affected-tests run
 *     after the last edit. Its cycle orders targeted tests.
 *
 * The rows are pinned as text, not as intent. A rewording that kept the meaning
 * would still have to change this file, which is the point: the table is the
 * contract the Gate resequencing work builds on, and a quiet edit to one row
 * would put two agents' rows in disagreement. Each arm runs through a named
 * collector and the known-bad probes feed the same collectors a synthetic copy,
 * so a collector that stopped seeing defects fails its own probe.
 */

import { describe, it, expect } from 'vitest'
import { compiledBuilds, loadFile, requireDistFile, resolveAgentSource, resolveCurationOffSource, sectionBetween, seedOnce } from '../helpers.js'

const LABEL = '**Gate ownership:**'
const ONLY_VALIDATE = 'Only Validate runs the full suite.'
const SCAN_BEFORE_TEST = 'If step 5 orders a scan, scan and fix before that run.'
const STATUS_STEP = '\n7. **Set the Status**:'
const ISSUE_FIX = '\n## Mode: issue-fix\n'
const CHECK_STATUS = 'If one did not start or did not pass, never report COMPLETE. Report BLOCKED in `issue-fix` or where a rule below orders it, else FAILED. Name the check.'
const SUITE_EXCEPTION = 'The full suite is the only exception: Validate owns it.'

/** The eight bodies that carry a gate row: the three Code variants (D-CODE-VARIANTS) and five reviewing or gating agents. */
const GATE_ROWS: Readonly<Record<string, string>> = {
  code:
    `Run the targeted tests for your change in its TDD cycle, plus one affected-tests run after your last edit. ${SCAN_BEFORE_TEST} ` +
    'In `issue-fix`, also compile and run the named failing or regression tests. Never the full suite. ' +
    'Batch fixes: one build check per batch, not per edit.',
  // Each variant states the part of Code's row that its modes use.
  fix:
    'Compile and run the named failing or regression tests. Never the full suite. ' +
    'Batch fixes: one build check per batch, not per edit.',
  refactor: 'Run the tests of the touched modules once. Never the full suite.',
  polish: 'Run no build, test or lint command. Reading files and git diffs is not verification.',
  evaluate: 'Run no build, test or lint command. Git read commands only.',
  harden: 'Run only a test file you added or changed, once.',
  test: 'Run the scenario commands. Never the full suite.',
  validate:
    'At `full`, run the full suite once per HEAD. At `changed-only` with no `TEST_COMMAND`, never run it: ' +
    "run only the tests that cover FILES_CHANGED. Always run each changed test file, a changed file's inline tests (Rust `mod tests`) and, for Go, the tests in its directory. " +
    "Find more with both (a) the runner's related-test option (`jest --findRelatedTests --passWithNoTests`, `vitest related --run`), " +
    "else the owning package, if that is not the whole repo, and (b) `git grep -lFwe '<name>'`, for tests that name a changed or deleted file. " +
    'Search a code file by file name and by name without extension, always both; any other file (`.md`, `.json`) by path or file name, else by name without extension. ' +
    'Pass no deleted path to the runner. Single-quote paths. ' +
    'If none of these gives a test, the Test row is `SKIPPED (no affected tests)` and counts as passed.',
}

const GATE_BODIES = Object.keys(GATE_ROWS)

/** The line a body must carry: the row, plus the ownership sentence for everyone but Validate. */
function expectedLine(name: string, tddOff = false): string {
  const row = tddOff ? GATE_ROWS[name].replace(' in its TDD cycle', '') : GATE_ROWS[name]
  return `${LABEL} ${row}${name === 'validate' ? '' : ` ${ONLY_VALIDATE}`}`
}

/** Named collector: gate lines a body does not carry exactly once, or carries reworded. */
function collectRowDefects(name: string, content: string, tddOff = false): string[] {
  const lines = content.split('\n').map(l => l.trim()).filter(l => l.startsWith(LABEL))
  if (lines.length !== 1) return [`${name}: expected exactly one "${LABEL}" line, found ${lines.length}`]
  return lines[0] === expectedLine(name, tddOff) ? [] : [`${name}: gate row differs from the pinned text`]
}

function collectCodeStatusDefects(content: string): string[] {
  const step = sectionBetween(content, STATUS_STEP, ISSUE_FIX)
  if (step === null) return ['missing Code status step']
  const defects: string[] = []
  if (!step.includes(CHECK_STATUS)) defects.push('step 7 lacks the required-check status rule')
  if (!step.includes(SUITE_EXCEPTION)) defects.push('step 7 lacks the full-suite exception')
  const outside = content.replace(step, '')
  const missingCheck = /\b(?:checks?|tests?)\b[^.!?]*\b(?:missing|failed|did not (?:start|run|pass))\b|\bmissing (?:checks?|tests?)\b/i
  const duplicate = outside.split('\n').some(line =>
    /the tests you run must pass/i.test(line) ||
    (missingCheck.test(line) && /\b(?:COMPLETE|BLOCKED|FAILED)\b/.test(line)),
  )
  if (duplicate) defects.push('required-check status rule outside step 7')
  return defects
}

/**
 * A line that instructs running the whole suite. Narrow on purpose: it needs a
 * run verb, then "full", "whole" or "entire", then "suite" or "test suite".
 */
const FULL_SUITE_RUN = /\b(run|runs|execute|re-run)\b[^.\n]{0,40}\b(full|whole|entire)\b[^.\n]{0,20}\bsuite\b/i

/** A line that forbids or assigns the full suite rather than instructing it. */
const FORBIDS_OR_ASSIGNS = /\b(never|do not|don't|only validate|not the full)\b/i

/** Named collector: full-suite instructions in a body that does not own the suite. */
function collectFullSuiteDefects(name: string, content: string): string[] {
  if (name === 'validate') return []
  return content
    .split('\n')
    .filter(l => FULL_SUITE_RUN.test(l) && !FORBIDS_OR_ASSIGNS.test(l))
    .map(l => `${name}: instructs a full-suite run: ${l.trim()}`)
}

/** The scope input: `full` is the default, so a caller that sends no scope keeps the full run. */
const SCOPE_INPUT = '- **VALIDATION_SCOPE**: `full` (default) | `changed-only`'

/** What Validate's gate line must say of a `changed-only` run, one clause each. */
const CHANGED_ONLY_CLAUSES: ReadonlyArray<readonly [label: string, clause: string]> = [
  ['changed-only never runs the full suite, unless the caller sends a TEST_COMMAND', 'At `changed-only` with no `TEST_COMMAND`, never run it:'],
  ['changed-only runs the tests that cover the changed files', 'run only the tests that cover FILES_CHANGED'],
  ['a changed test file always runs, also with a runner that has no related-test option', 'Always run each changed test file,'],
  ['the inline tests of a changed file always run', "a changed file's inline tests (Rust `mod tests`)"],
  ['the Go tests beside a changed file always run', 'for Go, the tests in its directory.'],
  ['both searches always run', 'Find more with both (a) '],
  ['the related-test option selects more, and an empty Jest selection does not fail', "the runner's related-test option (`jest --findRelatedTests --passWithNoTests`, `vitest related --run`)"],
  ['a runner without that option uses the owning package, never the whole repo', 'else the owning package, if that is not the whole repo'],
  ['a second search finds the tests that name a file, which an import search misses', "(b) `git grep -lFwe '<name>'`, for tests that name "],
  ['a deleted file gets the name search', 'a changed or deleted file'],
  ['a code file gets both name searches, so a test that holds its file name does not hide the tests that import it', 'Search a code file by file name and by name without extension, always both;'],
  ['another file gets the search without extension only if the first search finds none', 'any other file (`.md`, `.json`) by path or file name, else by name without extension.'],
  ['a deleted path never reaches the runner', 'Pass no deleted path to the runner.'],
  ['a path reaches the command single-quoted', 'Single-quote paths.'],
  ['only a run with no test from any rule gives a skipped Test row', 'If none of these gives a test, '],
  ['a run with no affected test is reported and does not fail', 'the Test row is `SKIPPED (no affected tests)` and counts as passed'],
]

/** A sentence that orders a run of every test, whatever words it uses for the suite. Wider than FULL_SUITE_RUN, which reads the other bodies. */
const ALL_TESTS_RUN = /\b(run|runs|execute|re-run)\b[^.\n]{0,40}\b(full|whole|entire|complete|all|every)\b[^.\n]{0,20}\b(suite|tests?)\b/i

/** The one full-suite order that Validate may carry. */
const FULL_SCOPE_ORDER = 'At `full`, run the full suite once per HEAD.'

/** Named collector (#855): full-suite orders in Validate that no `full` scope limits, and lost `changed-only` rules. */
function collectScopeDefects(content: string): string[] {
  const lines = content.split('\n')
  const gate = lines.find(l => l.startsWith(LABEL)) ?? ''
  return [
    ...lines.flatMap(l => l.split(/(?<=\.) /)).map(s => s.replace(LABEL, '').trim())
      .filter(s => ALL_TESTS_RUN.test(s) && !FORBIDS_OR_ASSIGNS.test(s) && s !== FULL_SCOPE_ORDER)
      .map(s => `orders the full suite at any scope: ${s}`),
    ...(lines.includes(SCOPE_INPUT) ? [] : ['the scope input does not make full the default']),
    ...CHANGED_ONLY_CLAUSES.filter(([, clause]) => !gate.includes(clause)).map(([label]) => `lost: ${label}`),
  ]
}

/** The prompts of a command's Validate spawns, fenced or not. */
const validatePrompts = (md: string): string[] =>
  [...md.matchAll(/Agent\(subagent_type="Validate"[^\n]*\n"([^"]*)"/g)].map(m => m[1])

/**
 * Named collector (#855): a Validate prompt whose scope the header rule can miss, or whose `changed-only` run
 * misses a deleted file. A `FILES_CHANGED` line ends the header, so the scope comes before it.
 */
function collectScopePromptDefects(label: string, md: string): string[] {
  return validatePrompts(md).flatMap((prompt, i) => {
    const at = `${label} Validate #${i + 1}`
    const lines = prompt.split('\n')
    const scope = lines.findIndex(l => l.startsWith('VALIDATION_SCOPE: '))
    const files = lines.findIndex(l => l.startsWith('FILES_CHANGED: '))
    const changedOnly = lines.includes('VALIDATION_SCOPE: changed-only')
    return [
      ...(scope !== -1 && scope < files ? [] : [`${at}: VALIDATION_SCOPE does not come before FILES_CHANGED`]),
      ...(changedOnly && !prompt.includes('the tests that cover these files') ? [`${at}: does not ask for the tests that cover these files`] : []),
      ...(changedOnly && !/`git [^`\n]*diff --name-only --no-renames /.test(prompt) ? [`${at}: the file list hides a deleted or renamed path`] : []),
      ...(changedOnly && !prompt.includes('`git -c core.quotePath=false diff ') ? [`${at}: the file list escapes a path with non-ASCII letters`] : []),
    ]
  })
}

/** [label, text, Validate spawns] of the commands that send a scope with a file list, in both curation builds. */
const SCOPE_PROMPT_DOCS = ([['implement', 2], ['self-review', 1], ['debug', 1]] as const).flatMap(([name, spawns]) => [
  [`${name}.md`, requireDistFile(`${name}.md`), spawns] as const,
  [`curation-off ${name}.md`, resolveCurationOffSource('commands', name) ?? '', spawns] as const,
])

/** A shell command that builds, tests or lints. */
const BUILD_TEST_LINT_COMMAND = /\b(npm|pnpm|yarn|npx|cargo|go|make|tsc|eslint|vitest|jest|pytest)\s+(run\s+)?(build|test|lint|typecheck|check|vet)\b/i

/** Named collector: build, test or lint commands in a body that must not run any. */
function collectCommandDefects(name: string, content: string): string[] {
  if (name !== 'polish' && name !== 'evaluate') return []
  return content
    .split('\n')
    .filter(l => BUILD_TEST_LINT_COMMAND.test(l))
    .map(l => `${name}: instructs a build, test or lint command: ${l.trim()}`)
}

const AFFECTED_RUN_ORDER = /\b(?:run\b[^.!?\n]*\baffected[- ]tests\b|affected[- ]tests run\b)/gi
const TARGETED_REFACTOR = 'Run the targeted tests after every refactoring step.'

/** Named collector: the TDD cycle orders targeted tests and one affected-tests run follows the last edit. */
function collectTddDefects(skill: string): string[] {
  const defects: string[] = []
  const need = (what: string, ok: boolean): void => { if (!ok) defects.push(what) }
  need('the cycle orders targeted tests and assigns one affected-tests run after the last edit', skill.includes(
    'In each step below, run the targeted tests: the tests of the behavior you work on. The one affected-tests run comes after your last edit; the full suite belongs to Validate.',
  ))
  const runs = [...skill.matchAll(AFFECTED_RUN_ORDER)].length
  need(`the skill orders one affected-tests run (found ${runs})`, runs === 1)
  need('Step 2 checkpoint says "The targeted tests pass"', skill.includes('**Checkpoint:** The targeted tests pass.'))
  need('Step 3 runs the targeted tests after every refactoring step', skill.includes(TARGETED_REFACTOR))
  need('Step 3 checkpoint says "The targeted tests still pass"', skill.includes('**Checkpoint:** The targeted tests still pass.'))
  need('the cycle checklist says "The targeted tests pass"', skill.includes('The targeted tests pass, not just the new one'))
  need('the cycle does not order "all tests"', !/^\*\*Checkpoint:\*\* All tests (still )?pass/m.test(skill) && !skill.includes('ALL tests pass'))
  const definitions = skill.split('**Affected tests**').length - 1
  need(`the term is defined exactly once (found ${definitions})`, definitions === 1)
  need('the definition names Jest and Vitest related-test selection', skill.includes('`--findRelatedTests`') && skill.includes("Vitest's `related`"))
  need('the definition falls back to the owning package or path', skill.includes('the package or path that owns them'))
  return defects
}

const body = (name: string): string => resolveAgentSource(name).content
const codeBuilds = compiledBuilds('agents', 'code').map(build => ({ ...build, tddOff: build.key.endsWith('tdd-off') }))

const tddSkill = (): string => loadFile('src/assets/skills/test-driven-development/SKILL.md')

describe('D-GATE-OWNERSHIP: who runs which check', () => {
  it('there are eight gate bodies, one per gate row', () => {
    expect(GATE_BODIES.length).toBeGreaterThanOrEqual(8)
  })

  it('each other body carries exactly its pinned gate row', () => {
    for (const name of GATE_BODIES.filter(name => name !== 'code')) expect(collectRowDefects(name, body(name))).toEqual([])
  })

  it.each(codeBuilds)('$label orders one affected-tests run in both modes', ({ text, tddOff }) => {
    expect(text.trim().length).toBeGreaterThan(0)
    expect(collectRowDefects('code', text, tddOff)).toEqual([])
  })

  it('every body but Validate\'s says that only Validate runs the full suite', () => {
    for (const name of GATE_BODIES.filter(n => n !== 'validate')) {
      expect(body(name), `${name}.md must say it`).toContain(ONLY_VALIDATE)
    }
  })

  it('no body but Validate\'s instructs a full-suite run', () => {
    for (const name of GATE_BODIES) expect(collectFullSuiteDefects(name, body(name))).toEqual([])
  })

  it('Validate runs the full suite at full scope only, and states what changed-only runs', () => {
    expect(collectScopeDefects(body('validate'))).toEqual([])
  })

  it('known-bad probe: an unscoped full-suite order in Validate is reported, in the gate line or outside it', () => {
    const real = body('validate')
    const order = 'Run the full suite once per HEAD.'
    expect(collectScopeDefects(seedOnce(real, FULL_SCOPE_ORDER, order))).toEqual([`orders the full suite at any scope: ${order}`])
    expect(collectScopeDefects(`${real}\n${order}\n`)).toEqual([`orders the full suite at any scope: ${order}`])
  })

  it('known-bad probe: an order in Validate to run all tests, in other words than "full suite", is reported', () => {
    const real = body('validate')
    expect(collectScopeDefects(real)).toEqual([])
    for (const order of [
      'If FILES_CHANGED holds a config file, run all tests.',
      'At `changed-only`, run every test of the project.',
      'Run the complete test suite after the lint.',
      'At `full`, and at `changed-only` with no related test, run the full suite.',
    ]) {
      expect(collectScopeDefects(`${real}\n${order}\n`)).toEqual([`orders the full suite at any scope: ${order}`])
    }
  })

  it.each(CHANGED_ONLY_CLAUSES)('known-bad probe: Validate without the rule is reported: %s', (label, clause) => {
    expect(collectScopeDefects(seedOnce(body('validate'), clause, ''))).toEqual([`lost: ${label}`])
  })

  it('known-bad probe: a scope that is only a hint is reported', () => {
    expect(collectScopeDefects(seedOnce(body('validate'), SCOPE_INPUT, '- **VALIDATION_SCOPE**: `full` | `changed-only` (a test-filter hint)')))
      .toEqual(['the scope input does not make full the default'])
  })

  it.each(SCOPE_PROMPT_DOCS)('%s gives Validate the scope first, and the deleted files at changed-only', (label, md, spawns) => {
    expect(validatePrompts(md)).toHaveLength(spawns)
    expect(collectScopePromptDefects(label, md)).toEqual([])
  })

  it('known-bad probe: a late scope, a prompt for the modified files only and a list without deleted files or with escaped paths are reported', () => {
    const bad = 'Agent(subagent_type="Validate"):\n"FILES_CHANGED: {output of `git diff --name-only --diff-filter=d A..HEAD`}\nVALIDATION_SCOPE: changed-only\nRun build, typecheck, lint, test on modified files"\n'
    expect(collectScopePromptDefects('x', bad)).toEqual([
      'x Validate #1: VALIDATION_SCOPE does not come before FILES_CHANGED',
      'x Validate #1: does not ask for the tests that cover these files',
      'x Validate #1: the file list hides a deleted or renamed path',
      'x Validate #1: the file list escapes a path with non-ASCII letters',
    ])
  })

  it('Polish and Evaluate instruct no build, test or lint command', () => {
    for (const name of ['polish', 'evaluate']) expect(collectCommandDefects(name, body(name))).toEqual([])
  })

  it('the TDD skill orders targeted tests in the cycle and one affected-tests run after the last edit', () => {
    const skill = tddSkill()
    expect(skill).toContain('## The Cycle')
    expect(collectTddDefects(skill)).toEqual([])
  })

  it('known-bad probe: a seeded "run the full test suite" line in a copy of code.md is reported', () => {
    const seeded = `${body('code')}\n5. Run the full test suite before you commit.\n`
    expect(collectFullSuiteDefects('code', seeded)).toEqual([
      'code: instructs a full-suite run: 5. Run the full test suite before you commit.',
    ])
    expect(collectFullSuiteDefects('validate', seeded), 'Validate owns the suite').toEqual([])
  })

  it.each(codeBuilds)('$label reports a lost scan order, a lost row and a doubled row', ({ text, tddOff }) => {
    expect(collectRowDefects('code', text, tddOff)).toEqual([])
    expect(collectRowDefects('code', seedOnce(text, SCAN_BEFORE_TEST, ''), tddOff)).toEqual([
      'code: gate row differs from the pinned text',
    ])
    expect(collectRowDefects('code', text.replace(LABEL, '**Gate:**'), tddOff)).toEqual([
      'code: expected exactly one "**Gate ownership:**" line, found 0',
    ])
    expect(collectRowDefects('code', `${text}\n${expectedLine('code', tddOff)}\n`, tddOff)).toEqual([
      'code: expected exactly one "**Gate ownership:**" line, found 2',
    ])
  })

  it.each(codeBuilds)('$label assigns required-check status only to step 7', ({ text }) => {
    expect(text).toContain('## Responsibilities')
    expect(collectCodeStatusDefects(text)).toEqual([])
    expect(collectCodeStatusDefects(seedOnce(text, CHECK_STATUS, ''))).toEqual(['step 7 lacks the required-check status rule'])
    expect(collectCodeStatusDefects(seedOnce(text, SUITE_EXCEPTION, ''))).toEqual(['step 7 lacks the full-suite exception'])
    const duplicate = seedOnce(text, '4. **Run tests**:', '4. **Run tests**: If a required check did not run, report FAILED.')
    expect(collectCodeStatusDefects(duplicate)).toEqual(['required-check status rule outside step 7'])
  })

  it('known-bad probe: a build command in Polish is reported', () => {
    expect(collectCommandDefects('polish', `${body('polish')}\nThen run \`npm run lint\` to confirm.\n`)).toEqual([
      'polish: instructs a build, test or lint command: Then run `npm run lint` to confirm.',
    ])
  })

  it('reports a second affected-tests run if the old refactor order returns', () => {
    const skill = tddSkill()
    expect(collectTddDefects(skill)).toEqual([])
    expect(collectTddDefects(skill.replace(TARGETED_REFACTOR, 'Run the affected tests after every refactoring step.'))).toEqual([
      'the skill orders one affected-tests run (found 2)',
      'Step 3 runs the targeted tests after every refactoring step',
    ])
  })

  it('rejects an order to run all tests in the TDD cycle', () => {
    const skill = tddSkill()
    const bad = seedOnce(skill, '**Checkpoint:** The targeted tests pass.', '**Checkpoint:** All tests pass.')
    expect(collectTddDefects(bad)).toContain('the cycle does not order "all tests"')
  })
})
