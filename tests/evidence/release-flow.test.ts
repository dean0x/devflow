/**
 * tests/evidence/release-flow.test.ts
 *
 * /release's traceability flow (SDLC-evidence PR5, #364, phase P2), read out of
 * the built command and agent rather than restated here.
 *
 *   AC-7  The Phase 5 classifier is TOTAL over the gather outcomes: every value
 *         of the status domain git.md DECLARES × every TRACE-header state × an
 *         untraced count of zero or more lands on at least one arm, on exactly
 *         one when the header is sound and nothing is untraced, and every unknown
 *         — a status outside the declared five included — lands on arm 1
 *         (a gate that reaches its permissive verdict by exhaustion fails
 *         open). A `--dry-run` never asks and leaves no checkpoint to resume;
 *         a real release shows the untraced and exempt commits before it asks.
 *   AC-8  `## Traceability exceptions` renders with the evidence-asks reference's
 *         login, time and reason rules copied BYTE-IDENTICALLY (release imports
 *         only `evidence_policy()`, so these rules are kept by hand); it is
 *         persisted in the checkpoint; create-release
 *         appends it last, where the notes cap never drops it; and with nothing
 *         asked, exempt commits still reach it (D3).
 *
 * The classifier is not re-implemented from memory: its arms are parsed from
 * the compiled release command and its status domain from git.md, so either file drifting moves
 * the model with it — and the known-bad probes drive the same parser with a
 * seeded arm deleted.
 */

import { describe, it, expect, afterEach } from 'vitest'

import { commandReferenceSections, compiledBuilds, countOf, gitOperationReferenceCorpus, readAgentReference, requireDistFile, resolveCurationOffSource, seedOnce } from '../helpers.js'
import { scratchRelease, statedCommand, type ScratchRelease } from './scratch-release-repo.js'

const release = (): string => requireDistFile('release.md')
/** The Git operations' text: each operation's one reference (GitHub), joined (D-OP-ONE-REF). */
const gitMd = (): string => gitOperationReferenceCorpus().map(entry => entry.content).join('\n')

/** An operation's section of the joined references, from its heading to the next operation's. */
function opSection(git: string, op: string): string {
  const start = git.indexOf(`## Operation: ${op}`)
  if (start === -1) throw new Error(`the Git operation references: no ${op} operation`)
  const next = git.indexOf('\n## Operation:', start + 1)
  return next === -1 ? git.slice(start) : git.slice(start, next)
}

// ---------------------------------------------------------------------------
// AC-7 — the classifier, parsed
// ---------------------------------------------------------------------------

/** The gather Output's declared status keywords, in order (READY, PARTIAL, …). */
export function collectDeclaredStatuses(git: string): string[] {
  const line = opSection(git, 'gather-release-evidence').split('\n').find(l => l.startsWith('### Status: '))
  if (line === undefined) return []
  return line.slice('### Status: '.length).split(' | ').map(v => v.split(' ')[0])
}

/** Header states a gather can hand /release. Only `ok` carries a trustworthy count. */
const HEADER_STATES = ['ok', 'absent', 'sum-mismatch', 'bound:hit'] as const
type HeaderState = (typeof HEADER_STATES)[number]

/** How arm 1 must spell each unknown-coverage header state. */
const HEADER_PHRASES: Readonly<Record<Exclude<HeaderState, 'ok'>, RegExp>> = {
  absent: /no `TRACE` line/,
  'sum-mismatch': /the sum does not hold/,
  'bound:hit': /`bound:hit`/,
}

/**
 * Arm 1's catch-all for a status outside the declared domain. The gather is prose
 * an agent executes, so a value nobody declared (its own fallback's `THROTTLED`, a
 * habitual `COMPLETE`) can still arrive — and without this clause it would match no
 * arm, and /release would reach its confirm without asking.
 */
const UNDECLARED_PHRASE = /a status that is none of the five/

/** A status outside the declared domain that a drifted gather could emit. */
const UNDECLARED_STATUS = 'THROTTLED'

interface Classifier {
  /** The four numbered arm lines, by label. */
  readonly arms: ReadonlyArray<{ readonly label: string; readonly line: string }>
  classify(status: string, header: HeaderState, untraced: number): string[]
}

/** The numbered arm lines under the `**Traceability**` step, up to the ask. */
export function collectArmLines(text: string): Array<{ label: string; line: string }> {
  const lines = text.split('\n')
  const start = lines.findIndex(l => l.startsWith('**Traceability**'))
  if (start === -1) return []
  const out: Array<{ label: string; line: string }> = []
  for (let i = start + 1; i < lines.length && !lines[i].startsWith('Arm '); i++) {
    const m = lines[i].match(/^\d\. \*\*([^*]+)\*\* — /)
    if (m) out.push({ label: m[1], line: lines[i] })
  }
  return out
}

/**
 * Named collector: the classifier release.md states, as a model. Each arm's
 * statuses are the declared values it names in backticks; arm 1's header states
 * are the ones it names, and it takes an undeclared status only when it carries
 * UNDECLARED_PHRASE; arm 2 fires on a positive count it can read; the clean arm
 * needs zero untraced and, when it says so, no arm above.
 */
export function parseClassifier(text: string, domain: readonly string[]): Classifier {
  const arms = collectArmLines(text)
  const find = (label: string): string => arms.find(a => a.label === label)?.line ?? ''
  const named = (line: string): string[] => domain.filter(s => line.includes(`\`${s}\``))
  const unknown = find('Coverage unknown')
  const untracedArm = find('Untraced')
  const partial = find('Partial')
  const clean = find('Clean')
  const unknownHeaders = (Object.keys(HEADER_PHRASES) as Array<Exclude<HeaderState, 'ok'>>)
    .filter(h => HEADER_PHRASES[h].test(unknown))
  const takesUndeclared = UNDECLARED_PHRASE.test(unknown)
  return {
    arms,
    classify(status, header, untraced) {
      const hit: string[] = []
      const readable = header === 'ok' || header === 'bound:hit' || header === 'sum-mismatch'
      const undeclared = takesUndeclared && !domain.includes(status)
      if ((header !== 'ok' && unknownHeaders.includes(header)) || named(unknown).includes(status) || undeclared) hit.push('Coverage unknown')
      if (/\*u\* > 0/.test(untracedArm) && readable && untraced > 0) hit.push('Untraced')
      if (named(partial).includes(status)) hit.push('Partial')
      const noneAbove = /no arm above/.test(clean) ? hit.length === 0 : true
      if (named(clean).includes(status) && /\*u\* = 0/.test(clean) && untraced === 0 && noneAbove) hit.push('Clean')
      return hit
    },
  }
}

/**
 * Named collector: every classifier gap over the full outcome grid, as report
 * lines. The grid is the declared domain plus UNDECLARED_STATUS, which must land
 * on arm 1 like any other unknown.
 */
