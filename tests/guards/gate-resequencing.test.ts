/**
 * Gate-resequencing guards (#421, t04): the pieces of the gate rework that no
 * single command suite owns.
 *
 *   D-SCRUTINIZE-STATUS      Harden reports `PASS | FIXED | BLOCKED` and every
 *                            file that states or reads the status uses that word set:
 *                            its own Output, the quality-gates skill and report
 *                            template, /implement Phase 4 and /self-review Phase 2.
 *                            READY is not a status
 *                            of Harden or quality-gates, and no Harden output
 *                            lists Naming or Consistency as PASS or FIXED: those two
 *                            belong to Polish and are reported as SKIP.
 *   D-GATE-DUTY-OWNERSHIP    Each duty that Evaluate, Harden and Polish once
 *                            repeated has one owner: stub and wiring detection and the
 *                            FEATURE_KNOWLEDGE pattern judgment belong to Harden;
 *                            the naming and consistency standard belongs to Polish.
 *   D-VALIDATE-ONCE          /self-review records HEAD_BEFORE before Polish and runs
 *                            a changed-only Validate whenever HEAD moved, so a
 *                            Polish-only commit is validated too.
 *   D-VALIDATE-STATUS-ROUTE  (#695) /self-review Phase 3 continues only on a Validate
 *                            PASS: FAIL, BLOCKED, any other status and no status halt
 *                            with the cause, so a blocked run never reads as a pass.
 *   D-CI-WAIT-INLINE         /resolve no longer claims one push path: its CI gate pushes
 *                            with its own command, and its test-plan refresh and its
 *                            Report cover any successful push of the run.
 *   D-EVALUATE-NO-PR-INPUT   (#483) Evaluate takes no PR input: the Evaluate spawn of
 *                            /implement, in both builds, and `evaluate.md` hold no PR
 *                            key, no PR word and no pull request text.
 *
 * Every guard has a named collector, a non-empty-corpus assertion and a known-bad probe
 * run through the same collector. The absence guards (no READY, no stub judgment in
 * Evaluate, no single-push claim) pass vacuously on missing text, so each probe seeds the
 * defect and each test asserts the corpus it read.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import * as path from 'path'

import { PR_ONLY_KEYS, ROOT, compiledBuilds, countOf, isAgentBlock, parseFences, requireDistFile, resolveAgentSource, resolveCurationOffSource, sectionBetween } from '../helpers.js'
import { seedOnce } from './level-guard-helpers.js'

const skill = (rel: string): string => readFileSync(path.join(ROOT, 'src', 'assets', 'skills', 'quality-gates', rel), 'utf-8')

// ---------------------------------------------------------------------------
// D-SCRUTINIZE-STATUS
// ---------------------------------------------------------------------------

interface StatusFiles {
  readonly harden: string
  readonly skillMd: string
  readonly template: string
  readonly implement: string
  readonly selfReview: string
}

function statusFiles(): StatusFiles {
  return {
    harden: resolveAgentSource('harden').content,
    skillMd: skill('SKILL.md'),
    template: skill(path.join('references', 'report-template.md')),
    implement: requireDistFile('implement.md'),
    selfReview: requireDistFile('self-review.md'),
  }
}

/** Naming or Consistency rendered as a PASS or FIXED verdict, in a bullet or a table row. */
const POLISH_PILLAR_AS_VERDICT = /^\s*(?:[-*]\s*(?:Naming|Consistency):|\|\s*(?:Naming|Consistency)\s*\|)[^\n]*\b(?:PASS|FIXED)\b/m

/**
 * Named collector: where the three-word status is missing from a file that states or
 * reads it, where READY is still a status, and where Harden still grades a pillar
 * Polish owns.
 */
