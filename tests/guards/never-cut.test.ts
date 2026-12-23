/**
 * The never-cut prompt items stay in every build.
 *
 * A prompt cut that trims text must not remove a rule that no other test pins. NEVER_CUT_ITEMS is the one
 * closed list of those rules: each entry names the rule, the source file that holds its text, one short
 * exact span that carries the rule, and the builds that must hold it. The compiled builds are read, never
 * the sources alone, because the compiled file is what a user installs. A build holds a span exactly once.
 *
 * Doctrine, as in the other prompt guards: one named collector (collectNeverCutDefects), known-bad probes
 * driven through that same collector, and loud corpus reads. A missing manifest, host or build file is an
 * error, never a skip, and a list entry that names no build is a defect, never a pass.
 *
 * What a green run does NOT prove: it proves the files carry the text. It does not prove that a model
 * follows it. Other tests keep their own pins of the same text; this list does not replace them.
 */

import { assert, describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import * as path from 'path'

import { VARIANT_MANIFEST_REL_PATH, VARIANT_MANIFEST_VERSION, variantArm } from '../../src/core/curation-variants.js'
import { ROOT, compiledBuilds, countOf, seedOnce, type Build } from '../helpers.js'

// ---------------------------------------------------------------------------
// 1. The builds: read from the build's own manifest (compiledBuilds), so a new variant cannot escape the list
// ---------------------------------------------------------------------------

type BuildSetName =
  | 'implement'
  | 'implement (compliance on)'
  | 'plan'
  | 'code'
  | 'evaluate'
  | 'docs-framework'
  | 'react rule'
  | 'react skill'

const IMPLEMENT = compiledBuilds('commands', 'implement')

const CORPUS: ReadonlyMap<BuildSetName, readonly Build[]> = new Map<BuildSetName, readonly Build[]>([
  ['implement', IMPLEMENT],
  ['implement (compliance on)', IMPLEMENT.filter(b => variantArm(b.key, 'compliance') === 'on')],
  ['plan', compiledBuilds('commands', 'plan')],
  ['code', compiledBuilds('agents', 'code')],
  ['evaluate', compiledBuilds('agents', 'evaluate')],
  // A skill installs as is: the source file is the build.
  [
    'docs-framework',
    [
      {
        key: 'on',
        label: 'docs-framework (skill)',
        text: readFileSync(path.join(ROOT, 'src', 'assets', 'skills', 'docs-framework', 'SKILL.md'), 'utf-8'),
      },
    ],
  ],
  // A rule and a skill install as they are: the source file is the build. Two sets, because a set holds one text per build.
  [
    'react rule',
    [
      {
        key: 'on',
        label: 'react (rule)',
        text: readFileSync(path.join(ROOT, 'src', 'assets', 'rules', 'react.md'), 'utf-8'),
      },
    ],
  ],
  [
    'react skill',
    [
      {
        key: 'on',
        label: 'react (skill)',
        text: readFileSync(path.join(ROOT, 'src', 'assets', 'skills', 'react', 'SKILL.md'), 'utf-8'),
      },
    ],
  ],
])

// ---------------------------------------------------------------------------
// 2. The list
// ---------------------------------------------------------------------------

interface NeverCutItem {
  /** The rule, said as the defect that reports it lost. */
  readonly name: string
  /** The file under src/assets that holds the text: where a deliberate change is made. */
  readonly source: string
  /** One exact span that carries the rule. */
  readonly text: string
  /** The builds that must hold it, each exactly once. */
  readonly builds: BuildSetName
}

// Each span holds its whole test-ID bullet after the list marker.
// The probes below cut each bullet head, and a separate test checks for the no-personal-data clause.
const REACT_RULE_TEST_ID_SPAN =
  '`data-testid` on interactive elements, scope containers, list rows and dynamic text: ' +
  'static kebab-case `feature-component-element`, unique in scope, never display text or a generated, random, hashed or index value; ' +
  'interpolate only an opaque record ID (`order-row-${order.id}`), never an email, name, username or other personal data; ' +
  'forward it to the DOM element, never spread an external data object onto it; keep it in production builds, never behind a NODE_ENV check'
const REACT_SKILL_TEST_ID_SPAN =
  'Flag a missing `data-testid` on an interactive element, scope container, list row or dynamic text, ' +
  'and one that is generated, random, hashed, index-based or holds display text or personal data.'

// A cut never removes an item here; a deliberate change of an item updates this list in the same commit.
export const NEVER_CUT_ITEMS: readonly NeverCutItem[] = [
  {
    name: 'the evidence file lead does not say it stays after the PR exists, so a cleanup could delete it',
    source: 'commands/implement.mds',
    text: 'it stays after the PR exists',
    builds: 'implement',
  },
  {
    name: 'the whole command input does not become the issue token',
    source: 'commands/implement.mds',
    text: 'set `ISSUE_INPUT` to the whole `COMMAND_INPUT`',
    builds: 'implement',
  },
  {
    name: 'the issue token is not gated on one token and passed verbatim without a provider test',
    source: 'commands/implement.mds',
    text: 'only for a single whitespace-delimited token. Forward it verbatim, without a provider test.',
    builds: 'implement',
  },
  {
    name: 'a multi-token task description is reduced to an issue token or cut short',
    source: 'commands/implement.mds',
    text: 'Set `TASK_DESCRIPTION` to all of `COMMAND_INPUT` if it has two or more tokens and is not a plan.',
    builds: 'implement',
  },
  {
    name: 'an input that ends in .md does not take the plan document path',
    source: 'commands/implement.mds',
    text: '**Plan Document Handling** (`COMMAND_INPUT` ends in `.md`)',
    builds: 'implement',
  },
  {
    name: 'the plan frontmatter issue does not supply ISSUE_INPUT or pending counts as an issue',
    source: 'commands/implement.mds',
    text: 'Set `ISSUE_INPUT` to the frontmatter `issue`, if present. If it is `pending`, treat it as absent.',
    builds: 'implement',
  },
  {
    name: 'a Track result with no usable issue can give facts to Git setup',
    source: 'commands/implement.mds',
    text: 'Keep no issue values and pass no issue facts to setup-task.',
    builds: 'implement',
  },
  {
    name: 'a plan document path can reach ISSUE_INPUT',
    source: 'commands/implement.mds',
    text: 'Never pass the plan path as `ISSUE_INPUT`.',
    builds: 'implement',
  },
  {
    name: 'a plan path is not passed as PLAN_ARTIFACT_PATH',
    source: 'commands/implement.mds',
    text: 'PLAN_ARTIFACT_PATH: {PLAN_FILE, if given}',
    builds: 'implement (compliance on)',
  },
  {
    name: 'a DEGRADED status line is not barred from being read as issue content',
    source: 'commands/plan.mds',
    text: 'infer no issue content from the status line.',
    builds: 'plan',
  },
  {
    name: 'the Gate 0 first question is not framed as multiple choice when 2-3 interpretations exist',
    source: 'commands/plan.mds',
    text: 'Frame as multiple choice when 2-3 interpretations exist.',
    builds: 'plan',
  },
  {
    name: 'issue-fix does not bar re-litigating the Triage dispositions',
    source: 'agents/code.mds',
    text: 'Fix only the listed issues. Triage marked them FIX_NOW. Do not re-litigate dispositions.',
    builds: 'code',
  },
  {
    name: 'issue-fix does not put same-file issues in one commit, so two Code agents could edit one file at once',
    source: 'agents/code.mds',
    text: 'Same-file issues → one commit (never two Code agents editing the same file concurrently)',
    builds: 'code',
  },
  {
    name: 'issue-fix does not let a Return block in the spawn replace the return report shape',
    source: 'agents/code.mds',
    text: '**Return report** (a Return block in the spawn replaces this shape):',
    builds: 'code',
  },
  {
    name: 'Evaluate has no Report as MISALIGNED list',
    source: 'agents/evaluate.mds',
    text: '**Report as MISALIGNED:**',
    builds: 'evaluate',
  },
  {
    name: 'Evaluate does not report missing plan steps or acceptance criteria as MISALIGNED',
    source: 'agents/evaluate.mds',
    text: '- Any missing plan steps or acceptance criteria',
    builds: 'evaluate',
  },
  {
    name: 'Evaluate does not report out-of-scope additions as MISALIGNED',
    source: 'agents/evaluate.mds',
    text: '- Out-of-scope additions not justified by design',
    builds: 'evaluate',
  },
  {
    name: 'Evaluate does not report partial implementations as MISALIGNED',
    source: 'agents/evaluate.mds',
    text: '- Partial implementations',
    builds: 'evaluate',
  },
  {
    name: 'Evaluate does not report intent drift as MISALIGNED',
    source: 'agents/evaluate.mds',
    text: '- Intent drift',
    builds: 'evaluate',
  },
  {
    name: 'the design document name has no example',
    source: 'skills/docs-framework/SKILL.md',
    text: '`42-jwt-auth.2026-04-07_1430.md`',
    builds: 'docs-framework',
  },
  {
    name: 'the React rule does not require stable test IDs on interactive elements, scope containers, list rows and dynamic text, ban display text and generated, random, hashed or index values, or limit interpolation to opaque record IDs',
    source: 'rules/react.md',
    text: REACT_RULE_TEST_ID_SPAN,
    builds: 'react rule',
  },
  {
    name: 'the React rule does not tell a test to query by role, label or text before a test ID, so tests select by test ID first',
    source: 'rules/react.md',
    text: "Tests query by role, label or text first (getByRole('button', { name: 'Save' })); use getByTestId only when no such query finds the element",
    builds: 'react rule',
  },
  {
    name: 'the React review bullet does not flag missing test IDs on the required elements or test IDs that use generated, random or hashed values, indexes, display text or personal data',
    source: 'skills/react/SKILL.md',
    text: REACT_SKILL_TEST_ID_SPAN,
    builds: 'react skill',
  },
  {
    name: 'the React review does not require input parsing and authorization in inline server functions and all server file exports',
    source: 'skills/react/SKILL.md',
    text: "Inline `'use server'` functions and all `'use server'` file exports are public endpoints. Parse input and check authorization in each.",
    builds: 'react skill',
  },
  {
    name: 'the React rule does not require input parsing and authorization in inline server functions and all server file exports',
    source: 'rules/react.md',
    text: "Inline `'use server'` functions and all `'use server'` file exports are public endpoints. Parse input and check authorization in each.",
    builds: 'react rule',
  },
]

// ---------------------------------------------------------------------------
// 3. The collector
// ---------------------------------------------------------------------------

const defectOf = (label: string, item: NeverCutItem): string => `${label}: ${item.name} [${item.source}]`

const noBuildDefectOf = (item: NeverCutItem): string => `${item.builds}: no build is read for: ${item.name} [${item.source}]`

/** Named collector: each build that does not hold an item's text exactly once, and each item whose set holds no build. */
export function collectNeverCutDefects(
  corpus: ReadonlyMap<BuildSetName, readonly Build[]>,
  items: readonly NeverCutItem[],
): string[] {
  const defects: string[] = []
  for (const item of items) {
    const builds = corpus.get(item.builds) ?? []
    if (builds.length === 0) {
      defects.push(noBuildDefectOf(item))
      continue
    }
    for (const build of builds) {
      if (countOf(build.text, item.text) !== 1) defects.push(defectOf(build.label, item))
    }
  }
  return defects
}

/** The corpus with the builds of one set replaced. */
function withBuilds(
  corpus: ReadonlyMap<BuildSetName, readonly Build[]>,
  set: BuildSetName,
  builds: readonly Build[],
): ReadonlyMap<BuildSetName, readonly Build[]> {
  return new Map<BuildSetName, readonly Build[]>([...corpus, [set, builds]])
}

// ---------------------------------------------------------------------------
// 4. The tests
// ---------------------------------------------------------------------------

/** The probes start from the live builds, so a live defect is reported once, by the test that owns it. */
function requireCleanBaseline(): void {
  expect(
    collectNeverCutDefects(CORPUS, NEVER_CUT_ITEMS),
    'a live build already lacks an item, so the probes cannot start: fix the build first',
  ).toEqual([])
}

describe('the never-cut prompt items are in every build', () => {
  it('reads each target in the builds that the build writes', () => {
    const labels = (set: BuildSetName): string[] => (CORPUS.get(set) ?? []).map(b => b.label)
    expect(labels('implement')).toEqual(['implement (on)', 'implement (curation-off)', 'implement (compliance-off)', 'implement (both-off)',
      'implement (design-off)', 'implement (curation-design-off)', 'implement (compliance-design-off)', 'implement (curation-compliance-design-off)'])
    expect(labels('implement (compliance on)')).toEqual(['implement (on)', 'implement (curation-off)', 'implement (design-off)', 'implement (curation-design-off)'])
    expect(labels('plan')).toEqual(['plan (on)', 'plan (curation-off)', 'plan (compliance-off)', 'plan (both-off)'])
    expect(labels('code')).toEqual(['code (on)', 'code (curation-off)', 'code (tdd-off)', 'code (curation-tdd-off)'])
    expect(labels('evaluate')).toEqual(['evaluate (on)', 'evaluate (design-off)'])
    expect(labels('docs-framework')).toEqual(['docs-framework (skill)'])
    expect(labels('react rule')).toEqual(['react (rule)'])
    expect(labels('react skill')).toEqual(['react (skill)'])
    for (const [set, builds] of CORPUS) {
      const floor = set === 'react rule' || set === 'react skill' ? 500 : 1_000
      for (const build of builds) expect(build.text.length, `${build.label} is read: expected more than ${floor} characters`).toBeGreaterThan(floor)
    }
  })

  it('the list is closed: every item has a distinct name, a text and a set that is read', () => {
    expect(NEVER_CUT_ITEMS, 'an item was added or removed: update this count in the same commit').toHaveLength(25)
    expect(new Set(NEVER_CUT_ITEMS.map(i => i.name)).size, 'two items share a name').toBe(NEVER_CUT_ITEMS.length)
    for (const item of NEVER_CUT_ITEMS) {
      expect(item.text.length, `${item.name}: an empty text would match anywhere`).toBeGreaterThan(10)
      expect(CORPUS.has(item.builds), `${item.name}: the set ${item.builds} is not read`).toBe(true)
    }
  })

  it('each of the two test-ID spans holds the no-personal-data clause', () => {
    for (const span of [REACT_RULE_TEST_ID_SPAN, REACT_SKILL_TEST_ID_SPAN]) {
      expect(NEVER_CUT_ITEMS.some(i => i.text === span), 'the span is a listed item').toBe(true)
      expect(span).toContain('personal data')
    }
  })

  it('every item text is present exactly once in each build that the item names', () => {
    expect(collectNeverCutDefects(CORPUS, NEVER_CUT_ITEMS)).toEqual([])
  })

  it('known-bad probes: a text cut from any one build reports exactly that item in that build', () => {
    requireCleanBaseline()
    for (const item of NEVER_CUT_ITEMS) {
      const builds = CORPUS.get(item.builds) ?? []
      builds.forEach((build, at) => {
        const cut = builds.map((b, i) => (i === at ? { ...b, text: seedOnce(b.text, item.text, '') } : b))
        expect(collectNeverCutDefects(withBuilds(CORPUS, item.builds, cut), NEVER_CUT_ITEMS), `${item.name} cut from ${build.label}`).toEqual([
          defectOf(build.label, item),
        ])
      })
    }
  })

  it.each([
    ['react rule', 'unique in scope, ', REACT_RULE_TEST_ID_SPAN],
    ['react skill', 'missing ', REACT_SKILL_TEST_ID_SPAN],
  ] as const)('known-bad probe: a cut at the head of the %s test-ID bullet is reported', (set, head, span) => {
    requireCleanBaseline()
    const [build] = CORPUS.get(set) ?? []
    const item = NEVER_CUT_ITEMS.find(i => i.builds === set && i.text === span)
    assert(build && item, `${set}: the build and its test-ID span must exist`)
    const cut = { ...build, text: seedOnce(build.text, head, '') }
    expect(collectNeverCutDefects(withBuilds(CORPUS, set, [cut]), NEVER_CUT_ITEMS)).toEqual([defectOf(build.label, item)])
  })

  it('known-bad probe: a text that occurs twice in a build is reported', () => {
    requireCleanBaseline()
    const item = NEVER_CUT_ITEMS[0]
    const [first, ...rest] = CORPUS.get(item.builds) ?? []
    const doubled = { ...first, text: `${first.text}\n${item.text}` }
    expect(collectNeverCutDefects(withBuilds(CORPUS, item.builds, [doubled, ...rest]), NEVER_CUT_ITEMS)).toEqual([defectOf(doubled.label, item)])
  })

  it('known-bad probe: an item whose set holds no build is reported, never passed', () => {
    requireCleanBaseline()
    const planItems = NEVER_CUT_ITEMS.filter(i => i.builds === 'plan')
    expect(planItems.length, 'the plan items are in the list').toBeGreaterThan(0)
    expect(collectNeverCutDefects(withBuilds(CORPUS, 'plan', []), NEVER_CUT_ITEMS)).toEqual(planItems.map(item => noBuildDefectOf(item)))
    expect(collectNeverCutDefects(new Map(), NEVER_CUT_ITEMS)).toHaveLength(NEVER_CUT_ITEMS.length)
  })

  it('a missing manifest, host or build file fails and never skips', () => {
    expect(() => compiledBuilds('commands', 'implement', path.join(ROOT, 'no-such-root'))).toThrow(/npm run build:mds/)
    const root = mkdtempSync(path.join(tmpdir(), 'never-cut-'))
    try {
      mkdirSync(path.join(root, 'dist', 'commands'), { recursive: true })
      const hosts = { 'commands/implement': { curation: true, compliance: false, tdd: false, design: false } }
      writeFileSync(path.join(root, VARIANT_MANIFEST_REL_PATH), JSON.stringify({ version: VARIANT_MANIFEST_VERSION, hosts }))
      writeFileSync(path.join(root, 'dist', 'commands', 'implement.md'), 'the on build')
      expect(() => compiledBuilds('commands', 'implement', root)).toThrow(/the curation-off build of commands\/implement is absent/)
      expect(() => compiledBuilds('commands', 'plan', root)).toThrow(/commands\/plan is not in/)
    } finally {
      rmSync(root, { recursive: true })
    }
  })
})