export function collectClassifierGaps(model: Classifier, domain: readonly string[]): string[] {
  const gaps: string[] = []
  for (const status of new Set([...domain, UNDECLARED_STATUS])) {
    const declared = domain.includes(status)
    for (const header of HEADER_STATES) {
      for (const untraced of [0, 3]) {
        const hit = model.classify(status, header, untraced)
        const at = `${status} × ${header} × u=${untraced}`
        if (hit.length === 0) gaps.push(`${at}: no arm`)
        if (header === 'ok' && untraced === 0 && hit.length > 1) gaps.push(`${at}: ${hit.join(' + ')} (must be exactly one)`)
        if ((header !== 'ok' || status === 'INDETERMINATE' || !declared) && !hit.includes('Coverage unknown')) gaps.push(`${at}: unknown coverage misses arm 1`)
        if (hit.includes('Clean') && (header !== 'ok' || untraced > 0 || status !== 'READY')) gaps.push(`${at}: Clean without a sound, fully traced READY`)
      }
    }
  }
  return gaps
}

describe('AC-7: the Phase 5 classifier is total over the declared gather outcomes', () => {
  const domain = collectDeclaredStatuses(gitMd())

  it('reads the five-value domain from git.md and the four arms from release.md', () => {
    expect(domain).toEqual(['READY', 'PARTIAL', 'TRUNCATED', 'DEGRADED', 'INDETERMINATE'])
    expect(collectArmLines(release()).map(a => a.label)).toEqual(['Coverage unknown', 'Untraced', 'Partial', 'Clean'])
  })

  it('every outcome lands on an arm, exactly one when sound and fully traced, and unknown ⇒ arm 1', () => {
    expect(collectClassifierGaps(parseClassifier(release(), domain), domain)).toEqual([])
  })

  it('arms 1 and 2 ask, arm 3 only warns, and the ask has exactly two outcomes', () => {
    const text = release()
    const lines = text.split('\n')
    expect(collectArmLines(text).find(a => a.label === 'Partial')?.line).toContain('never blocks on its own')
    const ask = lines.findIndex(l => l.startsWith('Arm 1 or 2 ⇒ ask once, via AskUserQuestion'))
    expect(ask, 'the ask line').toBeGreaterThan(-1)
    expect(lines[ask]).toContain('with exactly two options')
    expect(lines[ask + 1]).toMatch(/^- \*\*Record\*\* — .*ask once more, then halt/)
    expect(lines[ask + 2]).toMatch(/^- \*\*Halt\*\* — stop now: nothing has been committed, tagged or published\.$/)
    expect(lines[ask + 1]).toContain('`.release/.progress.json`')
  })

  it('a dry run gathers, reports the arms and never asks: it halts before the ask exists', () => {
    const lines = release().split('\n')
    const gather = lines.findIndex(l => l.startsWith('**Gather release evidence**'))
    const dryRun = lines.findIndex((l, i) => i > gather && l.startsWith('`--dry-run`:'))
    const traceability = lines.findIndex(l => l.startsWith('**Traceability**'))
    const ask = lines.findIndex(l => l.includes('AskUserQuestion') && l.startsWith('Arm 1 or 2'))
    expect(gather).toBeGreaterThan(-1)
    expect(gather < dryRun && dryRun < traceability && traceability < ask, 'gather → dry-run halt → classify → ask').toBe(true)
    expect(collectDryRunAsks(lines[dryRun])).toEqual([])
    expect(lines[dryRun]).toContain('traceability arms')
  })

  it('known-bad probes: a status dropped from an arm, and bound:hit dropped from arm 1, are reported', () => {
    const text = release()
    const noTruncated = text.replace('`PARTIAL`, `TRUNCATED` or `DEGRADED`: warn', '`PARTIAL` or `DEGRADED`: warn')
    expect(noTruncated, 'the seed must land').not.toBe(text)
    expect(collectClassifierGaps(parseClassifier(noTruncated, domain), domain)).toContain('TRUNCATED × ok × u=0: no arm')
    const noBound = text.replace('the sum does not hold, `bound:hit`, status', 'the sum does not hold, status')
    expect(noBound, 'the seed must land').not.toBe(text)
    expect(collectClassifierGaps(parseClassifier(noBound, domain), domain)).toContain('READY × bound:hit × u=0: unknown coverage misses arm 1')
    // …and a sixth declared status nobody classifies is a gap, not a pass: the
    // catch-all is for values nobody declared, never a substitute for an arm.
    expect(collectClassifierGaps(parseClassifier(text, [...domain, 'COMPLETE']), [...domain, 'COMPLETE'])).toContain('COMPLETE × ok × u=0: no arm')
  })

  it('known-bad probe: without arm 1\'s catch-all, an undeclared status lands on no arm and /release proceeds unasked', () => {
    const text = release()
    expect(collectArmLines(text).find(a => a.label === 'Coverage unknown')?.line).toMatch(UNDECLARED_PHRASE)
    const noCatchAll = text.replace(', or a status that is none of the five.', '.')
    expect(noCatchAll, 'the seed must land').not.toBe(text)
    const gaps = collectClassifierGaps(parseClassifier(noCatchAll, domain), domain)
    expect(gaps).toContain(`${UNDECLARED_STATUS} × ok × u=0: no arm`)
    expect(gaps).toContain(`${UNDECLARED_STATUS} × ok × u=0: unknown coverage misses arm 1`)
  })
})

/** Named collector: the ways a `--dry-run` line could ask — naming the ask tool, or not saying it never asks. */
export function collectDryRunAsks(line: string): string[] {
  const out: string[] = []
  if (/AskUserQuestion/.test(line)) out.push('names AskUserQuestion')
  if (!/never ask/.test(line)) out.push('does not say it never asks')
  if (!/halt after this phase/.test(line)) out.push('does not halt after Phase 4')
  return out
}

describe('AC-7: known-bad probe — a dry run that asks is reported', () => {
  it('the collector reports an asking dry run and clears the shipped one', () => {
    expect(collectDryRunAsks('`--dry-run`: report the arms and ask via AskUserQuestion, then **halt after this phase**.'))
      .toEqual(['names AskUserQuestion', 'does not say it never asks'])
  })
})

/**
 * Named collector: Phase 4 lines that write the resume checkpoint without
 * excluding a dry run. A dry run's checkpoint is offered as an interrupted release
 * on the next run, and a Resume reuses the evidence traced at the dry run's HEAD:
 * a commit landed since would be neither traced nor listed.
 */
export function collectDryRunCheckpointWrites(text: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex(l => l.startsWith('### Phase 4'))
  const end = lines.findIndex((l, i) => i > start && l.startsWith('### Phase 5'))
  if (start === -1 || end === -1) return ['Phase 4 not found']
  return lines.slice(start, end)
    .filter(l => l.includes('`.release/.progress.json`') && /\bwrite\b/i.test(l) && !l.includes('Unless `DRY_RUN` is true'))
}

describe('AC-7: a dry run leaves no checkpoint to resume', () => {
  it('Phase 4 writes the checkpoint only on a real release', () => {
    const text = release()
    expect(text, 'the checkpoint line must exist, or this arm clears nothing').toContain(
      'Unless `DRY_RUN` is true, write `.release/.progress.json` checkpoint',
    )
    expect(collectDryRunCheckpointWrites(text)).toEqual([])
  })

  it('known-bad probe: an unconditional checkpoint write in Phase 4 is reported', () => {
    const seeded = '### Phase 4\nWrite `.release/.progress.json` checkpoint, with RELEASE_EVIDENCE when it was gathered.\n### Phase 5'
    expect(collectDryRunCheckpointWrites(seeded)).toHaveLength(1)
  })
})

/**
 * The real-release listing that precedes the attestation ask. A `--dry-run` lists
 * the untraced and exempt commits, but it never asks; the release that DOES ask
 * must show the same commits first, or the user attests to a count they never saw.
 */
