/**
 * command→agent spawn-key seam.
 *
 * Two-sided seam test pinning the command→agent input contract. Complements
 * registry-integrity.test.ts Guard 6 (which checks OPERATION: name accuracy)
 * by checking key accuracy: are the keys actually passed correct?
 *
 * This file pins the *caller* side of the seam. registry-integrity.test.ts
 * Guard 6 pins the OPERATION: name side. build-mds.test.ts §16b pins the
 * compiled command literals. Together they check the seam from all three sides.
 *
 * Three directions:
 *   1. Forward  — every KEY: passed in a Git fence is declared in that op's
 *                 **Input:** line in the operation's reference (the single
 *                 contract authority: the Git agent body carries no operation).
 *   2. Reverse  — every non-optional **Input:** identifier is passed by at
 *                 least one caller fence.
 *   3. Producer — every value named in issue_capture_contract() has a
 *                 greppable producer in the DIST_FILES corpus (plan-side capture
 *                 list in Phase 0; _tracker.mds define from Phase 2 onward).
 *
 * Exclusions (asserted as a literal set with a rationale comment):
 *   OPERATION   — routing key, not an agent input field
 *   WORKTREE_PATH — cross-cutting optional; excluded by convention
 *
 * `COMPLIANCE` was a third exclusion until #362: an op-level key every caller
 * passed and no **Input:** line declared, so no direction could see it. The ops
 * now declare the mechanism inputs (`ISSUE_REQUIRED`, `APPLY_CONVENTIONS`) and
 * the seam checks them like any other key; a probe below proves a returning
 * `COMPLIANCE:` key fails the forward direction.
 *
 * **Produces:** / **Requires:** are excluded as a literal set (B10(13)):
 * they are a phase-ordering DAG naming principal upstream state, not a
 * spawn-block field contract.
 *
 * Header doctrine and framing copied verbatim from
 * tests/resolve/duplicate-verdict.test.ts:4-15 (the repo's only two-sided
 * producer/consumer test).
 *
 * Fence and key parsing from registry-integrity.test.ts:449-459 verbatim.
 * Op→section map built once per corpus [DR-24].
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import * as path from 'path'
import { GIT_OPERATIONS, TRACK_OPERATIONS } from '../../src/core/mds-variants.js'
import { ISSUE_CAPTURE_CONTRACT } from '../fixtures/issue-capture-contract.js'
import {
  compiledBuilds,
  gitOperationReferenceCorpus,
  extractOpSectionFromCorpus,
  parseFences,
  isAgentBlock,
  requireDistFile,
  requireDistFiles,
  resolveVariantOffSource,
  type CorpusEntry,
} from '../helpers.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIST_COMMANDS_DIR = path.join(ROOT, 'dist', 'commands')

// Keys that are excluded from forward/reverse key checks.
// Rationale must be stated per key so the exclusion is never read as accidental.
const EXCLUDED_KEYS = new Set([
  'OPERATION',    // routing key, not an agent **Input:** field
  'WORKTREE_PATH', // cross-cutting optional; excluded by convention
])

// Decision-ledger references restated inside a caller fence as a reminder to the
// agent — never agent **Input:** fields. `D9:` at dist/commands/resolve.md
// mirrors the D9 row of git.md's decision table (git.md:96); A1 aligned the
// caller to that row verbatim.
//
// Kept as a literal set rather than a /^D\d+$/ class on purpose: a future `D12:`
// that IS a field must fail loudly here instead of being silently swallowed by a
// pattern. Same doctrine as EXCLUDED_KEYS and PRODUCES/REQUIRES.
const DECISION_ANNOTATION_KEYS = new Set(['D9'])

// Phase-ordering DAG annotations, not spawn-block field contracts (B10(13)).
const DAG_ANNOTATION_KEYS = new Set(['PRODUCES', 'REQUIRES'])

function isNonFieldKey(key: string): boolean {
  return (
    EXCLUDED_KEYS.has(key) ||
    DAG_ANNOTATION_KEYS.has(key) ||
    DECISION_ANNOTATION_KEYS.has(key)
  )
}

// ── Fence-line anchors ───────────────────────────────────────────────────────
//
// Compiled command fences carry the agent prompt as a quoted prose block, and
// some hosts indent it:
//
//     Agent(subagent_type="Git"):
//     "OPERATION: fetch-issue
//     ISSUE_INPUT: {issue reference}
//     Return issue title, body, labels…"
//
// so both anchors must tolerate leading whitespace and the opening double quote.
// Anchoring at a bare line start (/^OPERATION: /m) matched ZERO of the 15 Git
// spawn fences in dist/commands/ — keysPassedByOp stayed empty and Directions 1 and 2
// iterated nothing while every assertion stayed green. The
// opMatchedFences invariant below is what makes that failure mode loud.
const OPERATION_LINE_RE = /^[ \t]*"?OPERATION: (\S+)/m
const PASSED_KEY_RE = /^[ \t]*"?([A-Z_][A-Z0-9_]*): /gm

/**
 * Harvest the operation name and passed keys from one spawn fence.
 * Returns null when the fence declares no OPERATION.
 *
 * Shared by the live corpus scan and the known-bad RED proof so the proof
 * exercises the same parser the guard uses — an inline re-implementation would
 * keep passing after the real parser stopped matching (exactly the defect this
 * function's anchors fix).
 */
function harvestFence(fence: string): { op: string; keys: Set<string> } | null {
  const opMatch = fence.match(OPERATION_LINE_RE)
  if (!opMatch) return null
  const keys = new Set<string>()
  for (const km of fence.matchAll(PASSED_KEY_RE)) keys.add(km[1])
  return { op: opMatch[1], keys }
}

