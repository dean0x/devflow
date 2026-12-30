/**
 * tests/evidence/resolve-refresh.test.ts
 *
 * SDLC-evidence PR4 (#363) phase P5: /resolve keeps the PR's test-plan evidence
 * true after it moves the head (AC-15, decision D2).
 *
 *   Order   Phase 7 writes the knowledge after its `## Verification` record and before
 *           its one push; a fork, a run with no fixes and a failed knowledge check push
 *           nothing. Phase 9b runs 9b-0 → 9b-1 → 9b-2 → 9b-3, then Phase 9c. Inside 9b-0 the
 *           evidence script runs before the one Test spawn, the claims are appended
 *           after it, and the `## Verification` record lands before 9b-2 posts the
 *           resolution summary.
 *   9b-0    Only after this run's push (the one way /resolve moves the head).
 *           STALE detection is the plumbing script, never a Git spawn; at most ONE
 *           Test agent re-verifies the stale TPs, which travel wrapped in
 *           `<untrusted-test-plan>` (they came from the PR body), and is never
 *           re-spawned on its result. Its rows become claims whose shape the claim
 *           grammar (CLAIM_LINE_RE) admits. The Test Status is read by its first word.
 *           PASS, FAIL and INCOMPLETE keep the count line; m is the PASS count of
 *           `CLAIM appended`. Other statuses keep the claims but replace the count
 *           with `Test plan: DEGRADED (Test run blocked)`.
 *   9b-3    D2-A: a separate, conditional refresh — never folded into 9b-2 — gated on
 *           the head having moved, passing the publication mode 9b-2 resolved. Since
 *           #455 it is one inline `verify-evidence.cjs publish` call, not a Git spawn.
 *   9c      check-merge-readiness runs as `verify-evidence.cjs readiness` (#455,
 *           inline, report-only) and receives REQUIRE_NON_AUTHOR_APPROVAL as a flag.
 *           A missing or cut security report never reads READY.
 *   Fixture The six resolve.mds lines the frozen status-lines fixture samples by
 *           first match stay unique, so none of the new text can shadow them.
 *
 * Every guard has a named collector, a non-empty-corpus assertion and a known-bad
 * probe run through the same collector.
 */

import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import * as path from 'path'

import { collectOrderViolations, compiledBuilds, isAgentBlock, parseFences, requireDistFile, ROOT, sectionBetween, type OrderRule } from '../helpers.js'
import { seedOnce } from '../guards/level-guard-helpers.js'
import { PR_EVIDENCE_SCRIPT, VERIFY_EVIDENCE_SCRIPT, claimCallLines, runClaimCall } from './seam.js'

/** Transcribed from pr-evidence.cjs's JSDoc — only the claim grammar. */
interface ClaimGrammar {
  readonly CLAIM_LINE_RE: RegExp
}
const PE = createRequire(import.meta.url)(PR_EVIDENCE_SCRIPT) as ClaimGrammar

/** Transcribed from verify-evidence.cjs's JSDoc — only the merge check. */
interface MergeCheck {
  readinessVerdict(facts: Readonly<Record<string, unknown>>): { readonly status: 'READY' | 'NOT_READY'; readonly reason: string | null }
}
const VE = createRequire(import.meta.url)(VERIFY_EVIDENCE_SCRIPT) as MergeCheck

const STEP0 = '**Step 9b-0: Re-verify stale test-plan items**'
const STEP1 = '**Step 9b-1: Resolve external threads**'
const STEP2 = '**Step 9b-2: Post resolution summary (ALWAYS-ON)**'
const STEP3 = '**Step 9b-3: Refresh the test-plan evidence**'
const PHASE9C = '### Phase 9c: Merge Readiness (Report-only)'
const STALE_VERIFY = 'verify-evidence.cjs" verify --pr {pr_number} --stale-out "{TARGET_DIR_REL}/stale-plan.md"; echo "exit=$?"'
const LOCAL_STALE_VERIFY = STALE_VERIFY.replace(' --stale-out', ' --evidence ".devflow/docs/evidence-{branch_slug}.md" --stale-out')
const TEST_SPAWN = 'Agent(subagent_type="Test"):'
/** The claim call (`claim` subcommand): the evidence script writes the claim lines. */
const CLAIM_RUN = 'verify-evidence.cjs" claim --evidence'
const VERIFICATION_RECORD = 'Record `Test plan: {n} stale, {m} re-verified` under `## Verification`'
const SUMMARY_SPAWN = '"OPERATION: post-resolution-summary'
/** The 9b-3 call (#455): the script runs inline; no Git agent is spawned for it. */
const EVIDENCE_RUN = 'verify-evidence.cjs" publish --pr {pr_number}'
const EVIDENCE_SPAWN = '"OPERATION: update-pr-evidence'
const READINESS_RUN = 'verify-evidence.cjs" readiness --pr {pr_number} --require-non-author-approval true'

