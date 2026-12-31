/**
 * tests/evidence/merge-readiness.test.ts
 *
 * SDLC-evidence PR4 (#363) phase P5, and #352: the two PR-host classifiers a merge
 * decision rests on, held against their own declared output domains.
 *
 *   #352   check-ci-status reads CI through a field gh actually has. The frozen
 *          steps asked `gh pr checks --json` for `conclusion`, which gh 2.88.1
 *          refuses (`Unknown JSON field`, exit 1), so step 4 read NO_CI on every
 *          PR. Held here: every `--json` field is one gh documents; no step names
 *          `conclusion`; exit 8 (checks pending) is a result; the fetch keeps its
 *          stderr, so "no checks reported" can be told from a failure; step 5 is a
 *          TOTAL classifier over `bucket` whose last arm is INDETERMINATE and whose
 *          PASSING arm is a positive conjunction; and steps 2, 4 and 5 between them
 *          produce exactly the Output enum git.md declares. Step 5 is EXECUTED: a
 *          small interpreter reads its clauses and runs them over every bucket
 *          multiset up to three checks, an undocumented bucket included.
 *   Gates  ci-wait.cjs exports STATUSES, the set the op can return (#421), and
 *          answers each status with a `NEXT` line (D-CI-NEXT). Both ci-status-gate
 *          blocks (/implement Phase 10, /resolve Phase 8) name an arm for every
 *          `NEXT` value the script prints. The blocks wait through ci-wait (no Git
 *          re-spawn, a Bash timeout above 570 s and at most 600 s, the two counts
 *          passed), spawn Fix only on `NEXT=fix`, and carry no rule the script owns:
 *          the budget of 3 waits and 2 fixes and the full-deadline exception live in
 *          ci-wait.cjs, held in ci-wait.test.ts over the whole domain. The
 *          script's exported classifier agrees with check-ci-status step 5 on
 *          every bucket multiset of 1 to 3 checks, an undocumented bucket
 *          included (D-CI-CLASSIFIER).
 *   AC-14  check-merge-readiness returns READY only through a positive
 *          conjunction. Its step 4 reads the test-plan evidence at the head from
 *          `verify-evidence.cjs verify --approval` — never from PR text — and its
 *          ladder's arms are held two ways: the prose arms equal a model's arms in
 *          order, each carrying its condition's tokens, and the model is run over
 *          the whole fact domain (thread count, review decision, all six CI
 *          statuses, evidence known or unknown, approval, the policy input): every
 *          input selects an arm, every arm is reachable, READY is selected only
 *          when each conjunct holds, and the terminal arm is `NOT_READY (status
 *          unknown)`. The non-author gate sits at its own arm, since a gate is
 *          obeyed reliably only where its step states it; VERIFIED-CI and
 *          ATTESTED-LOCAL are reported apart.
 *
 * #455  The ladder is also an implementation now: `verify-evidence.cjs readiness`
 *       applies it. The script's exported verdict is held to the same model over the
 *       same fact domain, arm for arm, so the prose, the model and the script cannot
 *       part (the script itself runs under a gh fake in merge-readiness-script.test.ts).
 *
 * Every guard has a named collector, a non-empty-corpus assertion and a known-bad
 * probe run through the same collector; the probes are the 660edc1 text.
 *
 * NOT covered: gh's behaviour itself. The JSON field list and the bucket
 * vocabulary are transcribed from `gh pr checks --help` (gh 2.88.1); a gh release
 * that renames a field is caught only when this list is re-probed.
 */

import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { readFileSync } from 'fs'
import * as path from 'path'

import { createRequire } from 'module'

import { compiledSkillRefsDir } from '../../src/core/assets.js'
import { extractOpSectionFromCorpus, gitOperationReferenceCorpus, prHostRel, requireDistFile, resolveVariantOffSource } from '../helpers.js'
import { cleanShimRoots, runScript, SHIM_HEAD, warmGhShim, type ShimLatestReview, type ShimScenario } from './pr-shim.js'
import { green } from './readiness-scenario.js'
import { CI_WAIT_SCRIPT, PR_EVIDENCE_SCRIPT, SUBPROCESS_TIMEOUT_MS, VERIFY_EVIDENCE_SCRIPT } from './seam.js'

/** Transcribed from pr-evidence.cjs's JSDoc — only the EVIDENCE line grammar. */
interface EvidenceGrammar {
  readonly EVIDENCE_LINE_RE: RegExp
}
const PE = createRequire(import.meta.url)(PR_EVIDENCE_SCRIPT) as EvidenceGrammar

/** Transcribed from ci-wait.cjs's JSDoc — only what the gate guards read. */
interface CiWaitApi {
  readonly STATUSES: readonly string[]
  readonly REASONS: readonly string[]
  readonly LINE_RE: RegExp
  readonly CI_WAIT_MAX_SECONDS: number
  readonly MAX_WAITS: number
  readonly MAX_FIXES: number
  readonly NEXTS: readonly string[]
  readonly FINAL_AFTER_FULL_WAIT: readonly string[]
  readonly NEXT_LINES: readonly string[]
  nextAction(result: { status: string; reason: string | null; waited: number }, waits: number, fixes: number): { next: string; say: string }
  renderLine(result: { status: string; pr: string; head: string; failing: string[]; pending: string[]; waited: number; reason: string | null }): string
  classifyChecks(checks: ReadonlyArray<{ name: string; bucket: string; workflow?: string }>): { status: string; reason: string | null }
  isConflicting(mergeable: unknown): boolean
  mergeGate(status: string | null, mergeable: unknown, workflowsActive?: boolean | null): 'keep' | 'conflict' | 'await-merge-state' | 'probe' | 'workflow-active'
  matchedStep(verdict: { status: string; reason: string | null } | null, mergeable: unknown, workflowsActive?: boolean | null): { state: string; status?: string }
}
const CW = createRequire(import.meta.url)(CI_WAIT_SCRIPT) as CiWaitApi

/** Transcribed from verify-evidence.cjs's JSDoc — only the ladder the readiness run applies. */
interface ScriptFacts {
  readonly unresolved: number
  readonly approximate: boolean
  readonly decision: string | null
  readonly ci: string
  readonly failing: string
  readonly evidence: { total: number; verifiedCi: number; attestedLocal: number; testPlanException: boolean; approval: string } | null
  readonly require: string
  readonly reviews: string | null
  readonly openFaults: boolean
}
interface ReadinessApi {
  readinessVerdict(facts: ScriptFacts): { status: 'READY' | 'NOT_READY'; reason: string | null }
}
const VE = createRequire(import.meta.url)(VERIFY_EVIDENCE_SCRIPT) as ReadinessApi

/** `gh pr checks --help`, gh 2.88.1: the JSON FIELDS section. */
const GH_PR_CHECKS_FIELDS: readonly string[] = [
  'bucket', 'completedAt', 'description', 'event', 'link', 'name', 'startedAt', 'state', 'workflow',
]
/** `gh pr checks --help`, gh 2.88.1: "categorizes the `state` field into pass, fail, pending, skipping, or cancel". */
const GH_BUCKETS: readonly string[] = ['pass', 'fail', 'pending', 'skipping', 'cancel']
/** A bucket gh does not document today — the classifier must still answer. */
const UNDOCUMENTED_BUCKET = 'neutral'

/** The 660edc1 steps 3–5 (fixture lines 143–145 before the D1 re-capture). */
const STEPS_660EDC1 = [
  '3. Fetch checks: `gh pr checks {number} --json name,state,conclusion 2>/dev/null`',
  '4. If empty or command fails → output status `NO_CI`',
  '5. Classify in priority order: if any check has state `IN_PROGRESS` or `PENDING` → `PENDING`; else if any conclusion is `FAILURE` → `FAILING`; else if all conclusions are `SUCCESS` → `PASSING`',
] as const

function requirePrRef(op: string): string {
  const file = path.join(compiledSkillRefsDir(), ...prHostRel(op).split('/'))
  try {
    return readFileSync(file, 'utf-8')
  } catch {
    throw new Error(`${prHostRel(op)} is absent — run \`npm run build\` first (this suite reads the built reference)`)
  }
}

/** An op's own section — 'sole': its one reference is the contract authority (D-OP-ONE-REF). */
function contractSection(op: string): string {
  return extractOpSectionFromCorpus(gitOperationReferenceCorpus(), op, { mode: 'sole' }).content
}

/** The `**Status**:` enum an op's Output template declares. */
function declaredStatuses(op: string): string[] {
  const line = contractSection(op).split('\n').find(l => l.startsWith('**Status**: '))
  return line === undefined ? [] : line.slice('**Status**: '.length).split(' | ').map(s => s.trim())
}

/** The numbered Process steps of a reference, by number. */
function processSteps(ref: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of ref.split('\n')) {
    const m = /^(\d+)\. /.exec(line)
    if (m !== null && !out.has(Number(m[1]))) out.set(Number(m[1]), line)
  }
  return out
}

// ---------------------------------------------------------------------------
// check-ci-status step 5 — an interpreter for its clauses
// ---------------------------------------------------------------------------

type Clause =
  | { readonly kind: 'any'; readonly buckets: readonly string[]; readonly status: string }
  | { readonly kind: 'every'; readonly allowed: readonly string[]; readonly required: string; readonly needsWorkflow: boolean; readonly mergeable: string | null; readonly status: string }
  | { readonly kind: 'else'; readonly status: string }

const TICKED = /`([a-z]+)`/g
const ticked = (text: string): string[] => [...text.matchAll(TICKED)].map(m => m[1])

/** Parse step 5's clauses; an unparseable clause is returned as a string. */
function parseClassifier(step5: string): Array<Clause | string> {
  const colon = step5.indexOf(': ')
  if (colon === -1 || !/\bby `bucket`/.test(step5.slice(0, colon))) return ['step 5 does not classify by `bucket`']
  return step5.slice(colon + 2).split('; ').map(raw => {
    const text = raw.trim()
    let m = /^(?:else )?any ((?:`[a-z]+`(?: or |, )?)+) → `([A-Z_]+)`$/.exec(text)
    if (m !== null) return { kind: 'any', buckets: ticked(m[1]), status: m[2] }
    m = /^else every check ((?:`[a-z]+`(?: or )?)+), at least one `([a-z]+)`( with a non-empty `workflow`)?(?:, and merge state `([A-Z]+)`)? → `([A-Z_]+)`$/.exec(text)
    if (m !== null) return { kind: 'every', allowed: ticked(m[1]), required: m[2], needsWorkflow: m[3] !== undefined, mergeable: m[4] ?? null, status: m[5] }
    m = /^else → `([A-Z_]+)`$/.exec(text)
    if (m !== null) return { kind: 'else', status: m[1] }
    return `unparseable clause: ${text}`
  })
}