function collectStatusDefects(f: StatusFiles): string[] {
  const out: string[] = []
  const need = (what: string, ok: boolean): void => { if (!ok) out.push(what) }
  need('harden.md: Output does not declare `### Status: PASS | FIXED | BLOCKED`', f.harden.includes('### Status: PASS | FIXED | BLOCKED'))
  need('harden.md: the exempt field is not the Status line', /Exempt, inline in full: the `### Status` line \(commands read the status from it\)\./.test(f.harden))
  need('harden.md: the three statuses are not defined', /PASS if no change was needed, FIXED if you committed fixes and none of P0 or P1 remain, and BLOCKED when a P0 cannot be fixed in scope/.test(f.harden))
  need('quality-gates SKILL.md: the overall status is not PASS / FIXED / BLOCKED', f.skillMd.includes('Status: PASS / FIXED / BLOCKED'))
  need('report-template.md: the overall status is not PASS / FIXED / BLOCKED', f.template.includes('**Status**: PASS / FIXED / BLOCKED'))
  const definitions = f.template.slice(f.template.indexOf('## Status Definitions'), f.template.indexOf('## Report Checklist'))
  for (const status of ['PASS', 'FIXED', 'BLOCKED']) {
    need(`report-template.md: the Status Definitions table has no overall meaning for ${status}`, new RegExp(`^\\| ${status} \\|[^|]*\\|[^|]*\\S[^|]*\\|$`, 'm').test(definitions))
  }
  need('/implement Phase 4 does not read PASS | FIXED | BLOCKED', /Harden agent reports `### Status: PASS \| FIXED \| BLOCKED`/.test(f.implement))
  need('/self-review does not read STATUS (PASS|FIXED|BLOCKED)', f.selfReview.includes('Extract: STATUS (PASS|FIXED|BLOCKED)'))
  for (const [name, text] of [['harden.md', f.harden], ['quality-gates SKILL.md', f.skillMd], ['report-template.md', f.template]] as const) {
    if (/\bREADY\b/.test(text)) out.push(`${name}: READY is still a status`)
    if (POLISH_PILLAR_AS_VERDICT.test(text)) out.push(`${name}: Naming or Consistency is graded PASS or FIXED`)
    if (/Polish agent/.test(text)) out.push(`${name}: names the Polish agent, which /implement runs only at full`)
  }
  return out
}

describe('D-SCRUTINIZE-STATUS (#421 AC-23/24): one status vocabulary across the five files', () => {
  it('every file states or reads PASS | FIXED | BLOCKED, READY is gone, and Naming and Consistency are SKIP', () => {
    const f = statusFiles()
    for (const [name, text] of Object.entries(f)) expect(text.length, `${name}: nothing read`).toBeGreaterThan(500)
    expect(collectStatusDefects(f)).toEqual([])
  })

  it('known-bad probes: READY restored, a lost FIXED, a graded Naming row and a lost status row are each reported', () => {
    const f = statusFiles()
    expect(collectStatusDefects({ ...f, skillMd: f.skillMd.replace('Status: PASS / FIXED / BLOCKED', 'Status: READY / BLOCKED') })).toEqual([
      'quality-gates SKILL.md: the overall status is not PASS / FIXED / BLOCKED',
      'quality-gates SKILL.md: READY is still a status',
    ])
    expect(collectStatusDefects({ ...f, harden: f.harden.replace('### Status: PASS | FIXED | BLOCKED', '### Status: PASS | BLOCKED') })).toEqual([
      'harden.md: Output does not declare `### Status: PASS | FIXED | BLOCKED`',
    ])
    expect(collectStatusDefects({ ...f, template: f.template.replace('| Naming | SKIP | not graded here |', '| Naming | PASS | Clear names |') })).toEqual([
      'report-template.md: Naming or Consistency is graded PASS or FIXED',
    ])
    expect(collectStatusDefects({ ...f, harden: f.harden.replace('- Naming: SKIP (not graded here)', '- Naming: PASS | FIXED (description)') })).toEqual([
      'harden.md: Naming or Consistency is graded PASS or FIXED',
    ])
    expect(collectStatusDefects({ ...f, harden: f.harden.replace('- Naming: SKIP (not graded here)', '- Naming: SKIP (Polish agent)') })).toEqual([
      'harden.md: names the Polish agent, which /implement runs only at full',
    ])
    expect(collectStatusDefects({ ...f, template: f.template.replace('| FIXED | Issue found and resolved | Fixes were committed and every P0 and P1 is fixed |', '| FIXED | Issue found and resolved | |') })).toEqual([
      'report-template.md: the Status Definitions table has no overall meaning for FIXED',
    ])
  })
})

// ---------------------------------------------------------------------------
// D-GATE-DUTY-OWNERSHIP
// ---------------------------------------------------------------------------

type Body = 'harden' | 'evaluate' | 'polish'

/** One duty: the phrases that state it, and the one body that may hold them. */
const DUTIES: ReadonlyArray<{ readonly label: string; readonly owner: Body; readonly phrase: RegExp }> = [
  { label: 'stub and wiring detection', owner: 'harden', phrase: /\bstubs?\b|\bwir(?:ed|ing)\b|Artifact Depth/i },
  { label: 'FEATURE_KNOWLEDGE pattern and anti-pattern judgment', owner: 'harden', phrase: /anti-patterns?\b|\*\*FEATURE_KNOWLEDGE\*\*.*Check each bullet against the changes/i },
  { label: 'the naming and consistency standard', owner: 'polish', phrase: /consistent naming conventions/i },
]