const ATTESTATION_LISTING = 'Arm 1 or 2 ⇒ first show the attestation list'

/** The ask the listing must precede. */
const ATTESTATION_ASK = 'Arm 1 or 2 ⇒ ask once, via AskUserQuestion'

/** What the listing must name: the untraced lines' SHA and author, their bound and overflow, and the exempt counts and SHAs. */
const LISTING_TERMS = ['`### TRACE_MAP`', '`untraced`', '`<sha12>`', 'author', '≤100', '`…and <n> more`', 'exempt kind\'s count', 'every listed exempt SHA']

/** Named collector: how the attestation listing fails to show what the ask attests to, before it asks. */
export function collectAttestationListingDefects(text: string): string[] {
  const lines = text.split('\n')
  const traceability = lines.findIndex(l => l.startsWith('**Traceability**'))
  const listing = lines.findIndex(l => l.startsWith(ATTESTATION_LISTING))
  const ask = lines.findIndex(l => l.startsWith(ATTESTATION_ASK))
  if (listing === -1) return ['no attestation listing']
  if (ask === -1) return ['no attestation ask']
  const defects = LISTING_TERMS.filter(term => !lines[listing].includes(term)).map(term => `listing omits ${term}`)
  if (!(traceability < listing && listing < ask)) defects.push('listing does not precede the ask')
  else if (lines.slice(listing + 1, ask).some(l => l.trim() !== '')) defects.push('listing is not directly before the ask')
  if (/DRY_RUN|--dry-run/.test(lines[listing])) defects.push('listing is gated on a dry run')
  return defects
}

describe('AC-7: a real release shows the untraced and exempt commits before it asks', () => {
  it('the listing names every untraced SHA and author, the overflow and the exempt commits, directly before the ask', () => {
    expect(collectAttestationListingDefects(release())).toEqual([])
  })

  it('known-bad probes: a missing listing, one moved after the ask, and one dropping the overflow line are reported', () => {
    const text = release()
    const lines = text.split('\n')
    const listing = lines.findIndex(l => l.startsWith(ATTESTATION_LISTING))
    expect(listing, 'the listing line').toBeGreaterThan(-1)
    const without = [...lines.slice(0, listing), ...lines.slice(listing + 1)]
    expect(collectAttestationListingDefects(without.join('\n'))).toEqual(['no attestation listing'])
    const halt = without.findIndex(l => l.startsWith('- **Halt** —'))
    const after = [...without.slice(0, halt + 1), lines[listing], ...without.slice(halt + 1)]
    expect(collectAttestationListingDefects(after.join('\n'))).toContain('listing does not precede the ask')
    const noOverflow = text.replace(', the `…and <n> more` line', ', the overflow line')
    expect(noOverflow, 'the seed must land').not.toBe(text)
    expect(collectAttestationListingDefects(noOverflow)).toEqual(['listing omits `…and <n> more`'])
  })
})

// ---------------------------------------------------------------------------
// AC-8 — the exceptions block, its rendering rules and its sink
// ---------------------------------------------------------------------------

/** D-CMD-REF-HAND: the hand-authored reference /implement reads; its `## Exception grammar` section is the rendering authority. */
const GRAMMAR_REFERENCE = 'commands/implement-evidence-asks.md'

/** The three rendering bullets of the evidence-asks reference's exception grammar, as written. */
function renderingBullets(): string[] {
  const grammar = commandReferenceSections(readAgentReference(GRAMMAR_REFERENCE)).find(sec => sec.heading === 'Exception grammar')
  if (grammar === undefined) throw new Error(`${GRAMMAR_REFERENCE}: no \`## Exception grammar\` section`)
  return grammar.body.split('\n')
    .filter(l => l.startsWith('- `@<login>`') || l.startsWith('- `<utc>`') || l.startsWith('- `<reason>`'))
}

/** Named collector: each bullet a text does not hold exactly once. */
export function collectRenderingDrift(text: string, bullets: readonly string[]): string[] {
  return bullets
    .map(b => ({ b, n: text.split('\n').filter(l => l === b).length }))
    .filter(({ n }) => n !== 1)
    .map(({ b, n }) => `${b.slice(0, 40)}… held ${n} times (expected 1)`)
}

/**
 * The Phase 5 rule for a trace that asks nothing yet lists exempt commits (arms 3
 * and 4 only). Both exemption fields are self-asserted, so the D3 mitigation is
 * that exempt SHAs reach the release notes — on every path, not only on Record.
 */
const NO_ASK_EXEMPT_RULE = 'No ask, but the trace lists an exempt commit ⇒'

/** Named collector: what the no-ask exempt rule owes and does not state. */
export function collectHiddenExemptions(text: string): string[] {
  const line = text.split('\n').find(l => l.startsWith(NO_ASK_EXEMPT_RULE))
  if (line === undefined) return ['no-ask exempt rule missing']
  return ['`TRACEABILITY_EXCEPTIONS`', 'the `Exempt` line', '`.release/.progress.json`', 'never hidden']
    .filter(term => !line.includes(term))
    .map(term => `no-ask exempt rule omits ${term}`)
}

/** The fenced `## Traceability exceptions` template in release.md, line by line. */
function exceptionsTemplate(text: string): string[] {
  const lines = text.split('\n')
  const start = lines.indexOf('## Traceability exceptions')
  if (start === -1) return []
  const end = lines.indexOf('```', start)
  return lines.slice(start, end === -1 ? lines.length : end)
}

const EXEMPT_LINE = 'Exempt (not attested):'

/**
 * Named collector: what keeps the `Exempt` line from rendering as a lazy
 * continuation of the last bullet. Markdown folds a paragraph line that follows a
 * list item with no blank line between them into that item.
 */
export function collectLazyExemptLine(text: string): string[] {
  const template = exceptionsTemplate(text)
  const exempt = template.findIndex(l => l.startsWith(EXEMPT_LINE))
  if (exempt === -1) return ['the template has no Exempt line']
  const found: string[] = []
  if (template[exempt - 1] !== '') found.push('no blank line before the Exempt line')
  if (!template[exempt - 2]?.startsWith('- ')) found.push('the line before the blank line is not a bullet')
  if (!text.includes('A blank line separates the last bullet from the `Exempt` line')) found.push('the prose does not state the blank-line rule')
  return found
}