const PHASE8 = '### Phase 8: CI Status Gate'
const PHASE9 = '### Phase 9: Manage Debt'
const PHASE9B = '### Phase 9b:'
const PHASE7 = '### Phase 7: Verification Gate'
const GATE_RECORD = 'Record `## Verification` outcome in resolution-summary.md'
const KNOWLEDGE_STEP = '**Knowledge before the push.**'
/** The write-back step of Phase 7 up to the write-back itself: its three conditions and the reference Read. */
const KNOWLEDGE_CONDITIONS = `${KNOWLEDGE_STEP} Take one worktree at a time: do this step, then its push, then the next worktree. Do this step only when its Final gate is \`PASS\`, \`fork_no_push\` is unset and \`pr_number\` is digits only; if not, skip this step. At Step 3 below, first Read \`{ref_dir}/knowledge-evidence.md\` and follow it; on a failed Read, skip Step 3.`
const KNOWLEDGE_LEAD = '**Feature Knowledge Write-Back (Conditional).**'
const PUSH_STEP = '**Push.** Do not push a worktree when its `fork_no_push` is set, it had no fixes, or its `PUSH_RESULT` is `DEGRADED (knowledge check failed)`: go to **Route after push**. Otherwise:'
const PUSH_CALL = 'git -C \'{worktree}\' push; echo "exit=$?"'
const CI_GATE_OPEN = '<!-- PATTERN: ci-status-gate -->'
const CI_GATE_CLOSE = '<!-- /PATTERN: ci-status-gate -->'
const HEAD_NOT_PUSHED = 'If `PUSH_RESULT` is DEGRADED, skip Steps 9b-0 and 9b-3 as `SKIPPED (head not pushed)`.'
const KEEP_TEST_COUNT = 'Keep the count for PASS, FAIL or INCOMPLETE (Test Status first word).'
const BLOCKED_TEST = 'Else, keep claims; use `Test plan: DEGRADED (Test run blocked)`.'

const KNOWLEDGE_ORDER: readonly OrderRule[] = [
  { label: 'the write-back sits in Phase 7', before: PHASE7, after: KNOWLEDGE_CONDITIONS },
  { label: 'the gate record precedes the write-back', before: GATE_RECORD, after: KNOWLEDGE_CONDITIONS },
  { label: 'the reference read precedes the write-back', before: KNOWLEDGE_CONDITIONS, after: KNOWLEDGE_LEAD },
  { label: 'write-back precedes the push step', before: KNOWLEDGE_LEAD, after: PUSH_STEP },
  { label: 'the write-back precedes the CI gate', before: KNOWLEDGE_LEAD, after: PHASE8 },
  { label: 'the CI gate precedes Phase 9b', before: PHASE8, after: PHASE9B },
]

const RESOLVE_ORDER: readonly OrderRule[] = [
  ...KNOWLEDGE_ORDER,
  { label: 'debt management precedes Phase 9b', before: PHASE9, after: PHASE9B },
  { label: '9b-0 precedes 9b-1', before: STEP0, after: STEP1 },
  { label: '9b-1 precedes 9b-2', before: STEP1, after: STEP2 },
  { label: '9b-2 precedes 9b-3', before: STEP2, after: STEP3 },
  { label: '9b-3 precedes Phase 9c', before: STEP3, after: PHASE9C },
  { label: 'the Verification record precedes the 9b-2 post', before: VERIFICATION_RECORD, after: SUMMARY_SPAWN },
  { label: 'the refresh call sits in 9b-3', before: STEP3, after: EVIDENCE_RUN },
  { label: 'the readiness call sits in Phase 9c', before: PHASE9C, after: READINESS_RUN },
]

const REVERIFY_ORDER: readonly OrderRule[] = [
  { label: 'the unpushed-head skip precedes verification', before: HEAD_NOT_PUSHED, after: STALE_VERIFY },
  { label: 'the script detects STALE before any Test spawn', before: STALE_VERIFY, after: TEST_SPAWN },
  { label: 'the Test spawn precedes the claim', before: TEST_SPAWN, after: CLAIM_RUN },
  { label: 'the claim precedes the count for INCOMPLETE', before: CLAIM_RUN, after: KEEP_TEST_COUNT },
  { label: 'the count rule precedes the blocked-Test rule', before: KEEP_TEST_COUNT, after: BLOCKED_TEST },
]