/** Named collector: a duty phrase held by a body that does not own it, or by no body at all. */
function collectDutyOwnershipDefects(bodies: Readonly<Record<Body, string>>): string[] {
  const out: string[] = []
  for (const duty of DUTIES) {
    const holders = (Object.keys(bodies) as Body[]).filter(b => duty.phrase.test(bodies[b]))
    if (holders.length === 0) out.push(`${duty.label}: no body states it`)
    else if (holders.length !== 1 || holders[0] !== duty.owner) out.push(`${duty.label}: held by ${holders.join(', ')}, owned by ${duty.owner}`)
  }
  if (/before handoff to Polish agent/.test(bodies.harden)) out.push('harden.md still says it hands off to Polish')
  return out
}

const dutyBodies = (): Record<Body, string> => ({
  harden: resolveAgentSource('harden').content,
  evaluate: resolveAgentSource('evaluate').content,
  polish: resolveAgentSource('polish').content,
})

describe('D-GATE-DUTY-OWNERSHIP (#421 AC-25): each duty has one owner among Harden, Evaluate and Polish', () => {
  it('stubs and wiring and pattern judgment are Harden\'s alone; the naming standard is Polish\'s alone', () => {
    const bodies = dutyBodies()
    for (const [name, text] of Object.entries(bodies)) expect(text.length, `${name}: nothing read`).toBeGreaterThan(500)
    expect(collectDutyOwnershipDefects(bodies)).toEqual([])
  })

  it('Evaluate lost its Artifact Depth step and table, its Wired boundary and its stub misalignment line', () => {
    const evaluate = dutyBodies().evaluate
    for (const gone of ['Artifact Depth', 'Wired', '| stub |', 'Stubs or placeholders', 'incomplete` ', 'Exists | Substantive']) expect(evaluate, gone).not.toContain(gone)
    expect(evaluate).toContain('| incomplete |')
  })

  it('known-bad probes: a stub judgment re-added to Evaluate, a lost owner and a restored hand-off are each reported', () => {
    const bodies = dutyBodies()
    const stubbed = bodies.evaluate.replace('| intent_drift |', '| stub | {placeholder, not real logic} | {file paths} | {what real implementation needs} |\n| intent_drift |')
    expect(stubbed, 'the seed must land').not.toBe(bodies.evaluate)
    expect(collectDutyOwnershipDefects({ ...bodies, evaluate: stubbed })).toEqual(['stub and wiring detection: held by harden, evaluate, owned by harden'])
    const patterned = `${bodies.evaluate}\nCheck the code against documented anti-patterns.\n`
    expect(collectDutyOwnershipDefects({ ...bodies, evaluate: patterned })).toEqual(['FEATURE_KNOWLEDGE pattern and anti-pattern judgment: held by harden, evaluate, owned by harden'])
    const orphan = bodies.harden.replace(/^2\. Check all P0 pillars\..*$/m, '2. Check all P0 pillars.')
    expect(orphan, 'the seed must land').not.toBe(bodies.harden)
    expect(collectDutyOwnershipDefects({ ...bodies, harden: orphan })).toEqual(['stub and wiring detection: no body states it'])
    expect(collectDutyOwnershipDefects({ ...bodies, harden: `${bodies.harden}\nfix issues before handoff to Polish agent` })).toEqual(['harden.md still says it hands off to Polish'])
  })
})

// ---------------------------------------------------------------------------
// D-VALIDATE-ONCE — /self-review
// ---------------------------------------------------------------------------

/** What one /self-review run committed, and whether its Phase 3 runs. */
interface SelfReviewCase {
  readonly label: string
  readonly polishCommitted: boolean
  readonly harden: 'PASS' | 'FIXED'
  readonly hardenCommitted: boolean
}

const SELF_REVIEW_CASES: readonly SelfReviewCase[] = [
  { label: 'Polish committed, Harden PASS', polishCommitted: true, harden: 'PASS', hardenCommitted: false },
  { label: 'Harden FIXED, Polish clean', polishCommitted: false, harden: 'FIXED', hardenCommitted: true },
  { label: 'both committed', polishCommitted: true, harden: 'FIXED', hardenCommitted: true },
  { label: 'nothing committed', polishCommitted: false, harden: 'PASS', hardenCommitted: false },
]

/** Phase 3's own text: from its heading to the report phase. */
function selfReviewPhase3(md: string): string | null {
  const at = md.indexOf('### Phase 3: Conditional Validation')
  const end = md.indexOf('### Phase 4: Report')
  return at === -1 || end === -1 ? null : md.slice(at, end)
}

/**
 * The trigger Phase 3 states, read as a predicate over a run: keyed on HEAD having
 * moved, or (before #421) on Harden's FIXED status; null when it states neither.
 */
function phase3Triggers(phase3: string, c: SelfReviewCase): boolean | null {
  if (/only if HEAD moved/.test(phase3) && /differs from `HEAD_BEFORE`/.test(phase3)) return c.polishCommitted || c.hardenCommitted
  if (/STATUS == FIXED/.test(phase3)) return c.harden === 'FIXED'
  return null
}