describe('AC-8: `## Traceability exceptions` — rendering, persistence and sink', () => {
  it('the three rendering bullets are copied byte-identically from the reference into release.md', () => {
    const bullets = renderingBullets()
    expect(bullets, 'the login, time and reason bullets').toHaveLength(3)
    expect(collectRenderingDrift(readAgentReference(GRAMMAR_REFERENCE), bullets), 'the reference holds each once').toEqual([])
    expect(collectRenderingDrift(release(), bullets), 'release.md, hand-kept').toEqual([])
    expect(
      collectRenderingDrift(requireDistFile('implement.md'), bullets).length,
      'the compiled /implement holds none: the grammar is read on demand, not inlined',
    ).toBe(bullets.length)
  })

  it('the block has two closed kinds, four coverage causes, the exempt line and no subject', () => {
    const template = exceptionsTemplate(release())
    expect(template[0]).toBe('## Traceability exceptions')
    expect(template.slice(1).filter(l => l !== '').map(l => l.match(/^- `([a-z]+)`/)?.[1] ?? l.split(' ')[0])).toEqual(['untraced', 'coverage', 'Exempt'])
    expect(template[1]).toBe('- `untraced` <sha12> (<author>) self-attested by @<login> at <utc>: <reason>')
    const causes = template[2].match(/<([a-z|-]+)>/)?.[1].split('|')
    expect(causes).toEqual(['bound-hit', 'trace-unavailable', 'gather-indeterminate', 'untraced-beyond-list'])
    const mapping = release().split('\n').find(l => l.startsWith('- One `untraced` line per listed untraced commit'))
    for (const cause of causes!) expect(mapping, `${cause} must be mapped`).toContain(`\`${cause}\``)
    expect(release()).toContain('no commit subject is ever written into it')
    expect(template.join('\n')).not.toMatch(/<subject>/)
  })

  it('a blank line sets the Exempt line apart from the last bullet, so it renders as its own paragraph', () => {
    expect(collectLazyExemptLine(release())).toEqual([])
  })

  it('known-bad probe: a template with the Exempt line against the last bullet, or no stated rule, is reported', () => {
    const text = release()
    const glued = text.replace(`\n\n${EXEMPT_LINE}`, `\n${EXEMPT_LINE}`)
    expect(glued, 'the seed must land').not.toBe(text)
    expect(collectLazyExemptLine(glued)).toEqual(['no blank line before the Exempt line'])
    const unstated = text.replace('A blank line separates the last bullet from the `Exempt` line', 'The Exempt line follows')
    expect(unstated, 'the seed must land').not.toBe(text)
    expect(collectLazyExemptLine(unstated)).toEqual(['the prose does not state the blank-line rule'])
  })

  it('it is checkpointed, and passed to create-release as TRACEABILITY_EXCEPTIONS whenever either rule composes it', () => {
    const text = release()
    const lines = text.split('\n')
    const step4 = lines.find(l => l.startsWith('4. **Tag and GitHub Release**'))
    expect(step4).toContain('plus `TRACEABILITY_EXCEPTIONS` if composed')
    expect(step4).toContain('`SHIPPED_SECTION`, and `SHIPPED_GRAMMAR` from RELEASE_EVIDENCE')
    const completion = lines.find(l => l.startsWith('- GitHub Release created with release notes'))
    expect(completion).toContain('`## Traceability exceptions` last, when composed (Record, or the no-ask exempt rule)')
    // "when recorded" names only Record, so the exempt-only block the no-ask rule
    // composes would never reach create-release (D3).
    expect(text).not.toContain('when recorded')
    expect(text).toContain('Compose `TRACEABILITY_EXCEPTIONS` below and add it to `.release/.progress.json`.')
  })

  it('with nothing asked, an exempt commit is still printed (D3: exempt SHAs are printed, never hidden)', () => {
    const text = release()
    expect(collectHiddenExemptions(text)).toEqual([])
    const lines = text.split('\n')
    const rule = lines.findIndex(l => l.startsWith(NO_ASK_EXEMPT_RULE))
    const traceability = lines.findIndex(l => l.startsWith('**Traceability**'))
    const confirm = lines.findIndex(l => l.startsWith('Confirm with user via AskUserQuestion'))
    expect(traceability < rule && rule < confirm, 'the rule sits in Phase 5, before the confirm').toBe(true)
  })

  it('known-bad probe: a release.md with no no-ask exempt rule, or one that drops the notes, is reported', () => {
    const text = release()
    const line = text.split('\n').find(l => l.startsWith(NO_ASK_EXEMPT_RULE))!
    expect(collectHiddenExemptions(text.replace(line, ''))).toEqual(['no-ask exempt rule missing'])
    expect(collectHiddenExemptions(text.replace(line, line.replace('`TRACEABILITY_EXCEPTIONS`', 'the report'))))
      .toEqual(['no-ask exempt rule omits `TRACEABILITY_EXCEPTIONS`'])
  })

  it('known-bad probe: a one-character drift in release.md\'s reason bullet is reported', () => {
    const bullets = renderingBullets()
    const drifted = release().replace('keep the first 200 characters', 'keep the first 300 characters')
    expect(drifted, 'the seed must land').not.toBe(release())
    expect(collectRenderingDrift(drifted, bullets)).toHaveLength(1)
  })
})

const EXCEPTIONS_BULLET = '   - If `TRACEABILITY_EXCEPTIONS` provided:'
const CAP_BULLET = '   - Cap the composed body at 60000 characters'

/** The create-release step-5 bullets that must appear in this order. */
const NOTES_ORDER: readonly string[] = [
  '   - Start with `CHANGELOG_CONTENT`',
  '   - If `COMMIT_LIST` provided:',
  '   - If `SHIPPED_SECTION` is present',
  `${EXCEPTIONS_BULLET} append it verbatim, last; the cap below never drops it`,
  CAP_BULLET,
]

/** Named collector: order defects among create-release's step-5 bullets. */
export function collectNotesOrderDefects(section: string): string[] {
  const lines = section.split('\n')
  const at = NOTES_ORDER.map(prefix => lines.findIndex(l => l.startsWith(prefix)))
  const defects = NOTES_ORDER.filter((_, i) => at[i] === -1).map(p => `missing: ${p.trim()}`)
  for (let i = 1; i < at.length; i++) {
    if (at[i] !== -1 && at[i - 1] !== -1 && at[i] !== at[i - 1] + 1) defects.push(`not adjacent after: ${NOTES_ORDER[i - 1].trim()}`)
  }
  return defects
}

