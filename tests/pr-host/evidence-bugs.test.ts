/**
 * SDLC-evidence PR2 (#360), phase P1 — the PR-host evidence defects, executed
 * and structurally pinned.
 *
 * Every guard in this file has the three parts an absence-based check needs
 * before finding nothing means anything: a NAMED collector, an assertion that
 * the corpus it read is non-empty (or exactly the size the property ranges
 * over), and a known-bad probe that drives the SAME collector over a seeded or
 * historical text and must go red.
 * The historical texts are the `d09da34` spellings each fix replaces, quoted
 * verbatim, so the probes prove the teeth on real history rather than on seeds
 * alone.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import * as path from 'path'

import { compiledSkillRefsDir } from '../../src/core/assets.js'
import { operationReferenceRel } from '../../src/core/mds-variants.js'
import {
  collectOrderViolations,
  extractOpSectionFromCorpus,
  gitAgentSinkCorpus,
  isAgentBlock,
  isPrHostEntryPath,
  parseFences,
  prHostRel,
  requireDistFile,
  requireDistFiles,
  resolveCurationOffSource,
  ROOT,
  type CorpusEntry,
  type OrderRule,
} from '../helpers.js'

// ---------------------------------------------------------------------------
// Shared readers — every guard below reads BUILT artifacts
// ---------------------------------------------------------------------------

/**
 * ensure-pr-ready's one reference under GitHub (D-OP-ONE-REF): a tracker operation, one file per
 * provider, each holding the PR skeleton written once beside that provider's step 4b.
 */
const PR_READY_REL = operationReferenceRel('ensure-pr-ready', 'github') ?? ''

/** A generated `devflow:git` reference, by its references-root-relative path. */
function requireRef(rel: string): string {
  const file = path.join(compiledSkillRefsDir(), ...rel.split('/'))
  try {
    return readFileSync(file, 'utf-8')
  } catch {
    throw new Error(`${rel} is absent — run \`npm run build\` first (this guard reads built artifacts)`)
  }
}

/**
 * The PR-host references and nothing else — each one the whole of its operation (contract
 * and mechanics), since the agent body carries no operation. Asserted non-empty, so a guard
 * over it cannot pass over nothing.
 */
function prHostCorpus(): CorpusEntry[] {
  const corpus = gitAgentSinkCorpus().filter(entry => isPrHostEntryPath(entry.path))
  if (corpus.length === 0) {
    throw new Error('prHostCorpus: the pr/ references are missing — run `npm run build`')
  }
  return corpus
}

/** The corpus with one PR-host file's content replaced — the probes' seeding. */
function seedPrHost(corpus: CorpusEntry[], op: string, transform: (content: string) => string): CorpusEntry[] {
  let seeded = 0
  const out = corpus.map(entry => {
    if (!isPrHostEntryPath(entry.path, op)) return entry
    const content = transform(entry.content)
    if (content !== entry.content) seeded++
    return { path: entry.path, content }
  })
  if (seeded !== 1) throw new Error(`seedPrHost: the transform changed ${seeded} ${op} files, expected 1 — the probe is inert`)
  return out
}