/** Named collector: runs whose commits Phase 3 leaves unvalidated (or validates for nothing), plus its structural parts. */
function collectSelfReviewDefects(md: string): string[] {
  const phase3 = selfReviewPhase3(md)
  if (phase3 === null) return ['no Phase 3 section']
  const out: string[] = []
  for (const c of SELF_REVIEW_CASES) {
    const triggers = phase3Triggers(phase3, c)
    const committed = c.polishCommitted || c.hardenCommitted
    if (triggers === null) out.push(`${c.label}: Phase 3 states no trigger`)
    else if (committed && !triggers) out.push(`${c.label}: the commit is unvalidated`)
    else if (!committed && triggers) out.push(`${c.label}: Phase 3 validates a run that committed nothing`)
  }
  const at = (anchor: string): number => md.indexOf(anchor)
  if (at('Record `HEAD_BEFORE` (`git rev-parse HEAD`)') === -1 || at('Record `HEAD_BEFORE` (`git rev-parse HEAD`)') > at('Agent(subagent_type="Polish"')) out.push('HEAD_BEFORE is not recorded before Polish')
  if (!phase3.includes('git -c core.quotePath=false diff --name-only --no-renames HEAD_BEFORE..HEAD') || !phase3.includes('VALIDATION_SCOPE: changed-only')) out.push('Phase 3 is not changed-only over HEAD_BEFORE..HEAD')
  if (!phase3.includes('**If FAIL:** Report validation failures to user and halt')) out.push('Phase 3 has no FAIL arm that halts')
  if (!phase3.includes('If STATUS is BLOCKED, skip this phase')) out.push('BLOCKED does not halt before Phase 3')
  if (/changes_made|HARDEN_CHANGES/.test(md)) out.push('a command still parses changes_made')
  return out
}

describe('D-VALIDATE-ONCE (#421 AC-15): /self-review validates whenever HEAD moved, Polish-only commits included', () => {
  it('Phase 3 keys on HEAD, and HEAD_BEFORE precedes Polish', () => {
    const md = requireDistFile('self-review.md')
    expect(selfReviewPhase3(md)?.length, 'no Phase 3 read').toBeGreaterThan(200)
    expect(collectSelfReviewDefects(md)).toEqual([])
  })

  it('known-bad probe: the Phase 3 text before #421, with a Polish-only commit and a PASS Harden, reports the commit unvalidated', () => {
    const md = requireDistFile('self-review.md')
    const phase3 = selfReviewPhase3(md)!
    const before = md.replace(phase3, '### Phase 3: Conditional Validation\n\nIf Harden agent made changes (STATUS == FIXED):\n\nAgent(subagent_type="Validate"):\n"FILES_CHANGED: {harden_modified_files}\nVALIDATION_SCOPE: changed-only"\n\n**If FAIL:** Report validation failures to user and halt\n\n')
    expect(before, 'the seed must land').not.toBe(md)
    const defects = collectSelfReviewDefects(before)
    expect(defects).toContain('Polish committed, Harden PASS: the commit is unvalidated')
    expect(defects).toContain('Phase 3 is not changed-only over HEAD_BEFORE..HEAD')
  })

  it('known-bad probes: HEAD_BEFORE recorded after Polish and a lost BLOCKED skip are reported', () => {
    const md = requireDistFile('self-review.md')
    const late = md.replace('Record `HEAD_BEFORE` (`git rev-parse HEAD`)', 'Note the head (`git rev-parse HEAD`)')
    expect(collectSelfReviewDefects(late)).toContain('HEAD_BEFORE is not recorded before Polish')
    expect(collectSelfReviewDefects(md.replace('If STATUS is BLOCKED, skip this phase', 'If STATUS is BLOCKED, continue'))).toEqual(['BLOCKED does not halt before Phase 3'])
  })
})

// ---------------------------------------------------------------------------
// D-VALIDATE-STATUS-ROUTE — /self-review Phase 3 (#695)
// ---------------------------------------------------------------------------

/** Each Validate report Phase 3 can receive; `null` is a report with no Status line. */
const VALIDATE_STATUSES: readonly (string | null)[] = ['PASS', 'FAIL', 'BLOCKED', 'UNKNOWN', null]

/** The step Phase 3 states for one Validate status, read from its arms; null when no arm covers it. */
function validateStatusRoute(phase3: string, status: string | null): 'continue' | 'halt' | null {
  const arm = (lead: string): string | null => phase3.split('\n').find(l => l.startsWith(lead)) ?? null
  const step = (line: string | null): 'continue' | 'halt' | null =>
    line === null ? null : /\bContinue to report\b/.test(line) ? 'continue' : /\bhalt\b/.test(line) ? 'halt' : null
  const named = status === null ? null : arm(`**If ${status}:**`)
  if (named !== null) return step(named)
  const other = arm('**Any other or missing Status**')
  return other !== null && other.includes('its cause') ? step(other) : null
}