/**
 * Named collector: the write-back out of its place in Phase 7, anything of the write-back or a push in Phase 9b, and a writer
 * after the write-back. The one Fix allowed there is inside the CI gate block of Phase 8, which pushes its commits.
 */
function collectKnowledgePlacementDefects(md: string): string[] {
  const out = collectOrderViolations('resolve.md', md, KNOWLEDGE_ORDER)
  const phase9b = sectionBetween(md, PHASE9B, PHASE9C) ?? ''
  if (phase9b.includes(KNOWLEDGE_LEAD) || phase9b.includes(KNOWLEDGE_STEP) || phase9b.includes(PUSH_CALL)) out.push('Phase 9b writes or pushes')
  const after = sectionBetween(md, KNOWLEDGE_LEAD, null) ?? ''
  const outsideGate = after.replace(sectionBetween(md, CI_GATE_OPEN, CI_GATE_CLOSE) ?? '', '')
  if (isAgentBlock(outsideGate, 'Fix') || ['Code', 'Polish'].some(type => isAgentBlock(after, type))) out.push('a code writer follows write-back')
  return out
}

function resolveMd(): string {
  return requireDistFile('resolve.md')
}

/** The text of one Phase 9b step, up to the next step or Phase 9c. */
function stepText(md: string, from: string, to: string): string {
  const at = md.indexOf(from)
  const end = md.indexOf(to, at + 1)
  return at === -1 || end === -1 ? '' : md.slice(at, end)
}

/**
 * Named collector: what Step 9b-0 lacks — the head-moved gate, script-only
 * detection (no Git spawn), exactly one wrapped Test spawn with no re-spawn and no
 * fix loop, and the Verification record.
 */
function collectStaleReverifyDefects(md: string, staleVerify = STALE_VERIFY): string[] {
  const step = stepText(md, STEP0, '**Step 9b-')
  if (step === '') return ['no Step 9b-0']
  const out = collectOrderViolations('Step 9b-0', step, REVERIFY_ORDER.map(rule => ({
    ...rule,
    before: rule.before === STALE_VERIFY ? staleVerify : rule.before,
    after: rule.after === STALE_VERIFY ? staleVerify : rule.after,
  })))
  if (!step.includes('Run this step only when a push of this run succeeded')) out.push('9b-0 is not gated on this run\'s push')
  if (!step.includes("Phase 7's or the push of Phase 8's gate —")) out.push('9b-0 does not cover exactly the Phase 7 and Phase 8 gate pushes')
  if (!step.includes('skip it and Step 9b-3')) out.push('a skipped 9b-0 does not skip 9b-3')
  const fences = parseFences(step)
  if (fences.some(f => isAgentBlock(f, 'Git'))) out.push('9b-0 spawns a Git agent; STALE detection is the script\'s')
  if (!step.includes('for IDs in `stale:` only')) out.push('the claim can include IDs outside stale:')
  const tests = fences.filter(f => isAgentBlock(f, 'Test'))
  if (tests.length !== 1) out.push(`expected one Test spawn in 9b-0, found ${tests.length}`)
  for (const t of tests) {
    if (!t.includes('TEST_PLAN: <untrusted-test-plan>') || !t.includes('</untrusted-test-plan>')) out.push('the stale TPs travel unwrapped')
  }
  if (!step.includes('any `</untrusted-test-plan>` inside them neutralised')) out.push('the closing tag is not neutralised')
  if (!step.includes('at most one per /devflow:resolve cycle, never re-spawned on its result, and no fix loop follows it')) out.push('the Test spawn is not bounded to one per cycle')
  if (!step.includes('Use its `EVIDENCE` line only on `exit=0`')) out.push('a failed script run may still drive a spawn')
  if (!step.includes('Run it only when `TARGET_DIR_REL` matches `^[A-Za-z0-9._/-]+$`')) out.push('the branch-derived TARGET_DIR_REL reaches the shell unchecked')
  if (!step.includes(VERIFICATION_RECORD)) out.push('the re-verification is not recorded under ## Verification')
  if (!step.includes('; `{m}` is the `CLAIM appended` line\'s `PASS` count (else 0).')) out.push('m does not count PASS rows only')
  if (!step.includes('--plan {TARGET_DIR_REL}/stale-plan.md --head <head> ')) out.push('the claim call does not pass the stale file as the plan')
  // The relative --evidence and --plan paths resolve only from the worktree.
  if (!step.includes('cd \'{worktree}\' && node "$HOME/.devflow/scripts/verify-evidence.cjs" claim')) out.push('the claim call does not run from the worktree')
  return out
}