/** Keys in a fence that its op's **Input:** line does not declare. */
function forwardViolationsFor(section: string, keys: Set<string>): string[] {
  const bad: string[] = []
  // Scope to **Input:** line only via parseInputIdentifiers (P0-S10).
  // The old `section.includes(`\`KEY\``)` checked the WHOLE section, so a key
  // mentioned in **Process:** but not declared in **Input:** would silently pass.
  const { required, optional } = parseInputIdentifiers(section)
  const declared = new Set([...required, ...optional])
  for (const key of keys) {
    if (isNonFieldKey(key)) continue
    // Membership against the parsed **Input:** identifiers only — never whole-section scan.
    // Exact match: 'ISSUE' is not satisfied by 'ISSUE_INPUT' (parseInputIdentifiers uses
    // backtick-delimited identifier extraction, same AC-0.1 guard as before).
    if (!declared.has(key)) bad.push(key)
  }
  return bad
}

// Values from issue_capture_contract() (Direction 3 — producer check). The table
// is the shared fixture tests/fixtures/issue-capture-contract.ts: the host guard
// in build-mds.test.ts builds its capture phrases from the same rows, so a
// renamed label fails both tests.

/** Every op named as a producer by at least one contract entry. */
const ISSUE_PRODUCER_OPS: readonly string[] = [
  ...new Set(ISSUE_CAPTURE_CONTRACT.flatMap(e => e.producerOps)),
]

// ── Build state shared across all directions (beforeAll) ─────────────────────

// The op→section index is built ONCE per corpus in beforeAll [DR-24].
// Building it per-fence would multiply extractOpSectionFromCorpus's
// throw-on-missing-anchor by the fence count.

/** Parse the **Input:** identifiers from an op section.
 * Returns { required: string[], optional: string[] }.
 */
function parseInputIdentifiers(section: string): { required: string[]; optional: string[] } {
  const required: string[] = []
  const optional: string[] = []

  const inputLineMatch = section.match(/^\*\*Input:\*\*(.*?)$/m)
  if (!inputLineMatch) return { required, optional }
  // An input that only the GitHub mechanics take stands on its own line, outside the shared contract.
  const githubInput = section.match(/^\*\*GitHub input:\*\*(.*?)$/m)?.[1] ?? ''

  // Build the full input text: content on the **Input:** line itself, plus any
  // following bullet lines (multi-line format used by setup-task and similar ops).
  // Bullet lines look like `- \`KEY\` (optional): description` immediately after **Input:**
  // and continue until the first non-bullet, non-blank line (next **Heading:** etc.).
  let inputText = inputLineMatch[1]
  const afterInputLine = section.slice(
    (inputLineMatch.index ?? 0) + inputLineMatch[0].length,
  )
  // Collect consecutive lines that start with optional whitespace + dash (list items).
  const bulletBlockMatch = afterInputLine.match(/^((?:\n[ \t]*-[ \t][^\n]*)*)/)
  if (bulletBlockMatch?.[1]) {
    inputText += bulletBlockMatch[1]
  }
  inputText += `\n${githubInput}`

  // Extract all backtick-delimited UPPERCASE identifiers from the combined text.
  const identPattern = /`([A-Z_][A-Z0-9_]*)`/g
  let m
  while ((m = identPattern.exec(inputText)) !== null) {
    const name = m[1]
    // Determine optional: check if (optional) appears immediately after the closing backtick.
    const afterBt = inputText.slice(m.index + m[0].length)
    const isOptional = /^\s*\(optional\)/.test(afterBt)
    if (isOptional) {
      optional.push(name)
    } else {
      required.push(name)
    }
  }

  return { required, optional }
}

let distFiles: string[]
let corpusEntries: CorpusEntry[]
let opSectionMap: Map<string, string>   // op → section text from the operation-reference sole corpus
let gitCorpus: CorpusEntry[]            // sole corpus (one reference per operation, for Direction 1)

// All keys passed by any Git or Track fence, keyed by op name.
let keysPassedByOp: Map<string, Set<string>>
// All fences scanned, by agent type.
let fencesScanned: Map<string, number>
// Git and Track fences whose text mentions OPERATION: anywhere (the population the parser
// must cover) vs the ones harvestFence actually parsed. Divergence means the
// anchors stopped matching the corpus — the vacuity failure mode.
let routedFencesMentioningOperation: number
let routedFencesOpMatched: number