/** Named collector: Validate statuses Phase 3 lets through as a pass, or routes nowhere. */
function collectValidateRouteDefects(md: string): string[] {
  const phase3 = selfReviewPhase3(md)
  if (phase3 === null) return ['no Phase 3 section']
  const out: string[] = []
  for (const status of VALIDATE_STATUSES) {
    const label = status ?? 'no status'
    const route = validateStatusRoute(phase3, status)
    const expected = status === 'PASS' ? 'continue' : 'halt'
    if (route === null) out.push(`${label}: Phase 3 states no step`)
    else if (route !== expected) out.push(`${label}: Phase 3 says ${route}, not ${expected}`)
  }
  return out
}

describe('D-VALIDATE-STATUS-ROUTE (#695): /self-review continues only on a Validate PASS', () => {
  for (const [build, md] of [['curation-on', requireDistFile('self-review.md')], ['curation-off', resolveCurationOffSource('commands', 'self-review') ?? '']] as const) {
    it(`${build}: every status other than PASS halts with its cause`, () => {
      expect(selfReviewPhase3(md)?.length, `no Phase 3 read in ${build}`).toBeGreaterThan(200)
      expect(collectValidateRouteDefects(md)).toEqual([])
    })
  }

  it('known-bad probe: the Phase 3 arms before #695 route BLOCKED and no status nowhere', () => {
    const md = requireDistFile('self-review.md')
    const other = md.split('\n').find(l => l.startsWith('**Any other or missing Status**'))
    expect(other, 'the seed must land').toBeDefined()
    expect(collectValidateRouteDefects(md.replace(`${other}\n`, ''))).toEqual([
      'BLOCKED: Phase 3 states no step',
      'UNKNOWN: Phase 3 states no step',
      'no status: Phase 3 states no step',
    ])
  })

  it('known-bad probes: an arm that continues, or one without the cause, is reported', () => {
    const md = requireDistFile('self-review.md')
    const other = md.split('\n').find(l => l.startsWith('**Any other or missing Status**'))!
    expect(collectValidateRouteDefects(md.replace(other, '**If BLOCKED:** Continue to report\n' + other))).toEqual(['BLOCKED: Phase 3 says continue, not halt'])
    expect(collectValidateRouteDefects(md.replace(other, other.replace('its cause', 'the reason')))).toEqual([
      'BLOCKED: Phase 3 states no step',
      'UNKNOWN: Phase 3 states no step',
      'no status: Phase 3 states no step',
    ])
  })
})

// ---------------------------------------------------------------------------
// D-CI-WAIT-INLINE — /resolve's pushes
// ---------------------------------------------------------------------------

const RESOLVE_PUSH = 'git -C \'{worktree}\' push; echo "exit=$?"'
const PUSH_FENCE = `\`\`\`bash\n${RESOLVE_PUSH}\n\`\`\``
const PHASE7 = '### Phase 7: Verification Gate'
const PHASE8 = '### Phase 8: CI Status Gate'
const PHASE9 = '### Phase 9'
const STEP0 = '**Step 9b-0: Re-verify stale test-plan items**'
const PUSH_STEP = '**Push.**'
const PUSHES_THAT_COUNT = "Run this step only when a push of this run succeeded — Phase 7's or the push of Phase 8's gate"

/** Named collector: /resolve claiming one push path, or its gate, 9b-0 and Report not covering the gate's push. */
function collectResolvePushDefects(md: string): string[] {
  const out: string[] = []
  if (/the one way \/(?:devflow:)?resolve moves the PR head/.test(md)) out.push('9b-0 still claims Phase 7\'s push is the one way /resolve moves the PR head')
  const phase8 = sectionBetween(md, PHASE8, PHASE9) ?? ''
  if (!phase8.includes(RESOLVE_PUSH)) out.push('Phase 8 names no push of its own')
  if (phase8.split(RESOLVE_PUSH).length - 1 !== 1) out.push('Phase 8 does not spell its push exactly once')
  if (/--force|\bpush -f\b/.test(phase8)) out.push('the Phase 8 push may force')
  if (!phase8.includes('`TRACEABILITY: DEGRADED (ci push failed)`')) out.push('Phase 8 has no ci push failed arm')
  if (!phase8.includes('never forced, and no retry')) out.push('the Phase 8 push does not say never forced, no retry')
  const step = sectionBetween(md, STEP0, '**Step 9b-') ?? ''
  if (!step.includes(PUSHES_THAT_COUNT)) out.push('9b-0 does not cover a Phase 8 push')
  if (!md.includes('- Push: {PUSH_RESULT, plus any knowledge result}')) out.push('the Report\'s Push line does not use the last code push result')
  return out
}