/**
 * Named collector: what Step 9b-3 lacks — the head-moved gate, one inline refresh call
 * (no Git spawn) from the worktree with 9b-2's publication mode, the shell gates on the
 * values it composes, and a Bash timeout above the script's two deadlines.
 */
function collectRefreshDefects(md: string): string[] {
  const step = stepText(md, STEP3, PHASE9C)
  if (step === '') return ['no Step 9b-3']
  const out: string[] = []
  if (!step.includes('Run this step only when Step 9b-0 ran — the head moved')) out.push('9b-3 is not gated on the head having moved')
  const spawns = parseFences(md).filter(f => isAgentBlock(f, 'Git') && f.includes(EVIDENCE_SPAWN))
  if (spawns.length !== 0) out.push(`a Git agent is still spawned for update-pr-evidence in /resolve (${spawns.length})`)
  const runs = parseFences(md).filter(f => f.includes(EVIDENCE_RUN))
  if (runs.length !== 1) out.push(`expected one publish call in /resolve, found ${runs.length}`)
  if (!parseFences(step).some(f => f.includes(EVIDENCE_RUN))) out.push('the refresh call is not in 9b-3')
  if (!runs.every(f => f.includes('cd \'{worktree}\' && node "$HOME/.devflow/scripts/verify-evidence.cjs" publish'))) out.push('the refresh call does not run from the worktree')
  if (!runs.every(f => f.includes('--evidence "{TARGET_DIR_REL}/evidence.md"'))) out.push('the refresh call does not pass the evidence file')
  const summary = parseFences(md).find(f => f.includes(SUMMARY_SPAWN)) ?? ''
  if (summary.includes('update-pr-evidence')) out.push('the refresh is folded into the 9b-2 spawn')
  if (!step.includes('--publication {9b-2\'s publication mode}')) out.push('9b-3 does not pass 9b-2\'s publication mode')
  if (!step.includes('`FULL…` → `full`, `STUB…` → `stub`, `OFF…` → `off`')) out.push('9b-2\'s mode is not mapped onto the op\'s values')
  if (!step.includes('`TARGET_DIR_REL` matches `^[A-Za-z0-9._/-]+$`')) out.push('the branch-derived TARGET_DIR_REL reaches the shell unchecked')
  if (!step.includes('through the Bash tool with `timeout: 180000`')) out.push('the call carries no Bash timeout above the script\'s two deadlines')
  if (!step.includes('`TRACEABILITY: DEGRADED (evidence unavailable)`')) out.push('a failed run names no DEGRADED reason')
  if (!step.includes('It never blocks.')) out.push('9b-3 may block')
  return out
}

/** Named collector: what Phase 9c lacks — one inline readiness call, no Git spawn, the policy flag, report-only. */
function collectReadinessDefects(md: string): string[] {
  const phase = stepText(md, PHASE9C, '### Phase 10: Report')
  if (phase === '') return ['no Phase 9c']
  const out: string[] = []
  const spawns = parseFences(md).filter(f => isAgentBlock(f, 'Git') && f.includes('"OPERATION: check-merge-readiness'))
  if (spawns.length !== 0) out.push(`a Git agent is still spawned for check-merge-readiness (${spawns.length})`)
  const runs = parseFences(phase).filter(f => f.includes(READINESS_RUN))
  if (runs.length !== 1) return [...out, `expected one readiness call in Phase 9c, found ${runs.length}`]
  if (!runs[0].includes('cd \'{worktree}\' && node "$HOME/.devflow/scripts/verify-evidence.cjs" readiness')) out.push('the readiness call does not run from the worktree')
  if (!phase.includes('Run this phase only when `REQUIRE_NON_AUTHOR_APPROVAL` is `true`')) out.push('9c is not gated on REQUIRE_NON_AUTHOR_APPROVAL')
  if (!phase.includes('through the Bash tool with `timeout: 180000`')) out.push('the call carries no Bash timeout above the script\'s deadline')
  if (!phase.includes('Never block on this result — report-only.')) out.push('9c may block')
  if (!phase.includes('`TRACEABILITY: DEGRADED (readiness unavailable)`')) out.push('a failed run names no DEGRADED reason')
  return out
}

/** The Phase 9c rule that keeps a run with open faults from reading READY. */
const OPEN_FAULTS_RULE = 'Before `; echo`, add `--open-faults` if `SECURITY_GAP` is set, a finding is Blocked or Escalated, `Final gate:` starts `FAILED`, or `PUSH_RESULT` starts `DEGRADED` or is `skipped (cannot push to fork)`. Rows under Fix Separately and Deferred to Tech Debt do not count.'