beforeAll(() => {
  distFiles = requireDistFiles()
  corpusEntries = distFiles.map(f => ({
    path: path.join(DIST_COMMANDS_DIR, f),
    content: readFileSync(path.join(DIST_COMMANDS_DIR, f), 'utf-8'),
  }))

  // One reference per operation, GitHub provider, deliberately. Each operation's
  // `**Input:**` contract a command fence must satisfy is the first block of the one
  // reference that operation loads (D-OP-ONE-REF). The generated
  // dist/skills/git/references/tracker/{provider}/{op}.md files all open with the same
  // `## Operation: X` anchor, so a sink-wide corpus would make every lookup below
  // match more than once and 'sole' would throw. That is the right behaviour and this
  // is the right corpus: unioning providers would let a key declared by one provider
  // satisfy the forward check (DR-18), and the shared contract is one write in `_ops.mds`
  // so its three copies cannot differ. Only a `**GitHub input:**` line can add a key.
  gitCorpus = []
  opSectionMap = new Map()
  for (const roster of [GIT_OPERATIONS, TRACK_OPERATIONS]) {
    const corpus = gitOperationReferenceCorpus(undefined, undefined, roster)
    gitCorpus.push(...corpus)
    for (const op of roster) {
      const { content } = extractOpSectionFromCorpus(corpus, op, { mode: 'sole' })
      opSectionMap.set(op, content)
    }
  }

  // Scan all compiled commands for Git, Track and Code fences.
  keysPassedByOp = new Map()
  // 'Setup' is a CEILING of zero, not a floor like the other two (plan §8.4):
  // the Setup agent is spawned by the SessionStart hook's directive, never by a
  // command, so a `Agent(subagent_type="Setup")` fence anywhere in dist/commands
  // would mean a second spawn site for an agent whose whole claim-file lifecycle
  // assumes one. Its counter reads every fence, whatever the fence's language tag.
  fencesScanned = new Map([['Git', 0], ['Track', 0], ['Code', 0], ['Setup', 0]])
  /** Count one fence for `agent`, refusing a key the counter map never declared. */
  const bumpFence = (agent: string): void => {
    const seen = fencesScanned.get(agent)
    if (seen === undefined) {
      throw new Error(
        `no fence counter for "${agent}" (counted: ${[...fencesScanned.keys()].join(', ')}) — ` +
        `an uncounted agent type is a spawn class the non-vacuity arms never see`,
      )
    }
    fencesScanned.set(agent, seen + 1)
  }
  routedFencesMentioningOperation = 0
  routedFencesOpMatched = 0

  for (const entry of corpusEntries) {
    const fences = parseFences(entry.content)
    for (const fence of fences) {
      if (isAgentBlock(fence, 'Setup')) {
        bumpFence('Setup')
      }
      const routedAgent = ['Git', 'Track'].find(agent => isAgentBlock(fence, agent))
      if (routedAgent !== undefined) {
        bumpFence(routedAgent)
        if (fence.includes('OPERATION:')) routedFencesMentioningOperation++

        const harvested = harvestFence(fence)
        if (!harvested) continue
        routedFencesOpMatched++

        const existing = keysPassedByOp.get(harvested.op) ?? new Set<string>()
        for (const k of harvested.keys) existing.add(k)
        keysPassedByOp.set(harvested.op, existing)
      } else if (isAgentBlock(fence, 'Code')) {
        bumpFence('Code')
      }
    }
  }
})

// Count fences and the canonical prose spawns. A host with no compliance
// variant (debug) uses its on build under either compliance setting.
describe('Git and Track spawn counts (TP-37)', () => {
  it.each([
    ['plan', [0, 3], [0, 3]],
    ['debug', [1, 1], [1, 1]],
    ['implement', [2, 1], [2, 1]],
    ['resolve', [4, 1], [1, 0]],
    ['release', [1, 3], [2, 0]],
    ['code-review', [2, 0], [1, 0]],
    ['bug-analysis', [1, 0], [1, 0]],
  ] as const)('%s has the expected [Git, Track] counts in both trees', (name, on, off) => {
    const count = (text: string): number[] => ['Git', 'Track'].map(agent =>
      parseFences(text).filter(fence => isAgentBlock(fence, agent)).length +
      text.split('\n').filter(line => line.includes(`spawn \`Agent(subagent_type="${agent}")\` with `)).length,
    )
    const built = requireDistFile(`${name}.md`)
    const builtOff = name === 'debug' ? built : resolveVariantOffSource('compliance-off', 'commands', name)
    expect(count(built), 'compliance on').toEqual(on)
    expect(builtOff, 'compliance off build').not.toBeNull()
    expect(count(builtOff!), 'compliance off').toEqual(off)
  })
})

it('release gathers evidence through Track only with compliance on', () => {
  const on = requireDistFile('release.md')
  const off = resolveVariantOffSource('compliance-off', 'commands', 'release')
  expect(on).toContain('spawn `Agent(subagent_type="Track")` with `OPERATION: gather-release-evidence`')
  expect(on).not.toContain('gather-commit-list')
  expect(off).toContain(
    'spawn `Agent(subagent_type="Git")` with `gather-commit-list` operation: `OPERATION: gather-commit-list` on prompt line 1',
  )
  expect(off).not.toContain('gather-release-evidence')
})

// ── Non-vacuity ───────────────────────────────────────────────────────────────