describe('AC-8: create-release appends the exceptions last, where the cap never drops them', () => {
  const section = opSection(gitMd(), 'create-release')

  it('declares the optional input', () => {
    expect(section.split('\n').find(l => l.startsWith('**Input:**'))).toContain('`TRACEABILITY_EXCEPTIONS` (optional)')
  })

  it('exceptions follow shipped issues, and the cap drops only `## Commits`', () => {
    expect(collectNotesOrderDefects(section)).toEqual([])
    const cap = section.split('\n').find(l => l.startsWith(CAP_BULLET))
    expect(cap).toContain('drop the `## Commits` section first')
    expect(cap).not.toMatch(/Traceability|EXCEPTIONS/)
  })

  it('known-bad probe: the bullet moved below the cap is reported', () => {
    const lines = section.split('\n')
    const i = lines.findIndex(l => l.startsWith(EXCEPTIONS_BULLET))
    expect(i).toBeGreaterThan(0)
    const moved = [...lines.slice(0, i), lines[i + 1], lines[i], ...lines.slice(i + 2)].join('\n')
    expect(collectNotesOrderDefects(moved).length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// S2 (#376) — notes still over the cap once `## Commits` is gone
// ---------------------------------------------------------------------------

/** What step 5's cap must say after the commit-list drop: which section is cut, where, and the note. */
const CAP_CUT_TERMS: readonly string[] = ['cut only `CHANGELOG_CONTENT`', 'at a line boundary', '`…truncated`']

/** Step 6's re-check: the scrub can lengthen the notes, so the cap is applied again before the release exists. */
const CAP_RECHECK = 'Re-apply step 5\'s cap'

/**
 * Named collector: how create-release fails to cut oversized notes at a line
 * boundary with a note, after the commit-list drop, and to re-apply the cap
 * between step 6's scrub and the release create.
 */
export function collectNotesCapDefects(section: string): string[] {
  const lines = section.split('\n')
  const cap = lines.find(l => l.startsWith(CAP_BULLET))
  if (cap === undefined) return ['no cap bullet']
  const defects = CAP_CUT_TERMS.filter(term => !cap.includes(term)).map(term => `cap omits ${term}`)
  const drop = cap.indexOf('drop the `## Commits` section first')
  const cut = cap.indexOf(CAP_CUT_TERMS[0])
  if (drop !== -1 && cut !== -1 && cut < drop) defects.push('the cut comes before the commit-list drop')
  if (cap.includes('65536')) defects.push('cap restates a host limit')
  const step6 = lines.find(l => l.startsWith('6. ')) ?? ''
  const scrub = step6.indexOf('Comment-sink scrub (D11)')
  const recheck = step6.indexOf(CAP_RECHECK)
  const create = step6.indexOf('gh release create')
  if (!(scrub !== -1 && scrub < recheck && recheck < create)) defects.push('step 6 does not re-apply the cap between the scrub and the release create')
  return defects
}

describe('S2: oversized release notes are cut at a line boundary, with a note', () => {
  const section = opSection(gitMd(), 'create-release')

  it('after `## Commits` goes, only CHANGELOG_CONTENT is cut, at a line boundary, ending `…truncated`; step 6 re-caps after its scrub', () => {
    expect(collectNotesCapDefects(section)).toEqual([])
  })

  it('known-bad probes: a mid-line cut, a missing note, the old host limit and a missing re-cap are each reported', () => {
    const lines = section.split('\n')
    const cap = lines.find(l => l.startsWith(CAP_BULLET))!
    const step6 = lines.find(l => l.startsWith('6. '))!
    const seed = (from: string, to: string, what: string): string => {
      const seeded = section.replace(from, to)
      expect(seeded, `the ${what} seed must land`).not.toBe(section)
      return seeded
    }
    expect(collectNotesCapDefects(seed(cap, cap.replace(', at a line boundary', ''), 'mid-line'))).toEqual(['cap omits at a line boundary'])
    expect(collectNotesCapDefects(seed(cap, cap.replace('`…truncated`', 'nothing'), 'note'))).toEqual(['cap omits `…truncated`'])
    expect(collectNotesCapDefects(seed(cap, `${cap} (GitHub's limit is 65536)`, 'host-limit'))).toEqual(['cap restates a host limit'])
    expect(collectNotesCapDefects(seed(step6, step6.replace(CAP_RECHECK, 'Keep step 5\'s cap'), 're-cap')))
      .toEqual(['step 6 does not re-apply the cap between the scrub and the release create'])
    expect(collectNotesCapDefects('no create-release here')).toEqual(['no cap bullet'])
  })
})

// ---------------------------------------------------------------------------
// A Validate report without PASS halts the release
// ---------------------------------------------------------------------------

/** The Error Handling line that stops /release on a Validate report: any Status but PASS, or none, halts. */
const VALIDATE_HALT = '- Validate agent reports no PASS: halt, report failures, do not proceed'

/** The old line. It stopped /release only on a failed build or test, so a BLOCKED report, or one with no Status, did not stop it. */
const VALIDATE_HALT_FAILS_ONLY = '- Validate agent fails (build/test): halt, report failures, do not proceed'

/** The `## Error Handling` section: its heading to the next `## ` heading, or to the end. '' when there is none. */
function errorHandlingSection(text: string): string {
  const lines = text.split('\n')
  const start = lines.indexOf('## Error Handling')
  if (start === -1) return ''
  const next = lines.findIndex((line, i) => i > start && line.startsWith('## '))
  return lines.slice(start, next === -1 ? undefined : next).join('\n')
}

/** Named collector: how a /release build lets a Validate report without PASS go on. */
export function collectValidateHaltDefects(text: string): string[] {
  const section = errorHandlingSection(text)
  if (section === '') return ['no Error Handling section']
  const out: string[] = []
  if (countOf(section, VALIDATE_HALT) !== 1) out.push('Error Handling lacks the Validate no-PASS halt, once')
  if (section.includes('Validate agent fails')) out.push('Error Handling halts only on a failed Validate')
  return out
}

const releaseOff = resolveCurationOffSource('commands', 'release')
if (releaseOff === null) throw new Error('dist/curation-off/commands/release.md is absent: run `npm run build:mds`')

const RELEASE_BUILDS: ReadonlyArray<{ readonly label: string; readonly text: string }> = [
  { label: 'curation on', text: release() },
  { label: 'curation off', text: releaseOff },
]

describe('A Validate report without PASS halts the release', () => {
  it.each(RELEASE_BUILDS)('$label: Error Handling halts on any Validate report that is not PASS', ({ text }) => {
    expect(errorHandlingSection(text), 'the section is read').toContain('Validate')
    expect(collectValidateHaltDefects(text)).toEqual([])
  })

  it.each(RELEASE_BUILDS)('$label: known-bad probes: a dropped halt line, and the old halt on a failed Validate only, are reported', ({ text }) => {
    expect(collectValidateHaltDefects(seedOnce(text, `${VALIDATE_HALT}\n`, ''))).toEqual(['Error Handling lacks the Validate no-PASS halt, once'])
    expect(collectValidateHaltDefects(seedOnce(text, VALIDATE_HALT, VALIDATE_HALT_FAILS_ONLY)))
      .toEqual(['Error Handling lacks the Validate no-PASS halt, once', 'Error Handling halts only on a failed Validate'])
    expect(collectValidateHaltDefects(seedOnce(text, '## Error Handling', '## Failure Handling'))).toEqual(['no Error Handling section'])
  })
})

// ---------------------------------------------------------------------------
// The release commit is pushed before the tag, and a Resume repeats no step
// ---------------------------------------------------------------------------

/** One rule of the release flow: the line that states it (by its start) and what that line must say. */
interface FlowRule {
  readonly rule: string
  readonly line: string
  readonly says: readonly string[]
}

const FLOW_RULES: readonly FlowRule[] = [
  { rule: 'version form', line: '- `VERSION`', says: ['A VERSION from any source', 'else stop, change nothing', 'pre-releases are not supported'] },
  { rule: 'version form in Phase 4', line: 'Check the `VERSION` form', says: ['(Input)'] },
  { rule: 'continuation', line: '**Continuation detection**', says: ['`.release/.progress.json` exists', 'references/commands/release-resume.md', 'with the Read tool', 'If the Read fails, stop'] },
  { rule: 'checkpoint write', line: 'Unless `DRY_RUN` is true, write', says: ['with `VERSION`', 'Before each write', '`git check-ignore -q .release/.progress.json`', 'check again', 'stop'] },
  { rule: 'plan confirmed', line: 'Confirm with user via AskUserQuestion', says: ['mark Phase 5 done'] },
  { rule: 'workflow named by the config', line: 'Map RELEASE_SIGNALS', says: ['Publish names the workflow that makes the GitHub release'] },
  { rule: 'clean tree', line: '- Clean working directory', says: ["`git status --porcelain -- ':(top,exclude).release/'` prints nothing"] },
  { rule: 'tag check', line: '- Tag does not already exist', says: ['(not on Resume)'] },
  { rule: 'custom checks', line: '- Custom checks from RELEASE_CONFIG', says: ['except a clean-tree check'] },
  { rule: 'confirm', line: '"Ready to release v{VERSION}', says: ['push the branch', 'pull request'] },
  { rule: 'checkpoints', line: 'Sequential execution', says: ['Mark each step done in `.release/.progress.json`'] },
  { rule: 'release commit', line: '3. **Release commit**', says: ['`git add -- {version files} {changelog} .release/RELEASE-FLOW.md .release/.gitignore`', 'nothing else from `.release/`', '`git switch -c chore/release-v{VERSION}`', '`RELEASE_SHA`', '`.release/.progress.json`'] },
  { rule: 'push', line: '3b. **Push the branch**', says: ['`git merge-base --is-ancestor {RELEASE_SHA} HEAD`', '`git push -u origin HEAD`', 'never force', 'stop before the tag', 'no tag, no release', 'follow **Refused push** in `release-resume.md`'] },
  { rule: 'pull request', line: '   By pull request:', says: ['`OPERATION: ensure-pr-ready`', '`COMMIT_UNCOMMITTED: false`', 'BLOCKED or no PR ⇒ stop', 'run /devflow:release again', '**stop**'] },
  { rule: 'create-release inputs', line: '4. **Tag and GitHub Release**', says: ['`RELEASE_SHA`', '`CHANGELOG_CONTENT`', '`RELEASE_WORKFLOW`'] },
  { rule: 'not in the release', line: '   Show the user', says: ['each part', 'not in the release'] },
  { rule: 'release did not appear', line: '   `release did not appear`', says: ['step 4 is not done', 'keep the checkpoint', 'name the workflow', 'run /devflow:release again', '**stop**'] },
]

/** Named collector: each release rule a build does not state on its own line. */
export function collectFlowDefects(text: string): string[] {
  const lines = text.split('\n')
  return FLOW_RULES.flatMap(({ rule, line, says }) => {
    const found = lines.find(l => l.startsWith(line))
    if (found === undefined) return [`${rule}: no line`]
    return says.filter(s => !found.includes(s)).map(s => `${rule}: the line omits ${s}`)
  })
}

const FOUR_BUILDS = compiledBuilds('commands', 'release')

describe('the release commit is pushed before the tag, and a Resume repeats no step', () => {
  it('reads all four builds', () => {
    expect(FOUR_BUILDS.map(b => b.key).sort()).toEqual(['both-off', 'compliance-off', 'curation-off', 'on'])
  })

  it.each(FOUR_BUILDS)('$label states every rule', ({ text }) => {
    expect(collectFlowDefects(text)).toEqual([])
  })

  it.each(FOUR_BUILDS)('$label pushes between the release commit and the tag', ({ text }) => {
    const at = ['3. **Release commit**', '3b. **Push the branch**', '4. **Tag and GitHub Release**']
      .map(start => text.indexOf(`\n${start}`))
    expect(at.every(i => i > -1)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it.each(FOUR_BUILDS)('$label refuses a pre-release version in the input section, by the form the tag step takes', ({ text }) => {
    const at = text.indexOf('- `VERSION`')
    expect(at).toBeGreaterThan(-1)
    expect(at, 'before the first phase').toBeLessThan(text.indexOf('### Phase 1:'))
    const source = /A VERSION from any source must match `(\^[^`]+\$)`/.exec(text)?.[1]
    const form = new RegExp(source ?? '(?!)')
    expect(['1.5.0', '10.20.30'].filter(v => !form.test(v))).toEqual([])
    expect(['1.5.0-beta.1', '1.5.0-rc.1', '1.5.0+build', '1.5', ''].filter(v => form.test(v))).toEqual([])
  })

  it.each(FOUR_BUILDS)('$label holds no Resume rule of its own', ({ text }) => {
    expect(text).not.toContain('**Resume after a pull request**')
    expect(text).not.toContain('evidence lost on resume')
  })

  it.each(FOUR_BUILDS.filter(b => b.key === 'on' || b.key === 'curation-off'))('$label runs no back-link and no associate step when the release did not appear', ({ text }) => {
    const line = text.split('\n').find(l => l.startsWith('   `release did not appear`'))
    expect(line).toContain('run no 4b or 4c')
  })

  it('known-bad probes: a lost push line and a push that may be forced are reported', () => {
    const text = release()
    const push = text.split('\n').find(l => l.startsWith('3b. **Push the branch**'))!
    expect(collectFlowDefects(seedOnce(text, push, ''))).toEqual(['push: no line'])
    expect(collectFlowDefects(seedOnce(text, 'never force', 'force if needed'))).toEqual(['push: the line omits never force'])
  })
})

describe('the commands the release prompt states, run in a scratch repository', () => {
  let scratch: ScratchRelease | undefined
  afterEach(() => { scratch?.remove(); scratch = undefined })

  const start = (): ScratchRelease => {
    scratch = scratchRelease()
    return scratch
  }

  it('the clean-tree check ignores the paths below .release/ and nothing else', () => {
    const repo = start()
    const check = statedCommand(release(), 'git status --porcelain')
    repo.write('.release/RELEASE-FLOW.md', 'flow\n')
    repo.write('.release/.gitignore', '.progress.json\n')
    expect(repo.ok(check), 'an untracked .release/ is ignored').toBe('')
    repo.ok('git add .release/')
    repo.ok('git commit -q -m flow')
    repo.write('.release/RELEASE-FLOW.md', 'changed\n')
    expect(repo.ok(check), 'a changed file below .release/ is ignored').toBe('')
    repo.write('.releaserc', '{}\n')
    repo.write('sub/.release/file', 'x\n')
    repo.write('version.txt', '1.0.1\n')
    const dirty = repo.ok(check)
    for (const file of ['.releaserc', 'sub/', 'version.txt']) expect(dirty).toContain(file)
    expect(repo.ok(`cd sub && ${check}`), 'the same from a subdirectory').toBe(dirty)
  })

  it('a refused push fails, forces nothing and leaves the remote as it was', () => {
    const repo = start()
    const push = statedCommand(release(), 'git push -u origin')
    expect(push).not.toMatch(/--force|-f\b|\+/)
    const before = repo.ok('git ls-remote origin refs/heads/main')
    repo.write('version.txt', '1.0.1\n')
    repo.ok('git commit -q -am release')
    repo.refusePushes()
    expect(repo.sh(push).status).not.toBe(0)
    expect(repo.ok('git ls-remote origin refs/heads/main')).toBe(before)
  })

  it('a rewritten release commit fails the ancestor check, so no tag points off the branch', () => {
    const repo = start()
    const check = statedCommand(release(), 'git merge-base --is-ancestor')
    repo.write('version.txt', '1.0.1\n')
    repo.ok('git commit -q -am release')
    const sha = repo.ok('git rev-parse HEAD')
    expect(repo.sh(check.replace('{RELEASE_SHA}', sha)).status).toBe(0)
    repo.ok('git commit -q --amend -m rewritten')
    expect(repo.sh(check.replace('{RELEASE_SHA}', sha)).status).toBe(1)
  })

  const stated = (prefix: string): string => statedCommand(release(), prefix)

  it.each([
    { ignore: 'no ignore file', before: undefined },
    { ignore: 'an ignore file with no final newline', before: '.lock/' },
  ])('the flow file and $ignore: the checkpoint is ignored before the release commit, and stays out of it', ({ before }) => {
    const repo = start()
    repo.write('.release/RELEASE-FLOW.md', 'flow\n')
    if (before !== undefined) repo.write('.release/.gitignore', before)
    const check = stated('git check-ignore -q')
    expect(repo.sh(check).status).not.toBe(0)
    repo.ok(stated('printf '))
    expect(repo.sh(check).status).toBe(0)
    if (before !== undefined) expect(repo.ok('cat .release/.gitignore').split('\n')).toContain(before)
    repo.write('.release/.progress.json', '{"VERSION":"1.0.1"}\n')
    repo.write('version.txt', '1.0.1\n')
    repo.ok(stated('git add -- ').replace('{version files}', 'version.txt').replace(' {changelog}', ''))
    repo.ok('git commit -q -m "chore(release): v1.0.1"')
    expect(repo.ok('git show --name-only --format= HEAD').split('\n').sort())
      .toEqual(['.release/.gitignore', '.release/RELEASE-FLOW.md', 'version.txt'])
  })

  it('git says fetch first when the remote is ahead, and the push works after a merge', () => {
    const repo = start()
    const push = stated('git push -u origin')
    repo.ok('git commit -q --allow-empty -m other')
    repo.ok('git push -q origin main')
    repo.ok('git update-ref -d refs/remotes/origin/main')
    repo.ok('git reset -q --hard HEAD~1')
    repo.write('version.txt', '1.0.1\n')
    repo.ok('git commit -q -am "chore(release): v1.0.1"')
    const sha = repo.ok('git rev-parse HEAD')
    const refused = repo.sh(`${push} 2>&1`)
    expect(refused.status).not.toBe(0)
    expect(refused.stdout).toMatch(/fetch first|non-fast-forward/)
    repo.ok('git fetch -q origin')
    repo.ok('git merge -q --no-edit origin/main')
    repo.ok(stated('git merge-base --is-ancestor').replace('{RELEASE_SHA}', sha))
    expect(repo.sh(push).status).toBe(0)
  })

  it('a branch that takes only pull requests: the stated steps ship the release commit, and the base branch takes the merge', () => {
    const repo = start()
    const push = stated('git push -u origin')
    const step = (prefix: string): string =>
      statedCommand(resumeRef(), prefix).replaceAll('{VERSION}', '1.0.1').replaceAll('{PR_BASE}', 'main')
    repo.protectMain()
    repo.write('version.txt', '1.0.1\n')
    repo.ok('git commit -q -am "chore(release): v1.0.1"')
    const sha = repo.ok('git rev-parse HEAD')
    const refused = repo.sh(`${push} 2>&1`)
    expect(refused.status).not.toBe(0)
    expect(refused.stdout).toContain('pull request')
    expect(refused.stdout, 'no message of a remote that is ahead').not.toMatch(/fetch first|non-fast-forward/)

    repo.ok(step('git switch -c chore/release-v'))
    repo.ok(step('git branch -f '))
    expect(repo.ok('git rev-parse HEAD'), 'the release commit stays').toBe(sha)
    expect(repo.sh(push).status).toBe(0)
    expect(repo.ok('git ls-remote origin refs/heads/chore/release-v1.0.1')).toContain(sha)

    const origin = 'git --git-dir="$(git remote get-url origin)"'
    const squash = repo.ok(`${origin} -c user.name=r -c user.email=r@example.invalid commit-tree "${sha}^{tree}" -p "${sha}~1" -m squash`)
    repo.ok(`${origin} update-ref refs/heads/main ${squash}`)
    repo.ok('git switch -q main')
    expect(repo.sh('git pull -q --ff-only').status, 'the base branch takes a squash merge').toBe(0)
  })

  it('a tracked checkpoint is seen as tracked, and an untracked one is not', () => {
    const repo = start()
    const tracked = statedCommand(resumeRef(), 'git ls-files')
    repo.write('.release/.progress.json', '{}\n')
    expect(repo.ok(tracked)).toBe('')
    repo.ok('git add .release/.progress.json')
    expect(repo.ok(tracked)).toBe('.release/.progress.json')
  })

  it('a merge after a refused push keeps the ancestor check; a rebase breaks it and leaves one release commit to confirm', () => {
    const repo = start()
    repo.ok('git commit -q --allow-empty -m other')
    repo.ok('git push -q origin main')
    repo.ok('git reset -q --hard HEAD~1')
    repo.write('version.txt', '1.0.1\n')
    repo.ok('git commit -q -am "chore(release): v1.0.1"')
    const sha = repo.ok('git rev-parse HEAD')
    const check = stated('git merge-base --is-ancestor').replace('{RELEASE_SHA}', sha)
    expect(repo.sh(stated('git push -u origin')).status, 'the push is refused').not.toBe(0)

    repo.ok('git merge -q --no-edit origin/main')
    expect(repo.sh(check).status).toBe(0)

    repo.ok(`git reset -q --hard ${sha}`)
    repo.ok('git rebase -q origin/main')
    expect(repo.sh(check).status).toBe(1)
    const found = repo.ok(statedCommand(resumeRef(), 'git log --format'))
      .split('\n').filter(line => line.slice(line.indexOf(' ') + 1) === 'chore(release): v1.0.1')
    expect(found).toEqual([`${repo.ok('git rev-parse HEAD')} chore(release): v1.0.1`])
  })

  it('the step 3 commands tell a release branch and a release commit that exist from none', () => {
    const repo = start()
    const branch = statedCommand(resumeRef(), 'git rev-parse -q --verify refs/heads/').replace('{VERSION}', '1.0.1')
    const subject = statedCommand(resumeRef(), 'git log -1')
    expect(repo.sh(branch).status).not.toBe(0)
    repo.ok('git switch -q -c chore/release-v1.0.1')
    repo.ok('git commit -q --allow-empty -m "chore(release): v1.0.1"')
    repo.ok('git switch -q main')
    expect(repo.sh(branch).status).toBe(0)
    repo.ok(statedCommand(resumeRef(), 'git switch chore/').replace('{VERSION}', '1.0.1'))
    expect(repo.ok(subject)).toBe('chore(release): v1.0.1')
  })

  it('the stated detached checkout ends the gather range at the release commit, not at a later one', () => {
    const repo = start()
    repo.ok('git tag v1.0.0')
    repo.ok('git commit -q --allow-empty -m "chore(release): v1.0.1"')
    const sha = repo.ok('git rev-parse HEAD')
    repo.ok('git commit -q --allow-empty -m later')
    const range = statedCommand(opSection(gitMd(), 'gather-commit-list'), 'git log --oneline').replace('{last_tag}', 'v1.0.0')
    expect(repo.ok(range)).toContain('later')
    repo.ok(statedCommand(resumeRef(), 'git switch --detach').replace('{RELEASE_SHA}', sha))
    expect(repo.ok(range)).toContain('chore(release): v1.0.1')
    expect(repo.ok(range)).not.toContain('later')
  })
})

// ---------------------------------------------------------------------------
// The Resume rules, in the reference the command reads
// ---------------------------------------------------------------------------

const RESUME_RULES: readonly FlowRule[] = [
  { rule: 'tracked checkpoint', line: 'Run `git ls-files', says: ['counts as absent', 'tell the user'] },
  { rule: 'version', line: '- `VERSION`', says: ['`^[0-9]+\\.[0-9]+\\.[0-9]+$`', 'offer only **Restart**'] },
  { rule: 'release commit form', line: '- `RELEASE_SHA`', says: ['`^([0-9a-f]{40}|[0-9a-f]{64})$`'] },
  { rule: 'PR number', line: '- The PR number', says: ['digits only'] },
  { rule: 'saved version', line: 'Use the saved `VERSION`', says: ['Never compute it again'] },
  { rule: 'never again', line: 'Run Phases 1, 1b and 1c', says: ['Never run Phases 2 and 3', 'Never run a step that the checkpoint marks done'] },
  { rule: 'after Phase 5', line: '- Phase 5 marked done', says: ['do not run Phases 2 to 5 again', 'first Phase 6 step not done'] },
  { rule: 'clean tree', line: 'In both cases', says: ['clean-tree check', 'While step 3 is not done', 'version files and the changelog', 'Any other listed path stops Resume'] },
  { rule: 'step 3 again', line: 'If `git rev-parse', says: ['`git switch chore/release-v{VERSION}`', '`chore(release): v{VERSION}`', 'do not commit again', 'save the SHA of HEAD as `RELEASE_SHA`'] },
  { rule: 'refused push', line: 'Step 3b sends you here', says: ['`git push` fails', 'Show the message of git'] },
  { rule: 'remote is ahead', line: '- It says `fetch first`', says: ['`non-fast-forward`', 'merge the remote branch (do not rebase)', '**Stop**'] },
  { rule: 'protected branch', line: '- It says that the branch is protected', says: ['a merge does not help', 'by pull request?', 'On no, stop', '`PR_BASE`', '**Change to a pull request**'] },
  { rule: 'other refusal', line: '- Any other message', says: ['repair the cause that git names', 'Do not advise a merge', '**Stop**'] },
  { rule: 'pull request base', line: 'A saved `PR_BASE`', says: ['ships by pull request', 'While no PR number is saved', 'in place of step 3b'] },
  { rule: 'pull request base form', line: '- `PR_BASE`', says: ['`^[A-Za-z0-9._][A-Za-z0-9._/-]*$`'] },
  { rule: 'pull request state', line: 'When a PR number is saved', says: ['`gh pr view {n} --json state,mergeCommit,baseRefName`', '`OPEN` or `CLOSED` is not a merge: stop and say so', '`MERGED`'] },
  { rule: 'base branch', line: '1. `baseRefName`', says: ['`^[A-Za-z0-9._][A-Za-z0-9._/-]*$`', 'stop'] },
  { rule: 'pull', line: '2. `git switch {baseRefName}`', says: ['`git pull --ff-only`'] },
  { rule: 'merge commit', line: '3. Save `mergeCommit.oid`', says: ['`RELEASE_SHA`', 'form'] },
  { rule: 'ancestor check', line: 'Run `git merge-base --is-ancestor', says: ['before step 3b', 'before step 4'] },
  { rule: 'one rebased commit', line: '- Exactly one', says: ['ask the user', 'confirm', '`RELEASE_SHA`', 'gather the evidence again'] },
  { rule: 'no commit to take', line: '- Zero', says: ['more than one', 'stop'] },
  { rule: 'no force', line: 'Never force', says: ['Never force'] },
  { rule: 'pull request open', line: 'A saved PR number', says: ['step 3b is done', '**After a pull request**'] },
  { rule: 'evidence kept', line: 'Come here only from', says: ['**After a pull request**', '**Ancestor check**', 'keep the saved RELEASE_EVIDENCE'] },
  { rule: 'evidence again', line: 'When `EVIDENCE_POLICY` is `required`', says: ['`EVIDENCE_SHA` is not `RELEASE_SHA`', 'before step 4'] },
  { rule: 'drop', line: '1. Drop', says: ['saved RELEASE_EVIDENCE', 'Phase 5 saved from it'] },
  { rule: 'range end', line: '2. `git switch --detach {RELEASE_SHA}`', says: ['ends at `HEAD`'] },
  { rule: 'gather', line: '3. Gather', says: ['as Phase 4 states'] },
  { rule: 'phase 5 again', line: '5. ', says: ['**Traceability**', 'again'] },
  { rule: 'mark', line: '6. ', says: ['`EVIDENCE_SHA`', '`RELEASE_SHA`'] },
  { rule: 'switch fails', line: 'If a switch fails', says: ['stop'] },
  { rule: 'evidence lost', line: 'A checkpoint without the RELEASE_EVIDENCE', says: ['before step 4', '`evidence lost on resume`', 'Never block'] },
]

const resumeRef = (): string => readAgentReference('commands/release-resume.md')

/** Named collector: each Resume rule the reference does not state on its own line. */
export function collectResumeDefects(text: string): string[] {
  const lines = text.split('\n')
  return RESUME_RULES.flatMap(({ rule, line, says }) => {
    const found = lines.filter(l => l.startsWith(line))
    if (found.length === 0) return [`${rule}: no line`]
    return says.filter(s => !found.some(f => f.includes(s))).map(s => `${rule}: the line omits ${s}`)
  })
}

/** The anchored form that the line starting with `start` states for a value. */
function statedForm(start: string): RegExp {
  const line = resumeRef().split('\n').find(l => l.startsWith(start))
  const source = line === undefined ? undefined : [...line.matchAll(/`(\^[^`]+\$)`/g)][0]?.[1]
  if (source === undefined) throw new Error(`the Resume reference states no form on the line: ${start}`)
  return new RegExp(source)
}

describe('the Resume rules of /release', () => {
  it('states every rule', () => {
    expect(collectResumeDefects(resumeRef())).toEqual([])
  })

  it('known-bad probe: a base branch name with no stated form is reported', () => {
    const text = resumeRef()
    const line = text.split('\n').find(l => l.startsWith('1. `baseRefName`'))!
    expect(collectResumeDefects(seedOnce(text, line, '1. `baseRefName` is taken as given.')))
      .toEqual(['base branch: the line omits `^[A-Za-z0-9._][A-Za-z0-9._/-]*$`', 'base branch: the line omits stop'])
  })

  it.each([
    { value: 'baseRefName', start: '1. `baseRefName`', good: ['main', 'release/1.x', 'feat_a.b-c'], bad: ['-main', '--detach', '/main', 'a b', 'a;b', '$(x)', ''] },
    { value: 'RELEASE_SHA', start: '- `RELEASE_SHA`', good: ['a'.repeat(40), '0'.repeat(64)], bad: ['A'.repeat(40), 'a'.repeat(39), 'a'.repeat(41), 'HEAD', ''] },
    { value: 'VERSION', start: '- `VERSION`', good: ['1.0.1', '10.20.30'], bad: ['v1.0.1', '1.0', '1.0.1-rc.1', '1.0.1; x', ''] },
    { value: 'PR_BASE', start: '- `PR_BASE`', good: ['main', 'release/1.x'], bad: ['-main', 'a b', '$(x)', ''] },
  ])('the stated form of $value takes good values and refuses the rest', ({ start, good, bad }) => {
    const form = statedForm(start)
    expect(good.filter(v => !form.test(v))).toEqual([])
    expect(bad.filter(v => form.test(v))).toEqual([])
  })

  it('is the same text for every build, so it names no posting operation and no compliance value', () => {
    expect(resumeRef()).not.toMatch(/TRACEABILITY_EXCEPTIONS|SHIPPED_|backlink-shipped-issues|associate-release|gather-release-evidence|compliance/i)
  })
})