/** The rules for a worktree with a security gap that stopped before Phase 5: Phase 9c still runs, and Phase 10 shows no template. */
const EARLY_STOP_REPORT_RULE = 'If that worktree stopped before Phase 5, show only this line, the cause and any Merge Readiness.'
const EARLY_STOP_NO_EVIDENCE = 'Drop the `--evidence` pair when Phase 9b recorded `SKIPPED (no local evidence file)` or did not run.'

/** Named collector: how Phase 9c of one /resolve build can report READY with open faults. */
function collectOpenFaultsDefects(md: string): string[] {
  const phase = stepText(md, PHASE9C, '### Phase 10: Report')
  const out: string[] = []
  if (!phase.split('\n').includes(OPEN_FAULTS_RULE)) out.push('Phase 9c does not state when to pass --open-faults')
  if (parseFences(phase).some(f => f.includes('--open-faults'))) out.push('the readiness call passes the switch on every run')
  if (phase.includes('skipped (no fixes)')) out.push('Phase 9c passes the switch for a run with no fixes')
  return out
}

/** Named collector: how one /resolve build loses a worktree with a security gap that stopped before Phase 5. */
function collectEarlyStopDefects(md: string, localEvidence: boolean): string[] {
  const phase = stepText(md, PHASE9C, '### Phase 10: Report')
  const report = stepText(md, '### Phase 10: Report', '## Architecture')
  const out: string[] = []
  if (localEvidence && !phase.includes(EARLY_STOP_NO_EVIDENCE)) out.push('Phase 9c gives no evidence rule for a run without Phase 9b')
  if (!report.includes(EARLY_STOP_REPORT_RULE)) out.push('the report has no rule for a worktree that stopped early')
  return out
}

/** The readiness facts of a pull request with no other fault, by the documented fields of verify-evidence.cjs. */
const NO_OTHER_FAULT = {
  unresolved: 0, approximate: false, decision: 'APPROVED', ci: 'PASSING', failing: '',
  evidence: { total: 1, verifiedCi: 1, attestedLocal: 0, testPlanException: false, approval: 'none' },
  require: 'false', reviews: null,
}

/** What the merge check says for a worktree with a security gap, when it follows Phase 9c of one /resolve build. */
function readinessWithGap(md: string): string {
  const rule = stepText(md, PHASE9C, '### Phase 10: Report').split('\n').find(line => line.startsWith('Before `; echo`, add `--open-faults` if ')) ?? ''
  return VE.readinessVerdict({ ...NO_OTHER_FAULT, openFaults: rule.includes('`SECURITY_GAP` is set') }).status
}

/** The six resolve.mds lines the frozen fixture samples by first match (tests/helpers.ts extractStatusLines). */
const FIXTURE_ANCHORS = [
  'Set `Tracked` for FIX_SEPARATE and TECH_DEBT items',
  '- **DEGRADED**: if Track agent returns `TRACEABILITY: DEGRADED',
  '├─ Phase 5: Write resolution-summary.md (compaction safety',
  '├─ Phase 9: Track agent (manage-debt)',
  '| gh/GitHub absent | manage-debt degrades',
  '| Issue | File:Line | Reason | Tracked |',
] as const

/** Named collector: fixture anchors that are absent or no longer unique in the source. */
function collectShadowedAnchors(source: string): string[] {
  return FIXTURE_ANCHORS.filter(a => source.split(a).length - 1 !== 1)
}