describe('non-vacuity: per-agent-type fence counts', () => {
  it('at least one Git agent fence is scanned from DIST_FILES', () => {
    expect(
      fencesScanned.get('Git'),
      `No Git agent fences found in DIST_FILES — the forward check would pass vacuously`,
    ).toBeGreaterThan(0)
  })

  it('at least one Track agent fence is scanned from DIST_FILES', () => {
    expect(fencesScanned.get('Track')).toBeGreaterThan(0)
  })

  it('at least one Code agent fence is scanned from DIST_FILES', () => {
    expect(
      fencesScanned.get('Code'),
      `No Code agent fences found in DIST_FILES — the per-type non-vacuity check would pass vacuously`,
    ).toBeGreaterThan(0)
  })

  it('NO Setup agent fence is scanned — it is never a command-spawned type (§8.4)', () => {
    expect(
      fencesScanned.get('Setup'),
      `${fencesScanned.get('Setup')} command fence(s) spawn the Setup agent. It is spawned by ` +
      'the SessionStart hook\'s directive and by nothing else: a command-side spawn would be a ' +
      'second site racing the same claim file, and the loser of that race exits silently — so the ' +
      'symptom is a missing tracker configuration, not an error',
    ).toBe(0)
  })

  it('known-bad probe: the same predicate DOES fire on a seeded Setup fence', () => {
    // Mechanic (b). Without this, the ceiling above is satisfied by a predicate
    // that recognises nothing — the difference between "no command spawns Setup"
    // and "nothing can see a Setup spawn" is invisible in a green log.
    // Both spawn spellings isAgentBlock accepts are seeded, and a language-tagged
    // fence too, because the counter above reads every fence.
    for (const seeded of [
      'Agent(subagent_type="Setup")',
      'agentType: "Setup"',
      '```js\nAgent(subagent_type="Setup")\n```',
    ]) {
      expect(
        isAgentBlock(seeded, 'Setup'),
        `the predicate must recognise ${JSON.stringify(seeded.slice(0, 40))} as a Setup spawn`,
      ).toBe(true)
    }
    // …and the control: a sibling agent's fence is not a Setup fence.
    expect(isAgentBlock('Agent(subagent_type="Git")', 'Setup')).toBe(false)
  })

  it('every Git or Track fence that mentions OPERATION: is actually parsed (anchor coverage)', () => {
    // The assertion that would have caught the original defect. Counting fences
    // is not enough: a fence can be scanned, fail the OPERATION anchor, and be
    // skipped while `fencesScanned > 0` stays green. This compares the parsed
    // population against the population that must be parsed, so a regex that
    // stops matching the corpus fails here instead of going quietly vacuous.
    expect(
      routedFencesMentioningOperation,
      'no Git or Track fence mentions OPERATION: — the corpus shape changed',
    ).toBeGreaterThan(0)
    expect(
      routedFencesOpMatched,
      `${routedFencesOpMatched}/${routedFencesMentioningOperation} Git and Track fences with an OPERATION: line were parsed. ` +
      'The OPERATION anchor no longer matches the compiled fence shape — the forward/reverse ' +
      'directions would iterate an empty map and pass vacuously.',
    ).toBe(routedFencesMentioningOperation)
  })

  it('at least 11 operations have a live caller fence (key-map non-vacuity)', () => {
    // Directions 1 and 2 iterate keysPassedByOp. An empty or near-empty map makes
    // both of them assert nothing regardless of how many fences were counted.
    // The bounded release spawns are prose. The key map counts fences only.
    // Raise when new caller fences are added (numeric-floors.json seam-ops-with-callers).
    // LOWERED 12 -> 11 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the
    // post-wave-report operation, whose only caller fence sat in the dynamic-build host, left with that
    // host, so the counted fence is removed and no coverage is lost.
    expect(
      keysPassedByOp.size,
      `only ${keysPassedByOp.size} operations have caller fences — expected ≥ 11; ` +
      'the forward and reverse directions iterate this map and would be near-vacuous',
    ).toBeGreaterThanOrEqual(11)
  })

  it('op→section map covers at least 17 operations [DR-24]', () => {
    expect(
      opSectionMap.size,
      `op→section map has only ${opSectionMap.size} ops — expected ≥ 17 (matching opsCovered floor); did a Git or Track reference go missing?`,
    ).toBeGreaterThanOrEqual(17)
  })

  it('DIST_FILES has exactly 10 compiled command files', () => {
    expect(
      distFiles.length,
      `DIST_FILES has ${distFiles.length} files, expected 10 — the ten command hosts`,
    ).toBe(10)
  })
})

// ── Direction 1: forward key check ───────────────────────────────────────────
//
// Every KEY: passed in a Git fence (minus EXCLUDED_KEYS) must be declared in
// that op's **Input:** line. Mode 'sole' — git.md is the single authority
// (unioning three providers' sections would accept a key declared by only one).

