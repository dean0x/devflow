import { describe, it, expect, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { EVIDENCE_RENDER_GATE, ROOT, buildCommittedTree, cleanupCommittedTree, collectCodeSpawnSites, collectOrderViolations, ensurePrReadyReference, gitOperationReferenceCorpus, JUDGE_BY_READING, NAME_FILE_REMOVAL, PR_ONLY_KEYS, requireDistFile, resolveVariantOffSource, walkFiles, WRITE_FAILURE } from '../helpers.js'
import { compiledSkillRefsDir } from '../../src/core/assets.js'
import { collectPasteArms, TRACKER_FINISH_WORD } from '../fixtures/tracker-rules.js'

/** The generated `devflow:git` reference tree — the providers' own mechanics. */
const REFS_DIR = compiledSkillRefsDir()

/** The Track producers and Git consumer use the generated operation references. */
const GIT = gitOperationReferenceCorpus().map(entry => entry.content).join('\n')
const PR_READY = ensurePrReadyReference()

afterAll(cleanupCommittedTree)

function gitOpSection(git: string, op: string): string {
  const start = git.indexOf(`## Operation: ${op}\n`)
  if (start === -1) return ''
  const next = git.indexOf('\n## Operation:', start + 1)
  return next === -1 ? git.slice(start) : git.slice(start, next)
}

describe('Track operation references — Handoff Values producer block', () => {
  it.each(['prepare-task-issue', 'fetch-issue'])('%s emits the ID and PR link line, not a branch', op => {
    const section = gitOpSection(GIT, op)
    const handoff = section.split('### Handoff Values\n')[1] ?? ''
    expect(handoff).toContain('- **Issue ID**:')
    expect(handoff).toContain('- **PR link line**:')
    expect(section).not.toMatch(/### Suggested Branch|- \*\*Branch token\*\*:/)
  })

  it('setup-task returns its branch, not an issue handoff', () => {
    const section = gitOpSection(GIT, 'setup-task')
    expect(section).toContain('- **Branch name**:')
    expect(section).not.toMatch(/### Handoff Values|- \*\*Branch token\*\*:/)
  })
})

describe('ensure-pr-ready — ### Handoff Values consumer', () => {
  it('is non-vacuous', () => {
    expect(PR_READY.length).toBeGreaterThan(5000)
  })

  it('names the PR-link producer by its producer label', () => {
    expect(
      PR_READY,
      'the consumer must name `- **PR link line**:` — naming only the variable would not survive a producer relabel',
    ).toContain('- **PR link line**:')
    expect(PR_READY).not.toContain('- **Branch token**:')
  })

  it('re-checks the shape before pasting, and degrades instead of coercing', () => {
    expect(
      PR_READY,
      'the PR body is a GitHub-visible sink; a returned value is still attacker-influenceable at the paste site',
    ).toContain('^(Closes|Refs) #[1-9][0-9]{0,8}$')
    expect(
      PR_READY,
      'a malformed ref must emit a DEGRADED reason, never be silently repaired or dropped',
    ).toContain('does not match any tracker reference grammar')
  })

  it('re-checks BEFORE it pastes — order, not mere presence', () => {
    const recheck = PR_READY.indexOf('after re-checking its shape against the tracker reference grammars')
    const degraded = PR_READY.indexOf('does not match any tracker reference grammar')
    expect(recheck, 'the re-check instruction must exist').toBeGreaterThan(-1)
    expect(
      recheck,
      'the shape re-check must be stated as a precondition of the paste, not as an afterthought below the DEGRADED line',
    ).toBeLessThan(degraded)
  })
})

// -------------------------------------------------------------------------
// The paste gate is ONE row per tracker grammar, and every row is executed.
//
// The gate used to be a single `github` arm. Under any other provider the Git
// agent renders `Refs PROJ-12`, which that arm rejects — so the one value the
// seam exists to carry was discarded as malformed for two of the three
// providers, and the PR body silently recomposed a github-shaped link from a
// number that is not a github issue.
//
// It then became one arm per RESOLVED provider — but the paste happens in a
// later spawn than the one that rendered the line (#359, G3): the command layer
// holds no provider knowledge and forwards the rendered line verbatim, so the
// consumer does not re-derive the provider from it. So the gate is a
// provider-free UNION: a value is pasted when it matches any one row. That is a
// sink check on the line's shape; prepare-task-issue or fetch-issue, which did resolve
// the provider, is what chose the grammar.
//
// The arms are read OUT of the prompt and RUN here rather than re-typed. A
// hand-copied grammar in a test is a second authority that agrees with the first
// only until one of them is edited, and an anchored pattern is exactly
// the kind of literal whose defect — a missing `^`, a `+` where `{0,8}` was
// meant — is invisible to a reader and obvious to anything that executes it.
// -------------------------------------------------------------------------

/** The providers whose `ISSUE_PR_LINK` ensure-pr-ready may be handed. Named, not discovered. */
const PASTE_PROVIDERS = ['github', 'jira', 'linear'] as const

/** Every payload, with the providers whose arm must ACCEPT it. Absent ⇒ every arm rejects. */
const PASTE_PAYLOADS: ReadonlyArray<{ label: string; value: string; accepts: readonly string[] }> = [
  { label: 'a github link line', value: 'Closes #12', accepts: ['github'] },
  // #793: `Refs #N` links a PR that is one part of an issue and does not close it.
  // It is the one non-closing form, and the release trace already counts it as traced.
  { label: 'a github partial-PR link line', value: 'Refs #12', accepts: ['github'] },
  { label: 'a non-closing form other than Refs', value: 'Part of #12', accepts: [] },
  { label: 'a closing verb other than Closes', value: 'Fixes #12', accepts: [] },
  { label: 'a partial line with a zero number', value: 'Refs #0', accepts: [] },
  // The jira and linear rows OVERLAP on a plain uppercase key, and the table
  // records that rather than pretending otherwise. Under the union gate the
  // overlap is harmless — either row admitting a line is enough to paste it —
  // but each row is still held to its OWN provider's grammar below, so the two
  // shapes that part them, one each way, stay pinned.
  { label: 'a plain uppercase key', value: 'Refs PROJ-12', accepts: ['jira', 'linear'] },
  { label: 'a closing key', value: `${TRACKER_FINISH_WORD} PROJ-12`, accepts: ['jira', 'linear'] },
  { label: 'a closing key with a second line', value: `${TRACKER_FINISH_WORD} PROJ-12\nmore`, accepts: [] },
  { label: 'a three-letter key', value: 'Refs ENG-12', accepts: ['jira', 'linear'] },
  { label: 'an underscored key (jira only)', value: 'Refs A_B-1', accepts: ['jira'] },
  { label: 'a single-character key (linear only)', value: 'Refs A-1', accepts: ['linear'] },
  // Hostile / malformed — every arm must refuse all of them.
  { label: 'two link lines in one value', value: 'Closes #12\nCloses #13', accepts: [] },
  { label: 'a trailing newline', value: 'Closes #12\n', accepts: [] },
  { label: 'a leading newline', value: '\nCloses #12', accepts: [] },
  { label: 'a zero issue number', value: 'Closes #0', accepts: [] },
  { label: 'a lowercase key', value: 'Refs proj-12', accepts: [] },
  { label: 'a trailing comment', value: 'Closes #12 <!-- x -->', accepts: [] },
  { label: 'a markdown link', value: 'Closes [#12](http://x.test)', accepts: [] },
  { label: 'the empty string', value: '', accepts: [] },
  // The value crosses an agent boundary as prose and is pasted into a PR body a
  // shell composes. A shape gate that admitted this would hand a command
  // substitution to whatever `gh pr create` invocation quotes it wrongly — so the
  // arms' whole-line anchoring is what has to refuse it, not a later escape.
  { label: 'a command substitution', value: 'pr-link: $(whoami)', accepts: [] },
  // Length. Every arm bounds its key and its number, so a line far past those
  // bounds has no accepting arm — the property that keeps an unbounded paste out
  // of the PR body. 74 characters, and its only defect IS the length: strip it
  // back to `Refs AB-1` and the jira and linear arms both take it.
  { label: 'an over-long line (74 ch, past every arm\'s bounded key and number)',
    value: `Refs A${'B'.repeat(10)}-${'1'.repeat(57)}`, accepts: [] },
]

describe('Jira and Linear Handoff Values carry a closing link', () => {
  it.each([
    ['jira', '{KEY}-{n}'],
    ['linear', '{REF}-{n}'],
  ] as const)('%s fetch and prepare return a closing link for the issue key', (provider, key) => {
    for (const op of ['fetch-issue', 'prepare-task-issue']) {
      const text = fs.readFileSync(path.join(REFS_DIR, 'tracker', provider, `${op}.md`), 'utf8')
      expect(text.split('\n').some(line => line.includes(`\`${TRACKER_FINISH_WORD} ${key}\``)), op).toBe(true)
    }
  })
})

describe('ensure-pr-ready — the paste gate, one row per tracker grammar', () => {
  it('states an anchored arm for every provider, and no arm for anything else', () => {
    const arms = collectPasteArms(PR_READY)
    expect(
      [...arms.keys()].sort(),
      'the paste gate must name every provider the Git agent can render a line for — an absent ' +
      'arm is a provider whose only valid value the agent has no rule to accept',
    ).toEqual([...PASTE_PROVIDERS].sort())
    for (const [provider, pattern] of arms) {
      expect(pattern.startsWith('^'), `${provider}: the arm must anchor the start of the line`).toBe(true)
      expect(pattern.endsWith('$'), `${provider}: the arm must anchor the end of the line`).toBe(true)
    }
  })

  it('every arm, EXECUTED against every payload, accepts exactly what it should', () => {
    const arms = collectPasteArms(PR_READY)
    const wrong: string[] = []
    for (const { label, value, accepts } of PASTE_PAYLOADS) {
      for (const provider of PASTE_PROVIDERS) {
        const pattern = arms.get(provider)
        expect(pattern, `no arm for ${provider}`).toBeDefined()
        const matched = new RegExp(pattern!).test(value)
        const expected = accepts.includes(provider)
        if (matched !== expected) {
          wrong.push(
            `${provider} ${matched ? 'ACCEPTED' : 'REJECTED'} ${label} (${JSON.stringify(value)}) ` +
            `— expected ${expected ? 'accept' : 'reject'}; arm is ${pattern}`,
          )
        }
      }
    }
    expect(
      wrong,
      `paste-arm outcome(s) the prompt's own grammar does not produce:\n  ${wrong.join('\n  ')}`,
    ).toEqual([])
  })

  it('states the bounds a regex engine is not guaranteed to apply', () => {
    // The arms are run by a model, not by this file's engine. `$` is
    // end-of-input in JS and end-of-LINE in several others, so the multi-line
    // refusal has to be written down as well as anchored; and an anchored
    // pattern bounds the SHAPE of a line, never its length.
    expect(
      PR_READY,
      'a value carrying a newline must be refused in words — a `$` that some engines read as ' +
      'end-of-line would admit everything after the first line into the PR body as free text',
    ).toMatch(/reject(?:s|ed)?[\s\S]{0,120}?(newline|multi-line)/i)
    expect(PR_READY, 'the arms must carry an explicit length bound').toMatch(/60 characters/)
  })

  it('(none) is not a mismatch, and is never recomposed from a bare number', () => {
    expect(
      PR_READY,
      '`(none)` means no line was captured, which is the documented absent case — degrading over ' +
      'it would report a malformed value every time a task has no issue',
    ).toMatch(/`\(none\)`[\s\S]{0,200}?not a mismatch/i)
    expect(
      PR_READY,
      'with no rendered line the section carries no reference — a bare ' +
      'number names a different issue under each provider, so any line composed from it would be a guess',
    ).toContain('never compose one from `ISSUE_NUMBER`')
    expect(
      PR_READY,
      'a bare issue number names a different issue under each provider, and the canonical reason ' +
      'for that is already registered — reuse it, never a new spelling',
    ).toContain('TRACEABILITY: DEGRADED (ambiguous issue reference)')
  })

  it('names no provider in the mismatch reason — the gate is a union over every row', () => {
    expect(
      PR_READY,
      'the gate decides no provider, so a reason that named one would name a guess; the ' +
      'union gate\'s honest report is that the line matched none of the grammars',
    ).toContain('does not match any tracker reference grammar')
    expect(PR_READY).not.toContain('does not match {provider} reference grammar')
    expect(PR_READY).not.toContain('does not match github reference grammar')
  })

  it('never asks the agent to read a provider it is not given', () => {
    // The retired instruction. With no provider in the spawn, "the arm for the
    // provider that was RESOLVED" has nothing to resolve against, and an agent
    // told to find one improvises it.
    expect(PR_READY).not.toMatch(/provider that was RESOLVED/i)
    expect(PR_READY).not.toContain('| Resolved provider |')
    expect(PR_READY, 'the gate is stated as a sink check').toContain('This is a sink check, not a provider check')
  })

  it('known-bad probe: the arm collector reports a missing anchor and a missing row', () => {
    const seeded = [
      '| Tracker grammar | value |',
      '|---|---|',
      '| `github` | `^Closes #[1-9][0-9]{0,8}$` |',
      '| `jira` | `^Refs [A-Z]+-[0-9]+$` |',
    ].join('\n')
    const arms = collectPasteArms(seeded)
    expect([...arms.keys()], 'the collector must read the rows it can and omit the row it cannot')
      .toEqual(['github', 'jira'])
    // An unanchored pattern is not a row this collector reads at all, which is
    // what makes the anchoring arm above a real check rather than a tautology.
    expect(collectPasteArms('| `linear` | `Refs [A-Z]+-[0-9]+` |').size).toBe(0)
  })

  // -----------------------------------------------------------------------
  // The arms are a FOURTH reader of each provider's reference grammar.
  //
  // The gate reads no provider's mechanics file to defer to, so a per-provider
  // sink check has to enumerate the closed set once, inside the gate — that is
  // what keeps it a sink check rather than a second convergence point. What it must
  // not become is a second AUTHORITY: the shape a `KEY-N` reference takes is
  // stated by each provider's own mechanics, and the project-key alphabet
  // already has an explicit one-authority claim over three readers
  // (tests/tracker/single-authority.test.ts). This gate was the reader that
  // claim does not cover.
  //
  // The arms agree with the mechanics today. What was missing is anything that
  // would notice if a provider's grammar were edited and this table were not —
  // and the dangerous direction is silent: a widened arm admits a link line the
  // provider's own mechanics would refuse, at the one gate standing between an
  // attacker-influenceable value and a GitHub-visible sink.
  // -----------------------------------------------------------------------

  /**
   * Named collector: the reference grammars a provider's generated mechanics
   * state, deduplicated.
   *
   * Read out of the shipped tree, never re-typed here — a literal in this file
   * would be the fifth authority and the only one nobody ships.
   * Linear's internal-id form is deliberately excluded: it carries no team, so
   * the provider's own history grammar admits the TEAM-KEY form only, and a
   * rendered PR link is always that form.
   */
  function collectProviderRefGrammars(provider: string): string[] {
    const dir = path.join(REFS_DIR, 'tracker', provider)
    const found = new Set<string>()
    for (const file of walkFiles(dir, f => f.endsWith('.md'), 1)) {
      for (const m of fs.readFileSync(file, 'utf-8').matchAll(/\^\[A-Z\]\[A-Z0-9_?\]\{\d,\d\}-\[1-9\]\[0-9\]\{\d,\d\}\$/g)) {
        found.add(m[0])
      }
    }
    return [...found]
  }

  it('each non-github arm is its provider\'s own reference grammar, prefixed by the rendered verb', () => {
    const arms = collectPasteArms(PR_READY)
    for (const provider of PASTE_PROVIDERS.filter(p => p !== 'github')) {
      const grammars = collectProviderRefGrammars(provider)
      expect(
        grammars,
        `${provider}'s mechanics state ${grammars.length} distinct KEY-N grammars; one authority ` +
        `means exactly one`,
      ).toHaveLength(1)

      const arm = arms.get(provider)
      expect(arm, `no paste arm for ${provider}`).toBeDefined()
      // The arm is the grammar with the rendered verbs spliced in after `^`; the closing one refuses a `GH` key.
      expect(
        arm,
        `${provider}: the paste gate admits a shape its own mechanics do not state. The gate is a ` +
        `SINK check, not a second authority — widen the provider's grammar or narrow the gate, ` +
        `never let the two drift.\n  gate:      ${arm}\n  mechanics: ${grammars[0]}`,
      ).toBe(grammars[0].replace('^', `^(${TRACKER_FINISH_WORD} (?!GH-)|Refs )`))
    }
  })

  it('known-bad probe: the grammar collector reads the shipped tree and reports a drift', () => {
    // Non-vacuity: the collector must actually be finding grammars in the
    // shipped tree, or the arm above compares two absences.
    for (const provider of ['jira', 'linear']) {
      expect(
        collectProviderRefGrammars(provider),
        `${provider}: the collector found no grammar, so the arm above proves nothing`,
      ).toHaveLength(1)
    }
    // And a drifted gate is reported rather than tolerated: the linear grammar
    // against the jira arm is exactly the mix-up the overlap makes plausible.
    const [jira] = collectProviderRefGrammars('jira')
    const [linear] = collectProviderRefGrammars('linear')
    expect(jira, 'the two providers must differ, or the drift probe is vacuous').not.toBe(linear)
    expect(jira.replace('^', '^Refs ')).not.toBe(linear.replace('^', '^Refs '))
  })
})

// -------------------------------------------------------------------------
// A supplied ISSUE_PR_LINK is final (#486, finding 3, from #459).
//
// Step 4a decides the closing line of a PR it is handed one for, and a supplied
// value — `(none)` included — is its whole answer: step 4b runs only for an ABSENT
// key. Before this, `(none)` fell through to step 4b, and GitHub's step 4b composed
// a `Closes #{n}` line from a bare number or from the branch name: the same digits
// name a different issue under each provider, so the PR could close the wrong
// issue, or carry two `## Related Issues` headings (4a's empty one and 4b's).
//
// The paragraphs are read from the compiled GitHub reference. Step 4a is written
// once in `_ops_steps.mds` and expanded into every provider's reference, so the
// GitHub copy stands for it; step 4b is each provider's own, so the second describe
// reads all three.
// -------------------------------------------------------------------------

/** The blank-line-bounded paragraph of `ref` that opens with `lead`; '' when none does. */
function paragraphStartingWith(ref: string, lead: string): string {
  return ref.split(/\n[ \t]*\n/).find(p => p.trimStart().startsWith(lead)) ?? ''
}

/** A reference's step 4b, from its heading to step 4c; '' when either bound is absent. */
function step4bOf(ref: string): string {
  const start = ref.indexOf('\n4b. (ALWAYS-ON)')
  const end = ref.indexOf('\n4c. ', start)
  return start === -1 || end === -1 ? '' : ref.slice(start, end)
}

/** Step 4a's refusal line, which step 4b must use for a mismatch. */
const STEP_4A_REFUSAL = 'TRACEABILITY: DEGRADED (issue reference "{ref}" does not match any tracker reference grammar)'

/**
 * Named collector: how a step 4b block composes a closing line itself instead of taking the Handoff Values one,
 * or departs from the one form all three providers share. Step 4b is a single source with no lettered option,
 * no order, no fetch-by-key gate (it makes no tracker call) and no discoverability condition. It renders
 * nothing either: the Handoff Values line reaches it already rendered, so a provider note that renders a
 * key, or names `## Reference Rendering`, tells the step to publish a line the shared text forbids.
 */
function collectStep4bComposition(block: string): string[] {
  const out: string[] = []
  const has = (what: string, found: boolean): void => { if (found) out.push(what) }
  has('a rendering fallback', /render the (key|reference)|`## Reference Rendering`/.test(block))
  has('a branch-name fallback', /branch name pattern/.test(block))
  has('a lettered resolution option', /^\s+[a-z]\. /m.test(block))
  has('a resolution order', /Resolution order/.test(block))
  has('a fetch-by-key gate', /fetch by key/.test(block))
  has('a discoverability condition', /discoverable/.test(block))
  has('a producer that returns no Handoff Values block', /ensure-traceable-issue/.test(block))
  has('a number verified with the tracker CLI', /gh issue view/.test(block))
  has('a line built from a verified issue number', /verified issue number/.test(block))
  if (!block.includes('Do not infer a line from the issue number or branch name.')) out.push('no ban on composing from an issue number or branch name')
  if (!block.includes('Apply step 4a\'s same whole-line gate.')) out.push('no pass through step 4a\'s shape check')
  if (!(block.includes('`prepare-task-issue`') && block.includes('`fetch-issue`') && block.includes('### Handoff Values'))) {
    out.push('no Handoff Values source naming prepare-task-issue and fetch-issue')
  }
  if (!block.includes('On mismatch, use step 4a\'s refusal and omit the link.')) out.push('no refusal outcome from step 4a')
  if (!block.includes('When `ISSUE_PR_LINK` is absent, use only the `PR link line`')) out.push('the fallback is not limited to an absent link and a verbatim handoff')
  return out
}

describe('ensure-pr-ready — a supplied ISSUE_PR_LINK is final and step 4b composes nothing (#486, finding 3)', () => {
  const FINAL = paragraphStartingWith(PR_READY, '**A given `ISSUE_PR_LINK` is final.**')
  const NONE = paragraphStartingWith(PR_READY, '`(none)`')

  it('is non-vacuous: the paragraphs and the step 4b block are found', () => {
    expect(FINAL, 'the final-link paragraph').not.toBe('')
    expect(NONE, 'the (none) paragraph').not.toBe('')
    expect(step4bOf(PR_READY), 'the GitHub step 4b block').not.toBe('')
  })

  it('(a) a supplied (none) is final: it gives no reference and never reaches step 4b', () => {
    expect(FINAL, 'a supplied value is final, `(none)` included').toMatch(/When it is given, `\(none\)` included,/)
    expect(FINAL, '`(none)` no longer leaves the answer to step 4b').not.toMatch(/`\(none\)` or absent leaves the answer to step 4b/)
    expect(FINAL, 'the old condition excluded `(none)`').not.toContain('given and not `(none)`')
    expect(FINAL, 'every absent key reaches step 4b, with no other condition').toContain('Only an absent `ISSUE_PR_LINK` needs a handoff in step 4b.')
    expect(FINAL, 'no wave block is a second writer of the section').not.toMatch(/wave/i)
    expect(NONE, 'an absent block is no longer a `(none)` case — only a supplied value is read here').not.toContain('absent `### Handoff Values` block')
  })

  it('(b) the degraded line shows when ISSUE_NUMBER is set and no line is admitted', () => {
    expect(
      FINAL,
      'a set ISSUE_NUMBER with no admitted line is reported under the registered reason, not left silent',
    ).toMatch(/When `ISSUE_NUMBER` is set and no line is admitted,[^.]*`TRACEABILITY: DEGRADED \(ambiguous issue reference\)`/)
  })

  it('(c) step 4b has no issue-number composition and no branch-name option', () => {
    const block = step4bOf(PR_READY)
    expect(
      collectStep4bComposition(block),
      'step 4b takes only the Handoff Values line, through the step 4a shape check — it composes no line itself',
    ).toEqual([])
    expect(PR_READY.slice(0, PR_READY.indexOf(block))).toContain(STEP_4A_REFUSAL)
  })

  it('(d) none for both keys gives no Related Issues heading, and an empty heading needs ISSUE_NUMBER', () => {
    expect(
      NONE,
      'an unconditional empty heading is what put a heading on issue-less PRs',
    ).not.toContain('emit the `## Related Issues` heading with no reference')
    expect(
      FINAL,
      'with ISSUE_NUMBER `(none)` and no line, the PR body carries no heading',
    ).toMatch(/when it is `\(none\)`, write no heading/)
    expect(
      FINAL,
      'the empty heading belongs to a set ISSUE_NUMBER',
    ).toMatch(/When `ISSUE_NUMBER` is set and no line is admitted, emit the heading with no reference/)
  })

  it('known-bad probes: a branch fallback, a second option and a composing step 4b are each reported', () => {
    const block = step4bOf(PR_READY)
    expect(collectStep4bComposition(block), 'the real block is clean, so each seed fails for its own reason').toEqual([])
    const seeded = `${block}\n   b. If unavailable, fall back to the branch name pattern \`{type}/{number}-{slug}\` and verify with \`gh issue view {n}\`, a verified issue number.`
    expect(collectStep4bComposition(seeded)).toEqual([
      'a branch-name fallback',
      'a lettered resolution option',
      'a number verified with the tracker CLI',
      'a line built from a verified issue number',
    ])
    expect(collectStep4bComposition('4b. Render the line.')).toEqual([
      'no ban on composing from an issue number or branch name',
      'no pass through step 4a\'s shape check',
      'no Handoff Values source naming prepare-task-issue and fetch-issue',
      'no refusal outcome from step 4a',
      'the fallback is not limited to an absent link and a verbatim handoff',
    ])
    const leftovers: ReadonlyArray<{ seed: string; reports: string }> = [
      { seed: '   Resolution order:', reports: 'a resolution order' },
      { seed: '   The *fetch by key* capability absent or denied ⇒ `TRACEABILITY: DEGRADED (no tracker tool for fetch by key)` and skip the section.', reports: 'a fetch-by-key gate' },
      { seed: '   If no verified issue key is discoverable, skip silently.', reports: 'a discoverability condition' },
      { seed: '   The line is the one `ensure-traceable-issue` returned.', reports: 'a producer that returns no Handoff Values block' },
      { seed: '   `## Reference Rendering` absent, or its token discarded by the gate below ⇒ render the key as the documented default below, on its own line under the section heading, and record the discard under `### Substitutions`.', reports: 'a rendering fallback' },
      { seed: '   Absent or discarded ⇒ render the reference as the documented default below, on its own line under the section heading.', reports: 'a rendering fallback' },
      { seed: '   `## Reference Rendering` names the form of the line\'s token; the check above still decides what is published.', reports: 'a rendering fallback' },
    ]
    for (const { seed, reports } of leftovers) {
      const seeded = `${block}\n${seed}`
      expect(seeded, 'the seed must land').not.toBe(block)
      expect(collectStep4bComposition(seeded), `the seed ${JSON.stringify(seed)} must be reported by name`).toEqual([reports])
    }
    expect(
      collectStep4bComposition(block.replace('use step 4a\'s refusal and omit the link', 'paste the line as given')),
      'a step 4b that publishes a refused line is reported',
    ).toEqual(['no refusal outcome from step 4a'])
    expect(step4bOf('no step four-b here'), 'an absent block reads as empty, never as a pass').toBe('')
  })
})

describe('ensure-pr-ready — shared step 4b never derives a closing line (#486, finding 3)', () => {
  const BRANCH_DERIVED = [
    ['the branch-name pattern', /\{type\}\/\{[A-Za-z]+\}-\{slug\}/],
    ['the extract-and-verify instruction', /extract the segment/],
    ['the look-alike token warning', /merely looks like one/],
  ] as const

  /** Named collector: the branch-derived resolution text a provider's step 4b still carries. */
  function collectBranchDerivedText(block: string): string[] {
    return BRANCH_DERIVED.filter(([, pattern]) => pattern.test(block)).map(([what]) => what)
  }

  const builds = [
    ['compliance on', PR_READY],
    ['compliance off', fs.readFileSync(path.join(ROOT, 'dist', 'compliance-off', 'skills', 'git', 'references', 'pr', 'ensure-pr-ready.md'), 'utf8')],
  ] as const

  it.each(builds)('%s: a new PR shows only a positive open criteria count', (_label, ref) => {
    const create = ref.slice(ref.indexOf('\n4a.'), ref.indexOf('\n4b.'))
    expect(ref.match(/^\*\*Input:\*\*.*$/m)?.[0]).toContain('`OPEN_CRITERIA_COUNT` (optional)')
    expect(create).toContain('Accept only a whole value of 1–9 ASCII digits, without a leading zero except `0`.')
    expect(create).toContain('Prepend `{n} open criteria. Not ready to merge.` only for a positive count.')
  })

  it.each(builds)('%s: one scrubbed body edit adds, updates or removes the count on an existing PR', (_label, ref) => {
    const edit = ref.slice(ref.indexOf("### Step 4b's PR-host half"))
    expect(edit).toContain('On an existing PR with a valid count, remove every standalone readiness line of the form in step 4a.')
    expect(edit).toContain('Prepend the new line only for a positive count. Keep all other body text.')
    expect(edit).toContain('If the body is unreadable or unchanged, do not edit.')
    expect(edit).toMatch(/apply the Comment-sink scrub \(D11\); on success: `gh pr edit \{PR_NUMBER\} --body-file "\$DEVFLOW_BODY"`/)
    expect(ref.match(/gh pr edit[^\n]*--body-file/g)).toHaveLength(1)
    expect(step4bOf(ref)).toContain('With a valid count, run the PR-host half for a PR found in 4a, even without a link.')
  })

  it.each(builds)('%s: step 4b uses the gated handoff and the PR-host sink', (label, ref) => {
    const block = step4bOf(ref)
    expect(block, `${label}: the step 4b block`).not.toBe('')
    expect(collectStep4bComposition(block)).toEqual([])
    expect(collectBranchDerivedText(block)).toEqual([])
    expect(block).toContain("publish the admitted line through step 4b's PR-host half.")
  })

  it('no tracker source calls the branch-name define, and the define is gone', () => {
    const trackerDir = path.join(ROOT, 'src', 'assets', 'mds', 'tracker')
    const sources = walkFiles(trackerDir, f => f.endsWith('.mds'))
    expect(sources.length, 'non-vacuous: the tracker sources are found').toBeGreaterThan(3)
    const callers = sources.filter(f => fs.readFileSync(f, 'utf-8').includes('ref_preflight_branch')).map(f => path.relative(ROOT, f))
    expect(callers, 'the branch-name define, its export and its callers are removed').toEqual([])
  })

  it.each(builds)('%s: a seeded branch fallback is reported by name', (label, ref) => {
    const block = step4bOf(ref)
    expect(collectBranchDerivedText(block), `${label}: the real block is clean, so the seed fails for its own reason`).toEqual([])
    const seeded = `${block}\n   b. Otherwise fall back to the branch name pattern \`{type}/{KEY}-{slug}\`: extract the segment and verify it. A branch name can carry a token that merely looks like one.`
    expect(collectBranchDerivedText(seeded), label).toEqual([
      'the branch-name pattern',
      'the extract-and-verify instruction',
      'the look-alike token warning',
    ])
    expect(collectStep4bComposition(seeded), label).toEqual(['a branch-name fallback', 'a lettered resolution option'])
  })
})

describe('handoff seam — prepare-task-issue and fetch-issue producers ↔ ensure-pr-ready consumer', () => {
  it('ISSUE_NUMBER is kept as the spawn key, with its value tied to the ISSUE_ID producer', () => {
    // §14.5: ISSUE_NUMBER (singular) is the spawn key; only its VALUE became
    // provider-canonical. A rename here would silently break the PR-opening spawn,
    // which this file reads below.
    const input = PR_READY.split('\n').find(l => l.startsWith('**Input:**')) ?? ''
    expect(input, 'the spawn key name must not be renamed').toContain('`ISSUE_NUMBER` (optional)')
    expect(
      PR_READY,
      'the input description must tie ISSUE_NUMBER to the producer that supplies it',
    ).toContain('- **Issue ID**: {ISSUE_ID}')
    expect(GIT, 'the Git operation references must produce that exact line').toContain('- **Issue ID**: {ISSUE_ID}')
  })
})

// -------------------------------------------------------------------------
// The forwarding leg (GAP-15, second half), after D-PR-BY-GIT (#448).
//
// The producer↔consumer pair above proves prepare-task-issue and fetch-issue emit the PR
// link line and ensure-pr-ready knows how to paste it. It says nothing about the
// wire BETWEEN them. GAP-15's residue was exactly that gap: `issue_capture_contract()`
// captured ISSUE_PR_LINK at the command layer, the consumer knew how to paste it,
// and not one spawn fence forwarded it — the value was captured and dropped, and
// every PR body silently fell back to composing the link itself.
//
// The Code agent opens no PR, so it takes none of the PR keys: no Code spawn
// forwards ISSUE_NUMBER, ISSUE_PR_LINK or PR_EXCEPTIONS (an exact-0 guard). The one
// consumer is the PR-opening Git spawn, so the relation over its fences is: a workflow
// that captures ISSUE_PR_LINK forwards it to its PR-opening Git spawn (D-LINK-FLOOR),
// and every such fence that passes ISSUE_NUMBER passes ISSUE_PR_LINK beside it, so step
// 4b (which runs only for an absent link) never meets a set issue. /implement is
// the one workflow that captures the link and opens a PR: it passes the link itself.
//
// Corpus discipline: the assertion is about DEPLOYED text, so it reads
// dist/. It gets dist/ from buildCommittedTree() — a build of a COPY of the
// committed sources into a temp root — never by rebuilding the repo's own dist/
// from a test writer, which other parallel workers are concurrently reading.
// -------------------------------------------------------------------------

interface SpawnPayload {
  readonly file: string
  /** 1-based line of the key the collector matched. */
  readonly line: number
  /** The contiguous non-blank run of lines the key sits in — one spawn payload. */
  readonly block: string
}

/**
 * Named collector: the Code spawn sites that carry a PR-only key as a prompt line.
 *
 * A key is a prompt line when it opens a line (after indent and an optional quote or
 * `${…}` template context is irrelevant: the key sits at the line start in both fence
 * shapes the command layer uses). Rendered as `file:line KEY` for the failure message.
 */
function collectCodePrKeyLeaks(file: string, source: string): string[] {
  const keyAtLineStart = new RegExp(`^[ \\t]*"?(${PR_ONLY_KEYS.join('|')}): `, 'm')
  return collectCodeSpawnSites(file, source).flatMap(site => {
    const lines = site.payload.split('\n')
    return lines.flatMap((l, i) => {
      const m = keyAtLineStart.exec(l)
      return m === null ? [] : [`${file}:${site.line + i} ${m[1]}`]
    })
  })
}

/** Every deployed command, as `[name, text]`, from the committed-tree build. */
async function deployedCommands(): Promise<Array<readonly [string, string]>> {
  const { run, root } = await buildCommittedTree()
  expect(run.status, `the committed-tree build must succeed.\n${run.combined}`).toBe(0)
  const names = fs.readdirSync(path.join(root, 'dist', 'commands')).filter(f => f.endsWith('.md'))
  // LOWERED 10 -> 9 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the four
  // dynamic command hosts left the roster, so the counted code is removed and no coverage is lost.
  expect(names.length, 'no compiled command — the corpus is empty').toBeGreaterThan(9)
  return names.map(name => [name, requireDistFile(name, root)] as const)
}

describe('no Code spawn forwards a PR input (AC-204, D-PR-BY-GIT)', () => {
  it('ISSUE_NUMBER, ISSUE_PR_LINK and PR_EXCEPTIONS reach no Code spawn in any deployed command — exact 0', async () => {
    const commands = await deployedCommands()
    // Non-vacuity: the two hosts that spawn Code each contribute spawn sites the scan really read.
    const sitesByHost = (host: string): number => {
      const text = commands.find(([name]) => name === host)?.[1] ?? ''
      return collectCodeSpawnSites(host, text).length
    }
    for (const [host, floor] of [['implement.md', 9], ['resolve.md', 3]] as const) {
      expect(sitesByHost(host), `${host}: the collector stopped reading Code spawns`).toBeGreaterThanOrEqual(floor)
    }
    expect(
      commands.flatMap(([name, text]) => collectCodePrKeyLeaks(name, text)),
      'a Code spawn carries a key only the PR-opening Git spawn takes — Code opens no PR, so the key is dead weight in its prompt',
    ).toEqual([])
  }, 20_000)

  it('known-bad probe: a PR key seeded into a real Code spawn is reported by the same collector', async () => {
    const commands = await deployedCommands()
    const implement = commands.find(([name]) => name === 'implement.md')?.[1] ?? ''
    expect(collectCodePrKeyLeaks('implement.md', implement), 'the real text is clean, so the seed fails for its own reason').toEqual([])
    for (const key of PR_ONLY_KEYS) {
      const seeded = implement.replace('OPERATION: alignment-fix\n', `OPERATION: alignment-fix\n   ${key}: seeded\n`)
      expect(seeded, `${key}: the seed must land`).not.toBe(implement)
      const leaks = collectCodePrKeyLeaks('implement.md', seeded)
      expect(leaks, key).toHaveLength(1)
      expect(leaks[0]).toMatch(new RegExp(`^implement\\.md:\\d+ ${key}$`))
    }
    // …and a Git spawn carrying the same key is not a Code spawn: Phase 9 passes all three.
    expect(implement).toContain('OPERATION: ensure-pr-ready')
  }, 20_000)
})

describe('src/assets names neither CREATE_PR nor the retired pr-create mode (AC-204)', () => {
  /** Named collector: source files under `root` whose text holds either retired spelling. */
  function collectRetiredPrMode(root: string): string[] {
    return walkFiles(root, () => true, 8)
      .filter(file => /CREATE_PR|pr-create/.test(fs.readFileSync(file, 'utf-8')))
      .map(file => path.relative(root, file))
  }

  it('is clean across every shipped source', () => {
    const root = path.join(path.resolve(import.meta.dirname, '..', '..'), 'src', 'assets')
    expect(walkFiles(root, () => true, 8).length, 'the scan read no file').toBeGreaterThan(100)
    expect(collectRetiredPrMode(root)).toEqual([])
  })

  it('known-bad probe: a source holding either spelling is reported', () => {
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pr-retired-'))
    try {
      fs.writeFileSync(path.join(scratch, 'a.md'), 'CREATE_PR: true\n')
      fs.writeFileSync(path.join(scratch, 'b.md'), 'OPERATION: pr-create\n')
      fs.writeFileSync(path.join(scratch, 'c.md'), 'OPERATION: ensure-pr-ready\n')
      expect(collectRetiredPrMode(scratch).sort()).toEqual(['a.md', 'b.md'])
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  })
})

// -------------------------------------------------------------------------
// D-LINK-FLOOR: a workflow that captures ISSUE_PR_LINK forwards it to its
// PR-opening Git spawn.
//
// "Captures" is read off the deployed text: the command names ISSUE_PR_LINK (the
// issue-capture contract, or the engine's per-ticket binding). "Opens a PR" is an
// `OPERATION: ensure-pr-ready` spawn. A command that does both must carry the link
// into that spawn through the key itself. The named set is cross-checked against
// discovery both ways, so a new capturing PR-opener goes red here until it joins
// the set.
// -------------------------------------------------------------------------

/** Each capturing PR-opening command, and the spawn key through which it forwards the captured link. */
const LINK_FORWARDERS: Readonly<Record<string, string>> = {
  'implement.md': 'ISSUE_PR_LINK:',
}

/**
 * The count of PR-opening Git spawns that pass `ISSUE_PR_LINK:` itself — the floor
 * `issue-pr-link-pr-open-sites`. One: /implement's Phase 9.
 */
const MIN_PR_OPEN_SITES = 1

/** Named collector: disagreements between the named forwarders and discovery over a command corpus. */
function collectForwarderDrift(
  corpus: ReadonlyArray<{ readonly name: string; readonly content: string }>,
  named: readonly string[],
): string[] {
  const discovered = corpus
    .filter(c => c.content.includes(ENSURE_PR_READY_OP) && c.content.includes('ISSUE_PR_LINK'))
    .map(c => c.name)
  return [
    ...discovered.filter(n => !named.includes(n)).map(n => `${n}: captures ISSUE_PR_LINK and opens a PR but is not a named forwarder`),
    ...named.filter(n => !discovered.includes(n)).map(n => `${n}: named forwarder no longer captures ISSUE_PR_LINK and opens a PR`),
  ]
}

/** Named collector: PR-opening spawns of a forwarder that lack the key it forwards through. */
function collectUnforwardedPrOpens(file: string, source: string): string[] {
  const key = LINK_FORWARDERS[file]
  if (key === undefined) return [`${file}: not a named forwarder`]
  return collectEnsurePrReadySpawns(file, source)
    .filter(p => !p.block.includes(key))
    .map(p => `${p.file}:${p.line}: the PR-opening spawn does not pass ${key}`)
}

/** A spawn payload line that passes `key`: the key opens the line, after indent and an optional quote. */
function passesKey(block: string, key: string): boolean {
  return new RegExp(`^[ \\t]*"?${key}: `, 'm').test(block)
}

/**
 * Named collector: PR-opening spawns that pass ISSUE_NUMBER but not ISSUE_PR_LINK.
 *
 * Step 4b runs only for an ABSENT ISSUE_PR_LINK. A spawn that sets ISSUE_NUMBER and omits the
 * link would send a set issue to step 4b, whose heading step 4a has already written. Keeping the
 * two keys together is what lets step 4a's final rule leave step 4b nothing to compose.
 */
function collectIssueNumberWithoutLink(payloads: readonly SpawnPayload[]): string[] {
  return payloads
    .filter(p => passesKey(p.block, 'ISSUE_NUMBER') && !passesKey(p.block, 'ISSUE_PR_LINK'))
    .map(p => `${p.file}:${p.line}: the PR-opening spawn passes ISSUE_NUMBER without ISSUE_PR_LINK`)
}

describe('ISSUE_PR_LINK reaches the PR-opening Git spawn (D-LINK-FLOOR)', () => {
  it('every capturing workflow forwards the link into its ensure-pr-ready spawn, and the named set is exactly that set', async () => {
    const commands = await deployedCommands()
    const corpus = commands.map(([name, content]) => ({ name, content }))
    expect(collectForwarderDrift(corpus, Object.keys(LINK_FORWARDERS))).toEqual([])
    for (const [name, content] of commands.filter(([n]) => n in LINK_FORWARDERS)) {
      expect(collectEnsurePrReadySpawns(name, content).length, `${name}: no PR-opening spawn to forward into`).toBeGreaterThan(0)
      expect(collectUnforwardedPrOpens(name, content), name).toEqual([])
    }
  }, 20_000)

  it('(e) every ensure-pr-ready fence that passes ISSUE_NUMBER also passes ISSUE_PR_LINK, and one such fence exists', async () => {
    // A characterization, not a RED case: it holds on the base this fix starts from.
    const commands = await deployedCommands()
    const payloads = commands.flatMap(([name, content]) => collectEnsurePrReadySpawns(name, content))
    const withNumber = payloads.filter(p => passesKey(p.block, 'ISSUE_NUMBER'))
    expect(withNumber.length, 'no fence passes ISSUE_NUMBER, so the relation below holds over nothing').toBeGreaterThan(0)
    expect(collectIssueNumberWithoutLink(payloads)).toEqual([])
  }, 20_000)

  it('known-bad probe: a fence that passes ISSUE_NUMBER and drops ISSUE_PR_LINK is reported', async () => {
    const commands = await deployedCommands()
    const implement = commands.find(([n]) => n === 'implement.md')?.[1] ?? ''
    expect(collectIssueNumberWithoutLink(collectEnsurePrReadySpawns('implement.md', implement)), 'the real fence is clean').toEqual([])
    const dropped = implement.replace(/^ISSUE_PR_LINK: .*\n/m, '')
    expect(dropped, 'the drop seed must land').not.toBe(implement)
    expect(collectIssueNumberWithoutLink(collectEnsurePrReadySpawns('implement.md', dropped))).toHaveLength(1)
  }, 20_000)

  it('the floor: at least issue-pr-link-pr-open-sites PR-opening spawns pass ISSUE_PR_LINK: itself', async () => {
    const commands = await deployedCommands()
    const sites = commands.flatMap(([name, content]) => collectEnsurePrReadySpawns(name, content))
      .filter(p => p.block.includes('ISSUE_PR_LINK:'))
    expect(sites.length, 'the collector found fewer PR-opening spawns than the floor').toBeGreaterThanOrEqual(MIN_PR_OPEN_SITES)
    expect(sites.map(p => p.file), 'only /implement passes the link itself').toEqual(['implement.md'])
  }, 20_000)

  it('known-bad probes: a dropped key, an unnamed capturer and a vanished forwarder are each reported', async () => {
    const commands = await deployedCommands()
    const corpus = commands.map(([name, content]) => ({ name, content }))
    const implement = commands.find(([n]) => n === 'implement.md')?.[1] ?? ''

    const dropped = implement.replace(/^ISSUE_PR_LINK: .*\n/m, '')
    expect(dropped, 'the drop seed must land').not.toBe(implement)
    expect(collectUnforwardedPrOpens('implement.md', dropped)).toHaveLength(1)

    // A review host that begins to capture the link and open a PR without naming itself.
    const seeded = corpus.map(c => c.name === 'code-review.md' ? { ...c, content: `${c.content}\nISSUE_PR_LINK: {captured}\n` } : c)
    expect(collectForwarderDrift(seeded, Object.keys(LINK_FORWARDERS)))
      .toEqual(['code-review.md: captures ISSUE_PR_LINK and opens a PR but is not a named forwarder'])

    // A named forwarder that stopped capturing the link.
    const lost = corpus.map(c => c.name === 'implement.md' ? { ...c, content: c.content.split('ISSUE_PR_LINK').join('LINK') } : c)
    expect(collectForwarderDrift(lost, Object.keys(LINK_FORWARDERS)))
      .toEqual(['implement.md: named forwarder no longer captures ISSUE_PR_LINK and opens a PR'])
  }, 20_000)
})

// -------------------------------------------------------------------------
// /implement opens its PR through ONE Git ensure-pr-ready spawn, under every
// strategy (D-PR-BY-GIT, #448): a plan that says "the Git agent opens the PR" is a claim
// about the command, so the command is read here.
//
// Phase 9 owns the body: it sits after the gates and before the CI gate, outside
// every strategy branch, so no strategy can end with commits and no PR.
// -------------------------------------------------------------------------

const PHASE9 = '### Phase 9: Open PR'

/** Every key the Phase 9 spawn must carry: each ensure-pr-ready input /implement has a value for. */
const PHASE9_KEYS = [
  'Agent(subagent_type="Git")',
  'OPERATION: ensure-pr-ready',
  'WORKTREE_PATH: {worktree}',
  'BASE_BRANCH:',
  'TASK_ID:',
  'ISSUE_NUMBER:',
  'ISSUE_PR_LINK:',
  'PR_EXCEPTIONS:', // #362: /implement's recorded evidence exception, pasted behind its shape gate
  'PR_TEST_PLAN_BLOCK: {PR_TEST_PLAN_BLOCK verbatim, or (none)}', // #363: pasted behind `check block`
  'PR_DESCRIPTION_GUIDANCE:', // D-PR-BODY-FROM-HANDOFF: the Code agents' reports are the body's material
  'APPLY_CONVENTIONS:',
  'COMMIT_UNCOMMITTED: false', // D-COMMIT-EXPLICIT
] as const

/** The phase order the PR opening relies on: gates, then Phase 9, then the CI gate, evidence, report. */
const PHASE9_ORDER = [
  { label: 'Phase 9 follows the re-validate phase', before: '### Phase 8: Re-Validate', after: PHASE9 },
  { label: 'the CI gate follows Phase 9', before: PHASE9, after: '### Phase 10: CI Status Gate' },
  { label: 'evidence follows the CI gate', before: '### Phase 10: CI Status Gate', after: '### Phase 11: Evidence' },
  { label: 'the report follows evidence', before: '### Phase 11: Evidence', after: '### Phase 12: Report' },
] as const

/** Named collector: what /implement's PR opening lacks — exactly one Git spawn, in Phase 9, outside the strategies. */
function collectPhase9Defects(source: string): string[] {
  const out: string[] = []
  const spawns = collectEnsurePrReadySpawns('implement.md', source)
  if (spawns.length !== 1) return [`expected one ensure-pr-ready spawn, found ${spawns.length}`]
  for (const key of PHASE9_KEYS) {
    if (!spawns[0].block.includes(key)) out.push(`the spawn does not pass ${key}`)
  }
  out.push(...collectOrderViolations('implement.md', source, PHASE9_ORDER))
  const start = source.indexOf(PHASE9)
  const end = source.indexOf('### Phase 10: CI Status Gate')
  if (start === -1 || end === -1 || end < start) return [...out, 'no Phase 9 section before the CI gate']
  const phase = source.slice(start, end)
  if (!phase.includes('OPERATION: ensure-pr-ready')) out.push('the spawn is not inside Phase 9')
  if (!phase.includes('under every strategy')) out.push('Phase 9 does not run under every strategy')
  if (/\*\*(SINGLE|SEQUENTIAL|PARALLEL)_CODE_AGENTS?\*\*/.test(phase)) out.push('Phase 9 sits inside a strategy branch')
  if (/Agent\(subagent_type="Code"\)/.test(phase)) out.push('Phase 9 spawns a Code agent')
  return out
}

describe('/implement Phase 9 — one Git ensure-pr-ready spawn, outside every strategy (AC-201, AC-202)', () => {
  it('opens the PR once, with every PR input, after the gates and before the CI gate', async () => {
    const { root } = await buildCommittedTree()
    const implement = requireDistFile('implement.md', root)
    expect(implement.length, 'the deployed command is empty').toBeGreaterThan(10_000)
    expect(collectPhase9Defects(implement)).toEqual([])
    expect(implement, 'the retired orchestrator-run PR creation').not.toContain('run `gh pr create`')
  }, 20_000)

  it('known-bad probes: a lost spawn, a dropped key, a strategy-bound phase and a Code spawn are reported', async () => {
    const { root } = await buildCommittedTree()
    const real = requireDistFile('implement.md', root)

    const lost = real.replace('OPERATION: ensure-pr-ready', 'OPERATION: validate-branch')
    expect(lost, 'the lost-spawn seed must land').not.toBe(real)
    expect(collectPhase9Defects(lost)).toEqual(['expected one ensure-pr-ready spawn, found 0'])

    for (const key of ['COMMIT_UNCOMMITTED: false', 'ISSUE_PR_LINK:', 'PR_EXCEPTIONS:']) {
      const dropped = real.replace(new RegExp(`^${key}.*\\n`, 'm'), '')
      expect(dropped, `${key}: the drop seed must land`).not.toBe(real)
      expect(collectPhase9Defects(dropped), key).toContain(`the spawn does not pass ${key}`)
    }

    const bound = real.replace(PHASE9, `${PHASE9}\n\n**SINGLE_CODE_AGENT**: only`)
    expect(collectPhase9Defects(bound)).toContain('Phase 9 sits inside a strategy branch')

    const coded = real.replace(PHASE9, `${PHASE9}\n\nAgent(subagent_type="Code")`)
    expect(collectPhase9Defects(coded)).toContain('Phase 9 spawns a Code agent')

    // A Phase 9 emptied of its spawn is reported, and so is the CI gate running before the PR exists.
    const emptied = real.replace(PHASE9, '### Phase 9 later').replace('### Phase 10: CI Status Gate', `${PHASE9}\n\n### Phase 10: CI Status Gate`)
    expect(collectPhase9Defects(emptied)).toContain('the spawn is not inside Phase 9')
    const reordered = real.replace(PHASE9, '@@swap@@').replace('### Phase 10: CI Status Gate', PHASE9).replace('@@swap@@', '### Phase 10: CI Status Gate')
    expect(reordered, 'the reorder seed must land').not.toBe(real)
    const reorderedDefects = collectPhase9Defects(reordered)
    expect(reorderedDefects).toContain('no Phase 9 section before the CI gate')
    expect(reorderedDefects.some(d => d.includes('[the CI gate follows Phase 9]'))).toBe(true)
  }, 20_000)
})

// -------------------------------------------------------------------------
// /implement writes no link line of its own (D-LINK-VERBATIM). The Git agent's Phase 1
// rendering is the only link line, so Phase 9 says the command forwards that one and
// renders none. Every build of the command holds the sentence in its Phase 9 block, the
// lead-in before the spawn: a build that lost it would let the orchestrator write a
// second, different link line.
// -------------------------------------------------------------------------

const NO_OWN_LINK_LINE = "This command writes no link line and creates no PR itself: it forwards Phase 1's link line verbatim."

/** The Phase 9 block: from its heading to the CI gate heading, or null when either is absent. */
function phase9Block(source: string): string | null {
  const start = source.indexOf(PHASE9)
  const end = source.indexOf('### Phase 10: CI Status Gate')
  return start === -1 || end === -1 || end < start ? null : source.slice(start, end)
}

/** Named collector: how a built /implement fails to say that it writes no link line of its own. */
function collectNoOwnLinkLineDefects(source: string): string[] {
  const phase = phase9Block(source)
  if (phase === null) return ['no Phase 9 block']
  const count = phase.split(NO_OWN_LINK_LINE).length - 1
  if (count !== 1) return [`Phase 9 holds the no-own-link-line sentence ${count} times, expected once`]
  const lead = phase.slice(0, phase.indexOf('```'))
  return lead.includes(NO_OWN_LINK_LINE) ? [] : ['the sentence is not in the lead-in before the spawn']
}

describe('/implement writes no link line of its own in any build (D-LINK-VERBATIM)', () => {
  const builds: ReadonlyArray<readonly [string, () => string | null]> = [
    ['on', () => requireDistFile('implement.md')],
    ['design-off', () => resolveVariantOffSource('design-off', 'commands', 'implement')],
    ['compliance-off', () => resolveVariantOffSource('compliance-off', 'commands', 'implement')],
    ['compliance-design-off', () => resolveVariantOffSource('compliance-design-off', 'commands', 'implement')],
  ]

  it.each(builds)('the %s build forwards the Phase 1 link line and renders none of its own', (_name, read) => {
    const source = read()
    expect(source, 'the build is read: the guard would pass vacuously on an empty one').not.toBeNull()
    expect(Buffer.byteLength(source as string), 'the build is a whole command').toBeGreaterThan(10_000)
    expect(collectNoOwnLinkLineDefects(source as string)).toEqual([])
    expect(phase9Block(source as string), 'Phase 9 says the command opens no PR itself: the Git agent does').toContain('creates no PR itself')
  })

  it('known-bad probes: a lost sentence, a doubled one and one outside the lead-in are each reported', () => {
    const real = requireDistFile('implement.md')
    const lost = real.replace(` ${NO_OWN_LINK_LINE}`, '')
    expect(lost, 'the lost seed must land').not.toBe(real)
    expect(collectNoOwnLinkLineDefects(lost)).toEqual(['Phase 9 holds the no-own-link-line sentence 0 times, expected once'])
    const noPrClause = real.replace(NO_OWN_LINK_LINE, "This command writes no link line of its own: it forwards Phase 1's link line verbatim.")
    expect(noPrClause, 'the clause seed must land').not.toBe(real)
    expect(collectNoOwnLinkLineDefects(noPrClause)).toEqual(['Phase 9 holds the no-own-link-line sentence 0 times, expected once'])
    const doubled = real.replace(NO_OWN_LINK_LINE,`${NO_OWN_LINK_LINE} ${NO_OWN_LINK_LINE}`)
    expect(doubled, 'the doubled seed must land').not.toBe(real)
    expect(collectNoOwnLinkLineDefects(doubled)).toEqual(['Phase 9 holds the no-own-link-line sentence 2 times, expected once'])
    const inSpawn = lost.replace('Open the pull request for this branch', `${NO_OWN_LINK_LINE} Open the pull request for this branch`)
    expect(inSpawn, 'the moved seed must land').not.toBe(lost)
    expect(collectNoOwnLinkLineDefects(inSpawn)).toEqual(['the sentence is not in the lead-in before the spawn'])
    expect(collectNoOwnLinkLineDefects(real.replace(PHASE9, '### Phase 9 later'))).toEqual(['no Phase 9 block'])
  })
})

// -------------------------------------------------------------------------
// The partial-PR rule (#793). One issue can need several PRs, and only the last
// one may close it. /implement captures the `Closes #{n}` line by default; only
// a task input that says the PR is one part of the issue swaps the verb to
// `Refs`, with the same number. The swap sits in the Phase 1 capture, so Phase 9
// still forwards the captured line verbatim. The Git agent's paste gate must then
// admit the line, or the PR loses its issue link — the observed defect.
// -------------------------------------------------------------------------

/** The capture bullet of ISSUE_PR_LINK, with its partial-PR rule: condition, then swap. */
const PARTIAL_PR_CAPTURE =
  '- `ISSUE_PR_LINK`: the `- **PR link line**:` line under `### Handoff Values`. ' +
  'If the input or plan marks a partial PR, replace only the closing word with `Refs` in an exact tracker link line.\n'

/** Named collector: how a built /implement fails to capture the link with the partial-PR rule. */
function collectPartialPrRuleDefects(source: string): string[] {
  const out: string[] = []
  const count = source.split(PARTIAL_PR_CAPTURE).length - 1
  if (count !== 1) out.push(`the rule-bearing ISSUE_PR_LINK capture appears ${count} times, expected once`)
  if (count === 1) {
    const capture = source.indexOf('**Capture from Track agent output**')
    const nextSpawn = source.indexOf('Spawn Git agent:', capture + 1)
    const rule = source.indexOf(PARTIAL_PR_CAPTURE)
    if (capture === -1 || nextSpawn === -1 || rule < capture || rule >= nextSpawn) {
      out.push('the rule is not in the Phase 1 Track capture')
    }
  }
  return out
}

describe('/implement partial-PR rule — Closes by default, Refs for one part of an issue (#793)', () => {
  const builds: ReadonlyArray<readonly [string, () => string | null]> = [
    ['on', () => requireDistFile('implement.md')],
    ['design-off', () => resolveVariantOffSource('design-off', 'commands', 'implement')],
    ['compliance-off', () => resolveVariantOffSource('compliance-off', 'commands', 'implement')],
    ['compliance-design-off', () => resolveVariantOffSource('compliance-design-off', 'commands', 'implement')],
  ]

  it.each(builds)('the %s build captures the link with the rule, once, in Phase 1', (_name, read) => {
    const source = read()
    expect(source, 'the build is read: the guard would pass vacuously on an empty one').not.toBeNull()
    expect(collectPartialPrRuleDefects(source as string)).toEqual([])
  })

  it('both paths reach the PR: the paste gate admits the default line and the partial line', () => {
    const github = collectPasteArms(PR_READY).get('github')
    expect(github, 'no github paste arm').toBeDefined()
    const arm = new RegExp(github!)
    expect(arm.test('Closes #102'), 'default path: the last PR closes the issue').toBe(true)
    expect(arm.test('Refs #102'), 'partial path: an earlier PR links the issue and leaves it open').toBe(true)
    expect(arm.test('Part of #102'), 'only one non-closing form is admitted').toBe(false)
    expect(PR_READY, 'the gate says which PR takes which form')
      .toContain('For any tracker, use `Refs` for partial work. Keep the closing line for the last PR.')
    expect(step4bOf(PR_READY), 'step 4b accepts both forms as given')
      .toContain('Keep the admitted closing or partial link as given.')
  })

  it('known-bad probes: an unconditional swap, a lost rule and a rule moved past Phase 9 are each reported', () => {
    const real = requireDistFile('implement.md')
    const unconditional = real.replace(
      'If the input or plan marks a partial PR, replace', 'Replace')
    expect(unconditional, 'the condition seed must land').not.toBe(real)
    expect(collectPartialPrRuleDefects(unconditional))
      .toEqual(['the rule-bearing ISSUE_PR_LINK capture appears 0 times, expected once'])
    const lost = real.replace(PARTIAL_PR_CAPTURE, '- `ISSUE_PR_LINK`: the `- **PR link line**:` line under `### Handoff Values`\n')
    expect(lost, 'the lost seed must land').not.toBe(real)
    expect(collectPartialPrRuleDefects(lost))
      .toEqual(['the rule-bearing ISSUE_PR_LINK capture appears 0 times, expected once'])
    const moved = lost.replace(PHASE9, `${PHASE9}\n\n${PARTIAL_PR_CAPTURE}`)
    expect(collectPartialPrRuleDefects(moved)).toEqual(['the rule is not in the Phase 1 Track capture'])
  })

  it('the default path is unchanged: Phase 9 forwards the captured line verbatim', () => {
    const real = requireDistFile('implement.md')
    const spawn = collectEnsurePrReadySpawns('implement.md', real)
    expect(spawn, 'one Phase 9 spawn').toHaveLength(1)
    expect(spawn[0].block).toContain('ISSUE_PR_LINK: {ISSUE_PR_LINK captured in Phase 1, or (none)}')
  })
})

describe('the first implementation commit can keep the PR link', () => {
  it('passes the commit input to the first Code spawn of each strategy only', () => {
    const text = requireDistFile('implement.md')
    const sites = collectCodeSpawnSites('implement.md', text)
      .filter(site => site.payload.includes('OPERATION: implement'))
    expect(sites.map(site => site.payload.includes('{COMMIT_LINK_FIELDS}'))).toEqual([true, true, false, true, false])
    const rule = text.split('\n').find(line => line.startsWith('For Jira or Linear only, set `COMMIT_LINK_FIELDS`'))
    expect(rule).toContain('`ISSUE_PR_LINK` verbatim')
    expect(rule).toContain('`BASE_REF:`')
    expect(rule).toContain('On GitHub, or with no link line, omit the `{COMMIT_LINK_FIELDS}` line.')
    expect(text).not.toContain('LINK_GATE')
  })

  /** The whole-line pattern the Code agent states for `COMMIT_LINK`. */
  function commitLinkPattern(agent: string): RegExp {
    const source = agent.match(/the whole line must match `(\^[^`]+\$)`, `BASE_REF`/)?.[1]
    if (source === undefined) throw new Error('the Code agent states no whole-line pattern for COMMIT_LINK')
    return new RegExp(source)
  }

  it('the Code agent pattern admits every line a jira or linear gate row admits, and no unsafe line', () => {
    const pattern = commitLinkPattern(fs.readFileSync(path.join(ROOT, 'dist', 'agents', 'code.md'), 'utf8'))
    const arms = collectPasteArms(PR_READY)
    // The longest key and number each row takes, and the shortest.
    const keys = ['A-1', 'AB-1', 'A_B-1', 'PROJ-12', `A${'B'.repeat(9)}-${'9'.repeat(9)}`, `A${'_'.repeat(9)}-1`]
    const samples = [
      ...PASTE_PAYLOADS.map(payload => payload.value),
      ...['Closes', 'Refs'].flatMap(word => keys.map(key => `${word} ${key}`)),
    ]
    for (const provider of ['jira', 'linear']) {
      const arm = arms.get(provider)
      expect(arm, `no paste arm for ${provider}`).toBeDefined()
      const admitted = samples.filter(sample => new RegExp(arm ?? '(?!)').test(sample))
      expect(admitted.length, `${provider} row admits no sample`).toBeGreaterThan(5)
      expect(admitted.filter(line => !pattern.test(line)), provider).toEqual([])
    }
    const refused = [
      'Fixes PROJ-12', 'Part of PROJ-12', 'closes PROJ-12', 'PROJ-12',
      'Closes PROJ-12\nmore', 'Refs PROJ-12\n', '\nRefs PROJ-12',
      'Closes PROJ-12 now', 'Refs PROJ-12, PROJ-13', 'Refs PROJ-12 ', ' Refs PROJ-12',
      'Closes #12', 'Refs #12', 'Closes proj-12', 'Closes PROJ-0',
    ]
    expect(refused.filter(line => pattern.test(line))).toEqual([])
  })

  it('no jira, linear or Code agent pattern closes a `GH` key, and each still links it with Refs', () => {
    const arms = collectPasteArms(PR_READY)
    const patterns: ReadonlyArray<readonly [string, RegExp]> = [
      ...['jira', 'linear'].map(provider => [provider, new RegExp(arms.get(provider) ?? '(?!)')] as const),
      ['code', commitLinkPattern(fs.readFileSync(path.join(ROOT, 'dist', 'agents', 'code.md'), 'utf8'))],
    ]
    for (const [name, pattern] of patterns) {
      expect(['Closes GH-1', 'Closes GH-142'].filter(line => pattern.test(line)), name).toEqual([])
      const accepted = ['Refs GH-1', 'Refs GH-142', 'Closes GHX-1', 'Closes AGH-1']
      expect(accepted.filter(line => !pattern.test(line)), name).toEqual([])
    }
  })

  /** The checks before the Code agent writes the link: what it reports and what stays silent. */
  const COMMIT_LINK_CHECKS = '`BASE_REF` be 40 or 64 hex and `{BASE_REF}..HEAD` messages read in full; ' +
    'else omit it and list `commit link omitted: {reason}` under `### Not tested or assumed`. ' +
    'If one has the exact line, omit it silently.'

  it('states the pattern itself, skips an exact prior line and writes the link as data', () => {
    const code = fs.readFileSync(path.join(ROOT, 'dist', 'agents', 'code.md'), 'utf8')
    const rule = code.split('\n').find(line => line.includes('**Commit link.**'))
    expect(rule ?? '').toContain('If given, the whole line must match')
    expect(rule).toContain(COMMIT_LINK_CHECKS)
    expect(rule).not.toContain('LINK_GATE')
    expect(rule).toContain('`{BASE_REF}..HEAD`')
    expect(rule).toContain('has the exact line')
    expect(rule).toContain('last before trailers')
    expect(rule).toContain('Write')
    expect(rule).toContain('`git commit -F`')
    expect(rule).toContain('Never put the line in shell text')
    expect(rule).toContain('No amend, rewrite or empty commit')
    for (const agent of ['fix']) {
      const text = fs.readFileSync(path.join(ROOT, 'dist', 'agents', `${agent}.md`), 'utf8')
      expect(text).not.toContain('**Commit link.**')
    }
  })
})

describe('ensure-pr-ready opens the PR (D-LINK-VERBATIM, D-COMMIT-EXPLICIT, D-PR-EXISTS)', () => {
  /** The six inputs #448 added to the operation, all optional. */
  const NEW_INPUTS = ['BASE_BRANCH', 'TASK_ID', 'ISSUE_NUMBER', 'ISSUE_PR_LINK', 'PR_EXCEPTIONS', 'COMMIT_UNCOMMITTED'] as const

  /** Named collector: what the shared ensure-pr-ready reference lacks of the PR-opening rules. */
  function collectPrOpenDefects(ref: string): string[] {
    const out: string[] = []
    const need = (what: string, ok: boolean): void => { if (!ok) out.push(what) }
    const input = ref.split('\n').find(l => l.startsWith('**Input:**')) ?? ''
    for (const key of NEW_INPUTS) need(`the Input line does not declare ${key} as optional`, input.includes(`\`${key}\` (optional)`))
    need('a given link is final, pasted without step 4b resolving',
      ref.includes("**A given `ISSUE_PR_LINK` is final.**") && ref.includes('step 4b does not resolve a number'))
    need('a given none is final too, and only an absent link reaches step 4b',
      ref.includes('When it is given, `(none)` included,') && ref.includes('Only an absent `ISSUE_PR_LINK` needs a handoff in step 4b'))
    need('step 4b skips its resolution for a given link', step4bOf(ref).includes('When `ISSUE_PR_LINK` is absent,'))
    need('COMMIT_UNCOMMITTED defaults to true', ref.includes('`COMMIT_UNCOMMITTED` is `true` when absent'))
    need('false commits nothing and lists the stray files', ref.includes('When it is `false`, commit nothing') && ref.includes('list each uncommitted path under `### Uncommitted files`'))
    need('false opens the PR from HEAD', ref.includes('step 4a opens the PR from HEAD'))
    need('the Output template carries the uncommitted-files section', ref.includes('### Uncommitted files\n{only when `COMMIT_UNCOMMITTED` is `false`'))
    need('a failed scrub still creates the PR with a minimal body', ref.includes('**On scrubber failure** (non-zero exit or script missing): still create the PR — PR existence is the deliverable'))
    need('the degraded line is the redaction one', ref.includes('plus the literal line `TRACEABILITY: DEGRADED (redaction unavailable)`'))
    need('the raw body is never posted', ref.includes('Never post `$DEVFLOW_BODY_RAW`.'))
    need('a given base is checked by reading, written to a new file in a mktemp -d folder with the Write tool, and an empty or missing file opens no PR',
      ref.includes(`When \`BASE_BRANCH\` is given, check it first against the step-5a name check (${JUDGE_BY_READING}).`) &&
      ref.includes('Then Write `BASE_BRANCH` to a new file in a `mktemp -d` folder (`{name file}`).') &&
      ref.includes('A failed `test -s` (an empty file, or none after a failed Write) ends with Status BLOCKED and no PR.'))
    // The 4a base, the 4c title and the 5a name each have a Write step.
    need('a failed Write is a missing value, never a shell write', ref.split(WRITE_FAILURE).length - 1 >= 3)
    need('the base reaches gh pr create only from the name file', ref.includes('`test -s "$F" && gh pr create … --base="$(cat -- "$F")"`') && (ref.match(/gh pr create[^\n`]*--base\S*/g) ?? []).every(call => call.endsWith('--base="$(cat')))
    need('the name file is removed after the last create attempt, so a scrubber failure opens the PR with the given base',
      ref.includes(`${NAME_FILE_REMOVAL}.`))
    need('the D11 trap is unchanged and no second exit trap is armed for the base', ref.includes('The D11 trap stays unchanged: its rm list does not gain the name file, and no second EXIT trap is armed.'))
    need('exactly one test-plan check', ref.split('verify-evidence.cjs" check block').length - 1 === 1)
    return out
  }

  it('the shared reference carries the PR-opening rules', () => {
    expect(collectPrOpenDefects(PR_READY)).toEqual([])
  })

  it('known-bad probes: each lost rule is reported by name', () => {
    const real = ensurePrReadyReference()
    const seeds: ReadonlyArray<{ from: string; to: string; expected: string }> = [
      { from: 'When `ISSUE_PR_LINK` is absent,', to: 'When `ISSUE_PR_LINK` is given,', expected: 'step 4b skips its resolution for a given link' },
      { from: 'Only an absent `ISSUE_PR_LINK` needs a handoff in step 4b', to: 'An absent or `(none)` `ISSUE_PR_LINK` goes to step 4b', expected: 'a given none is final too, and only an absent link reaches step 4b' },
      { from: '`COMMIT_UNCOMMITTED` is `true` when absent', to: '`COMMIT_UNCOMMITTED` is `false` when absent', expected: 'COMMIT_UNCOMMITTED defaults to true' },
      { from: 'When it is `false`, commit nothing', to: 'When it is `false`, commit anyway', expected: 'false commits nothing and lists the stray files' },
      { from: '**On scrubber failure** (non-zero exit or script missing): still create the PR — PR existence is the deliverable', to: '**On scrubber failure** (non-zero exit or script missing): create no PR', expected: 'a failed scrub still creates the PR with a minimal body' },
      { from: 'plus the literal line `TRACEABILITY: DEGRADED (redaction unavailable)`', to: 'plus a warning', expected: 'the degraded line is the redaction one' },
      { from: '--base="$(cat -- "$F")"', to: '--base "$BASE_BRANCH"', expected: 'the base reaches gh pr create only from the name file' },
      { from: 'Then Write `BASE_BRANCH` to a new file in a `mktemp -d` folder (`{name file}`).', to: 'Run `printf "%s" "$BASE_BRANCH" > "$F"`.', expected: 'a given base is checked by reading, written to a new file in a mktemp -d folder with the Write tool, and an empty or missing file opens no PR' },
      { from: WRITE_FAILURE, to: 'If the Write tool fails, write it with a shell command.', expected: 'a failed Write is a missing value, never a shell write' },
      { from: 'after the last create attempt, `rm -- "$F"; rmdir -- "${F%/*}"`', to: 'after the first create attempt, `rm -- "$F"; rmdir -- "${F%/*}"`', expected: 'the name file is removed after the last create attempt, so a scrubber failure opens the PR with the given base' },
      { from: 'and no second EXIT trap is armed', to: 'and a second EXIT trap is armed', expected: 'the D11 trap is unchanged and no second exit trap is armed for the base' },
      { from: '`ISSUE_PR_LINK` (optional), ', to: '', expected: 'the Input line does not declare ISSUE_PR_LINK as optional' },
    ]
    for (const seed of seeds) {
      const wounded = real.replace(seed.from, seed.to)
      expect(wounded, `${seed.expected}: the seed must land`).not.toBe(real)
      expect(collectPrOpenDefects(wounded), seed.expected).toContain(seed.expected)
    }
    // A second test-plan check is the duplicate the merge exists to prevent.
    expect(collectPrOpenDefects(`${real}\nnode "$HOME/.devflow/scripts/verify-evidence.cjs" check block again`))
      .toContain('exactly one test-plan check')
  })
})

// -------------------------------------------------------------------------
// PR_TEST_PLAN_BLOCK forwarding — every ensure-pr-ready spawn carries it (#365, AC-5).
//
// ensure-pr-ready creates the PR for /code-review and /bug-analysis, and step
// 4a pastes a caller's test-plan block behind `check block`. A fence that drops
// the key leaves that paste with nothing to paste, silently: the PR opens with
// no test plan and nothing reports it. Each caller renders the block from
// /implement's evidence file alone (D8), with the branch slug shape-gated and
// the path double-quoted, so the slug never reaches a shell unchecked.
//
// The caller set is NAMED and then cross-checked against discovery over every
// compiled command, both ways: a new ensure-pr-ready caller goes red here until it
// joins the named set — and with it this arm. No caller passes a wave block: the
// test-plan block is the one caller block the step takes.
// -------------------------------------------------------------------------

/** The two review hosts: they render the test-plan block from /implement's evidence file (D8). */
const REVIEW_CALLERS: readonly string[] = ['code-review.md', 'bug-analysis.md']

/** The pipeline host: its Phase 9 opens the PR and passes /implement's own PR_TEST_PLAN_BLOCK, rendered in Phase 1. */
const IMPLEMENT_CALLER = 'implement.md'

/** The deployed commands that spawn ensure-pr-ready. Named, and cross-checked against discovery. */
const PLAN_CALLERS: readonly string[] = [...REVIEW_CALLERS, IMPLEMENT_CALLER]

/** Every caller: those with a test-plan block, and /release, whose pull request has none and passes `(none)`. */
const ENSURE_PR_READY_CALLERS: readonly string[] = [...PLAN_CALLERS, 'release.md']

const ENSURE_PR_READY_OP = 'OPERATION: ensure-pr-ready'

/**
 * Named collector: every spawn payload that runs `OPERATION: ensure-pr-ready`.
 *
 * Blank-line bounded, the unit `collectIssueSpawnPayloads` reads, so one fence is
 * one payload. Bounded: a corpus with more sites than MAX_SITES is reported
 * rather than silently truncated.
 */
function collectEnsurePrReadySpawns(file: string, source: string): SpawnPayload[] {
  const MAX_SITES = 16
  const lines = source.split('\n')
  const payloads: SpawnPayload[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes(ENSURE_PR_READY_OP)) continue
    let start = i
    while (start > 0 && lines[start - 1].trim() !== '') start--
    let end = i
    while (end < lines.length - 1 && lines[end + 1].trim() !== '') end++
    if (payloads.length >= MAX_SITES) {
      throw new Error(`${file}: more than ${MAX_SITES} ${ENSURE_PR_READY_OP} sites — bound exceeded, scan aborted`)
    }
    payloads.push({ file, line: i + 1, block: lines.slice(start, end + 1).join('\n') })
  }
  return payloads
}

/**
 * Named collector: disagreements between the named caller set and discovery over
 * a command corpus — an unnamed spawner, or a named file that no longer spawns.
 */
function collectCallerDrift(
  corpus: ReadonlyArray<{ readonly name: string; readonly content: string }>,
  named: readonly string[],
): string[] {
  const discovered = corpus.filter(c => c.content.includes(ENSURE_PR_READY_OP)).map(c => c.name)
  return [
    ...discovered.filter(n => !named.includes(n)).map(n => `${n}: spawns ensure-pr-ready but is not a named caller`),
    ...named.filter(n => !discovered.includes(n)).map(n => `${n}: named caller spawns no ensure-pr-ready`),
  ]
}

/** The ensure-pr-ready payloads that do not pass the test-plan block — rendered for the failure message. */
function collectUnforwardedTestPlanSites(payloads: readonly SpawnPayload[]): string[] {
  return payloads.filter(p => !p.block.includes('PR_TEST_PLAN_BLOCK:')).map(p => `${p.file}:${p.line}`)
}

/** The caller's render paragraph: from its lead to the spawn it feeds. */
function testPlanRenderText(source: string): string | null {
  const at = source.indexOf('Render the test-plan block')
  if (at === -1) return null
  const end = source.indexOf(ENSURE_PR_READY_OP, at)
  return end === -1 ? null : source.slice(at, end)
}

/** The render command each caller runs: the slug-built path, double-quoted, then its exit code. */
const QUOTED_RENDER_RE = /verify-evidence\.cjs" render --plan "[^"\s]*\.devflow\/docs\/evidence-\{branch_slug\}\.md"; echo "exit=\$\?"/

/** Named collector: what a caller's PR_TEST_PLAN_BLOCK rendering fails to state. */
function collectTestPlanRenderDefects(file: string, source: string): string[] {
  const text = testPlanRenderText(source)
  if (text === null) return [`${file}: no test-plan render before the ensure-pr-ready spawn`]
  const out: string[] = []
  const need = (what: string, ok: boolean): void => { if (!ok) out.push(`${file}: ${what}`) }
  need('the block comes from /implement\'s evidence file alone', text.includes("from `/devflow:implement`'s evidence file, and from nothing else"))
  need('the slug is shape-gated', text.includes(EVIDENCE_RENDER_GATE))
  need('the evidence path is double-quoted', QUOTED_RENDER_RE.test(text))
  need('only `exit=0` yields the block, else `(none)`',
    text.includes('On `exit=0`, `PR_TEST_PLAN_BLOCK` is its stdout byte for byte without that `exit=` line; in every other case it is `(none)`'))
  return out
}

/** Named collector: the lines of a deployed command that still name the removed wave block key. */
function collectWaveBlockKeyLeaks(file: string, source: string): string[] {
  return source.split('\n').flatMap((l, i) => l.includes('PR_WAVE_BLOCK') ? [`${file}:${i + 1}: passes PR_WAVE_BLOCK, which no host has`] : [])
}

describe('PR_TEST_PLAN_BLOCK forwarding — every ensure-pr-ready spawn carries the key (AC-5)', () => {
  it('the named caller set is exactly the compiled commands that spawn ensure-pr-ready', async () => {
    const { run, root } = await buildCommittedTree()
    expect(run.status, `the committed-tree build must succeed.\n${run.combined}`).toBe(0)
    const corpus = fs.readdirSync(path.join(root, 'dist', 'commands'))
      .filter(f => f.endsWith('.md'))
      .map(name => ({ name, content: requireDistFile(name, root) }))
    // LOWERED 10 -> 9 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the four
    // dynamic command hosts left the roster, so the counted code is removed and no coverage is lost.
    expect(corpus.length, 'no compiled command — the discovery corpus is empty').toBeGreaterThan(9)
    expect(
      collectCallerDrift(corpus, ENSURE_PR_READY_CALLERS),
      'an ensure-pr-ready caller outside the named set is a spawn this seam never reads — add it to ' +
      'ENSURE_PR_READY_CALLERS (and give it the key); a named caller that no longer spawns is a stale entry',
    ).toEqual([])

    // Known-bad probe: a new spawner outside the set, and a named caller that lost its spawn.
    const seeded = corpus.map(c =>
      c.name === 'resolve.md' ? { ...c, content: `${c.content}\n"${ENSURE_PR_READY_OP}\n` }
      : c.name === 'bug-analysis.md' ? { ...c, content: c.content.split(ENSURE_PR_READY_OP).join('OPERATION: validate-branch') }
      : c)
    expect(collectCallerDrift(seeded, ENSURE_PR_READY_CALLERS)).toEqual([
      'resolve.md: spawns ensure-pr-ready but is not a named caller',
      'bug-analysis.md: named caller spawns no ensure-pr-ready',
    ])
    // …and /implement's Phase 9 (#448) dropped from the named set is the drift this arm caught.
    expect(collectCallerDrift(corpus, REVIEW_CALLERS)).toEqual([
      `${IMPLEMENT_CALLER}: spawns ensure-pr-ready but is not a named caller`,
      'release.md: spawns ensure-pr-ready but is not a named caller',
    ])
  }, 20_000) // pays for the memoised committed-tree build.

  it('every ensure-pr-ready spawn passes PR_TEST_PLAN_BLOCK', async () => {
    const { root } = await buildCommittedTree()
    const payloads = ENSURE_PR_READY_CALLERS.flatMap(name => collectEnsurePrReadySpawns(name, requireDistFile(name, root)))
    for (const name of ENSURE_PR_READY_CALLERS) {
      expect(payloads.some(p => p.file === name), `${name} contributed no ensure-pr-ready spawn`).toBe(true)
    }
    expect(
      collectUnforwardedTestPlanSites(payloads),
      'ensure-pr-ready spawn(s) without PR_TEST_PLAN_BLOCK — step 4a would have no test plan to paste',
    ).toEqual([])
    for (const p of payloads) {
      expect(p.block, `${p.file}:${p.line}: the key must carry the rendered value or (none)`)
        .toContain(PLAN_CALLERS.includes(p.file) ? 'PR_TEST_PLAN_BLOCK: {PR_TEST_PLAN_BLOCK verbatim, or (none)}' : '`PR_TEST_PLAN_BLOCK: (none)`')
    }
  }, 20_000)

  it('each review caller renders the block from /implement\'s evidence file, slug-gated and quoted, before the spawn', async () => {
    const { root } = await buildCommittedTree()
    expect(REVIEW_CALLERS.flatMap(name => collectTestPlanRenderDefects(name, requireDistFile(name, root))))
      .toEqual([])
  }, 20_000)

  it('no host passes PR_WAVE_BLOCK', async () => {
    const { run, root } = await buildCommittedTree()
    expect(run.status, `the committed-tree build must succeed.\n${run.combined}`).toBe(0)
    const names = fs.readdirSync(path.join(root, 'dist', 'commands')).filter(f => f.endsWith('.md'))
    expect(names, 'the named callers are in the corpus the scan reads').toEqual(expect.arrayContaining([...ENSURE_PR_READY_CALLERS]))
    expect(names.flatMap(name => collectWaveBlockKeyLeaks(name, requireDistFile(name, root)))).toEqual([])
  }, 20_000)

  it('known-bad probe: a host that gains a wave block key is reported', async () => {
    const { root } = await buildCommittedTree()
    const review = requireDistFile('code-review.md', root)
    expect(collectWaveBlockKeyLeaks('code-review.md', review), 'the real text is clean, so the seed fails for its own reason').toEqual([])
    const gained = review.replace(/^(PR_TEST_PLAN_BLOCK: .*)$/m, '$1\nPR_WAVE_BLOCK: {PR_WAVE_BLOCK verbatim}')
    expect(gained, 'the gain seed must land').not.toBe(review)
    expect(collectWaveBlockKeyLeaks('code-review.md', gained)).toEqual([
      expect.stringContaining('passes PR_WAVE_BLOCK'),
    ])
  }, 20_000)

  it('known-bad probes: a dropped key, an unquoted path and an ungated slug are reported', async () => {
    const { root } = await buildCommittedTree()
    const real = requireDistFile('code-review.md', root)

    const dropped = real.replace(/^PR_TEST_PLAN_BLOCK: .*\n/m, '')
    expect(dropped, 'the drop seed must land').not.toBe(real)
    const sites = collectUnforwardedTestPlanSites(collectEnsurePrReadySpawns('code-review.md', dropped))
    expect(sites.length, 'dropping the key must leave exactly one site unforwarded').toBe(1)

    const unquoted = real.replace(/render --plan "([^"]*)"/, 'render --plan $1')
    expect(unquoted, 'the unquoting seed must land').not.toBe(real)
    expect(collectTestPlanRenderDefects('code-review.md', unquoted)).toEqual(['code-review.md: the evidence path is double-quoted'])

    const ungated = real.replace(EVIDENCE_RENDER_GATE, 'When the file exists')
    expect(ungated, 'the gate seed must land').not.toBe(real)
    expect(collectTestPlanRenderDefects('code-review.md', ungated)).toEqual(['code-review.md: the slug is shape-gated'])

    expect(collectTestPlanRenderDefects('bug-analysis.md', real.replace('Render the test-plan block', 'Render the block')))
      .toEqual(['bug-analysis.md: no test-plan render before the ensure-pr-ready spawn'])
  }, 20_000)
})