const FAILED_VALUE = '`PUSH_RESULT` is `DEGRADED (knowledge check failed)`'
/** The route line up to the phase name, which differs per compliance arm. */
const ROUTE_STOP = '**Route after push:** after every worktree\'s Phase 7, route each by its own values. VERIFICATION_STATUS = PASS and `PUSH_RESULT` is not `DEGRADED (knowledge check failed)` → continue to Phase 8 (CI gate) for it. Else → skip Phase 8 for it and continue with Phase 9'
/** The first paragraph of Phase 8 after its Requires line: the loop head, which holds the stop for one worktree. */
const PHASE8_HEAD = '**Requires:** CODE_AGENT_RESULTS, VERIFICATION_STATUS, BRANCH_INFO\n\n'
const PHASE8_STOP = `For each worktree with fixes, by its own values: gate it only when VERIFICATION_STATUS is PASS, \`PUSH_RESULT\` is not \`DEGRADED (knowledge check failed)\` and \`fork_no_push\` is unset. Else push nothing, skip its gate;`
/** The stops of the Phase 7 push: [the exact text, the defect when it is gone]. */
const PUSH_STOPS = [
  ['Do not push a worktree when its `fork_no_push` is set', 'the push does not stop on a denied fork'],
  ['it had no fixes', 'the push does not stop with no fixes'],
  [`or its ${FAILED_VALUE}`, 'the push does not stop on a failed knowledge check'],
  [': go to **Route after push**.', 'a stopped push does not go to the route'],
] as const

/** A fence that runs `git … push`. */
const pushFences = (text: string): string[] => parseFences(text).filter(f => /\bgit\b[^\n]*\bpush\b/.test(f))

/**
 * Named collector: a push that /resolve can reach with a failed knowledge check. The command has two push fences, one in
 * Phase 7 behind its stop paragraph and one in Phase 8, and the failed value closes the push, the route to Phase 8 and
 * Phase 8 itself, each for one worktree. The Phase 8 stop is the head of the per-worktree loop, with no text before it.
 */
function collectFailedCheckPushDefects(md: string): string[] {
  const out: string[] = []
  const phase7 = sectionBetween(md, PHASE7, PHASE8) ?? ''
  const phase8 = sectionBetween(md, PHASE8, PHASE9) ?? ''
  const all = pushFences(md)
  if (all.length !== 2 || all.some(f => f !== PUSH_FENCE)) out.push(`expected two literal push fences, found ${all.length}`)
  if (all.some(f => /(?:^|\s)(?:--force\b|-f\b|\+\S)/.test(f))) out.push('a push may force')
  if (pushFences(phase7).length !== 1) out.push('Phase 7 does not hold one push fence')
  if (pushFences(phase8).length !== 1) out.push('Phase 8 does not hold one push fence')
  const at = phase7.indexOf(PUSH_STEP)
  const fence = phase7.indexOf(PUSH_FENCE)
  if (at < 0 || fence < at) out.push('the Phase 7 push has no stop paragraph before it')
  const stop = at < 0 ? '' : phase7.slice(at).split('\n')[0]
  for (const [anchor, defect] of PUSH_STOPS) {
    if (!stop.includes(anchor)) out.push(defect)
  }
  if (countOf(md, ROUTE_STOP) !== 1) out.push('a failed knowledge check can route to Phase 8')
  const gate = phase8.indexOf(PHASE8_HEAD + PHASE8_STOP)
  if (gate < 0 || phase8.indexOf(PUSH_FENCE) < gate) out.push('Phase 8 can push after a failed knowledge check')
  return out
}