/** A check row: gh's bucket, and the Actions workflow name (empty for an external check). */
interface MixedRow { readonly bucket: string; readonly workflow: string }

/** Run the clauses, first match wins; null when none matches. A bare bucket is a GitHub Actions job. */
function classify(clauses: readonly Clause[], checks: ReadonlyArray<string | MixedRow>, mergeable: unknown = 'MERGEABLE'): { status: string; kind: Clause['kind'] } | null {
  const rows = checks.map(c => (typeof c === 'string' ? { bucket: c, workflow: 'CI' } : c))
  const buckets = rows.map(r => r.bucket)
  for (const c of clauses) {
    if (c.kind === 'any' && buckets.some(b => c.buckets.includes(b))) return { status: c.status, kind: c.kind }
    if (c.kind === 'every' && buckets.every(b => c.allowed.includes(b)) && rows.some(r => r.bucket === c.required && (!c.needsWorkflow || r.workflow !== ''))
      && (c.mergeable === null || mergeable === c.mergeable)) return { status: c.status, kind: c.kind }
    if (c.kind === 'else') return { status: c.status, kind: c.kind }
  }
  return null
}

/** Every multiset of 1–3 members of the alphabet, each as a non-decreasing run of its indexes. */
function multisets<T>(alphabet: readonly T[]): T[][] {
  const out: T[][] = []
  const grow = (prefix: T[], from: number): void => {
    if (prefix.length > 0) out.push(prefix)
    if (prefix.length === 3) return
    for (let i = from; i < alphabet.length; i++) grow([...prefix, alphabet[i]], i)
  }
  grow([], 0)
  return out
}

/** Every bucket multiset of 1–3 checks, over gh's buckets plus one it does not document. */
function bucketDomain(): string[][] {
  return multisets([...GH_BUCKETS, UNDOCUMENTED_BUCKET])
}

/**
 * Named collector: what makes check-ci-status's Process wrong for its own
 * contract — a `--json` field gh lacks, a step naming `conclusion`, a swallowed
 * stderr or an unaccepted exit 8, step 5 not total over `bucket`, PASSING reached
 * by anything but its conjunction, a documented bucket no arm names, or a status
 * set that is not the declared Output enum.
 */
function collectCiClassifierDefects(ref: string, declared: readonly string[]): string[] {
  const steps = processSteps(ref)
  const out: string[] = []
  const step3 = steps.get(3) ?? ''
  const fields = /gh pr checks \{number\} --json ([A-Za-z,]+)/.exec(step3)?.[1].split(',') ?? []
  if (fields.length === 0) out.push('step 3 requests no JSON fields')
  for (const f of fields) if (!GH_PR_CHECKS_FIELDS.includes(f)) out.push(`step 3 requests \`${f}\`, which gh pr checks --json does not have`)
  for (const f of ['bucket', 'workflow']) if (!fields.includes(f)) out.push(`step 3 does not request \`${f}\``)
  if (/2>\/dev\/null/.test(step3)) out.push('step 3 discards stderr, so "no checks reported" cannot be told from a failure')
  if (!/\b8 \(checks pending\)/.test(step3)) out.push('step 3 does not accept exit 8 (checks pending) as a result')
  for (const [n, line] of steps) if (/conclusion/i.test(line)) out.push(`step ${n} names \`conclusion\``)

  const parsed = parseClassifier(steps.get(5) ?? '')
  const clauses = parsed.filter((c): c is Clause => typeof c !== 'string')
  out.push(...parsed.filter((c): c is string => typeof c === 'string'))
  if (clauses.length > 0) {
    if (clauses[clauses.length - 1].kind !== 'else') out.push('step 5 has no terminal `else` arm')
    const named = new Set(clauses.flatMap(c => (c.kind === 'any' ? c.buckets : c.kind === 'every' ? [...c.allowed, c.required] : [])))
    for (const b of GH_BUCKETS) if (!named.has(b)) out.push(`no arm names the documented bucket \`${b}\``)
    for (const b of named) if (!GH_BUCKETS.includes(b)) out.push(`an arm names \`${b}\`, which gh does not document`)
    for (const buckets of bucketDomain()) {
      const r = classify(clauses, buckets)
      if (r === null) out.push(`[${buckets.join(', ')}] matches no arm`)
      else if (r.status === 'PASSING' && r.kind !== 'every') out.push(`[${buckets.join(', ')}] reaches PASSING by exhaustion`)
    }
  }

  const produced = new Set<string>()
  for (const n of [2, 4, 5]) for (const m of (steps.get(n) ?? '').matchAll(/(?:→|output status) (?:output status )?`([A-Z_]+)`/g)) produced.add(m[1])
  const want = [...declared].sort().join(', ')
  const got = [...produced].sort().join(', ')
  if (want !== got) out.push(`steps 2, 4 and 5 produce [${got}], the Output enum declares [${want}]`)
  return out
}