describe('forward: every KEY: passed is declared in **Input:**', () => {
  it('every passed key is in the op **Input:** line (sole mode — git.md is the authority)', () => {
    const violations: string[] = []

    for (const [op, passedKeys] of keysPassedByOp) {
      const section = opSectionMap.get(op)
      if (!section) {
        violations.push(`OPERATION: ${op} — not declared as ## Operation: ${op} in git.md`)
        continue
      }

      for (const key of forwardViolationsFor(section, passedKeys)) {
        violations.push(
          `OPERATION: ${op} passes key '${key}' but it is not declared in **Input:** in git.md`,
        )
      }
    }

    expect(
      violations,
      `Forward seam violations (command passes a key git.md does not declare):\n${violations.join('\n')}`,
    ).toHaveLength(0)
  })

  // Known-bad inline sample — RED proof (mechanic 2, H10).
  //
  // Verbatim pre-A1 text of src/assets/commands/debug.mds:49-53
  // (`git show e726874:src/assets/commands/debug.mds`), including the opening
  // double quote and the `{issue number}` placeholder. Runtime shape, not a
  // stylised one: a stripped-down `ISSUE: 42` fence with the anchor at
  // a bare line start does not occur anywhere in the compiled corpus, so a proof
  // built on it stays green even when the parser matches nothing real.
  //
  // Harvested through harvestFence/forwardViolationsFor — the same parser the
  // live scan uses — so the proof tracks the guard rather than shadowing it.
  /**
   * A fence the live parser MUST parse, raised by name when it does not.
   *
   * `harvestFence(...)!` would hand the arm a `null` that surfaces as "cannot read
   * properties of null" at the next `.op`, saying nothing about which fence the
   * parser stopped recognising — and a parser that stopped recognising the sample
   * is exactly how a known-bad proof goes quietly inert.
   */
  const requireHarvest = (fence: string, label: string): { op: string; keys: Set<string> } => {
    const harvested = harvestFence(fence)
    if (harvested === null) {
      throw new Error(
        `the live parser did not parse ${label}, so the proof below is testing a shape the ` +
        `guard cannot see`,
      )
    }
    return harvested
  }

  /** The `git.md` section for `op`, raised by op name when the corpus does not hold it. */
  const requireOpSection = (op: string): string => {
    const section = opSectionMap.get(op)
    if (section === undefined) {
      throw new Error(
        `op '${op}' has no section in the operation-reference corpus (${opSectionMap.size} op(s) parsed) — ` +
        `this arm has no subject to compare the harvested keys against`,
      )
    }
    return section
  }

  const KNOWN_BAD_FENCE =
    '```\n' +
    'Agent(subagent_type="Git"):\n' +
    '"OPERATION: fetch-issue\n' +
    'ISSUE: {issue number}\n' +
    'Return issue title, body, labels, and any linked error logs."\n' +
    '```'

  it('known-bad sample: pre-A1 debug.mds fence is parsed by the live parser (runtime shape)', () => {
    const harvested = harvestFence(KNOWN_BAD_FENCE)
    expect(
      harvested,
      'the live parser must parse the pre-A1 debug.mds fence — if it returns null the ' +
      'RED proof below is testing a shape the guard cannot see',
    ).not.toBeNull()
    expect(harvested!.op).toBe('fetch-issue')
    expect(harvested!.keys, 'the wrong key ISSUE must be harvested').toContain('ISSUE')
  })

  it('known-bad sample: pre-A1 debug.mds fence produces exactly one violation (ISSUE)', () => {
    const harvested = requireHarvest(KNOWN_BAD_FENCE, 'the pre-A1 debug.mds fence')
    const section = requireOpSection(harvested.op)

    const violations = forwardViolationsFor(section, harvested.keys)

    expect(
      violations,
      `Known-bad sample must produce exactly one violation (key 'ISSUE'), got: [${violations.join(', ')}]`,
    ).toHaveLength(1)
    expect(violations[0]).toBe('ISSUE')
  })

  it('post-A1 debug.mds fence produces no violation (GREEN counterpart)', () => {
    // The same fence with the A1 fix applied. Pairing GREEN with RED proves the
    // guard discriminates on the key, not on the fence shape.
    const FIXED_FENCE = KNOWN_BAD_FENCE.replace(
      'ISSUE: {issue number}',
      'ISSUE_INPUT: {issue reference}',
    )
    const harvested = requireHarvest(FIXED_FENCE, 'the post-A1 debug.mds fence')
    const section = requireOpSection(harvested.op)
    expect(
      forwardViolationsFor(section, harvested.keys),
      'the post-A1 fence must be clean — ISSUE_INPUT is declared in fetch-issue **Input:**',
    ).toHaveLength(0)
  })

  // Known-bad sample for #362: the `825077e` /implement setup-task fence, verbatim.
  // `COMPLIANCE` left EXCLUDED_KEYS in the same commit that moved the ops onto the
  // mechanism inputs, so the retired key is now an ordinary undeclared key. This
  // arm is what shows the exclusion's removal is load-bearing: were `COMPLIANCE`
  // still excluded, the fence would harvest cleanly and the arm would go red.
  const RETIRED_COMPLIANCE_FENCE =
    '```\n' +
    'Agent(subagent_type="Git"):\n' +
    '"OPERATION: setup-task\n' +
    'BASE_BRANCH: {current branch name}\n' +
    'COMPLIANCE: {enabled if COMPLIANCE_SKILL_INSTALLED, otherwise (none)}\n' +
    'PLAN_ARTIFACT_PATH: {path to plan document if $ARGUMENTS ends in .md, otherwise (none)}\n' +
    'Derive branch name from issue or description, create feature branch, and fetch issue if specified.\n' +
    'Return the branch setup summary."\n' +
    '```'

  it('known-bad sample: the retired COMPLIANCE: key is a forward violation on setup-task (#362)', () => {
    const harvested = requireHarvest(RETIRED_COMPLIANCE_FENCE, 'the 825077e setup-task fence')
    expect(harvested.op).toBe('setup-task')
    expect(
      forwardViolationsFor(requireOpSection('setup-task'), harvested.keys),
      'COMPLIANCE is no longer an agent input; a caller passing it must fail the forward direction',
    ).toEqual(['COMPLIANCE', 'PLAN_ARTIFACT_PATH'])
  })

  it('each operation requires the mechanism input it owns (#362)', () => {
    // Required, not optional: the seam's reverse direction then insists a caller
    // passes them, which is what lets the ops carry no absent-input prose.
    const setup = parseInputIdentifiers(requireOpSection('setup-task'))
    const prepare = parseInputIdentifiers(requireOpSection('prepare-task-issue'))
    expect(setup.required).toContain('APPLY_CONVENTIONS')
    expect(setup.required.concat(setup.optional)).not.toContain('ISSUE_REQUIRED')
    expect(prepare.required).toContain('ISSUE_REQUIRED')
    const prReady = parseInputIdentifiers(requireOpSection('ensure-pr-ready'))
    expect(prReady.required).toContain('APPLY_CONVENTIONS')
    for (const { required, optional } of [setup, prepare, prReady]) {
      expect(required.concat(optional), 'the op-level COMPLIANCE input is retired').not.toContain('COMPLIANCE')
    }
  })

  // D-PR-BY-GIT (#448): ensure-pr-ready opens /implement's PR, so the PR-opening inputs are the operation's
  // inputs, and the Phase 9 spawn is the one caller that passes them all.
  /** The inputs #448 added to ensure-pr-ready. */
  const PR_OPEN_INPUTS = ['BASE_BRANCH', 'TASK_ID', 'ISSUE_NUMBER', 'ISSUE_PR_LINK', 'PR_EXCEPTIONS', 'COMMIT_UNCOMMITTED'] as const
  /** What /implement's Phase 9 spawn passes: the six, and the three the operation already took. */
  const PHASE9_PASSES = [...PR_OPEN_INPUTS, 'PR_DESCRIPTION_GUIDANCE', 'PR_TEST_PLAN_BLOCK', 'APPLY_CONVENTIONS'] as const

  /** Named collector: the wanted keys a harvested spawn does not pass. */
  function collectUnpassedInputs(keys: ReadonlySet<string>, wanted: readonly string[]): string[] {
    return wanted.filter(key => !keys.has(key)).map(key => `the spawn does not pass ${key}`)
  }

  /** The harvest of /implement's ensure-pr-ready fence, attributed to that one file (keysPassedByOp is the union over callers). */
  function implementPrOpenHarvest(): ReturnType<typeof harvestFence>[] {
    const implement = corpusEntries.find(e => path.basename(e.path) === 'implement.md')?.content ?? ''
    return parseFences(implement)
      .filter(f => isAgentBlock(f, 'Git'))
      .map(f => harvestFence(f))
      .filter(h => h?.op === 'ensure-pr-ready')
  }

  it('ensure-pr-ready declares the PR-opening inputs as optional, and /implement\'s one Phase 9 spawn passes every input it has a value for', () => {
    const { required, optional } = parseInputIdentifiers(requireOpSection('ensure-pr-ready'))
    for (const key of PR_OPEN_INPUTS) expect(optional, `${key} must be a declared optional input`).toContain(key)
    expect(required, 'the new inputs are optional: review hosts open PRs without them').not.toEqual(expect.arrayContaining([...PR_OPEN_INPUTS]))
    const harvested = implementPrOpenHarvest()
    expect(harvested, 'exactly one ensure-pr-ready spawn in /implement').toHaveLength(1)
    expect(collectUnpassedInputs(harvested[0]!.keys, PHASE9_PASSES)).toEqual([])
    expect(forwardViolationsFor(requireOpSection('ensure-pr-ready'), harvested[0]!.keys), 'every key the spawn passes is declared').toEqual([])
  })

  it('known-bad probes: a spawn that drops a new input and one that passes an undeclared key are reported', () => {
    const implement = corpusEntries.find(e => path.basename(e.path) === 'implement.md')?.content ?? ''
    const fence = parseFences(implement).find(f => isAgentBlock(f, 'Git') && f.includes('OPERATION: ensure-pr-ready'))
    expect(fence, 'the real Phase 9 fence').toBeDefined()
    const dropped = fence!.replace('COMMIT_UNCOMMITTED: false\n', '')
    expect(dropped, 'the drop seed must land').not.toBe(fence)
    expect(collectUnpassedInputs(harvestFence(dropped)!.keys, PHASE9_PASSES)).toEqual(['the spawn does not pass COMMIT_UNCOMMITTED'])
    const extra = fence!.replace('COMMIT_UNCOMMITTED: false\n', 'COMMIT_UNCOMMITTED: false\nCREATE_PR: true\n')
    expect(forwardViolationsFor(requireOpSection('ensure-pr-ready'), harvestFence(extra)!.keys)).toEqual(['CREATE_PR'])
  })

  it('process-only key: a key mentioned only in **Process:** but not in **Input:** is a violation', () => {
    // The OLD predicate (section.includes(`\`KEY\``)) checked the WHOLE section, so a key
    // appearing in **Process:** (e.g. "`PROCESS_ONLY_KEY`") would pass — no violation reported.
    // The NEW predicate (parseInputIdentifiers) scopes to **Input:** only, so the same key
    // is flagged as undeclared — correct behaviour.
    //
    // RED: pass a key that appears in **Process:** but is absent from **Input:**
    const syntheticSection =
      '## Operation: test-op\n' +
      '**Input:** `DECLARED_KEY` - The real input\n' +
      '**Process:**\n' +
      '1. Process using `PROCESS_ONLY_KEY` here\n'

    const redViolations = forwardViolationsFor(syntheticSection, new Set(['PROCESS_ONLY_KEY']))
    expect(
      redViolations,
      'a key present only in **Process:** must be caught by the forward check (RED proof)',
    ).toHaveLength(1)
    expect(redViolations[0]).toBe('PROCESS_ONLY_KEY')

    // GREEN: pass a key that is actually declared in **Input:**
    const greenViolations = forwardViolationsFor(syntheticSection, new Set(['DECLARED_KEY']))
    expect(
      greenViolations,
      'a key declared in **Input:** must not be flagged (GREEN)',
    ).toHaveLength(0)
  })

  it('a key on the `**GitHub input:**` line is declared, and only with that line', () => {
    const shared = '## Operation: synthetic\n\n**Input:** `DECLARED_KEY`\n'
    const github = `${shared}\n**GitHub input:** \`GITHUB_KEY\` (optional)\n`
    expect(forwardViolationsFor(github, new Set(['DECLARED_KEY', 'GITHUB_KEY']))).toEqual([])
    expect(forwardViolationsFor(shared, new Set(['GITHUB_KEY']))).toEqual(['GITHUB_KEY'])
    expect(parseInputIdentifiers(github)).toEqual({ required: ['DECLARED_KEY'], optional: ['GITHUB_KEY'] })
  })
})