describe('#964: no /resolve push fence is reachable with a failed knowledge check', () => {
  it.each(compiledBuilds('commands', 'resolve'))('$label stops the push, the route and Phase 8', ({ text, label }) => {
    expect(collectResolvePushDefects(text), label).toEqual([])
    expect(collectFailedCheckPushDefects(text), label).toEqual([])
  })

  it.each(PUSH_STOPS)('reports a removed stop: %s', (anchor, defect) => {
    expect(collectFailedCheckPushDefects(seedOnce(requireDistFile('resolve.md'), anchor, ''))).toEqual([defect])
  })

  it('reports an open route, an open Phase 8, a third or forced push and a push before its stop', () => {
    const md = requireDistFile('resolve.md')
    expect(collectFailedCheckPushDefects(seedOnce(md, ' and `PUSH_RESULT` is not `DEGRADED (knowledge check failed)`', ''))).toEqual(['a failed knowledge check can route to Phase 8'])
    expect(collectFailedCheckPushDefects(seedOnce(md, ', `PUSH_RESULT` is not `DEGRADED (knowledge check failed)` and `fork_no_push`', ' and `fork_no_push`'))).toEqual(['Phase 8 can push after a failed knowledge check'])
    expect(collectFailedCheckPushDefects(seedOnce(md, STEP0, `${PUSH_FENCE}\n\n${STEP0}`))).toEqual(['expected two literal push fences, found 3'])
    const phase7 = sectionBetween(md, PHASE7, PHASE8) ?? ''
    const reseed = (from: string, to: string) => collectFailedCheckPushDefects(seedOnce(md, phase7, seedOnce(phase7, from, to)))
    expect(reseed(RESOLVE_PUSH, 'git -C \'{worktree}\' push --force; echo "exit=$?"')).toEqual(['expected two literal push fences, found 2', 'a push may force', 'the Phase 7 push has no stop paragraph before it'])
    expect(reseed(PUSH_STEP, `${PUSH_FENCE}\n\n${PUSH_STEP}`)).toEqual([
      'expected two literal push fences, found 3',
      'Phase 7 does not hold one push fence',
      'the Phase 7 push has no stop paragraph before it',
    ])
  })
})

describe('#964: the /resolve push stop holds for one worktree', () => {
  const PHASE8_OPEN = 'Phase 8 can push after a failed knowledge check'
  const ROUTE_OPEN = 'a failed knowledge check can route to Phase 8'
  const runWide = `If ${FAILED_VALUE} → skip CI gate.`

  it.each([
    ['a Phase 8 stop with no worktree scope', 'For each worktree with fixes, by its own values: gate it', 'Gate the run', PHASE8_OPEN],
    ['a Phase 8 stop above the loop', PHASE8_STOP, `${runWide}\n\nFor each worktree with fixes:`, PHASE8_OPEN],
    ['a run-wide stop added above the loop', PHASE8_HEAD, `${PHASE8_HEAD}${runWide}\n\n`, PHASE8_OPEN],
    ['a route of the run as a whole', 'route each by its own values. ', '', ROUTE_OPEN],
    ['a route to Phase 8 for every worktree', '(CI gate) for it', '(CI gate)', ROUTE_OPEN],
    ['a route past Phase 8 for every worktree', 'Else → skip Phase 8 for it', 'Else → skip Phase 8', ROUTE_OPEN],
  ])('reports %s', (_label, from, to, defect) => {
    expect(collectFailedCheckPushDefects(seedOnce(requireDistFile('resolve.md'), from, to))).toEqual([defect])
  })
})

describe('D-CI-WAIT-INLINE (#421): /resolve no longer claims a single push path', () => {
  it('Phase 8 pushes with its own command, 9b-0 and the Report cover any push of the run', () => {
    const md = requireDistFile('resolve.md')
    expect(md.length, 'nothing read').toBeGreaterThan(5000)
    expect(collectResolvePushDefects(md)).toEqual([])
  })

  it('known-bad probes: the single-push claim, a missing gate push and a narrowed Report line are each reported', () => {
    const md = requireDistFile('resolve.md')
    const single = seedOnce(md, PUSHES_THAT_COUNT, "Run this step only when this run's Phase 7 push succeeded — the one way /devflow:resolve moves the PR head")
    expect(collectResolvePushDefects(single)).toEqual([
      '9b-0 still claims Phase 7\'s push is the one way /resolve moves the PR head',
      '9b-0 does not cover a Phase 8 push',
    ])
    const phase8 = sectionBetween(md, PHASE8, PHASE9) ?? ''
    expect(collectResolvePushDefects(seedOnce(md, phase8, seedOnce(phase8, RESOLVE_PUSH, 'git status')))).toEqual([
      'Phase 8 names no push of its own',
      'Phase 8 does not spell its push exactly once',
    ])
    expect(collectResolvePushDefects(seedOnce(md, '- Push: {PUSH_RESULT, plus any knowledge result}', '- Push: {pushed}'))).toEqual(['the Report\'s Push line does not use the last code push result'])
  })
})

/** A `cd` or `git -C` that takes the worktree path bare: a space or a shell character in the path splits the command. */
const BARE_WORKTREE = /\b(?:cd|git -C) \{worktree\}/g
const collectBareWorktreeCommands = (md: string): string[] => md.match(BARE_WORKTREE) ?? []