/** Replace the single line matching `match` with `replacement`; throws when none or several match. */
function replaceLine(content: string, match: RegExp, replacement: string): string {
  const lines = content.split('\n')
  const hits = lines.flatMap((line, i) => (match.test(line) ? [i] : []))
  if (hits.length !== 1) throw new Error(`replaceLine: ${hits.length} lines match ${match}, expected 1`)
  lines[hits[0]] = replacement
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// 0. The shared order collector (tests/helpers.ts)
// ---------------------------------------------------------------------------

describe('collectOrderViolations — the shared order collector', () => {
  const RULE: OrderRule = { label: 'a before b', before: 'ALPHA', after: 'BRAVO' }

  it('reports nothing for a text in which each anchor occurs once and in order', () => {
    expect(collectOrderViolations('clean.md', 'x\nALPHA\ny\nBRAVO\n', [RULE])).toEqual([])
  })

  it('known-bad probe: a swapped pair yields exactly one violation', () => {
    const found = collectOrderViolations('swapped.md', 'BRAVO\nALPHA\n', [RULE])
    expect(found, found.join('\n')).toHaveLength(1)
    expect(found[0]).toContain('swapped.md')
    expect(found[0]).toContain(RULE.label)
  })

  it('known-bad probe: a missing anchor yields exactly one violation, not a pass', () => {
    const found = collectOrderViolations('missing.md', 'ALPHA only\n', [RULE])
    expect(found, found.join('\n')).toHaveLength(1)
    expect(found[0]).toContain('BRAVO')
  })

  it('known-bad probe: a duplicated anchor is ambiguity, reported as exactly one violation', () => {
    // A first-match reading would pass this text — the first ALPHA precedes BRAVO —
    // while the second ALPHA, after it, is the one a reader may follow.
    const found = collectOrderViolations('duplicated.md', 'ALPHA\nBRAVO\nALPHA\n', [RULE])
    expect(found, found.join('\n')).toHaveLength(1)
    expect(found[0]).toContain('ALPHA')
  })

  it('refuses an empty anchor rather than matching it everywhere', () => {
    const found = collectOrderViolations('empty.md', 'ALPHA\n', [{ label: 'empty', before: '', after: 'ALPHA' }])
    expect(found, found.join('\n')).toHaveLength(1)
  })

  it('checks every rule, each on its own', () => {
    const rules: OrderRule[] = [RULE, { label: 'c before d', before: 'CHARLIE', after: 'DELTA' }]
    const found = collectOrderViolations('two.md', 'ALPHA\nBRAVO\nDELTA\nCHARLIE\n', rules)
    expect(found, found.join('\n')).toHaveLength(1)
    expect(found[0]).toContain('c before d')
  })
})

// ---------------------------------------------------------------------------
// 1. Resolution dedupe keyed on the run (§3.1; applies D8)
// ---------------------------------------------------------------------------
//
// `post-resolution-summary` skipped whenever ANY viewer comment held the bare
// prefix `<!-- devflow:resolution-summary ts:`, and the ts was minted at post
// time — so the first /resolve on a PR satisfied the guard for every later cycle,
// and cycles 2+ reported "already posted" while posting nothing. A dedup key must
// carry the discriminator of the unit of work it protects:
// here the per-run RESOLUTION_TS /resolve mints once and passes in.

/** Each summary op's step-1 search literal must carry this run key. */
const DEDUP_RUN_KEYS: ReadonlyArray<{ readonly op: string; readonly key: string }> = [
  { op: 'post-review-summary', key: 'cycle:{CYCLE_NUMBER} ts:{REVIEW_TIMESTAMP}' },
  { op: 'post-resolution-summary', key: 'ts:{RESOLUTION_TS} -->' },
]

/** Named collector: the backticked marker literal(s) each step-1 `- Search` line looks for. */
export function collectDedupSearchLiterals(section: string): string[] {
  return section
    .split('\n')
    .filter(line => /^\s*- Search\b/.test(line))
    .flatMap(line => [...line.matchAll(/`([^`]*<!-- devflow:[^`]*)`/g)].map(m => m[1]))
}

/**
 * Named collector: summary ops whose dedup search is not keyed on the run.
 * Exactly ONE search literal per op is required — none is a vacuous pass, two is
 * a second, unkeyed search a reader may follow instead.
 */
export function collectUnkeyedDedupSearches(corpus: CorpusEntry[]): string[] {
  const out: string[] = []
  for (const { op, key } of DEDUP_RUN_KEYS) {
    const section = extractOpSectionFromCorpus(corpus, op, { mode: 'union' }).content
    const literals = collectDedupSearchLiterals(section)
    if (literals.length !== 1) out.push(`${op}: ${literals.length} step-1 marker searches, expected exactly 1`)
    for (const literal of literals) {
      if (!literal.includes(key)) out.push(`${op}: search literal "${literal}" does not carry its run key "${key}"`)
    }
  }
  return out
}

/** The `d09da34` step-1 search line — the bare prefix that matched every prior run. */
const D09DA34_RESOLUTION_SEARCH =
  '   - Search for `<!-- devflow:resolution-summary ts:` in the viewer-authored comment bodies only'

/** The `d09da34` step-5 binding — the marker's ts minted at post time. */
const D09DA34_RESOLUTION_TS_BINDING = '5. Compose body (where `{TS}` = current UTC timestamp, ISO 8601):'

/** The resolution op's placeholder binding, read out of step 5: `{TS}` = `<INPUT>`. */
function collectTsBinding(content: string): string | null {
  return content.match(/where `\{TS\}` = `([A-Z_]+)`/)?.[1] ?? null
}

/** The template marker lines of the compose step (indented, inside the FULL/STUB fences). */
function collectTemplateMarkers(content: string): string[] {
  return content.split('\n').filter(line => /^ {5}<!-- devflow:resolution-summary /.test(line))
}

/**
 * The dedup decision, executed from the built reference: does a run keyed `runTs`
 * skip, given the comment bodies already on the PR? `literal` is step 1's search,
 * `{RESOLUTION_TS}` bound to the run; a bare prefix binds nothing and matches all.
 */
function skips(literal: string, runTs: string, bodies: readonly string[]): boolean {
  const key = literal.split('{RESOLUTION_TS}').join(runTs)
  return bodies.some(body => body.includes(key))
}

/** A posted comment for run `ts`, rendered from the op's own FULL template marker. */
function postedBody(templateMarker: string, ts: string): string {
  return `${templateMarker.trim().split('{TS}').join(ts)}\n# Resolution Summary\n`
}

const RUN_A = '2026-09-24T08:00:00Z'
const RUN_B = '2026-09-25T09:30:00Z'

describe('resolution dedupe is keyed on the per-run RESOLUTION_TS (§3.1, AC-2)', () => {
  it('both summary ops search for exactly one marker literal carrying their run key', () => {
    const corpus = prHostCorpus()
    expect(collectUnkeyedDedupSearches(corpus)).toEqual([])
  })

  it('known-bad probe: the d09da34 bare-prefix search is reported for that op only', () => {
    const seeded = seedPrHost(prHostCorpus(), 'post-resolution-summary', c =>
      replaceLine(c, /^\s*- Search\b/, D09DA34_RESOLUTION_SEARCH))
    const found = collectUnkeyedDedupSearches(seeded)
    expect(found, found.join('\n')).toHaveLength(1)
    expect(found[0]).toMatch(/^post-resolution-summary: /)
  })

  it('the compose step binds the marker ts to RESOLUTION_TS, and both template markers are unchanged', () => {
    const ref = requireRef(prHostRel('post-resolution-summary'))
    expect(collectTsBinding(ref), 'step 5 must bind {TS} to the RESOLUTION_TS input').toBe('RESOLUTION_TS')
    expect(
      ref,
      'the op mints no timestamp of its own — the caller passes the run key (no fallback mint)',
    ).not.toMatch(/current UTC timestamp|date -u/)
    expect(collectTemplateMarkers(ref)).toEqual([
      '     <!-- devflow:resolution-summary ts:{TS} -->',
      '     <!-- devflow:resolution-summary ts:{TS} -->',
    ])
    expect(
      collectTsBinding(D09DA34_RESOLUTION_TS_BINDING),
      'probe: the d09da34 post-time binding names no input, so no caller key can reach the marker',
    ).toBeNull()
  })

  describe('the cycle-2 table, executed from the built reference', () => {
    const ref = requireRef(prHostRel('post-resolution-summary'))
    const [literal] = collectDedupSearchLiterals(ref)
    const [marker] = collectTemplateMarkers(ref)
    const priorCycle = [postedBody(marker, RUN_A)]

    it('reads a search literal and a template marker out of the shipped file', () => {
      expect(literal, 'no step-1 search literal in pr/post-resolution-summary.md').toBeDefined()
      expect(marker, 'no template marker in pr/post-resolution-summary.md').toBeDefined()
    })

    it.each([
      { name: 'first run on the PR posts', run: RUN_A, bodies: [], skip: false },
      { name: 'cycle 2 (a new run) posts', run: RUN_B, bodies: priorCycle, skip: false },
      { name: 'a retry of the same run dedupes', run: RUN_A, bodies: priorCycle, skip: true },
      { name: 'cycle 2 posts beside unrelated comments', run: RUN_B, bodies: [...priorCycle, 'LGTM'], skip: false },
    ])('$name', ({ run, bodies, skip }) => {
      expect(skips(literal, run, bodies)).toBe(skip)
    })

    it('known-bad probe: the d09da34 bare prefix SKIPS cycle 2', () => {
      const [historical] = collectDedupSearchLiterals(D09DA34_RESOLUTION_SEARCH)
      expect(historical).toBe('<!-- devflow:resolution-summary ts:')
      expect(skips(historical, RUN_B, priorCycle), 'the defect: a new run matches the prior run').toBe(true)
    })
  })

  it('/resolve mints RESOLUTION_TS once per run, before any phase, and writes it as the summary date', () => {
    const resolve = requireDistFile('resolve.md')
    const mints = resolve.split('\n').filter(line => line.includes('`date -u +%Y-%m-%dT%H:%M:%SZ`'))
    expect(mints, 'exactly one mint of the run key').toHaveLength(1)
    expect(mints[0]).toContain('RESOLUTION_TS')
    expect(
      collectOrderViolations('resolve.md', resolve, [
        { label: 'minted before Phase 1', before: mints[0], after: '### Phase 1: Parse Issues' },
      ]),
    ).toEqual([])
    expect(resolve, 'the local file and the posted marker must agree').toContain('**Date**: {RESOLUTION_TS}')
  })
})

// ---------------------------------------------------------------------------
// 2. Thread order, PR_COMMENT and `### Evidence Posts` (§3.2, AC-3)
// ---------------------------------------------------------------------------
//
// `## Third-Party Threads` was updated AFTER the 9b-2 spawn had already posted the
// file, so the PR comment never carried thread outcomes; and Phase 10 printed the
// publication mode but never the post status, so SKIPPED and DEGRADED vanished.

/** The ordering /resolve's 9b step must keep. */
const THREAD_ORDER: readonly OrderRule[] = [
  {
    label: 'Third-Party Threads updated before 9b-2 reads the file',
    before: 'Update `## Third-Party Threads`',
    after: '"OPERATION: post-resolution-summary',
  },
]

/** The `d09da34` 9b tail: the update sat below the spawn that posts the file. */
const D09DA34_9B_TAIL = [
  '"OPERATION: post-resolution-summary',
  'If Git agent returns `TRACEABILITY: DEGRADED`: warn, continue.',
  '',
  'Update `## Third-Party Threads` section in resolution-summary.md with thread resolution results.',
].join('\n')

/** Each Evidence Posts row and the statuses it must be able to report. */
const EVIDENCE_POST_ROWS: ReadonlyArray<{ readonly row: string; readonly statuses: readonly string[] }> = [
  // Every documented edge case needs an arm: `reviewPublication: off` and
  // "no PR" end 9b-2 without a post, and a run that fixed nothing has nothing to push.
  {
    row: '- Resolution comment:',
    statuses: ['POSTED', 'POSTED+TRUNCATED', 'SKIPPED (already posted)', 'SKIPPED (publication off)', 'SKIPPED (no PR)', 'DEGRADED'],
  },
  // `STUB (evidence policy)`: under the required policy a configured `off` is passed as `stub` (#362).
  { row: '- Publication:', statuses: ['FULL (private repo)', 'STUB (public repository)', 'OFF (publication disabled by config)', 'STUB (evidence policy)'] },
  { row: '- Thread replies:', statuses: ['COMPLETE', 'PARTIAL', 'TRUNCATED', 'SKIPPED', 'DEGRADED'] },
  { row: '- Push:', statuses: ['PUSH_RESULT'] },
]

/** The `### Evidence Posts` block of /resolve's Phase 10 report, or null. */
function evidencePostsBlock(resolve: string): string | null {
  const phase10 = resolve.indexOf('### Phase 10: Report')
  if (phase10 === -1) return null
  const start = resolve.indexOf('### Evidence Posts', phase10)
  if (start === -1) return null
  const end = resolve.indexOf('\n### ', start + 1)
  return end === -1 ? null : resolve.slice(start, end)
}

/** Named collector: Evidence Posts rows, or statuses within them, the Phase 10 report lacks. */
export function collectMissingEvidencePosts(resolve: string): string[] {
  const block = evidencePostsBlock(resolve)
  if (block === null) return ['Phase 10 has no `### Evidence Posts` block']
  const lines = block.split('\n')
  const out: string[] = []
  for (const { row, statuses } of EVIDENCE_POST_ROWS) {
    const line = lines.find(l => l.startsWith(row))
    if (line === undefined) {
      out.push(`missing row "${row}"`)
      continue
    }
    for (const status of statuses) if (!line.includes(status)) out.push(`"${row}" cannot report ${status}`)
  }
  return out
}

/**
 * Named collector: the 9b-1 DEGRADED branch, if it never sets `THREAD_RESOLUTION_RESULT`.
 * The non-degraded path sets it by capturing the Git agent's `### Status:` line
 * (checked separately below); the DEGRADED branch is a distinct early exit that
 * must set it too, or Phase 10's `Thread replies: … DEGRADED (reason)` row has no
 * source that ever wrote that value (#360 M1).
 */
export function collectMissingDegradeSetter(resolve: string): string[] {
  const step = slice(resolve, '**Step 9b-1', '**Step 9b-2')
  if (step === '') return ['Step 9b-1 section not found']
  const degradeLine = step.split('\n').find(l => l.includes('If Git agent returns `TRACEABILITY: DEGRADED`'))
  if (degradeLine === undefined) return ['Step 9b-1 has no DEGRADED branch']
  return degradeLine.includes('record `THREAD_RESOLUTION_RESULT`')
    ? []
    : ['Step 9b-1 DEGRADED branch never sets THREAD_RESOLUTION_RESULT']
}

describe('/resolve posts the thread outcomes and reports every evidence post (§3.2, AC-3)', () => {
  it('Third-Party Threads is updated before the 9b-2 spawn', () => {
    expect(collectOrderViolations('resolve.md', requireDistFile('resolve.md'), THREAD_ORDER)).toEqual([])
  })

  it('known-bad probe: the d09da34 order is reported by the same collector', () => {
    expect(collectOrderViolations('d09da34/resolve.md', D09DA34_9B_TAIL, THREAD_ORDER)).toHaveLength(1)
  })

  it('9b captures both Git agent results, and Phase 10 requires the comment result', () => {
    const resolve = requireDistFile('resolve.md')
    expect(resolve).toMatch(/`\*\*Publication\*\*:` and `\*\*Status\*\*:` lines as `PR_COMMENT`/)
    expect(resolve).toMatch(/`### Status:` line as `THREAD_RESOLUTION_RESULT`/)
    const phase10 = resolve.slice(resolve.indexOf('### Phase 10: Report'))
    expect(phase10.split('\n').find(l => l.startsWith('**Requires:**'))).toContain('PR_COMMENT')
  })

  it('9b-1\'s DEGRADED branch also sets THREAD_RESOLUTION_RESULT, not only the success path', () => {
    expect(collectMissingDegradeSetter(requireDistFile('resolve.md'))).toEqual([])
  })

  it('known-bad probe: a DEGRADED branch that continues without setting the result is reported', () => {
    const wounded = [
      '**Step 9b-1: Resolve external threads (Compliance-gated)**',
      '',
      'If Git agent returns `TRACEABILITY: DEGRADED`: warn, record in `## Third-Party Threads`, continue to step 9b-2.',
      '',
      'Capture the returned `### Status:` line as `THREAD_RESOLUTION_RESULT`.',
      '',
      '**Step 9b-2: Post resolution summary (ALWAYS-ON)**',
    ].join('\n')
    expect(collectMissingDegradeSetter(wounded)).toEqual(['Step 9b-1 DEGRADED branch never sets THREAD_RESOLUTION_RESULT'])
  })

  it('Phase 10 reports every evidence post with its statuses', () => {
    const resolve = requireDistFile('resolve.md')
    expect(collectMissingEvidencePosts(resolve)).toEqual([])
    expect(resolve, 'the mode-only block is replaced, not kept beside').not.toContain('### Publication (from Git agent)')
  })

  it('known-bad probe: the d09da34 mode-only Phase 10 is reported', () => {
    const d09da34 = [
      '### Phase 10: Report',
      '### Publication (from Git agent)',
      '{FULL (private repo) | FULL (config override) | STUB (public repository) | OFF (publication disabled by config)}',
      '',
      '### Merge Readiness (if compliance enabled)',
    ].join('\n')
    expect(collectMissingEvidencePosts(d09da34)).toEqual(['Phase 10 has no `### Evidence Posts` block'])
  })
})

// ---------------------------------------------------------------------------
// 3. "undeterminable" — a probe failure is not a public repository (§3.3, AC-6)
// ---------------------------------------------------------------------------
//
// A visibility probe that errored on a PRIVATE repo was reported as
// `STUB (public repository)`. The fail-closed STUB is right; the label was not.
// The frozen STUB BODY sentence keeps "(public repository)" — only the status
// and the two reports become exact.

const UNDETERMINABLE = 'STUB (visibility undeterminable)'

/** One line that must be able to report the undeterminable status. */
interface LabelSite {
  readonly label: string
  readonly line: string | null
}

/** The single line of `text` that starts with `prefix` (after indentation), or null. */
function soleLine(text: string, prefix: string): string | null {
  const hits = text.split('\n').filter(line => line.trimStart().startsWith(prefix))
  return hits.length === 1 ? hits[0] : null
}

/** The six sites that name a publication status: two Outputs, two probes, two reports. */
function labelSites(files: {
  prReview: string
  prResolution: string
  resolve: string
  codeReview: string
}): LabelSite[] {
  // Each summary op's Output template is the contract block of its own reference, ahead of its steps.
  return [
    { label: 'pr/post-review-summary.md Output', line: soleLine(files.prReview, '**Publication**:') },
    { label: 'pr/post-resolution-summary.md Output', line: soleLine(files.prResolution, '**Publication**:') },
    { label: 'pr/post-review-summary.md step 3', line: soleLine(files.prReview, '3. ') },
    { label: 'pr/post-resolution-summary.md step 3', line: soleLine(files.prResolution, '3. ') },
    { label: '/resolve Phase 10 Evidence Posts', line: soleLine(evidencePostsBlock(files.resolve) ?? '', '- Publication:') },
    { label: '/code-review Phase 4', line: soleLine(files.codeReview, '- Publication status:') },
  ]
}

/** Named collector: publication-status sites that cannot report a probe failure exactly. */
export function collectMissingUndeterminable(sites: readonly LabelSite[]): string[] {
  return sites.flatMap(site =>
    site.line === null
      ? [`${site.label}: site not found (expected exactly one line)`]
      : site.line.includes(UNDETERMINABLE)
        ? []
        : [`${site.label}: cannot report ${UNDETERMINABLE}`])
}

function shippedLabelFiles() {
  return {
    prReview: requireRef(prHostRel('post-review-summary')),
    prResolution: requireRef(prHostRel('post-resolution-summary')),
    resolve: requireDistFile('resolve.md'),
    codeReview: requireDistFile('code-review.md'),
  }
}

describe('a probe failure is reported as STUB (visibility undeterminable) (§3.3, AC-6)', () => {
  it('every publication-status site can report it', () => {
    const sites = labelSites(shippedLabelFiles())
    expect(sites, 'the six sites the label must reach').toHaveLength(6)
    expect(collectMissingUndeterminable(sites)).toEqual([])
  })

  it('both probes map PUBLIC and a failure to different labels, still fail-closed to STUB', () => {
    const files = shippedLabelFiles()
    for (const step of [soleLine(files.prReview, '3. '), soleLine(files.prResolution, '3. ')]) {
      expect(step).toContain('`PUBLIC` → `STUB (public repository)`')
      expect(step).toContain(`→ \`${UNDETERMINABLE}\``)
      expect(step, 'the fail-closed rule stays inline in each op').toContain('treat as PUBLIC (mode STUB)')
    }
  })

  it('known-bad probe: removing the label from ONE site reports that site only', () => {
    const files = shippedLabelFiles()
    const wounded = { ...files, codeReview: files.codeReview.split(` | ${UNDETERMINABLE}`).join('') }
    expect(wounded.codeReview, 'the seeding must change the file').not.toBe(files.codeReview)
    expect(collectMissingUndeterminable(labelSites(wounded))).toEqual([
      `/code-review Phase 4: cannot report ${UNDETERMINABLE}`,
    ])
  })
})

// ---------------------------------------------------------------------------
// 4. Repo-relative summary paths — no absolute local path reaches a PR (§3.4, AC-4)
// ---------------------------------------------------------------------------
//
// The STUB bodies render `Full report: {REVIEW_SUMMARY_PATH}` / the resolution
// sibling, and both callers passed an absolute path — `{worktree_path}/.devflow/…`
// and `{TARGET_DIR}/…` — so `/Users/<name>/…` reached public PRs. The templates are
// frozen and unchanged; the values fed into them are now repo-relative.

const SUMMARY_PATH_KEYS = ['REVIEW_SUMMARY_PATH', 'RESOLUTION_SUMMARY_PATH'] as const

/** A value starting with any of these is an absolute, machine-local path. */
const ABSOLUTE_PATH_PREFIXES: readonly string[] = [
  '{worktree_path}',
  '{worktree}',
  '{WORKTREE_PATH}',
  '{TARGET_DIR}',
  '/',
  '~',
  '$HOME',
]

interface SummaryPathSite {
  readonly file: string
  readonly key: string
  readonly value: string
}

/** Every `*_SUMMARY_PATH:` value passed inside a Git spawn fence. */
function collectSummaryPathSites(corpus: readonly CorpusEntry[]): SummaryPathSite[] {
  const sites: SummaryPathSite[] = []
  for (const entry of corpus) {
    for (const fence of parseFences(entry.content).filter(f => isAgentBlock(f, 'Git'))) {
      for (const m of fence.matchAll(/^[ \t]*"?(REVIEW_SUMMARY_PATH|RESOLUTION_SUMMARY_PATH): (.*)$/gm)) {
        sites.push({ file: path.basename(entry.path), key: m[1], value: m[2].trim() })
      }
    }
  }
  return sites
}

/** Named collector: summary-path values a caller passes in machine-local form. */
export function collectAbsoluteSummaryPaths(corpus: readonly CorpusEntry[]): string[] {
  return collectSummaryPathSites(corpus)
    .filter(site => ABSOLUTE_PATH_PREFIXES.some(prefix => site.value.startsWith(prefix)))
    .map(site => `${site.file}: ${site.key}: ${site.value}`)
}

function commandCorpus(): CorpusEntry[] {
  return requireDistFiles().map(name => ({ path: `dist/commands/${name}`, content: requireDistFile(name) }))
}

/** The `d09da34` caller lines, each inside the Git fence it lived in. */
const D09DA34_SUMMARY_PATH_FENCES: CorpusEntry[] = [
  {
    path: 'd09da34/code-review.md',
    content: '```\nAgent(subagent_type="Git", run_in_background=false):\n"OPERATION: post-review-summary\n' +
      'REVIEW_SUMMARY_PATH: {worktree_path}/.devflow/docs/reviews/{branch-slug}/{timestamp}/review-summary.md\n```\n',
  },
  {
    path: 'd09da34/resolve.md',
    content: '```\nAgent(subagent_type="Git"):\n"OPERATION: post-resolution-summary\n' +
      'RESOLUTION_SUMMARY_PATH: {TARGET_DIR}/resolution-summary.md\n```\n',
  },
]

describe('summary paths reach a PR repo-relative (§3.4, AC-4)', () => {
  it('reads exactly the two summary-path sites, one per key', () => {
    const sites = collectSummaryPathSites(commandCorpus())
    expect(sites.map(s => s.key).sort(), JSON.stringify(sites)).toEqual([...SUMMARY_PATH_KEYS].sort())
  })

  it('no caller passes an absolute summary path', () => {
    expect(collectAbsoluteSummaryPaths(commandCorpus())).toEqual([])
  })

  it('known-bad probe: both d09da34 caller lines are reported', () => {
    expect(collectAbsoluteSummaryPaths(D09DA34_SUMMARY_PATH_FENCES)).toHaveLength(2)
  })

  it('both ops read the path as repo-relative, under WORKTREE_PATH', () => {
    for (const op of ['post-review-summary', 'post-resolution-summary']) {
      const step4 = soleLine(requireRef(prHostRel(op)), '4. ')
      expect(step4, `${op} step 4`).toContain('repo-relative')
      expect(step4, `${op} step 4`).toContain('`WORKTREE_PATH`')
    }
  })

  it('/resolve derives TARGET_DIR_REL, and the posted summary names it rather than TARGET_DIR', () => {
    const resolve = requireDistFile('resolve.md')
    expect(resolve).toMatch(/`TARGET_DIR_REL` to `TARGET_DIR` relative to the worktree root/)
    expect(resolve, 'resolution-summary.md is posted whole in FULL mode').toContain('**Review**: {TARGET_DIR_REL}')
    expect(resolve).not.toContain('**Review**: {TARGET_DIR}\n')
  })
})

describe('the review comment names the reviewed commit', () => {
  const ref = (): string => requireRef(prHostRel('post-review-summary'))

  it('/code-review passes the head of the reviewed DIFF_RANGE, in the builds that post', () => {
    const builds = [requireDistFile('code-review.md'), resolveCurationOffSource('commands', 'code-review') ?? '']
    for (const text of builds) {
      expect(text).toContain('Set `DIFF_RANGE` to `{base_ref}...{head_sha}`')
      const spawn = text.slice(text.indexOf('"OPERATION: post-review-summary'))
      expect(spawn.slice(0, spawn.indexOf('\n```'))).toContain('\nHEAD_SHA: {head_sha}\n')
    }
  })

  it('the contract lists HEAD_SHA as an optional input', () => {
    expect(soleLine(ref(), '**Input:**')).toContain('`HEAD_SHA` (optional)')
  })

  it('the FULL and STUB templates each name the commit directly under the heading', () => {
    const line = /## Code Review — Cycle \{CYCLE_NUMBER\}\n\n +Reviewed commit: \{HEAD_SHA\}\n/g
    expect(ref().match(line)).toHaveLength(2)
  })

  it('a value that is no commit ID leaves the line out, and the rest posts', () => {
    expect(soleLine(ref(), '5. Compose body.')).toContain(
      'only when `HEAD_SHA` is exactly 40 or 64 lowercase hex characters; else leave that line out and post the rest.',
    )
  })

  it('the marker and the dedup key do not take the commit', () => {
    const markers = ref().split('\n').filter(line => line.includes('<!-- devflow:review-summary'))
    expect(markers.length).toBeGreaterThanOrEqual(2)
    for (const marker of markers) expect(marker).not.toContain('HEAD_SHA')
  })
})

// ---------------------------------------------------------------------------
// 5. `full` has one authority: publication-gate.md step 2 (§3.5, AC-8)
// ---------------------------------------------------------------------------
//
// The audit's G6 fragility: what `full` means was reachable only by inference.
// The authority already exists and is frozen (publication-gate.md step 2), so no
// text moves: both summary ops' step 2 LOAD it explicitly, and the caller-side
// partial points at it instead of defining the values a second time.

/** A statement of what `full` DOES — allowed in the gate and nowhere else. */
const FULL_SEMANTICS_RE = /`full` → /

/** Named collector: files other than the gate that state what `full` does. */
export function collectSecondFullAuthorities(corpus: readonly CorpusEntry[]): string[] {
  return corpus
    .filter(entry => path.basename(entry.path) !== 'publication-gate.md')
    .filter(entry => FULL_SEMANTICS_RE.test(entry.content))
    .map(entry => entry.path)
}

describe('`full` is decided by the publication gate alone (§3.5, AC-8)', () => {
  it('the gate still states it, and it is the only file that does', () => {
    expect(requireRef('publication-gate.md')).toContain('`full` → mode FULL, skip probe')
    const corpus = [...gitAgentSinkCorpus(), ...commandCorpus()]
    expect(corpus.some(e => path.basename(e.path) === 'publication-gate.md'), 'the gate must be in the corpus').toBe(true)
    expect(collectSecondFullAuthorities(corpus)).toEqual([])
  })

  it('known-bad probe: a partial that restates the value set is reported', () => {
    const seeded: CorpusEntry[] = [
      ...commandCorpus(),
      { path: 'dist/commands/probe.md', content: 'Note: `full` → mode FULL, skip probe.\n' },
    ]
    expect(collectSecondFullAuthorities(seeded)).toEqual(['dist/commands/probe.md'])
  })

  it('both summary ops load the gate at step 2', () => {
    for (const op of ['post-review-summary', 'post-resolution-summary']) {
      expect(soleLine(requireRef(prHostRel(op)), '2. '), op)
        .toMatch(/^2\. Load `references\/publication-gate\.md` and resolve `REVIEW_PUBLICATION` by its step 2;/)
    }
  })

  it('the caller-side partial points at the gate in both commands that expand it', () => {
    for (const name of ['code-review.md', 'resolve.md']) {
      expect(requireDistFile(name), name).toContain(
        "What each value does is decided by the Git agent's publication gate (`references/publication-gate.md` step 2); this partial only resolves the value.",
      )
    }
  })
})

// ---------------------------------------------------------------------------
// 6. Marker spoof — only a trusted author's marker excludes a thread (§3.6, AC-5)
// ---------------------------------------------------------------------------
//
// fetch-review-threads step 3's PRIMARY predicate excludes any thread whose first
// comment contains `<!-- devflow:`, whoever wrote it — so anyone could hide their
// own review thread from /resolve by pasting the marker. Step 2 names who is
// trusted, from fields the SAME single GraphQL call selects (the predicate is
// written against the value that carries the property — the author's
// association — not against the marker text a stranger can type).
//
// #363 (PR4, P3) moved the rule's BODY into the generated cross-cutting document
// `references/trust-rule.md`, its one prose statement, which the evidence scripts'
// `trust()` implements. Step 2 keeps the anchor and names the document. So the
// collector's corpus widened to step 2 + trust-rule.md and no further (the
// literals moved, and only they): the TRUST_TERMS are read from the document,
// and step 2 is held to naming it WITHOUT restating it — a second statement is the
// divergence the single document exists to prevent. The `660edc1` step 2 (the rule
// inline, no document) is the probe that proves the second half has teeth.

const TRUST_ANCHOR = '**Trusted first-comment author:**'
const TRUST_POINTER = `${TRUST_ANCHOR} per \`references/trust-rule.md\``
const EXCLUSION_STEP = '3. Apply devflow-authored exclusion predicate'
const TRUST_TERMS: readonly string[] = [
  'VIEWER_LOGIN',
  // The viewer is trusted unconditionally; the fork-author exclusion narrows only
  // the association arm. Without "always", a fork PR the viewer authored reads as
  // "never the PR author" and untrusts the operator's own markers.
  '`VIEWER_LOGIN` always',
  '`authorAssociation`',
  '`OWNER`',
  '`MEMBER`',
  '`COLLABORATOR`',
  '`isCrossRepository`',
]

/**
 * The TRUST_TERMS that state the rule rather than merely use its vocabulary.
 * Step 2 legitimately spells bare `VIEWER_LOGIN` (it stores the viewer login under
 * that name); every other term is rule text, and step 2 carrying one is a second
 * statement of the rule.
 */
const RULE_TERMS: readonly string[] = TRUST_TERMS.filter(term => term !== 'VIEWER_LOGIN')

/** Where each new field must sit in the review-threads query, as order rules over its text. */
const QUERY_FIELD_ORDER: readonly OrderRule[] = [
  { label: 'isCrossRepository is a pull-request field', before: 'pullRequest(number: $pr) {', after: 'isCrossRepository' },
  { label: 'isCrossRepository precedes the threads', before: 'isCrossRepository', after: 'reviewThreads(first: 50' },
  { label: 'authorAssociation is a first-comment field', before: 'comments(first: 1)', after: 'authorAssociation' },
]

/** The single GraphQL query text inside github-api.md's `fetch_review_threads()`, or null. */
function reviewThreadsQuery(githubApi: string): string | null {
  const fnStart = githubApi.indexOf('fetch_review_threads() {')
  if (fnStart === -1) return null
  const fnEnd = githubApi.indexOf('\n}\n', fnStart)
  const fn = githubApi.slice(fnStart, fnEnd === -1 ? undefined : fnEnd)
  const opener = "local query='"
  if (fn.split(opener).length - 1 !== 1) return null
  const start = fn.indexOf(opener) + opener.length
  const end = fn.indexOf("'", start)
  return end === -1 ? null : fn.slice(start, end)
}

/**
 * Named collector: every way the fetch-review-threads exclusion can still be spoofed.
 *
 * Reads step 2 of `pr/fetch-review-threads.md` and the trust document it names —
 * the two places the rule's text can live — plus the query that selects the
 * fields the rule reads.
 */
export function collectUntrustedMarkerExclusion(prFetchThreads: string, trustRule: string, githubApi: string): string[] {
  const out: string[] = []
  const step2 = soleLine(prFetchThreads, '2. ')
  if (step2 === null) {
    out.push('pr/fetch-review-threads.md: no single step 2')
  } else {
    if (!step2.includes(TRUST_POINTER)) out.push('pr/fetch-review-threads.md step 2 does not name references/trust-rule.md')
    if (RULE_TERMS.some(term => step2.includes(term))) {
      out.push('pr/fetch-review-threads.md step 2 restates the trust rule — it must only name references/trust-rule.md')
    }
  }
  for (const term of TRUST_TERMS) {
    if (!trustRule.includes(term)) out.push(`trust-rule.md does not name ${term}`)
  }
  out.push(...collectOrderViolations('pr/fetch-review-threads.md', prFetchThreads, [
    { label: 'trust rule before the exclusion predicate', before: TRUST_ANCHOR, after: EXCLUSION_STEP },
  ]))
  const query = reviewThreadsQuery(githubApi)
  if (query === null) {
    out.push('github-api.md: no single review-threads query in fetch_review_threads()')
  } else {
    out.push(...collectOrderViolations('github-api.md query', query, QUERY_FIELD_ORDER))
  }
  return out
}

/** The `d09da34` step 2 — viewer login only, no trust rule for the marker. */
const D09DA34_FETCH_STEP_2 =
  "2. Filter to unresolved threads only (`isResolved: false`). Fetch viewer login (author-filtered — a third party posting a devflow marker must not suppress threads): `gh api user --jq '.login'` → store as VIEWER_LOGIN."

/** The `660edc1` step 2, verbatim — the rule stated inline, before trust-rule.md existed. */
const S660EDC1_FETCH_STEP_2 =
  "2. Filter to unresolved threads only (`isResolved: false`). Fetch viewer login (author-filtered — a third party posting a devflow marker must not suppress threads): `gh api user --jq '.login'` → store as VIEWER_LOGIN. **Trusted first-comment author:** `VIEWER_LOGIN` always; otherwise `authorAssociation` `OWNER`, `MEMBER` or `COLLABORATOR` — never for the PR author when `isCrossRepository` is true. A first comment by anyone else is marker-free for step 3: its `<!-- devflow:` text excludes nothing."

/** The `d09da34` review-threads query, verbatim: `author { login }` and `body` only. */
const D09DA34_REVIEW_THREADS_QUERY = `fetch_review_threads() {
    local query='
      query($owner: String!, $repo: String!, $pr: Int!, $cursor: String) {
        repository(owner: $owner, name: $repo) {
          pullRequest(number: $pr) {
            reviewThreads(first: 50, after: $cursor) {
              nodes {
                id
                isResolved
                path
                line
                comments(first: 1) {
                  nodes {
                    author { login }
                    body
                  }
                }
              }
              pageInfo {
                hasNextPage
                endCursor
              }
            }
          }
        }
      }'
}
`

/** Every distinct `gh <cmd> <sub>` a text invokes, in code spans or fences. */
function ghInvocations(text: string): string[] {
  return [...new Set([...text.matchAll(/\bgh (api|pr|repo|issue) ([a-z]+)/g)].map(m => m[0]))].sort()
}

describe('only a trusted first-comment author can exclude a thread (§3.6, AC-5)', () => {
  const prFetch = requireRef(prHostRel('fetch-review-threads'))
  const trustRule = requireRef('trust-rule.md')
  // Hand-authored, not generated: installed from the skill's own references/ directory.
  const githubApi = readFileSync(path.join(ROOT, 'src', 'assets', 'skills', 'git', 'references', 'github-api.md'), 'utf-8')

  it('the corpus is the built step 2 and the built trust document, both non-empty', () => {
    expect(soleLine(prFetch, '2. '), 'pr/fetch-review-threads.md must carry one step 2').not.toBeNull()
    expect(trustRule.startsWith('## Trust rule\n'), 'trust-rule.md must be the generated document').toBe(true)
  })

  it('step 2 names the trust document before step 3 applies the marker, and the document names every term', () => {
    expect(collectUntrustedMarkerExclusion(prFetch, trustRule, githubApi)).toEqual([])
  })

  it('the trust fields ride the existing call; the only other lookup is the capped permission read', () => {
    expect(ghInvocations(prFetch), 'the op still invokes only the viewer lookup itself').toEqual(['gh api user'])
    const fnStart = githubApi.indexOf('fetch_review_threads() {')
    const fn = githubApi.slice(fnStart, githubApi.indexOf('\n}\n', fnStart))
    expect(fn.match(/gh api graphql/g), 'page 1 and page 2 of the same query').toHaveLength(2)
    // The association arm now needs the author's repository permission, one read
    // per login, bounded — the price of not trusting a read-only COLLABORATOR.
    expect(trustRule).toContain('collaborators/{login}/permission')
    expect(trustRule).toContain('at most 20 in total')
    expect(soleLine(prFetch, '2. '), 'decided only for a marker-carrying first comment').toContain(
      'decided only for a first comment carrying the marker',
    )
  })

  it('known-bad probe: the d09da34 step 2 is reported', () => {
    const seeded = replaceLine(prFetch, /^2\. /, D09DA34_FETCH_STEP_2)
    const found = collectUntrustedMarkerExclusion(seeded, trustRule, githubApi)
    expect(found).toEqual([
      'pr/fetch-review-threads.md step 2 does not name references/trust-rule.md',
      `pr/fetch-review-threads.md: [trust rule before the exclusion predicate] before anchor absent: "${TRUST_ANCHOR}"`,
    ])
  })

  it('known-bad probe: the 660edc1 step 2 — the rule restated inline — is reported', () => {
    const seeded = replaceLine(prFetch, /^2\. /, S660EDC1_FETCH_STEP_2)
    expect(collectUntrustedMarkerExclusion(seeded, trustRule, githubApi)).toEqual([
      'pr/fetch-review-threads.md step 2 does not name references/trust-rule.md',
      'pr/fetch-review-threads.md step 2 restates the trust rule — it must only name references/trust-rule.md',
    ])
  })

  it('known-bad probe: a trust document missing its terms is reported, term by term', () => {
    expect(collectUntrustedMarkerExclusion(prFetch, '## Trust rule\n', githubApi)).toEqual(
      TRUST_TERMS.map(term => `trust-rule.md does not name ${term}`),
    )
  })

  it('known-bad probe: a trust rule whose fork-author exclusion can bind the viewer is reported', () => {
    // "`VIEWER_LOGIN`, or … — never the PR author when …" reads the exclusion over
    // the whole list, so on a fork PR the viewer authored, the operator's own
    // marker would exclude nothing.
    const ambiguous = trustRule.replace('`VIEWER_LOGIN` always; otherwise', '`VIEWER_LOGIN`, or')
    expect(ambiguous, 'the seed must land').not.toBe(trustRule)
    expect(collectUntrustedMarkerExclusion(prFetch, ambiguous, githubApi)).toEqual([
      'trust-rule.md does not name `VIEWER_LOGIN` always',
    ])
  })

  it('known-bad probe: the d09da34 query is reported', () => {
    const found = collectUntrustedMarkerExclusion(prFetch, trustRule, D09DA34_REVIEW_THREADS_QUERY)
    expect(found, found.join('\n')).toHaveLength(QUERY_FIELD_ORDER.length)
    expect(found.every(v => v.startsWith('github-api.md query: '))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 7. Fork pre-flight — a cross-repo PR the maintainer cannot push to (§3.7, AC-7)
// ---------------------------------------------------------------------------
//
// Nothing detected a fork PR without maintainer edits: the push failed mid-run,
// and FIXED replies cited commits that never reached the PR. Both pre-flights
// read the two fields from a call they already make and emit one DEGRADED reason;
// /resolve turns it into `fork_no_push` and keeps posting what does not need a push.

const FORK_REASON = 'TRACEABILITY: DEGRADED (cannot push to fork)'
/** The PR-details read that validate-branch step 6 makes first: the two fork fields come from it. */
const FORK_PR_FIELDS = '--json isCrossRepository,maintainerCanModify,number,headRepositoryOwner,headRepository'

/**
 * `maintainerCanModify` says whether the BASE repo's maintainers may push to the
 * fork, not whether this user may. A contributor running devflow on their own fork
 * PR (an org-owned fork has no maintainer-edit option at all) pushes to a
 * repository they can write to, so the two PR fields alone would degrade them.
 * Each pre-flight therefore also establishes the user's OWN access:
 * - validate-branch is read-only, so it asks: the fork's `permissions.push`;
 * - ensure-pr-ready is the op that pushes, so the push itself answers — the
 *   degrade is emitted only for a push the fork refused. (A second API probe there
 *   would make its one-spawn load the PR-host max op and overrun the #360 budget.)
 */
const FORK_PUSH_ACCESS = `--jq '.permissions.push'`
const FORK_PUSH_REFUSED = 'If that push is refused'

/** The text of `text` from the line holding `start` up to (not including) the line holding `end`. */
function slice(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  if (from === -1) return ''
  const to = text.indexOf(end, from + start.length)
  return to === -1 ? '' : text.slice(from, to)
}

interface ForkFiles {
  readonly validateBranch: string
  readonly ensurePrReady: string
  readonly resolve: string
}

/** Named collector: every place the fork pre-flight or its consumption is missing. */
export function collectMissingForkPreflight(files: ForkFiles): string[] {
  const out: string[] = []
  const need = (label: string, text: string, terms: readonly string[]): void => {
    if (text === '') {
      out.push(`${label}: section not found`)
      return
    }
    for (const term of terms) if (!text.includes(term)) out.push(`${label}: missing ${term}`)
  }
  need('pr/validate-branch.md', files.validateBranch, [
    FORK_PR_FIELDS,
    FORK_PUSH_ACCESS,
    FORK_REASON,
  ])
  need(`${PR_READY_REL} step 3`, soleLine(files.ensurePrReady, '3. ') ?? '', [
    'isCrossRepository',
    'maintainerCanModify',
    FORK_PUSH_REFUSED,
    FORK_REASON,
  ])
  out.push(...collectOrderViolations(PR_READY_REL, files.ensurePrReady, [
    { label: 'the push is tried before a refusal is classified', before: 'push with `-u` flag', after: FORK_PUSH_REFUSED },
    { label: 'only a refused push degrades', before: FORK_PUSH_REFUSED, after: FORK_REASON },
  ]))
  const r = files.resolve
  need('/resolve Step 0b', slice(r, '#### Step 0b', '#### Step 0c'), ['`fork_no_push`', FORK_REASON])
  need('/resolve Phase 7', slice(r, '### Phase 7:', '### Phase 8:'), ['`fork_no_push`', 'set `PUSH_RESULT` to `skipped (cannot push to fork)`'])
  need('/resolve Phase 8', slice(r, '### Phase 8:', '### Phase 9:'), ['`fork_no_push`'])
  need('/resolve Step 9b-1', slice(r, '**Step 9b-1', '**Step 9b-2'), ['`fork_no_push`', 'FIXED'])
  need('/resolve Evidence Posts', evidencePostsBlock(r) ?? '', ['- Push: {PUSH_RESULT'])
  need('/resolve Edge Cases', slice(r, '## Edge Cases', '## Principles'), ['cannot push to fork'])
  return out
}

function shippedForkFiles(): ForkFiles {
  return {
    validateBranch: requireRef(prHostRel('validate-branch')),
    ensurePrReady: requireRef(PR_READY_REL),
    resolve: requireDistFile('resolve.md'),
  }
}

describe('a fork PR without maintainer edits degrades instead of failing a push (§3.7, AC-7)', () => {
  it('both pre-flights emit the reason and /resolve consumes it everywhere a push matters', () => {
    expect(collectMissingForkPreflight(shippedForkFiles())).toEqual([])
  })

  it('validate-branch reads the fork fields from its one existing PR call', () => {
    const calls = requireRef(prHostRel('validate-branch')).match(/gh pr view[^`]*/g) ?? []
    expect(calls, 'one gh pr view in validate-branch').toHaveLength(1)
  })

  it('validate-branch\'s self-discovery call runs from WORKTREE_PATH, not the orchestrator\'s cwd (A1)', () => {
    // `gh` has no `-C` flag: the no-number self-discovery call must name WORKTREE_PATH
    // as where it runs, or a multi-worktree /resolve discovers the wrong PR.
    const line = soleLine(requireRef(prHostRel('validate-branch')), '- If a PR exists')
    expect(line, 'the self-discovery bullet must be one line').not.toBeNull()
    expect(line).toContain('omit `{number}` for the current branch')
    expect(line).toContain('`WORKTREE_PATH`')
  })

  it('known-bad probe: pre-flights keyed on the two PR fields alone are reported at both sites', () => {
    // isCrossRepository && !maintainerCanModify alone degrades a contributor's own
    // fork PR, whose pushes go to a repository they can write to. The seeds are the
    // first #360 spellings: validate-branch without its access probe, and
    // ensure-pr-ready refusing to push before trying.
    const accessProbe =
      `, \`maintainerCanModify\` is false and you cannot push to that fork yourself (\`gh api "repos/{headRepositoryOwner.login}/{headRepository.name}" ${FORK_PUSH_ACCESS}\` does not print \`true\`),`
    const files = shippedForkFiles()
    expect(files.validateBranch.split(accessProbe), 'the access probe must occur once').toHaveLength(2)
    const shippedStep3 = soleLine(files.ensurePrReady, '3. ')
    expect(shippedStep3, 'ensure-pr-ready step 3 must be one line').not.toBeNull()
    const predictingStep3 =
      "3. If the branch's open PR is cross-repository and its maintainer cannot modify it (`gh pr view --json isCrossRepository,maintainerCanModify`), do not push: emit `TRACEABILITY: DEGRADED (cannot push to fork)` and go to 4a (4a–4c edit only the PR). Otherwise check if branch pushed to remote - if not, push with `-u` flag"
    const wounded: ForkFiles = {
      ...files,
      validateBranch: files.validateBranch.split(accessProbe).join(' and `maintainerCanModify` is false,'),
      ensurePrReady: files.ensurePrReady.split(shippedStep3!).join(predictingStep3),
    }
    expect(collectMissingForkPreflight(wounded)).toEqual([
      `pr/validate-branch.md: missing ${FORK_PUSH_ACCESS}`,
      `${PR_READY_REL} step 3: missing ${FORK_PUSH_REFUSED}`,
      `${PR_READY_REL}: [the push is tried before a refusal is classified] after anchor absent: "${FORK_PUSH_REFUSED}"`,
      `${PR_READY_REL}: [only a refused push degrades] before anchor absent: "${FORK_PUSH_REFUSED}"`,
    ])
  })

  it('9b-1 omits fixed threads if their commits did not push', () => {
    const step = slice(requireDistFile('resolve.md'), '**Step 9b-1', '**Step 9b-2')
    expect(step).toContain('If `fork_no_push` is set or `PUSH_RESULT` is DEGRADED, omit FIXED entries')
  })

  it('9b-2 still posts under fork_no_push — the resolution comment needs no push', () => {
    const step = slice(requireDistFile('resolve.md'), '**Step 9b-2', '### Phase 9c')
    expect(step).toContain('Always run this step when a PR is known')
    expect(step).not.toContain('fork_no_push')
  })

  it('known-bad probe: the d09da34 validate-branch call and a resolve without the flag are both reported', () => {
    const files = shippedForkFiles()
    const wounded: ForkFiles = {
      ...files,
      validateBranch: '6. fetch PR details via `gh pr view {number} --json baseRefName`; use `baseRefName` as `base_branch`\n',
      resolve: files.resolve.split('`fork_no_push`').join('`something_else`'),
    }
    const found = collectMissingForkPreflight(wounded)
    expect(found).toContain(`pr/validate-branch.md: missing ${FORK_PR_FIELDS}`)
    expect(found).toContain('pr/validate-branch.md: missing ' + FORK_REASON)
    for (const site of ['Step 0b', 'Phase 7', 'Phase 8', 'Step 9b-1']) {
      expect(found).toContain(`/resolve ${site}: missing \`fork_no_push\``)
    }
  })
})