// ── Direction 2: reverse key check ───────────────────────────────────────────
//
// Every non-optional **Input:** identifier for an op that has at least one
// caller fence must be passed by at least one of those callers.

describe('reverse: every required **Input:** value is passed by at least one caller', () => {
  it('no required **Input:** identifier is uncovered by all callers', () => {
    const violations: string[] = []

    for (const [op, passedKeys] of keysPassedByOp) {
      const section = opSectionMap.get(op)
      if (!section) continue

      const { required } = parseInputIdentifiers(section)
      for (const key of required) {
        if (isNonFieldKey(key)) continue
        if (!passedKeys.has(key)) {
          violations.push(
            `OPERATION: ${op} declares required Input '${key}' but no caller fence passes it`,
          )
        }
      }
    }

    expect(
      violations,
      `Reverse seam violations (required Input not passed by any caller):\n${violations.join('\n')}`,
    ).toHaveLength(0)
  })
})

// ── Direction 3: producer check, PER OPERATION ───────────────────────────────
//
// Every entry in issue_capture_contract() has a greppable producer in EACH of the
// git.md operations the partial names as its producer — setup-task, fetch-issue,
// fetch-issues-batch, per entry.
//
// Why per-op. The earlier form concatenated the fetch-issue and
// fetch-issues-batch slices and searched the join. A join cannot distinguish
// "both ops emit this" from "one op emits it and the other does not", so
// `fetch-issues-batch` emitting no `### Handoff Values` block at all was invisible
// here while the plan.mds batch flow captured three values from
// it. That is GAP-15's shape, one seam over: a consumer with no producer.
//
// The corpus is the operation references (via gitCorpus built in beforeAll), NOT DIST_FILES.
// Searching DIST_FILES found only plan.md's own capture line — the consumer —
// and mistook it for the producer. That vacuity hid the fact that ISSUE_ID and
// ISSUE_URL had no producer at all (removed from plan capture list in c7bff85).
//
// The consumer (plan.md) is excluded by construction: we search only the named
// producer-op full sections from git.md, never the compiled command files.