describe('/resolve quotes the worktree path in each command', () => {
  it.each(compiledBuilds('commands', 'resolve'))('$label holds no bare form', ({ text, label }) => {
    expect(text, label).toContain('cd \'{worktree}\' && ')
    expect(text, label).toContain('git -C \'{worktree}\' push')
    expect(collectBareWorktreeCommands(text), label).toEqual([])
  })

  it('known-bad probes: a bare `cd` and a bare `git -C` are each reported', () => {
    const md = requireDistFile('resolve.md')
    expect(collectBareWorktreeCommands(seedOnce(md, 'cd \'{worktree}\' && HEAD_SHA', 'cd {worktree} && HEAD_SHA'))).toEqual(['cd {worktree}'])
    expect(collectBareWorktreeCommands(md.replaceAll('git -C \'{worktree}\' push', 'git -C {worktree} push'))).toEqual(['git -C {worktree}', 'git -C {worktree}'])
  })
})

// ---------------------------------------------------------------------------
// D-EVALUATE-NO-PR-INPUT (#483)
// ---------------------------------------------------------------------------

const PR_KEY_LINE = new RegExp(`^[ \\t]*"?(?:${PR_ONLY_KEYS.join('|')}): `)
const PR_WORD = /\bPR\b|PR_/
const PULL_REQUEST = /pull request/i

/**
 * Named collector: each line of an Evaluate spawn fence of /implement or of `evaluate.md` that carries a PR key at its
 * start, a PR word or the text "pull request". Rendered as `<source> line <n>: <line>`.
 */
function collectEvaluatePrInputDefects(fences: readonly string[], agentBody: string): string[] {
  const scan = (source: string, text: string): string[] =>
    text.split('\n').flatMap((line, i) => (PR_KEY_LINE.test(line) || PR_WORD.test(line) || PULL_REQUEST.test(line) ? [`${source} line ${i + 1}: ${line.trim()}`] : []))
  return [...fences.flatMap((fence, i) => scan(`Evaluate spawn fence ${i + 1}`, fence)), ...scan('evaluate.md', agentBody)]
}

/** The Evaluate spawn fences of /implement in both builds, keyed by build label. */
function evaluateSpawnFences(): ReadonlyArray<{ readonly label: string; readonly fences: string[] }> {
  const off = resolveCurationOffSource('commands', 'implement')
  if (off === null) throw new Error('dist/curation-off/commands/implement.md is absent: run `npm run build:mds`')
  return [
    { label: 'dist/commands/implement.md', text: requireDistFile('implement.md') },
    { label: 'dist/curation-off/commands/implement.md', text: off },
  ].map(({ label, text }) => ({ label, fences: parseFences(text).filter(fence => isAgentBlock(fence, 'Evaluate')) }))
}

describe('D-EVALUATE-NO-PR-INPUT (#483): Evaluate takes no PR input', () => {
  it('the Evaluate spawn of /implement, in both builds, and evaluate.md hold no PR key, PR word or pull request text', () => {
    const agentBody = resolveAgentSource('evaluate').content
    expect(agentBody.length, 'evaluate.md: nothing read').toBeGreaterThan(500)
    for (const { label, fences } of evaluateSpawnFences()) {
      expect(fences, `${label}: one Evaluate spawn fence`).toHaveLength(1)
      expect(fences[0], `${label}: the fence is the Phase 5 spawn`).toContain('ORIGINAL_REQUEST:')
      expect(collectEvaluatePrInputDefects(fences, agentBody), label).toEqual([])
    }
  })

  it('known-bad probes: a PR key, a PR word and pull request text seeded into the fence or the agent are each reported by the same collector', () => {
    const agentBody = resolveAgentSource('evaluate').content
    const next = agentBody.split('\n').length + 1
    const ANCHOR = '\nACCEPTANCE_CRITERIA:'
    for (const { label, fences } of evaluateSpawnFences()) {
      const [fence] = fences
      expect(fence, `${label}: the seed anchor is in the fence`).toContain(ANCHOR)
      const at = fence.slice(0, fence.indexOf(ANCHOR)).split('\n').length + 1
      for (const line of ['PR_DESCRIPTION_GUIDANCE: {x}', 'ISSUE_PR_LINK: {x}', 'ISSUE_NUMBER: {x}', 'PR_EXCEPTIONS: {x}', 'The PR body: {x}', 'Read the Pull Request first.']) {
        const seeded = fence.replace(ANCHOR, () => `\n${line}${ANCHOR}`)
        expect(collectEvaluatePrInputDefects([seeded], agentBody), `${label}: "${line}" in the fence`).toEqual([`Evaluate spawn fence 1 line ${at}: ${line}`])
      }
    }
    for (const line of ['Read the PR body.', 'Compare the pull request description.', 'Set PR_DESCRIPTION_GUIDANCE first.']) {
      expect(collectEvaluatePrInputDefects([], `${agentBody}\n${line}\n`), `"${line}" in the agent`).toEqual([`evaluate.md line ${next}: ${line}`])
    }
  })
})