describe('AC-15: /resolve re-verifies STALE TPs once and refreshes the evidence after moving the head', () => {
  it.each(compiledBuilds('commands', 'resolve'))('$label writes knowledge after the gate record and before its one Phase 7 push', ({ label, text }) => {
    expect(collectKnowledgePlacementDefects(text), label).toEqual([])
  })

  it('Phase 7 writes knowledge and pushes, then 9b-0, 9b-1, 9b-2, 9b-3 and 9c run in order', () => {
    expect(collectOrderViolations('resolve.md', resolveMd(), RESOLVE_ORDER)).toEqual([])
  })

  it('reports write-back after the push or in Phase 9b, a lost condition and a writer after write-back', () => {
    const md = resolveMd()
    const lead = seedOnce(md, KNOWLEDGE_LEAD, '')
    const late = seedOnce(lead, PUSH_STEP, `${PUSH_STEP}\n\n${KNOWLEDGE_LEAD}`)
    expect(collectKnowledgePlacementDefects(late)).toEqual([expect.stringContaining('[write-back precedes the push step]')])
    const inPhase9b = seedOnce(lead, STEP0, `${KNOWLEDGE_LEAD}\n\n${STEP0}`)
    expect(collectKnowledgePlacementDefects(inPhase9b)).toContain('Phase 9b writes or pushes')
    for (const condition of ['its Final gate is `PASS`, ', '`fork_no_push` is unset and ', ' and `pr_number` is digits only']) {
      const weakened = seedOnce(md, KNOWLEDGE_CONDITIONS, seedOnce(KNOWLEDGE_CONDITIONS, condition, ''))
      expect(collectKnowledgePlacementDefects(weakened), condition).toContainEqual(expect.stringContaining('[the write-back sits in Phase 7]'))
    }
    for (const stop of ['its `fork_no_push` is set, ', 'it had no fixes, ']) {
      const open = seedOnce(md, PUSH_STEP, seedOnce(PUSH_STEP, stop, ''))
      expect(collectKnowledgePlacementDefects(open), stop).toContainEqual(expect.stringContaining('[write-back precedes the push step]'))
    }
    const writer = seedOnce(md, PUSH_STEP, `Spawn \`Agent(subagent_type="Fix")\`.\n\n${PUSH_STEP}`)
    expect(collectKnowledgePlacementDefects(writer)).toEqual(['a code writer follows write-back'])
    for (const type of ['Code', 'Fix', 'Polish']) {
      const late = seedOnce(md, STEP0, `Spawn \`Agent(subagent_type="${type}")\`.\n\n${STEP0}`)
      expect(collectKnowledgePlacementDefects(late), type).toEqual(['a code writer follows write-back'])
    }
    // A Fix between the route and the CI gate block is not the gate's own.
    const early = seedOnce(md, PHASE8, `Spawn \`Agent(subagent_type="Fix")\`.\n\n${PHASE8}`)
    expect(collectKnowledgePlacementDefects(early)).toEqual(['a code writer follows write-back'])
  })

  it('reports a missing unpushed-head skip, a late claim rule and claims for non-stale IDs', () => {
    const md = resolveMd()
    expect(collectStaleReverifyDefects(seedOnce(md, HEAD_NOT_PUSHED, ''))).toEqual([
      expect.stringContaining('[the unpushed-head skip precedes verification] before anchor absent'),
    ])
    expect(collectStaleReverifyDefects(seedOnce(md, "Phase 7's or the push of Phase 8's gate —", "Phase 7's —"))).toEqual(['9b-0 does not cover exactly the Phase 7 and Phase 8 gate pushes'])
    expect(collectStaleReverifyDefects(seedOnce(md, 'for IDs in `stale:` only', 'for all IDs'))).toEqual(['the claim can include IDs outside stale:'])
  })

  it.each(compiledBuilds('commands', 'resolve'))('$label detects STALE by script and re-verifies with one wrapped Test spawn', ({ key, label, text }) => {
    const staleVerify = key === 'compliance-off' || key === 'both-off' ? LOCAL_STALE_VERIFY : STALE_VERIFY
    expect(parseFences(text).filter(f => isAgentBlock(f, 'Test')), `${label}: one Test spawn`).toHaveLength(1)
    expect(collectStaleReverifyDefects(text, staleVerify), label).toEqual([])
  })

  it('known-bad probe: treating INCOMPLETE as blocked loses the count line', () => {
    const bad = seedOnce(resolveMd(), KEEP_TEST_COUNT, KEEP_TEST_COUNT.replace(', FAIL or INCOMPLETE', ' or FAIL'))
    expect(collectStaleReverifyDefects(bad)).toEqual([
      expect.stringContaining('[the claim precedes the count for INCOMPLETE] after anchor absent'),
      expect.stringContaining('[the count rule precedes the blocked-Test rule] before anchor absent'),
    ])
  })

  it('9b-3 is one conditional inline refresh call with 9b-2\'s publication mode (D2-A)', () => {
    expect(collectRefreshDefects(resolveMd())).toEqual([])
  })

  it('the claim call appends lines CLAIM_LINE_RE admits, for the TPs of the stale plan only', () => {
    const calls = claimCallLines(resolveMd())
    expect(calls.length, 'the claim call is the corpus').toBe(1)
    const dir = mkdtempSync(path.join(tmpdir(), 'resolve-claim-'))
    try {
      const EM = '—'
      writeFileSync(path.join(dir, 'stale-plan.md'), `- [ ] TP-2 (AC-1) The build is green ${EM} method:local\n- [ ] TP-3 (AC-1) The page reads well ${EM} method:local\n`)
      const r = runClaimCall(calls[0], { claims: 'TP-1=PASS:0 TP-2=PASS:0 TP-3=FAIL:1', head: 'a'.repeat(40), fill: [['{TARGET_DIR_REL}', dir]] })
      expect(r.stdout).toBe('CLAIM appended:2 PASS:1 FAIL:1 SKIP:0 skipped:1\n')
      expect(r.code).toBe(0)
      const lines = readFileSync(path.join(dir, 'evidence.md'), 'utf-8').trimEnd().split('\n')
      expect(lines[0]).toBe('## Claims')
      expect(lines.length).toBe(3)
      for (const line of lines.slice(1)) expect(PE.CLAIM_LINE_RE.test(line), line).toBe(true)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('9c is one inline readiness call that passes the policy flag, report-only', () => {
    expect(collectReadinessDefects(resolveMd())).toEqual([])
  })

  it.each(compiledBuilds('commands', 'resolve'))('$label 9c passes --open-faults for a Blocked or Escalated finding, a FAILED gate, a failed push or a fork it cannot push to', ({ text }) => {
    expect(collectOpenFaultsDefects(text)).toEqual([])
    const missing = ['Phase 9c does not state when to pass --open-faults']
    for (const part of ['`SECURITY_GAP` is set, ', 'Blocked or ', 'or Escalated', '`Final gate:` starts `FAILED`', 'or `PUSH_RESULT` starts `DEGRADED`', ' or is `skipped (cannot push to fork)`', ' do not count']) {
      const weakened = seedOnce(text, OPEN_FAULTS_RULE, seedOnce(OPEN_FAULTS_RULE, part, ''))
      expect(collectOpenFaultsDefects(weakened), part).toEqual(missing)
    }
    const always = seedOnce(text, '" readiness --pr {pr_number} ', '" readiness --pr {pr_number} --open-faults ')
    expect(collectOpenFaultsDefects(always)).toEqual(['the readiness call passes the switch on every run'])
    const noFixes = seedOnce(text, OPEN_FAULTS_RULE, `${OPEN_FAULTS_RULE} Add it also for \`skipped (no fixes)\`.`)
    expect(collectOpenFaultsDefects(noFixes)).toEqual([...missing, 'Phase 9c passes the switch for a run with no fixes'])
  })

  it.each(compiledBuilds('commands', 'resolve'))('$label: a missing or cut security report is not READY, also when nothing else is wrong', ({ text }) => {
    expect(VE.readinessVerdict({ ...NO_OTHER_FAULT, openFaults: false }).status, 'the facts alone read READY').toBe('READY')
    expect(readinessWithGap(text)).toBe('NOT_READY')
    expect(readinessWithGap(seedOnce(text, OPEN_FAULTS_RULE, seedOnce(OPEN_FAULTS_RULE, '`SECURITY_GAP` is set, ', '')))).toBe('READY')
  })

  it.each(compiledBuilds('commands', 'resolve'))('$label shows a worktree with a security gap that stopped early', ({ key, text }) => {
    const localEvidence = key === 'compliance-off' || key === 'both-off'
    expect(collectEarlyStopDefects(text, localEvidence)).toEqual([])
    expect(collectEarlyStopDefects(seedOnce(text, EARLY_STOP_REPORT_RULE, ''), localEvidence)).toEqual(['the report has no rule for a worktree that stopped early'])
    if (localEvidence) {
      const lost = seedOnce(text, EARLY_STOP_NO_EVIDENCE, seedOnce(EARLY_STOP_NO_EVIDENCE, ' or did not run', ''))
      expect(collectEarlyStopDefects(lost, localEvidence)).toEqual(['Phase 9c gives no evidence rule for a run without Phase 9b'])
    }
  })

  it('the report, edge cases and Traceability-aware principle name the refresh', () => {
    const md = resolveMd()
    expect(md).toContain('- Test-plan re-verification: {STALE_REVERIFICATION}')
    expect(md).toContain('the head did not move, so 9b-0 and 9b-3 are skipped |')
    expect(md).toContain('| The PR has no trusted evidence record |')
    expect(md).toContain('| A CI run behind a claim has expired (~90 days) |')
    expect(md).toContain('refreshed only when this run moved the head (Steps 9b-0, 9b-3)')
  })

  it('the frozen fixture\'s six resolve.mds anchors stay unique in the source', () => {
    const source = readFileSync(path.join(ROOT, 'src', 'assets', 'commands', 'resolve.mds'), 'utf-8')
    expect(collectShadowedAnchors(source)).toEqual([])
  })

  it('known-bad probes: a misordered step, a second or unwrapped Test spawn, a Git detection spawn, an ungated or folded refresh and a shadowed anchor are each reported', () => {
    const md = resolveMd()
    const early = md.replace(STEP3, '**Step 9b-3 moved**').replace(STEP1, `${STEP3}\n\n${STEP1}`)
    expect(collectOrderViolations('resolve.md', early, RESOLVE_ORDER).some(v => v.includes('9b-2 precedes 9b-3'))).toBe(true)
    const step = stepText(md, STEP0, STEP1)
    const spawn = parseFences(step).find(f => isAgentBlock(f, 'Test')) ?? ''
    expect(spawn.length, 'the Test spawn moved').toBeGreaterThan(0)
    expect(collectStaleReverifyDefects(md.replace(spawn, `${spawn}\n\n${spawn}`))).toContain('expected one Test spawn in 9b-0, found 2')
    expect(collectStaleReverifyDefects(md.replace('TEST_PLAN: <untrusted-test-plan>', 'TEST_PLAN: {stale lines}'))).toContain('the stale TPs travel unwrapped')
    expect(collectStaleReverifyDefects(md.replace('Run it only when `TARGET_DIR_REL` matches', 'Run it when `TARGET_DIR_REL` matches'))).toEqual(['the branch-derived TARGET_DIR_REL reaches the shell unchecked'])
    const statusFault = expect.stringContaining('[the count rule precedes the blocked-Test rule] after anchor absent')
    expect(collectStaleReverifyDefects(seedOnce(md, BLOCKED_TEST, 'Else do not report a result.')), 'a blocked re-check records nothing').toEqual([statusFault])
    expect(collectStaleReverifyDefects(seedOnce(md, 'use `Test plan: DEGRADED (Test run blocked)`', 'use `DEGRADED (Test run blocked)`')), 'the Test plan label dropped').toEqual([statusFault])
    expect(collectStaleReverifyDefects(md.replace('; `{m}` is the `CLAIM appended` line\'s `PASS` count (else 0)', '')), 'm counts every row').toEqual(['m does not count PASS rows only'])
    const gitDetect = '```\nAgent(subagent_type="Git"):\n"OPERATION: update-pr-evidence\nPR_NUMBER: {pr_number}"\n```\n'
    expect(collectStaleReverifyDefects(md.replace(STEP1, `${gitDetect}\n${STEP1}`))).toContain('9b-0 spawns a Git agent; STALE detection is the script\'s')
    expect(collectRefreshDefects(md.replace('Run this step only when Step 9b-0 ran — the head moved', 'Run this step always'))).toEqual(['9b-3 is not gated on the head having moved'])
    expect(collectRefreshDefects(md.replace(`${SUMMARY_SPAWN}\n`, `${SUMMARY_SPAWN}\nALSO: update-pr-evidence\n`))).toContain('the refresh is folded into the 9b-2 spawn')
    expect(collectRefreshDefects(md.replace(STEP1, `${gitDetect}\n${STEP1}`))).toEqual(['a Git agent is still spawned for update-pr-evidence in /resolve (1)'])
    expect(collectRefreshDefects(md.replace(' --publication {9b-2\'s publication mode}', ''))).toEqual(['9b-3 does not pass 9b-2\'s publication mode'])
    const refreshStep = stepText(md, STEP3, PHASE9C)
    expect(collectRefreshDefects(md.replace(refreshStep, refreshStep.replace('`TARGET_DIR_REL` matches `^[A-Za-z0-9._/-]+$`', '`TARGET_DIR_REL` is set')))).toEqual(['the branch-derived TARGET_DIR_REL reaches the shell unchecked'])
    expect(collectReadinessDefects(md.replace(READINESS_RUN, 'verify-evidence.cjs" readiness --pr {pr_number}'))).toEqual(['expected one readiness call in Phase 9c, found 0'])
    const readSpawn = '```\nAgent(subagent_type="Git"):\n"OPERATION: check-merge-readiness\nPR_NUMBER: {pr_number}"\n```\n'
    expect(collectReadinessDefects(md.replace('### Phase 10: Report', `${readSpawn}\n### Phase 10: Report`))).toEqual(['a Git agent is still spawned for check-merge-readiness (1)'])
    expect(collectReadinessDefects(md.replace('Never block on this result — report-only.', 'Block on this result.'))).toEqual(['9c may block'])
    const source = readFileSync(path.join(ROOT, 'src', 'assets', 'commands', 'resolve.mds'), 'utf-8')
    expect(collectShadowedAnchors(source.replace(STEP0, `${FIXTURE_ANCHORS[4]} (copied)\n\n${STEP0}`))).toEqual([FIXTURE_ANCHORS[4]])
  })
})