/**
 * Named collector — returns `{label} → {op}` for every (contract entry, named
 * producer op) pair with no producer in the given git.md body. Shared by the live
 * guard and by both probes, so they exercise the real logic rather than a
 * hand-written imitation.
 *
 * It takes a git.md BODY, not a corpus: both known-bad probes drive it with a
 * mutated copy of that body, and a corpus-shaped signature would push the mutation
 * into the fixture instead of the input under test.
 */
function collectMissingProducers(gitContent: string): string[] {
  function fileSlice(op: string): string {
    const start = gitContent.indexOf(`## Operation: ${op}`)
    if (start === -1) return ''
    const next = gitContent.indexOf('\n## Operation: ', start + 1)
    return next === -1 ? gitContent.slice(start) : gitContent.slice(start, next)
  }

  // One slice per producer op. NEVER concatenated: the join is what let a key
  // present in one operation stand in for the operation that does not emit it.
  const slices = new Map(ISSUE_PRODUCER_OPS.map(op => [op, fileSlice(op)] as const))

  const missing: string[] = []
  for (const { label, producerPattern, producerOps } of ISSUE_CAPTURE_CONTRACT) {
    for (const op of producerOps) {
      if (!(slices.get(op) ?? '').includes(producerPattern)) {
        missing.push(
          `${label} → ${op}: pattern "${producerPattern}" not found in the ${op} reference Output`,
        )
      }
    }
  }
  return missing
}

/**
 * The operation references joined into one body. Each reference opens at its own
 * `## Operation:` anchor, so the slice of an operation in the joined text is exactly the
 * file that operation loads and `collectMissingProducers` reads it as it read git.md.
 */
function contractText(): string {
  return gitCorpus.map(entry => entry.content).join('\n')
}