describe('#352: check-ci-status reads CI through fields gh has, and classifies totally', () => {
  it('the Output enum is the six statuses, and the Process has its six steps', () => {
    expect(declaredStatuses('check-ci-status')).toEqual(['PASSING', 'FAILING', 'PENDING', 'NO_CI', 'NO_PR', 'INDETERMINATE'])
    expect([...processSteps(requirePrRef('check-ci-status')).keys()]).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('returns no pull request only when the lookup confirms its absence', () => {
    const rule = requirePrRef('check-ci-status').split('\n').find(line => line.startsWith('**Degradation (D4):**'))
    expect(rule).toMatch(/repeat it once without `2>\/dev\/null`/)
    expect(rule).toMatch(/only exit 1 with `no pull requests found for branch` for this branch gives `NO_PR`/)
  })

  it('returns an unknown CI status for other pull request lookup failures', () => {
    const rule = requirePrRef('check-ci-status').split('\n').find(line => line.startsWith('**Degradation (D4):**'))
    expect(rule).toMatch(/Any other lookup result or failed call gives `INDETERMINATE`/)
  })

  it('no defect: fields, stderr, exit 8, a total bucket classifier and the declared status set', () => {
    expect(bucketDomain().length, 'the bucket domain is empty').toBeGreaterThanOrEqual(80)
    expect(collectCiClassifierDefects(requirePrRef('check-ci-status'), declaredStatuses('check-ci-status'))).toEqual([])
  })

  it('step 5, executed, decides the rows a merge decision turns on', () => {
    const parsed = parseClassifier(processSteps(requirePrRef('check-ci-status')).get(5) ?? '')
    const clauses = parsed.filter((c): c is Clause => typeof c !== 'string')
    expect(clauses.length, 'no clause parsed — the interpreter is blind').toBe(4)
    const rows: ReadonlyArray<readonly [readonly string[], string]> = [
      [['pass'], 'PASSING'],
      [['pass', 'skipping'], 'PASSING'],
      [['skipping'], 'INDETERMINATE'],
      [['pass', 'pending'], 'PENDING'],
      [['fail', 'pending'], 'PENDING'],
      [['pass', 'fail'], 'FAILING'],
      [['pass', 'cancel'], 'FAILING'],
      [['pass', UNDOCUMENTED_BUCKET], 'INDETERMINATE'],
      [[UNDOCUMENTED_BUCKET], 'INDETERMINATE'],
    ]
    for (const [buckets, want] of rows) expect(classify(clauses, buckets)?.status, buckets.join(',')).toBe(want)
  })

  it('known-bad probe: the 660edc1 steps are reported on every count', () => {
    const live = requirePrRef('check-ci-status')
    const old = live.split('\n').map(l => (l.startsWith('3. ') ? STEPS_660EDC1[0] : l.startsWith('4. ') ? STEPS_660EDC1[1] : l.startsWith('5. ') ? STEPS_660EDC1[2] : l)).join('\n')
    expect(old, 'the seed must land').not.toBe(live)
    const defects = collectCiClassifierDefects(old, declaredStatuses('check-ci-status'))
    expect(defects).toEqual(expect.arrayContaining([
      'step 3 requests `conclusion`, which gh pr checks --json does not have',
      'step 3 does not request `bucket`',
      'step 3 discards stderr, so "no checks reported" cannot be told from a failure',
      'step 3 does not accept exit 8 (checks pending) as a result',
      'step 3 names `conclusion`',
      'step 5 names `conclusion`',
      'step 5 does not classify by `bucket`',
      'steps 2, 4 and 5 produce [FAILING, NO_CI, NO_PR, PASSING, PENDING], the Output enum declares [FAILING, INDETERMINATE, NO_CI, NO_PR, PASSING, PENDING]',
    ]))
  })

  it('known-bad probes: a permissive terminal arm, a dropped bucket and a stray field are each reported', () => {
    const live = requirePrRef('check-ci-status')
    const declared = declaredStatuses('check-ci-status')
    const permissive = live.replace('; else → `INDETERMINATE`', '; else → `PASSING`')
    expect(permissive, 'the seed must land').not.toBe(live)
    expect(collectCiClassifierDefects(permissive, declared).some(d => d.endsWith('reaches PASSING by exhaustion'))).toBe(true)
    const noCancel = live.replace('any `fail` or `cancel`', 'any `fail`')
    expect(noCancel, 'the seed must land').not.toBe(live)
    expect(collectCiClassifierDefects(noCancel, declared)).toContain('no arm names the documented bucket `cancel`')
    const stray = live.replace('--json name,state,bucket,workflow', '--json name,state,bucket,workflow,conclusion')
    expect(stray, 'the seed must land').not.toBe(live)
    expect(collectCiClassifierDefects(stray, declared)).toContain('step 3 requests `conclusion`, which gh pr checks --json does not have')
  })
})

// ---------------------------------------------------------------------------
// The ci-status-gate blocks: an arm for every status the op returns
// ---------------------------------------------------------------------------

const GATE_OPEN = '<!-- PATTERN: ci-status-gate'
const GATE_CLOSE = '<!-- /PATTERN: ci-status-gate -->'

/** The ci-status-gate block of a compiled command. */
function gateBlock(content: string): string {
  const at = content.indexOf(GATE_OPEN)
  const end = content.indexOf(GATE_CLOSE, at)
  return at === -1 || end === -1 ? '' : content.slice(at, end)
}

/** Named collector: the `NEXT` values a gate block names no `**If `NEXT=…`**` arm for. */
function collectUnhandledNexts(block: string, nexts: readonly string[]): string[] {
  const handled = new Set([...block.matchAll(/\*\*If `NEXT=([a-z]+)`\*\*/g)].map(m => m[1]))
  return nexts.filter(next => !handled.has(next))
}

const GATE_HOSTS = ['implement', 'resolve'] as const
type GateBuild = 'on' | 'curation-off' | 'compliance-off' | 'both-off'
const GATE_BUILDS: readonly GateBuild[] = ['on', 'curation-off', 'compliance-off', 'both-off']

/** The ci-status-gate block of one command in one build. A build the tree lacks throws, never skips. */
function gateBlockOf(host: (typeof GATE_HOSTS)[number], build: GateBuild): string {
  const text = build === 'on' ? requireDistFile(`${host}.md`) : resolveVariantOffSource(build, 'commands', host)
  if (text === null) throw new Error(`the ${build} build of /${host} is absent: run \`npm run build:mds\``)
  return gateBlock(text)
}

/** Every gate block in every build, labelled `host (build)`. */
function allGateBlocks(): Array<readonly [label: string, build: GateBuild, block: string]> {
  return GATE_HOSTS.flatMap(host => GATE_BUILDS.map(build => [`${host} (${build})`, build, gateBlockOf(host, build)] as const))
}

describe('each ci-status-gate block has an arm for every NEXT value ci-wait prints', () => {
  it('the blocks of both commands, in all four builds, name wait, fix and proceed and the unreadable-answer fallback', () => {
    expect(allGateBlocks()).toHaveLength(8)
    for (const [label, , block] of allGateBlocks()) {
      expect(block.length, `${label}: no ci-status-gate block`).toBeGreaterThan(200)
      expect(collectUnhandledNexts(block, CW.NEXTS), label).toEqual([])
      expect(block, `${label}: an unreadable answer is never a pass`).toContain('CI status unknown — verify manually before merging')
    }
  })

  it('known-bad probe: a block without its `proceed` arm is reported', () => {
    const block = gateBlockOf('implement', 'on')
    const old = block.split('\n').filter(l => !l.includes('**If `NEXT=proceed`**')).join('\n')
    expect(old, 'the seed must land').not.toBe(block)
    expect(collectUnhandledNexts(old, CW.NEXTS)).toEqual(['proceed'])
  })
})

describe('#421: ci-wait\'s STATUSES are check-ci-status\'s declared list, and the script answers each with a NEXT the blocks handle', () => {
  it('STATUSES equals the Output enum the op declares, in its order', () => {
    const statuses = declaredStatuses('check-ci-status')
    expect(statuses.length, 'no Output enum parsed').toBe(6)
    expect(statuses).toEqual([...CW.STATUSES])
  })

  it('every exported status gets one of the NEXT values the blocks name an arm for', () => {
    for (const status of CW.STATUSES) {
      const { next } = CW.nextAction({ status, reason: null, waited: 2 }, 1, 0)
      expect(CW.NEXTS, status).toContain(next)
      for (const [label, , block] of allGateBlocks()) expect(collectUnhandledNexts(block, [next]), `${label}: ${status}`).toEqual([])
    }
  })

  it('known-bad probe: a NEXT value the blocks do not handle is reported', () => {
    expect(collectUnhandledNexts(gateBlockOf('implement', 'on'), [...CW.NEXTS, 'stop'])).toEqual(['stop'])
  })
})

/** The Bash timeout the gate passes: it must clear ci-wait's own 570 s and stay at the 600 s ceiling. */
const BASH_TIMEOUT_FLOOR_MS = CW.CI_WAIT_MAX_SECONDS * 1000
const BASH_TIMEOUT_CEILING_MS = 600_000

/**
 * Named collector: what a ci-status-gate block lacks now that the wait and the gate table are
 * a script. No Git re-spawn or minute-by-minute poll; one ci-wait invocation with a timeout in
 * (570000, 600000] that passes the two counts; the `NEXT` line and its fallback; Fix spawned once,
 * in the `NEXT=fix` arm only, with no push of its own and a wait budget equal to the script's; the
 * `proceed` arm that says SAY; and none of the text the script now owns (its messages, the
 * INDETERMINATE exception, a budget line).
 */
function collectGateBlockDefects(block: string): string[] {
  const out: string[] = []
  const need = (what: string, ok: boolean): void => { if (!ok) out.push(what) }
  need('spawns the Git agent for check-ci-status', !block.includes('OPERATION: check-ci-status') && !/Agent\(subagent_type="Git"\)/.test(block))
  need('polls every 60 seconds', !block.includes('poll every 60 seconds'))
  need('re-spawns an agent each poll', !block.includes('Re-spawn'))
  const calls = block.split('\n').filter(l => l.includes('node "$HOME/.devflow/scripts/ci-wait.cjs"'))
  need(`expected one ci-wait invocation, found ${calls.length}`, calls.length === 1)
  const timeout = Number(/`timeout: (\d+)`/.exec(calls[0] ?? '')?.[1])
  need('the ci-wait call carries a Bash timeout above 570000 and at most 600000', timeout > BASH_TIMEOUT_FLOOR_MS && timeout <= BASH_TIMEOUT_CEILING_MS)
  need('the call is bound to the head with `--head "$HEAD_SHA"`', (calls[0] ?? '').includes('--head "$HEAD_SHA"') && (calls[0] ?? '').includes('HEAD_SHA=$(git rev-parse HEAD)'))
  need('the call does not pass the counts as `--waits {n} --fixes {m}`', (calls[0] ?? '').includes('--head "$HEAD_SHA" --waits {n} --fixes {m}`'))
  need('the block does not say that the run prints the NEXT line', block.includes('then `NEXT=<wait|fix|proceed> SAY=<message>`'))
  // The script reads `--waits 0` as a usage error, so `{n}` must count this wait too.
  need('`{n}` does not count this wait', /where `{n}` is the waits run so far( for this worktree)?, this one included/.test(block))
  need('`{m}` is not the Fix agents run so far', block.includes('`{m}` is the Fix agents run so far'))
  need('the last fix does not report that CI was not re-checked', /step 1 again, else report "CI status unknown — verify manually before merging" and proceed/.test(block))
  need(
    'the block names no fallback for a missing or malformed NEXT line or a non-zero exit',
    /A missing or malformed `NEXT=` line or a non-zero exit → report "CI status unknown — verify manually before merging" and proceed/.test(block),
  )
  // D-CODE-VARIANTS: the CI fix is a gate-failure fix, so it runs on Fix and never on Code.
  const codeSpawns = block.split('\n').filter(l => l.includes('Agent(subagent_type="Fix")'))
  need(`expected one Fix spawn, found ${codeSpawns.length}`, codeSpawns.length === 1)
  need('the block spawns Code, which runs no CI fix', !block.includes('Agent(subagent_type="Code")'))
  const failing = block.split('\n').find(l => l.includes('**If `NEXT=fix`**')) ?? ''
  need('the Fix spawn is not in the `NEXT=fix` arm', codeSpawns.length === 1 && codeSpawns[0] === failing)
  need('the `NEXT=fix` arm does not carry `PUSH: false`', failing.includes('`PUSH: false`') && failing.includes('with `COMPLIANCE_DIRECTIVE` (when it is not empty), `CI_FAILURES`'))
  need('the `NEXT=fix` arm does not show SAY and the failing checks', failing.includes('report SAY and the failing checks from the CI line'))
  need('the `NEXT=fix` arm does not push after a fix', failing.includes('After a fix, push with the command above'))
  need(
    'the `NEXT=fix` arm does not wait again under the script\'s wait budget',
    Number(/if fewer than (\d+) waits have run, step 1 again/.exec(failing)?.[1]) === CW.MAX_WAITS,
  )
  need('the `NEXT=fix` arm has no DEGRADED push arm', failing.includes('`TRACEABILITY: DEGRADED (ci push failed)`'))
  const proceed = block.split('\n').find(l => l.includes('**If `NEXT=proceed`**')) ?? ''
  need('the `NEXT=proceed` arm does not say SAY unless it is `none`', proceed.includes('report SAY unless it is `none`'))
  need('the `NEXT=wait` arm does not go back to step 1', block.split('\n').some(l => l.includes('**If `NEXT=wait`**') && l.includes('step 1 again')))
  need('the block restates a message the script says', !/CI still running|skipping CI validation|CI still fails/.test(block))
  need('the block restates the INDETERMINATE exception the script owns', !/head-mismatch|no-workflow-check|waited=570/.test(block))
  need('the block restates a budget line the script owns', !/\*\*Budget\*\*|fewer than 2 fixes/.test(block))
  return out
}

describe('#421 AC-6/7: the gate blocks wait through ci-wait, pass it the counts, spawn Fix only on `NEXT=fix` and say nothing the script owns', () => {
  it('the blocks of both commands, in all four builds, hold every statement', () => {
    for (const [label, , block] of allGateBlocks()) {
      expect(block.length, `${label}: no ci-status-gate block`).toBeGreaterThan(200)
      expect(collectGateBlockDefects(block), label).toEqual([])
    }
  })

  it('DECISIONS_CONTEXT is on the Fix spawn in the curation-on builds and in no curation-off build', () => {
    for (const [label, build, block] of allGateBlocks()) {
      const fixArm = block.split('\n').find(l => l.includes('**If `NEXT=fix`**')) ?? ''
      expect(fixArm.includes('`DECISIONS_CONTEXT`'), label).toBe(build === 'on' || build === 'compliance-off')
    }
  })

  it('the two commands hold the same steps in the same order, with the same call apart from the worktree wording', () => {
    const heads = (block: string): string[] => block.split('\n').filter(l => /^\d+\. /.test(l)).map(l => l.slice(0, 20))
    for (const build of GATE_BUILDS) {
      const implement = gateBlockOf('implement', build)
      const resolve = gateBlockOf('resolve', build)
      expect(heads(implement), build).toEqual(heads(resolve))
      expect(heads(implement).length, `${build}: steps parsed`).toBe(4)
      const call = (block: string): string => /`cd '\{worktree\}' && HEAD_SHA[^`]*`/.exec(block)?.[0] ?? ''
      expect(call(implement), build).not.toBe('')
      expect(call(implement), build).toBe(call(resolve))
    }
  })

  it('known-bad probes: the block before #421, a short Bash timeout and a Fix spawn off the `NEXT=fix` arm are each reported', () => {
    const block = gateBlockOf('implement', 'on')
    const old = [
      '1. Spawn `Agent(subagent_type="Git")` with `OPERATION: check-ci-status` and `PR_NUMBER` from PR_URL.',
      '4. **If PENDING** → poll every 60 seconds (global budget, see step 7). Re-spawn Git agent each poll.',
    ].join('\n')
    expect(collectGateBlockDefects(old)).toEqual(expect.arrayContaining([
      'spawns the Git agent for check-ci-status',
      'polls every 60 seconds',
      're-spawns an agent each poll',
    ]))
    const short = block.replace('`timeout: 600000`', '`timeout: 570000`')
    expect(short, 'the seed must land').not.toBe(block)
    expect(collectGateBlockDefects(short)).toEqual(['the ci-wait call carries a Bash timeout above 570000 and at most 600000'])
    const over = block.replace('`timeout: 600000`', '`timeout: 900000`')
    expect(collectGateBlockDefects(over)).toEqual(['the ci-wait call carries a Bash timeout above 570000 and at most 600000'])
    const stray = block.replace('4. **If `NEXT=proceed`**', '4. Spawn `Agent(subagent_type="Fix")` on any answer. **If `NEXT=proceed`**')
    expect(stray, 'the seed must land').not.toBe(block)
    expect(collectGateBlockDefects(stray)).toEqual(expect.arrayContaining(['expected one Fix spawn, found 2']))
    const onCode = block.replace('Agent(subagent_type="Fix")', 'Agent(subagent_type="Code")')
    expect(onCode, 'the seed must land').not.toBe(block)
    expect(collectGateBlockDefects(onCode)).toEqual(expect.arrayContaining([
      'expected one Fix spawn, found 0',
      'the block spawns Code, which runs no CI fix',
    ]))
  })

  it('known-bad probes: no counts, no NEXT line, no fallback, a fourth wait and text the script owns are each reported', () => {
    const block = gateBlockOf('implement', 'on')
    const seeded = (from: string, to: string): string => {
      const next = block.replace(from, to)
      expect(next, `the seed must land: ${from}`).not.toBe(block)
      return next
    }
    expect(collectGateBlockDefects(seeded(' --waits {n} --fixes {m}', ''))).toEqual(['the call does not pass the counts as `--waits {n} --fixes {m}`'])
    expect(collectGateBlockDefects(seeded('then `NEXT=<wait|fix|proceed> SAY=<message>`', 'then one more line'))).toEqual(['the block does not say that the run prints the NEXT line'])
    expect(collectGateBlockDefects(seeded('A missing or malformed `NEXT=` line or a non-zero exit', 'A non-zero exit'))).toEqual(['the block names no fallback for a missing or malformed NEXT line or a non-zero exit'])
    expect(collectGateBlockDefects(seeded('if fewer than 3 waits have run, step 1 again', 'if fewer than 4 waits have run, step 1 again'))).toEqual(['the `NEXT=fix` arm does not wait again under the script\'s wait budget'])
    expect(collectGateBlockDefects(seeded('report SAY unless it is `none`', 'report SAY'))).toEqual(['the `NEXT=proceed` arm does not say SAY unless it is `none`'])
    expect(collectGateBlockDefects(seeded('2. **If `NEXT=wait`** → step 1 again.', '2. **If `NEXT=wait`** → stop.'))).toEqual(['the `NEXT=wait` arm does not go back to step 1'])
    expect(collectGateBlockDefects(seeded('4. **If `NEXT=proceed`**', '4. **Budget**: report "CI still running" and apply the `head-mismatch` exception. **If `NEXT=proceed`**'))).toEqual([
      'the block restates a message the script says',
      'the block restates the INDETERMINATE exception the script owns',
      'the block restates a budget line the script owns',
    ])
  })
})

// ---------------------------------------------------------------------------
// #664: the gate does not wait again after a full-deadline wait that ends head-mismatch
// or no-workflow-check. ci-wait.cjs answers `NEXT` from its own values (D-CI-NEXT), so the
// rule is held on the script's answer, and the blocks are held to name no rule of their own.
// ---------------------------------------------------------------------------

/** The reasons for which a wait that ran the whole deadline is the final answer. */
const FULL_WAIT_FINAL_REASONS: readonly string[] = ['head-mismatch', 'no-workflow-check']

/** One INDETERMINATE line as ci-wait prints it, `reason` null for a line that has none. */
function indeterminateLine(waited: number, reason: string | null): string {
  return CW.renderLine({ status: 'INDETERMINATE', pr: '12', head: 'aaaaaaa', failing: [], pending: [], waited, reason })
}

/** The gate's decision on one INDETERMINATE result: whether `NEXT` is `wait`, from the script's own values. */
type IndeterminateGate = (waited: number, reason: string | null, waitsRun: number) => boolean

/** The script's answer, as the gate reads it: no fixes have run, and an INDETERMINATE has no failing names. */
const scriptWaitsAgain: IndeterminateGate = (waited, reason, waitsRun) =>
  CW.nextAction({ status: 'INDETERMINATE', reason, waited }, waitsRun, 0).next === 'wait'

/**
 * Named collector: the INDETERMINATE results on which a gate decides other than the doctrine
 * does. The domain is every reason ci-wait can print, no reason at all (a line the gate
 * cannot read as one), a full-deadline wait and an early one, after the first, the second
 * and the third wait. The doctrine: no wait after the third; no wait after a full-deadline
 * head-mismatch or no-workflow-check; a wait after every other line.
 */
function collectIndeterminateGateDefects(waitsAgain: IndeterminateGate): string[] {
  const out: string[] = []
  const reasons: Array<string | null> = [...CW.REASONS, null]
  for (const waited of [CW.CI_WAIT_MAX_SECONDS, 2]) {
    for (const reason of reasons) {
      const line = indeterminateLine(waited, reason)
      const final = waited === CW.CI_WAIT_MAX_SECONDS && reason !== null && FULL_WAIT_FINAL_REASONS.includes(reason)
      for (const waitsRun of [1, 2, 3]) {
        const want = waitsRun < 3 && !final
        if (waitsAgain(waited, reason, waitsRun) !== want) {
          out.push(`${line.replace(/^.* waited=/, 'waited=')} after ${waitsRun} wait(s): the gate ${want ? 'reports' : 'waits again'}, the doctrine ${want ? 'waits again' : 'reports'}`)
        }
      }
    }
  }
  return out
}

describe('#664: the gate ends after a full-deadline head-mismatch or no-workflow-check and keeps the re-wait otherwise', () => {
  it('the lines under test are lines ci-wait prints: its grammar accepts each', () => {
    for (const reason of FULL_WAIT_FINAL_REASONS) expect(CW.REASONS).toContain(reason)
    expect([...CW.FINAL_AFTER_FULL_WAIT]).toEqual(FULL_WAIT_FINAL_REASONS)
    for (const reason of [...CW.REASONS, null]) {
      expect(CW.LINE_RE.test(indeterminateLine(CW.CI_WAIT_MAX_SECONDS, reason)), String(reason)).toBe(true)
    }
  })

  it('the stop: after a full-deadline head-mismatch or no-workflow-check the gate reports at once and does not wait again', () => {
    for (const reason of FULL_WAIT_FINAL_REASONS) {
      for (const waitsRun of [1, 2]) {
        expect(scriptWaitsAgain(CW.CI_WAIT_MAX_SECONDS, reason, waitsRun), `${reason} after ${waitsRun}`).toBe(false)
      }
    }
  })

  it('the kept re-wait: every other INDETERMINATE result waits again until the third wait, which reports', () => {
    const others: Array<readonly [number, string | null]> = [
      ...CW.REASONS.filter(r => !FULL_WAIT_FINAL_REASONS.includes(r)).map(r => [CW.CI_WAIT_MAX_SECONDS, r] as const),
      [CW.CI_WAIT_MAX_SECONDS, null],
      ...FULL_WAIT_FINAL_REASONS.map(r => [2, r] as const),
    ]
    for (const [waited, reason] of others) {
      expect(scriptWaitsAgain(waited, reason, 1), `${waited} ${reason}`).toBe(true)
      expect(scriptWaitsAgain(waited, reason, 2), `${waited} ${reason}`).toBe(true)
      expect(scriptWaitsAgain(waited, reason, 3), `${waited} ${reason}`).toBe(false)
    }
  })

  it('the script agrees with the doctrine on the whole domain', () => {
    expect(collectIndeterminateGateDefects(scriptWaitsAgain)).toEqual([])
  })

  it('no gate block states the rule: it lives in the script alone', () => {
    for (const [label, , block] of allGateBlocks()) {
      expect(block, label).not.toMatch(/head-mismatch|no-workflow-check|waited=570/)
    }
  })

  it('known-bad probes: a gate that waits again after a full-deadline head-mismatch, stops on an early line, stops on another reason or waits a fourth time is reported', () => {
    const rewaits: IndeterminateGate = (_waited, _reason, waitsRun) => waitsRun < 3
    expect(collectIndeterminateGateDefects(rewaits)).toEqual(expect.arrayContaining([
      `waited=${CW.CI_WAIT_MAX_SECONDS} reason=head-mismatch after 1 wait(s): the gate waits again, the doctrine reports`,
      `waited=${CW.CI_WAIT_MAX_SECONDS} reason=no-workflow-check after 2 wait(s): the gate waits again, the doctrine reports`,
    ]))

    const early: IndeterminateGate = (_waited, reason, waitsRun) => waitsRun < 3 &&!(reason !== null && FULL_WAIT_FINAL_REASONS.includes(reason))
    expect(collectIndeterminateGateDefects(early)).toEqual(expect.arrayContaining([
      'waited=2 reason=no-workflow-check after 1 wait(s): the gate reports, the doctrine waits again',
    ]))

    const other: IndeterminateGate = (waited, reason, waitsRun) =>
      waitsRun < 3 && !(waited === CW.CI_WAIT_MAX_SECONDS && reason !== null && [...FULL_WAIT_FINAL_REASONS, 'deadline'].includes(reason))
    expect(collectIndeterminateGateDefects(other)).toEqual([
      `waited=${CW.CI_WAIT_MAX_SECONDS} reason=deadline after 1 wait(s): the gate reports, the doctrine waits again`,
      `waited=${CW.CI_WAIT_MAX_SECONDS} reason=deadline after 2 wait(s): the gate reports, the doctrine waits again`,
    ])

    const fourth: IndeterminateGate = (waited, reason, waitsRun) =>
      waitsRun < 4 && !(waited === CW.CI_WAIT_MAX_SECONDS && reason !== null && FULL_WAIT_FINAL_REASONS.includes(reason))
    expect(collectIndeterminateGateDefects(fourth)).toContain(
      `waited=${CW.CI_WAIT_MAX_SECONDS} reason=deadline after 3 wait(s): the gate waits again, the doctrine reports`,
    )
  })
})

// ---------------------------------------------------------------------------
// D-CI-CLASSIFIER — ci-wait's classifier against check-ci-status step 5 (AC-14)
// ---------------------------------------------------------------------------

/** A classifier under test: bucket multiset in, status out. */
type BucketClassifier = (buckets: readonly string[]) => string

/**
 * Named collector: the bucket multisets on which a classifier and the executed prose
 * clauses of check-ci-status step 5 disagree. The domain is every multiset of 1 to 3
 * checks over gh's five buckets plus one it does not document.
 */
function collectClassifierDisagreements(prose: readonly Clause[], classifier: BucketClassifier): string[] {
  const out: string[] = []
  for (const buckets of bucketDomain()) {
    const want = classify(prose, buckets)?.status
    const got = classifier(buckets)
    if (want !== got) out.push(`[${buckets.join(', ')}]: prose ${want}, script ${got}`)
  }
  return out
}

/** Every row a GitHub Actions job. */
const scriptClassifier: BucketClassifier = buckets => CW.classifyChecks(buckets.map((bucket, i) => ({ name: `check-${i}`, bucket, workflow: 'CI' }))).status

/** Every multiset of 1–3 rows over gh's buckets (plus one it does not document), each as an Actions job or an external check. */
function mixedRowDomain(): MixedRow[][] {
  const alphabet = [...GH_BUCKETS, UNDOCUMENTED_BUCKET].flatMap(bucket => ['CI', ''].map(workflow => ({ bucket, workflow })))
  return multisets(alphabet)
}

/** What the text of steps 3 to 5 gives for one read: the check rows, the merge state and the answer on active workflow files. */
type CiRule = (rows: readonly MixedRow[], mergeable: unknown, workflowsActive: WorkflowsAnswer) => string

/** The step 3 and 4 clauses that the rule reads, as exact text. Without one of them the rule has no answer. */
const CONFLICT_CLAUSE = '`CONFLICTING` → output status `INDETERMINATE`, stop.'
const NO_CI_CLAUSE = 'output status `NO_CI` only if the merge state is `MERGEABLE` and the complete list (`total_count` rows) has no `active` row with a path under `.github/workflows/`; any other result or failure → output status `INDETERMINATE`'

/** Steps 3 to 5 of check-ci-status, executed. */
function proseRule(ref: string): CiRule {
  const steps = processSteps(ref)
  if (!(steps.get(3) ?? '').includes(CONFLICT_CLAUSE)) throw new Error('step 3 lacks the conflict clause')
  if (!(steps.get(4) ?? '').includes(NO_CI_CLAUSE)) throw new Error('step 4 lacks the NO_CI clause')
  const clauses = parseClassifier(steps.get(5) ?? '').filter((c): c is Clause => typeof c !== 'string')
  return (rows, mergeable, workflowsActive) => {
    if (mergeable === 'CONFLICTING') return 'INDETERMINATE'
    if (rows.length === 0) return mergeable === 'MERGEABLE' && workflowsActive === false ? 'NO_CI' : 'INDETERMINATE'
    return classify(clauses, rows, mergeable ?? null)?.status ?? 'none'
  }
}

/** ci-wait.cjs on one read. A step that waits for more facts is no verdict, so one read alone gives INDETERMINATE. */
const scriptRule: CiRule = (rows, mergeable, workflowsActive) => {
  const verdict = rows.length === 0 ? null : CW.classifyChecks(rows.map((row, i) => ({ name: `check-${i}`, ...row })))
  const step = CW.matchedStep(verdict, mergeable, workflowsActive)
  return step.state === 'pending' ? 'PENDING' : step.status ?? 'INDETERMINATE'
}

/** Named collector: each case on which two rules differ, over every row set (the empty one too), merge state and workflow answer. */
function collectRuleDisagreements(prose: CiRule, script: CiRule): string[] {
  const out: string[] = []
  for (const rows of [[], ...mixedRowDomain()]) {
    for (const mergeable of GATE_MERGEABLES) {
      for (const answer of GATE_ANSWERS) {
        const want = prose(rows, mergeable, answer)
        const got = script(rows, mergeable, answer)
        const label = rows.map(r => `${r.bucket}/${r.workflow === '' ? 'external' : 'actions'}`).join(', ')
        if (want !== got) out.push(`[${label}] on ${String(mergeable)} with ${String(answer)}: text ${want}, script ${got}`)
      }
    }
  }
  return out
}

describe('#421 AC-14: ci-wait\'s classifier agrees with check-ci-status step 5 on every bucket multiset', () => {
  const prose = (): Clause[] => parseClassifier(processSteps(requirePrRef('check-ci-status')).get(5) ?? '').filter((c): c is Clause => typeof c !== 'string')

  it('agrees on all of the domain, an undocumented bucket included', () => {
    expect(prose().length, 'no clause parsed — the interpreter is blind').toBe(4)
    expect(bucketDomain().length, 'the bucket domain is empty').toBeGreaterThanOrEqual(80)
    expect(collectClassifierDisagreements(prose(), scriptClassifier)).toEqual([])
  })

  it('known-bad probes: a classifier that passes an undocumented bucket, ignores cancel, or lets skipping alone pass is reported', () => {
    const lenient: BucketClassifier = buckets => (buckets.some(b => b === 'pending') ? 'PENDING' : buckets.some(b => b === 'fail' || b === 'cancel') ? 'FAILING' : 'PASSING')
    expect(collectClassifierDisagreements(prose(), lenient).length).toBeGreaterThan(0)
    const noCancel: BucketClassifier = buckets => (buckets.includes('cancel') && !buckets.includes('fail') ? scriptClassifier(buckets.filter(b => b !== 'cancel').concat('pass')) : scriptClassifier(buckets))
    expect(collectClassifierDisagreements(prose(), noCancel).some(d => d.includes('cancel'))).toBe(true)
    const skipPass: BucketClassifier = buckets => (buckets.every(b => b === 'skipping') ? 'PASSING' : scriptClassifier(buckets))
    expect(collectClassifierDisagreements(prose(), skipPass)).toEqual(expect.arrayContaining(['[skipping]: prose INDETERMINATE, script PASSING']))
  })

  it('#645: the text of steps 3 to 5 and ci-wait.cjs give the same status for each case', () => {
    expect(mixedRowDomain().length, 'the mixed-row domain is empty').toBeGreaterThanOrEqual(400)
    expect(collectRuleDisagreements(proseRule(requirePrRef('check-ci-status')), scriptRule)).toEqual([])
  })

  it('#645 known-bad probes: a text that passes external checks alone, or an unknown merge state, is reported', () => {
    const live = requirePrRef('check-ci-status')
    const probe = (from: string): string[] => {
      const old = live.replace(from, '')
      expect(old, 'the seed must land').not.toBe(live)
      return collectRuleDisagreements(proseRule(old), scriptRule)
    }
    expect(probe(' with a non-empty `workflow`')).toContain('[pass/external] on MERGEABLE with true: text PASSING, script INDETERMINATE')
    expect(probe(', and merge state `MERGEABLE`')).toContain('[pass/actions] on UNKNOWN with true: text PASSING, script INDETERMINATE')
    const emptyIsNoCi: CiRule = (rows, mergeable, answer) => (rows.length === 0 ? 'NO_CI' : scriptRule(rows, mergeable, answer))
    expect(collectRuleDisagreements(emptyIsNoCi, scriptRule)).toContain('[] on MERGEABLE with true: text NO_CI, script INDETERMINATE')
  })
})

// ---------------------------------------------------------------------------
// D-CI-MERGE-STATE, D-CI-WORKFLOWS — the one gate both scripts apply (AC-4, AC-7)
// ---------------------------------------------------------------------------

type GateResult = 'keep' | 'conflict' | 'await-merge-state' | 'probe' | 'workflow-active'
/** What a probe of the repository's workflow files told: an answer, or no answer (not read, or failed). */
type WorkflowsAnswer = boolean | null | undefined

const GATE_MERGEABLES: ReadonlyArray<string | null | undefined> = ['MERGEABLE', 'CONFLICTING', 'UNKNOWN', null, undefined, '', 'SOMETHING_NEW']
const GATE_ANSWERS: ReadonlyArray<WorkflowsAnswer> = [true, false, null, undefined]

/**
 * The gate written out independently of the script, from the rule alone, one answer per
 * case. A conflict is a conflict. PASSING stands only on MERGEABLE; on any other value it
 * awaits the merge state. NO_CI awaits the merge state too unless MERGEABLE; on MERGEABLE
 * a probe answer of true is workflow-active, false stands, and no answer asks for the
 * probe. FAILING, PENDING, INDETERMINATE and NO_PR do not depend on either input.
 */
function gateModel(status: string | null, mergeable: unknown, answer: WorkflowsAnswer): GateResult {
  if (mergeable === 'CONFLICTING') return 'conflict'
  if (status === 'PASSING') return mergeable === 'MERGEABLE' ? 'keep' : 'await-merge-state'
  if (status !== 'NO_CI') return 'keep'
  if (mergeable !== 'MERGEABLE') return 'await-merge-state'
  if (answer === true) return 'workflow-active'
  return answer === false ? 'keep' : 'probe'
}

/** Named collector: the (status, mergeable, probe answer) triples on which a gate differs from the model. */
function collectGateDisagreements(gate: (status: string | null, mergeable: unknown, answer: WorkflowsAnswer) => GateResult): string[] {
  const out: string[] = []
  for (const status of [null, ...CW.STATUSES]) {
    for (const mergeable of GATE_MERGEABLES) {
      for (const answer of GATE_ANSWERS) {
        const want = gateModel(status, mergeable, answer)
        const got = gate(status, mergeable, answer)
        if (want !== got) out.push(`${String(status)} on ${String(mergeable)} with ${String(answer)}: model ${want}, gate ${got}`)
      }
    }
  }
  return out
}

describe('D-CI-MERGE-STATE and D-CI-WORKFLOWS: the shared gate over every status, merge value and probe answer', () => {
  it('equals the model on the whole domain', () => {
    expect(CW.STATUSES.length, 'no statuses').toBe(6)
    expect(GATE_MERGEABLES.length * GATE_ANSWERS.length * (CW.STATUSES.length + 1), 'the domain is empty').toBeGreaterThanOrEqual(150)
    expect(collectGateDisagreements((status, mergeable, answer) => CW.mergeGate(status, mergeable, answer))).toEqual([])
  })

  it('gives NO_CI only for MERGEABLE with no active workflow: true is workflow-active, null and an omitted value ask for the probe', () => {
    expect(CW.mergeGate('NO_CI', 'MERGEABLE', false)).toBe('keep')
    expect(CW.mergeGate('NO_CI', 'MERGEABLE', true)).toBe('workflow-active')
    for (const answer of [null, undefined]) expect(CW.mergeGate('NO_CI', 'MERGEABLE', answer), String(answer)).toBe('probe')
    expect(CW.mergeGate('NO_CI', 'MERGEABLE'), 'the argument left out').toBe('probe')
    for (const mergeable of GATE_MERGEABLES.filter(m => m !== 'MERGEABLE')) {
      for (const answer of GATE_ANSWERS) expect(CW.mergeGate('NO_CI', mergeable, answer), `${String(mergeable)} with ${String(answer)}`).not.toBe('keep')
    }
  })

  it('known-bad probes: a gate that ignores the probe, merges two of its answers, passes an unknown merge state, or lets a conflict through is reported', () => {
    const ignoresProbe = (status: string | null, mergeable: unknown): GateResult => CW.mergeGate(status, mergeable, false)
    expect(collectGateDisagreements(ignoresProbe).some(d => d.startsWith('NO_CI on MERGEABLE with true'))).toBe(true)
    const trustsNull = (status: string | null, mergeable: unknown, answer: WorkflowsAnswer): GateResult => CW.mergeGate(status, mergeable, answer ?? false)
    expect(collectGateDisagreements(trustsNull).some(d => d.startsWith('NO_CI on MERGEABLE with null'))).toBe(true)
    const unknownPasses = (status: string | null, mergeable: unknown, answer: WorkflowsAnswer): GateResult => (mergeable === 'UNKNOWN' ? 'keep' : CW.mergeGate(status, mergeable, answer))
    expect(collectGateDisagreements(unknownPasses).some(d => d.includes('on UNKNOWN'))).toBe(true)
    const noConflict = (status: string | null, mergeable: unknown, answer: WorkflowsAnswer): GateResult => (mergeable === 'CONFLICTING' ? 'await-merge-state' : CW.mergeGate(status, mergeable, answer))
    expect(collectGateDisagreements(noConflict).some(d => d.includes('on CONFLICTING'))).toBe(true)
    const probeAsWait = (status: string | null, mergeable: unknown, answer: WorkflowsAnswer): GateResult => {
      const gate = CW.mergeGate(status, mergeable, answer)
      return gate === 'probe' ? 'await-merge-state' : gate
    }
    expect(collectGateDisagreements(probeAsWait).some(d => d.startsWith('NO_CI on MERGEABLE with null'))).toBe(true)
    const activeAsKeep = (status: string | null, mergeable: unknown, answer: WorkflowsAnswer): GateResult => {
      const gate = CW.mergeGate(status, mergeable, answer)
      return gate === 'workflow-active' ? 'keep' : gate
    }
    expect(collectGateDisagreements(activeAsKeep).some(d => d.startsWith('NO_CI on MERGEABLE with true'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// check-merge-readiness — step 4 and the ladder (AC-14)
// ---------------------------------------------------------------------------

const MR = 'check-merge-readiness'

type Ci = 'PASSING' | 'FAILING' | 'PENDING' | 'NO_CI' | 'NO_PR' | 'INDETERMINATE'
type Decision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null | 'UNRECOGNISED'
interface Evidence {
  readonly total: number
  readonly verified: number
  readonly testPlanException: boolean
  readonly approval: 'yes' | 'no' | 'unchecked'
}
interface Facts {
  readonly unresolved: number
  readonly approximate: boolean
  readonly decision: Decision
  readonly ci: Ci
  readonly evidence: Evidence | null
  readonly require: 'true' | 'false' | 'unrecognised'
  /** What step 4a reads. Consulted only when `decision` is null. */
  readonly reviews: (typeof REVIEW_RESULTS)[number]
  /** The caller passed `--open-faults`. */
  readonly openFaults: boolean
}

const REVIEW_RESULTS = ['approved', 'changes requested', 'no approving review', 'approval is of an older commit', 'reviews unknown: head changed'] as const

/** GitHub gave no decision and step 4a read `result`. */
const reviewsRead = (f: Facts, result: Facts['reviews']): boolean => f.decision === null && f.reviews === result
const approved = (f: Facts): boolean => f.decision === 'APPROVED' || reviewsRead(f, 'approved')

interface Conjunct {
  readonly token: string
  readonly holds: (f: Facts) => boolean
}

/** READY's conjuncts, each with the text its prose clause must carry. */
const READY_CONJUNCTS: readonly Conjunct[] = [
  { token: 'unresolved_threads == 0 and not approximate', holds: f => f.unresolved === 0 && !f.approximate },
  { token: 'reviewDecision == `APPROVED`, or step 4a reads `approved`', holds: approved },
  { token: 'ci_status == `PASSING` or `NO_CI`', holds: f => f.ci === 'PASSING' || f.ci === 'NO_CI' },
  { token: 'the evidence is known', holds: f => f.evidence !== null },
  { token: '`approval` is `yes` or `REQUIRE_NON_AUTHOR_APPROVAL` is `false`', holds: f => f.evidence?.approval === 'yes' || f.require === 'false' },
  // A `test-plan` exception stands in for a test plan that does not exist (total 0) —
  // never for TPs that exist and are not verified.
  { token: '*verified* == `total` ≥ 1, or `total` == 0 and `exceptions` has `test-plan`', holds: f => f.evidence !== null && ((f.evidence.total >= 1 && f.evidence.verified === f.evidence.total) || (f.evidence.total === 0 && f.evidence.testPlanException)) },
]

interface Arm {
  readonly label: string
  readonly tokens: readonly string[]
  readonly when: (f: Facts) => boolean
}

const noException = (f: Facts): boolean => f.evidence !== null && !f.evidence.testPlanException

/** The ladder the reference states, as a model — first match wins. */
const LADDER: readonly Arm[] = [
  { label: 'NOT_READY (open faults)', tokens: ['the caller passes `--open-faults`'], when: f => f.openFaults },
  { label: 'NOT_READY (unresolved threads: {n})', tokens: ['unresolved_threads > 0'], when: f => f.unresolved > 0 },
  { label: 'NOT_READY (changes requested)', tokens: ['reviewDecision == `CHANGES_REQUESTED`', 'step 4a reads `changes requested`'], when: f => f.decision === 'CHANGES_REQUESTED' || reviewsRead(f, 'changes requested') },
  { label: 'NOT_READY (CI failing: {checks})', tokens: ['ci_status == `FAILING`'], when: f => f.ci === 'FAILING' },
  { label: 'NOT_READY (CI pending)', tokens: ['ci_status == `PENDING`'], when: f => f.ci === 'PENDING' },
  { label: 'NOT_READY (no approving review)', tokens: ['reviewDecision == `REVIEW_REQUIRED`', 'step 4a reads `no approving review`'], when: f => f.decision === 'REVIEW_REQUIRED' || reviewsRead(f, 'no approving review') },
  { label: 'NOT_READY ({step 4a result})', tokens: ['any other step 4a result but `approved`'], when: f => f.decision === null && f.reviews !== 'approved' },
  { label: 'NOT_READY (test-plan evidence unavailable)', tokens: ['the evidence is unknown'], when: f => f.evidence === null },
  {
    label: 'NOT_READY (no non-author approval)',
    tokens: ['only when `REQUIRE_NON_AUTHOR_APPROVAL` is `true`', '`approval` is not `yes`'],
    when: f => f.require === 'true' && f.evidence !== null && f.evidence.approval !== 'yes',
  },
  { label: 'NOT_READY (no test-plan evidence)', tokens: ['`total` == 0', 'no `test-plan`'], when: f => noException(f) && f.evidence!.total === 0 },
  {
    label: 'NOT_READY (test plan: {v}/{t} verified)',
    tokens: ['*verified* < `total`', 'whatever `exceptions` holds'],
    when: f => f.evidence !== null && f.evidence.verified < f.evidence.total,
  },
  { label: 'READY', tokens: ['only when all hold', ...READY_CONJUNCTS.map(c => c.token)], when: f => READY_CONJUNCTS.every(c => c.holds(f)) },
  { label: 'NOT_READY (status unknown)', tokens: ['anything else'], when: () => true },
]

/** The 660edc1 ladder: five positive NOT_READY arms, then READY because nothing above matched. */
const LADDER_660EDC1: readonly Arm[] = [
  ...LADDER.slice(1, 6),
  { label: 'READY', tokens: ['no rule above matched'], when: () => true },
]

const PROSE_660EDC1 = [
  '   - `NOT_READY (unresolved threads: {n})` — unresolved_threads > 0',
  '   - `NOT_READY (changes requested)` — reviewDecision == `CHANGES_REQUESTED`',
  '   - `NOT_READY (CI failing: {checks})` — ci_status == `FAILING`',
  '   - `NOT_READY (CI pending)` — ci_status == `PENDING` (expected after a push; non-alarming)',
  '   - `NOT_READY (no approving review)` — reviewDecision == `REVIEW_REQUIRED` or null',
  '   - `READY` — no rule above matched (unresolved_threads == 0, reviewDecision == `APPROVED`, ci_status == `PASSING` or `NO_CI`)',
].join('\n')

interface ProseArm {
  readonly label: string
  readonly line: string
}

/** The classify step's bullets: `- \`VERDICT\` — condition`, in order. */
function proseArms(ref: string): ProseArm[] {
  const at = ref.search(/^\d+\. Classify \(first matching rule wins\):$/m)
  if (at === -1) return []
  const out: ProseArm[] = []
  for (const line of ref.slice(at).split('\n').slice(1)) {
    const m = /^ {3}- `([^`]+)` — /.exec(line)
    if (m === null) break
    out.push({ label: m[1], line })
  }
  return out
}

/** Every fact combination the ladder must answer. */
function factDomain(): Facts[] {
  const evidences: Array<Evidence | null> = [null]
  for (const [total, verified] of [[0, 0], [3, 3], [3, 2], [3, 0]] as const) {
    for (const testPlanException of [false, true]) {
      for (const approval of ['yes', 'no', 'unchecked'] as const) evidences.push({ total, verified, testPlanException, approval })
    }
  }
  const out: Facts[] = []
  for (const [unresolved, approximate] of [[0, false], [2, false], [0, true]] as const) {
    for (const decision of ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED', null, 'UNRECOGNISED'] as const) {
      for (const ci of ['PASSING', 'FAILING', 'PENDING', 'NO_CI', 'NO_PR', 'INDETERMINATE'] as const) {
        for (const evidence of evidences) {
          for (const require of ['true', 'false', 'unrecognised'] as const) {
            for (const reviews of REVIEW_RESULTS) {
              for (const openFaults of [false, true]) out.push({ unresolved, approximate, decision, ci, evidence, require, reviews, openFaults })
            }
          }
        }
      }
    }
  }
  return out
}

/**
 * Named collector: where a ladder and its prose fail AC-14 — prose arms that are
 * not the model's in order, an arm missing its condition's text, READY reached
 * with a conjunct false, READY not stated as a conjunction or placed last, the
 * terminal arm not `status unknown`, an input no arm answers, a dead arm, or a
 * fall-through phrase ("no rule above matched") on any arm but the terminal.
 */
function collectLadderDefects(prose: readonly ProseArm[], model: readonly Arm[], domain: readonly Facts[]): string[] {
  const out: string[] = []
  const labels = prose.map(a => a.label).join(' | ')
  const want = model.map(a => a.label).join(' | ')
  if (labels !== want) out.push(`the prose arms are [${labels}], the model's [${want}]`)
  prose.forEach((arm, i) => {
    for (const token of model[i]?.tokens ?? []) if (!arm.line.includes(token)) out.push(`${arm.label}: its condition does not carry "${token}"`)
    if (i < prose.length - 1 && /no rule above matched|anything else|otherwise/.test(arm.line)) out.push(`${arm.label}: a fall-through arm before the terminal`)
  })
  const last = model[model.length - 1]
  if (last?.label !== 'NOT_READY (status unknown)') out.push(`the terminal arm is ${last?.label ?? '(none)'}, not NOT_READY (status unknown)`)
  const reached = new Set<string>()
  const permissive = new Set<string>()
  for (const f of domain) {
    const arm = model.find(a => a.when(f))
    if (arm === undefined) {
      out.push(`no arm answers ${JSON.stringify(f)}`)
      continue
    }
    reached.add(arm.label)
    if (arm.label === 'READY') for (const c of READY_CONJUNCTS) if (!c.holds(f)) permissive.add(c.token)
  }
  for (const token of permissive) out.push(`READY is reached while "${token}" is false`)
  for (const arm of model) if (!reached.has(arm.label)) out.push(`${arm.label} is never selected`)
  return out
}

describe('AC-14: check-merge-readiness reads the evidence at head and is READY only by a conjunction', () => {
  it('the prose ladder is the model\'s, and the model answers every input with READY only when each conjunct holds', () => {
    const domain = factDomain()
    expect(domain.length, 'the fact domain is empty').toBeGreaterThan(5000)
    const prose = proseArms(requirePrRef(MR))
    expect(prose.length, 'no classify arm parsed — the collector is blind').toBe(LADDER.length)
    expect(collectLadderDefects(prose, LADDER, domain)).toEqual([])
  })

  it('every CI status × evidence known/unknown × approval × policy selects an arm, and only PASSING or NO_CI can be READY', () => {
    const ready = new Set<string>()
    for (const f of factDomain()) {
      const arm = LADDER.find(a => a.when(f))
      expect(arm, JSON.stringify(f)).toBeDefined()
      if (arm?.label === 'READY') ready.add(f.ci)
    }
    expect([...ready].sort()).toEqual(['NO_CI', 'PASSING'])
  })

  it('known-bad probe: the 660edc1 ladder reaches READY by exhaustion', () => {
    const defects = collectLadderDefects(proseArms(`5. Classify (first matching rule wins):\n${PROSE_660EDC1}\n`), LADDER_660EDC1, factDomain())
    expect(defects).toEqual(expect.arrayContaining([
      'the terminal arm is READY, not NOT_READY (status unknown)',
      'READY is reached while "ci_status == `PASSING` or `NO_CI`" is false',
      'READY is reached while "the evidence is known" is false',
      'READY is reached while "unresolved_threads == 0 and not approximate" is false',
    ]))
  })

  it('known-bad probes: a dropped conjunct, an ungated approval arm and a reordered ladder are each reported', () => {
    const ref = requirePrRef(MR)
    const dropped = ref.replace(' the evidence is known;', '')
    expect(dropped, 'the seed must land').not.toBe(ref)
    expect(collectLadderDefects(proseArms(dropped), LADDER, factDomain())).toEqual(['READY: its condition does not carry "the evidence is known"'])
    const ungated = ref.replace('only when `REQUIRE_NON_AUTHOR_APPROVAL` is `true` and ', '')
    expect(ungated, 'the seed must land').not.toBe(ref)
    expect(collectLadderDefects(proseArms(ungated), LADDER, factDomain())).toEqual([
      'NOT_READY (no non-author approval): its condition does not carry "only when `REQUIRE_NON_AUTHOR_APPROVAL` is `true`"',
    ])
    const prose = proseArms(ref)
    const swapped = [prose[11], ...prose.slice(0, 11), ...prose.slice(12)]
    expect(collectLadderDefects(swapped, LADDER, factDomain())[0]).toMatch(/^the prose arms are \[READY \|/)
  })

  it('known-bad probe: a test-plan exception that excuses TPs which exist and are not verified is reported', () => {
    const ref = requirePrRef(MR)
    const excused = ref
      .replace('*verified* < `total`, whatever `exceptions` holds', '*verified* < `total` and `exceptions` has no `test-plan`')
      .replace('or `total` == 0 and `exceptions` has `test-plan`', 'or `exceptions` has `test-plan`')
    expect(excused, 'the seed must land').not.toBe(ref)
    const excusedModel: readonly Arm[] = LADDER.map(arm => (arm.label === 'NOT_READY (test plan: {v}/{t} verified)'
      ? { ...arm, when: (f: Facts) => noException(f) && f.evidence!.verified < f.evidence!.total }
      : arm.label === 'READY'
        ? { ...arm, when: (f: Facts) => READY_CONJUNCTS.slice(0, -1).every(c => c.holds(f)) && f.evidence !== null && ((f.evidence.total >= 1 && f.evidence.verified === f.evidence.total) || f.evidence.testPlanException) }
        : arm))
    const defects = collectLadderDefects(proseArms(excused), excusedModel, factDomain())
    expect(defects).toEqual(expect.arrayContaining([
      'NOT_READY (test plan: {v}/{t} verified): its condition does not carry "whatever `exceptions` holds"',
      'READY is reached while "*verified* == `total` ≥ 1, or `total` == 0 and `exceptions` has `test-plan`" is false',
    ]))
  })

  it('step 4 runs verify --approval from the worktree and reads only EVIDENCE fields the grammar has', () => {
    const steps = processSteps(requirePrRef(MR))
    const step4 = steps.get(4) ?? ''
    expect(step4).toContain('verify-evidence.cjs" verify --pr {PR_NUMBER} --approval; echo "exit=$?"')
    expect(step4).toContain('from `WORKTREE_PATH` (else cwd)')
    expect(step4).toContain('never inferred from an absent field')
    const read = ['total', 'VERIFIED-CI', 'ATTESTED-LOCAL', 'exceptions', 'approval']
    for (const field of read) {
      expect(step4, field).toContain(`\`${field}\``)
      expect(PE.EVIDENCE_LINE_RE.source, `the EVIDENCE grammar has no ${field}: field`).toContain(` ${field}:`)
    }
    expect(steps.get(5) ?? '', 'Classify is step 5').toMatch(/^5\. Classify/)
  })

  it('the op names no trust document and its evidence step reads no review; git.md declares the input and reports the two verified states apart', () => {
    const ref = requirePrRef(MR)
    expect(ref).not.toContain('trust-rule.md')
    expect(ref).not.toMatch(/--json [a-zA-Z,]*reviews/)
    expect(ref).not.toContain('gh repo view')
    const contract = contractSection(MR)
    expect(contract).toContain('**Input:** `PR_NUMBER`, `REQUIRE_NON_AUTHOR_APPROVAL`, `WORKTREE_PATH` (optional)')
    expect(contract).toContain('- Test plan: {v}/{t} (VERIFIED-CI {n}, ATTESTED-LOCAL {n}) | unavailable · non-author approval: {yes | no | not required}')
  })
})

// ---------------------------------------------------------------------------
// #455 — the script's ladder is the model's, arm for arm
// ---------------------------------------------------------------------------

/** A verdict function under test: the facts in, the model's arm label out. */
type ArmLabeller = (facts: Facts) => string

/** The script's verdict as the model's label: numbers and check names back to their placeholders. */
function scriptArm(f: Facts, verdict: (s: ScriptFacts) => { status: string; reason: string | null } = s => VE.readinessVerdict(s)): string {
  const v = verdict({
    unresolved: f.unresolved,
    approximate: f.approximate,
    decision: f.decision,
    ci: f.ci,
    failing: 'unit,e2e',
    evidence: f.evidence === null ? null : {
      total: f.evidence.total, verifiedCi: f.evidence.verified, attestedLocal: 0,
      testPlanException: f.evidence.testPlanException, approval: f.evidence.approval,
    },
    require: f.require,
    reviews: f.reviews,
    openFaults: f.openFaults,
  })
  if (v.reason === null) return v.status
  const reason = v.reason
    .replace(/^unresolved threads: >?[0-9]+$/, 'unresolved threads: {n}')
    .replace(/^CI failing: .+$/, 'CI failing: {checks}')
    .replace(/^test plan: [0-9]+\/[0-9]+ verified$/, 'test plan: {v}/{t} verified')
    .replace(/^(?:approval is of an older commit|reviews unknown: .+)$/, '{step 4a result}')
  return `${v.status} (${reason})`
}

/**
 * Named collector: the facts on which an implementation picks another arm than the
 * model. The domain is the one AC-14 runs over — every thread state, decision, CI
 * status, evidence (known or not), approval and policy input.
 */
function collectArmDisagreements(label: ArmLabeller, domain: readonly Facts[]): string[] {
  const out: string[] = []
  for (const f of domain) {
    const want = LADDER.find(a => a.when(f))?.label
    const got = label(f)
    if (want !== got) out.push(`${JSON.stringify(f)}: model ${want}, script ${got}`)
    if (out.length >= 5) break
  }
  return out
}

describe('#455: verify-evidence.cjs readiness applies the ladder the model states', () => {
  it('agrees with the model on every fact combination, every arm included', () => {
    const domain = factDomain()
    expect(domain.length, 'the fact domain is empty').toBeGreaterThan(5000)
    expect(collectArmDisagreements(f => scriptArm(f), domain)).toEqual([])
    const reached = new Set(domain.map(f => scriptArm(f)))
    expect(reached.size, 'every arm of the ladder is reachable through the script').toBe(LADDER.length)
  })

  it('known-bad probes: a script that lets an approximate count read READY, trusts an unrecognised decision or drops the non-author gate is reported', () => {
    const lenient = (f: Facts): string => scriptArm(f, s => VE.readinessVerdict({ ...s, approximate: false }))
    expect(collectArmDisagreements(lenient, factDomain()).length).toBeGreaterThan(0)
    const trusting = (f: Facts): string => scriptArm(f, s => VE.readinessVerdict({ ...s, decision: s.decision === 'UNRECOGNISED' ? 'APPROVED' : s.decision }))
    expect(collectArmDisagreements(trusting, factDomain()).length).toBeGreaterThan(0)
    const ungated = (f: Facts): string => scriptArm(f, s => VE.readinessVerdict({ ...s, require: 'false' }))
    expect(collectArmDisagreements(ungated, factDomain()).length).toBeGreaterThan(0)
    const forgetful = (f: Facts): string => scriptArm(f, s => VE.readinessVerdict({ ...s, openFaults: false }))
    expect(collectArmDisagreements(forgetful, factDomain()).length).toBeGreaterThan(0)
  })

  it('the script\'s CI classification is ci-wait\'s own: the module the parity test above checks', () => {
    expect(readFileSync(VERIFY_EVIDENCE_SCRIPT, 'utf-8')).toContain('CW.classifyChecks(checks)')
    expect(typeof CW.classifyChecks).toBe('function')
  })
})

// ---------------------------------------------------------------------------
// An empty reviewDecision: the branch requires no review, so the reviews decide
// ---------------------------------------------------------------------------

/** Each test runs the script and its gh fake a few times. */
const SPAWN_BUDGET = { timeout: 120_000 } as const
const OLD_HEAD = 'e'.repeat(40)
const PR_AUTHOR = 'alice'

/** One review: an approval of the current head by a person who can push, unless `over` says otherwise. */
function review(over: Partial<ShimLatestReview> = {}): ShimLatestReview {
  return { state: 'APPROVED', authorCanPushToRepository: true, commit: { oid: SHIM_HEAD }, author: { login: 'bob' }, ...over }
}

const changeRequest = (over: Partial<ShimLatestReview> = {}): ShimLatestReview =>
  review({ state: 'CHANGES_REQUESTED', author: { login: 'carol' }, ...over })

/** One readiness run of the built script: its status line and every gh call. */
function readinessRun(over: ShimScenario, require: 'true' | 'false' = 'false'): { status: string; reviewReads: string[] } {
  const [r] = runScript({
    scenario: green({ reviewDecision: null, author: PR_AUTHOR, ...over }),
    args: ['readiness', '--pr', '7', '--require-non-author-approval', require],
  })
  expect(r.code, r.stderr).toBe(0)
  expect(r.writes).toEqual([])
  const line = r.stdout.split('\n').find(l => l.startsWith('**Status**: ')) ?? ''
  const reviewReads = r.calls.map(c => c.args.join(' ')).filter(a => a.includes('latestOpinionatedReviews'))
  return { status: line.slice('**Status**: '.length), reviewReads }
}

const statusOf = (over: ShimScenario, require: 'true' | 'false' = 'false'): string => readinessRun(over, require).status

/** A review answer as GraphQL gives it, with `pull` merged over a complete one. */
function reviewsReply(pull: Record<string, unknown> = {}, top: Record<string, unknown> = {}): string {
  const complete = { headRefOid: SHIM_HEAD, author: { login: PR_AUTHOR }, latestOpinionatedReviews: { pageInfo: { hasNextPage: false }, nodes: [review()] } }
  return JSON.stringify({ data: { repository: { pullRequest: { ...complete, ...pull } } }, ...top })
}

const reviewsOf = (nodes: unknown, pageInfo: unknown = { hasNextPage: false }): string =>
  reviewsReply({ latestOpinionatedReviews: { pageInfo, nodes } })

const without = (node: ShimLatestReview, key: keyof ShimLatestReview): Record<string, unknown> =>
  Object.fromEntries(Object.entries(node).filter(([k]) => k !== key))

describe('readiness judges the reviews only when reviewDecision is null or empty', () => {
  beforeAll(warmGhShim, SUBPROCESS_TIMEOUT_MS)
  afterAll(cleanShimRoots)

  it('APPROVED, CHANGES_REQUESTED and REVIEW_REQUIRED keep their meaning and read no review', SPAWN_BUDGET, () => {
    const cases = [
      ['APPROVED', [changeRequest()], 'READY'],
      ['CHANGES_REQUESTED', [review()], 'NOT_READY (changes requested)'],
      ['REVIEW_REQUIRED', [review()], 'NOT_READY (no approving review)'],
    ] as const
    for (const [reviewDecision, latestReviews, want] of cases) {
      const r = readinessRun({ reviewDecision, latestReviews })
      expect(r.status, reviewDecision).toBe(want)
      expect(r.reviewReads, reviewDecision).toEqual([])
    }
  })

  it('reads the reviews, the head and the author in one GraphQL answer of at most 100 reviews', SPAWN_BUDGET, () => {
    const r = readinessRun({ latestReviews: [review()] })
    expect(r.reviewReads).toHaveLength(1)
    for (const part of ['headRefOid', 'author { login }', 'latestOpinionatedReviews(first: 100)', 'hasNextPage', 'state', 'commit { oid }', 'authorCanPushToRepository']) {
      expect(r.reviewReads[0]).toContain(part)
    }
  })

  it('an approval of the current head by another person who can push is READY, for null and for an empty string', SPAWN_BUDGET, () => {
    for (const reviewDecision of [null, '']) {
      expect(statusOf({ reviewDecision, latestReviews: [review()] }), JSON.stringify(reviewDecision)).toBe('READY')
    }
  })

  it('a change request by a person who can push wins over each approval', SPAWN_BUDGET, () => {
    expect(statusOf({ latestReviews: [review(), changeRequest()] })).toBe('NOT_READY (changes requested)')
    expect(statusOf({ latestReviews: [changeRequest({ commit: { oid: OLD_HEAD } }), review()] })).toBe('NOT_READY (changes requested)')
  })

  it('a change request by a person who cannot push does not block', SPAWN_BUDGET, () => {
    expect(statusOf({ latestReviews: [review(), changeRequest({ authorCanPushToRepository: false })] })).toBe('READY')
  })

  it('an approval by a person who cannot push does not count', SPAWN_BUDGET, () => {
    expect(statusOf({ latestReviews: [review({ authorCanPushToRepository: false })] })).toBe('NOT_READY (no approving review)')
  })

  it('an approval by the PR author does not count, whatever the case of the login', SPAWN_BUDGET, () => {
    for (const login of [PR_AUTHOR, 'ALICE']) {
      expect(statusOf({ latestReviews: [review({ author: { login } })] }), login).toBe('NOT_READY (no approving review)')
    }
  })

  it('an approval by a deleted account does not count', SPAWN_BUDGET, () => {
    expect(statusOf({ latestReviews: [review({ author: null })] })).toBe('NOT_READY (no approving review)')
  })

  it('an approval of an older commit does not count, and the reason says so', SPAWN_BUDGET, () => {
    for (const commit of [{ oid: OLD_HEAD }, null]) {
      expect(statusOf({ latestReviews: [review({ commit })] }), JSON.stringify(commit)).toBe('NOT_READY (approval is of an older commit)')
    }
    expect(statusOf({ latestReviews: [review({ commit: { oid: OLD_HEAD } }), review({ author: { login: 'dan' } })] })).toBe('READY')
  })

  it('no review at all, and a dismissed one, read no approving review', SPAWN_BUDGET, () => {
    expect(statusOf({ latestReviews: [] })).toBe('NOT_READY (no approving review)')
    expect(statusOf({ latestReviews: [review({ state: 'DISMISSED' })] })).toBe('NOT_READY (no approving review)')
  })

  it('a failed call is not ready, with the reason', SPAWN_BUDGET, () => {
    expect(statusOf({ reviewsReply: null })).toBe('NOT_READY (reviews unknown: gh unavailable)')
  })

  it('a partial answer, an unknown state or a missing field is not ready, although an approval is there', SPAWN_BUDGET, () => {
    const incomplete: ReadonlyArray<readonly [string, string]> = [
      ['not JSON', 'oops'],
      ['errors beside the data', reviewsReply({}, { errors: [{ message: 'timeout' }] })],
      ['no pull request', JSON.stringify({ data: { repository: { pullRequest: null } } })],
      ['no head', reviewsReply({ headRefOid: undefined })],
      ['no PR author', reviewsReply({ author: null })],
      ['no reviews', reviewsReply({ latestOpinionatedReviews: null })],
      ['nodes that are no list', reviewsOf(null)],
      ['no page info', reviewsOf([review()], null)],
      ['an unknown state', reviewsOf([review(), review({ state: 'ENDORSED' })])],
      ['no state', reviewsOf([review(), without(review(), 'state')])],
      ['no push right', reviewsOf([review(), without(review(), 'authorCanPushToRepository')])],
      ['no commit', reviewsOf([review(), without(review(), 'commit')])],
      ['no author', reviewsOf([review(), without(review(), 'author')])],
      ['an author with no login', reviewsOf([review(), { ...review(), author: {} }])],
      ['a commit with no oid', reviewsOf([review(), { ...review(), commit: {} }])],
      ['a node that is no object', reviewsOf([review(), 'node'])],
    ]
    for (const [label, reply] of incomplete) {
      expect(statusOf({ reviewsReply: reply }), label).toBe('NOT_READY (reviews unknown: incomplete answer)')
    }
    expect(statusOf({ reviewsReply: reviewsReply() }), 'the complete answer of the same builder').toBe('READY')
  })

  it('more than one page of reviews is not ready', SPAWN_BUDGET, () => {
    expect(statusOf({ reviewsReply: reviewsOf([review()], { hasNextPage: true }) })).toBe('NOT_READY (reviews unknown: more than 100 reviews)')
  })

  it('a head that changed between the two reads is not ready', SPAWN_BUDGET, () => {
    const moved = reviewsReply({ headRefOid: OLD_HEAD, latestOpinionatedReviews: { pageInfo: { hasNextPage: false }, nodes: [review({ commit: { oid: OLD_HEAD } })] } })
    expect(statusOf({ reviewsReply: moved })).toBe('NOT_READY (reviews unknown: head changed)')
  })

  it('the non-author approval requirement still holds over a counting approval', SPAWN_BUDGET, () => {
    const latestReviews = [review()]
    expect(statusOf({ latestReviews }, 'true')).toBe('NOT_READY (no non-author approval)')
    const trusted = [{ author: { login: 'devflow-bot' }, authorAssociation: 'OWNER', state: 'APPROVED' }]
    expect(statusOf({ latestReviews, reviews: trusted }, 'true')).toBe('READY')
  })
})