describe('third direction: every issue_capture_contract() value has a producer in the operation references', () => {
  it('every contract entry has a greppable producer in EACH op the partial names (operation-reference sole corpus)', () => {
    const gitContent = contractText()
    expect(gitContent.length, 'the operation-reference corpus must be non-empty (non-vacuity)').toBeGreaterThan(0)
    // Every named producer op must be a real section, or its slice is '' and the
    // pairs that reference it would all report for the wrong reason.
    for (const op of ISSUE_PRODUCER_OPS) {
      expect(
        gitContent.indexOf(`## Operation: ${op}`),
        `${op} section must exist in the corpus (non-vacuity)`,
      ).toBeGreaterThan(-1)
    }

    expect(
      collectMissingProducers(gitContent),
      'issue_capture_contract value(s) with no producer in an operation the partial names as ' +
      'producing them. Either the Output template lost the line, or issue_capture_contract() ' +
      'claims a scope the agent does not implement',
    ).toHaveLength(0)
  })

  it('the batch op is deliberately NOT a Handoff Values producer, and the partial says so', () => {
    // The other half of the scoping decision: asserting that fetch-issues-batch
    // omits the block is what stops someone "fixing" the per-op check by pasting
    // a single-issue Handoff block into a many-issue Output template, where no
    // one PR link line or issue ID has a well-defined value.
    const gitContent = contractText()
    const start = gitContent.indexOf('## Operation: fetch-issues-batch')
    expect(start, 'fetch-issues-batch section must exist').toBeGreaterThan(-1)
    const next = gitContent.indexOf('\n## Operation: ', start + 1)
    const batch = next === -1 ? gitContent.slice(start) : gitContent.slice(start, next)

    const HANDOFF_KEYS = ['ISSUE_ID', 'ISSUE_PR_LINK']
    for (const { label, producerPattern, producerOps } of ISSUE_CAPTURE_CONTRACT) {
      if (!HANDOFF_KEYS.includes(label)) continue
      expect(
        producerOps,
        `${label} must be modelled as single-issue-only — a batch has no one value for it`,
      ).not.toContain('fetch-issues-batch')
      expect(
        batch.includes(producerPattern),
        `fetch-issues-batch must NOT emit "${producerPattern}"`,
      ).toBe(false)
    }

    // …and the command layer states the same scope, so a batch flow knows the
    // two are `(none)` rather than silently capturing nothing.
    const planCmd = readFileSync(path.join(DIST_COMMANDS_DIR, 'plan.md'), 'utf-8')
    expect(
      planCmd,
      'issue_capture_contract() must scope the Handoff Values to the single-issue operations',
    ).toContain('is emitted by the **single-issue** operations only, `prepare-task-issue` and `fetch-issue`')
  })

  it('known-bad probe: a git.md with no `### Handoff Values` block reports all four pairs', () => {
    // The shape this direction exists to catch: a contract key whose producer line
    // nobody emits. Seeded by stripping the two Handoff Values lines out of a COPY
    // of the live body and driving the REAL collector over it, so a collector that
    // stopped reporting takes this red too — and so the probe tracks the
    // live text rather than a snapshot that can only go stale.
    const gitContent = contractText()
    expect(gitContent.length, 'the operation-reference corpus must be non-empty (non-vacuity)').toBeGreaterThan(1000)
    const handoffPatterns = ['- **Issue ID**:', '- **PR link line**:']
    const stripped = gitContent
      .split('\n')
      .filter(line => !handoffPatterns.some(pattern => line.includes(pattern)))
      .join('\n')
    expect(stripped, 'the strip must actually remove something').not.toBe(gitContent)

    const missing = collectMissingProducers(stripped)
    // Per-op now, so the two appear once per named producer op — four pairs, not
    // three labels. The pair spelling is the point: it names WHICH operation was
    // missing the block, which the concatenated form could not say.
    expect(
      missing.sort(),
      'exactly the two Handoff Values, in each of the two single-issue ops, must be reported ' +
      'once their lines are gone — the other three contract entries have producers elsewhere in ' +
      'the section, so a probe that reported every pair would prove nothing',
    ).toEqual([
      'ISSUE_ID → fetch-issue: pattern "- **Issue ID**:" not found in the fetch-issue reference Output',
      'ISSUE_ID → prepare-task-issue: pattern "- **Issue ID**:" not found in the prepare-task-issue reference Output',
      'ISSUE_PR_LINK → fetch-issue: pattern "- **PR link line**:" not found in the fetch-issue reference Output',
      'ISSUE_PR_LINK → prepare-task-issue: pattern "- **PR link line**:" not found in the prepare-task-issue reference Output',
    ])
  })

  it('known-bad probe: removing ONE op\'s producer line is reported for that op alone', () => {
    // The defect the concatenated form could not see. Strip the PR-link line from
    // fetch-issue only, in a COPY of the live corpus, and the collector must name
    // that op — while prepare-task-issue, which still emits it, stays silent. Under the
    // old join this seed was invisible: setup-task's copy satisfied the search.
    const gitContent = contractText()
    const start = gitContent.indexOf('## Operation: fetch-issue\n')
    expect(start, 'fetch-issue section must exist for the probe').toBeGreaterThan(-1)
    const next = gitContent.indexOf('\n## Operation: ', start + 1)
    const end = next === -1 ? gitContent.length : next
    const seeded =
      gitContent.slice(0, start) +
      gitContent.slice(start, end).replace('- **PR link line**:', '- (PR link line removed):') +
      gitContent.slice(end)

    expect(seeded, 'the seed must actually change the corpus').not.toBe(gitContent)
    expect(
      collectMissingProducers(seeded),
      'the collector must report the one op that lost the line, and only that op',
    ).toEqual([
      'ISSUE_PR_LINK → fetch-issue: pattern "- **PR link line**:" not found in the fetch-issue reference Output',
    ])
  })

  it('issue_capture_contract has 5 values (non-vacuous floor)', () => {
    expect(ISSUE_CAPTURE_CONTRACT.length).toBe(5)
    // The per-op form multiplies the checks; the floor above counts KEYS, so this
    // records that the pair count it now ranges over is larger, never smaller.
    const pairs = ISSUE_CAPTURE_CONTRACT.reduce((n, e) => n + e.producerOps.length, 0)
    expect(
      pairs,
      'every contract entry must name at least one producer op — an entry with an empty roster ' +
      'is checked against nothing',
    ).toBeGreaterThanOrEqual(ISSUE_CAPTURE_CONTRACT.length)
    for (const { label, producerOps } of ISSUE_CAPTURE_CONTRACT) {
      expect(producerOps.length, `${label} must name at least one producer op`).toBeGreaterThan(0)
    }
  })
})


describe('/implement to Evaluate input seam', () => {
  const declaredKeys = (text: string): string[] => {
    const section = text.split('## Input Context\n')[1]?.split(/^## /m)[0] ?? ''
    // GATE_LEVEL travels on line 1 outside the fence; it is not a fence input.
    return [...section.matchAll(/^- \*\*([A-Z_]+)\*\*/gm)].map(m => m[1]).filter(key => key !== 'GATE_LEVEL').sort()
  }
  const passedKeys = (fence: string): string[] => [...fence.matchAll(PASSED_KEY_RE)].map(m => m[1]).sort()

  it('passes RECHECK only on the re-check and all other inputs on the first spawn', () => {
    const evaluate = compiledBuilds('agents', 'evaluate')
    expect(evaluate.map(b => b.key)).toEqual(['on', 'design-off'])
    const commands = compiledBuilds('commands', 'implement')
    expect(commands).toHaveLength(8)
    for (const { key, label, text } of commands) {
      const off = key.endsWith('design-off')
      const agent = evaluate.find(build => build.key === (off ? 'design-off' : 'on'))
      const keys = declaredKeys(agent?.text ?? '')
      expect(keys, label).toContain('RECHECK')
      const initialKeys = keys.filter(name => name !== 'RECHECK')
      const fences = parseFences(text).filter(fence => isAgentBlock(fence, 'Evaluate'))
      expect(fences, label).toHaveLength(1)
      expect(initialKeys, label).toHaveLength(off ? 5 : 7)
      expect(passedKeys(fences[0]), label).toEqual(initialKeys)
      expect(passedKeys(fences[0].replace(/^FEATURE_KNOWLEDGE: .*$/m, '')), label).not.toEqual(initialKeys)

      const onePass = text.split('\n').find(line => line.startsWith('**One pass, at `standard` and `lean`:**')) ?? ''
      const recheck = /\brun Evaluate\b[^.]*`RECHECK:`/i
      expect(onePass, label).toMatch(recheck)
      expect(onePass.replace('`RECHECK:`', ''), label).not.toMatch(recheck)
    }
  })
})
