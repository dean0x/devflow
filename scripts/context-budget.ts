import { readFileSync } from 'node:fs'
import scenario from '../tests/fixtures/context-budget-scenario.json' with { type: 'json' }

// Static scenario: one worktree, curation on, no retries. Think time, framing and
// agent-side file reads do not enter this budget. Runtime sizes come from the fixture.
const commands = ['implement', 'code-review', 'resolve', 'plan'] as const
type Command = typeof commands[number]
type Kind = 'command body' | 'reference' | 'index' | 'locator output' | 'file read' | 'agent reply' | 'prompt' | 'Write payload' | 'Edit payload'
type Size = { readonly bytes: number }
type Bound = { readonly anchor: string; readonly limit?: number }
type Row = {
  readonly phase: string
  readonly item: string
  readonly kind: Kind
  readonly bytes: number
  readonly bound?: Bound
  readonly fallback?: number
}
type Case = { name: string; rows: Row[]; extra?: Row[] }
type Budget = { fixed: Row[]; cases: Case[] }

// Each fallback adds a whole Read to the locator output and the reads made so far.
function rangeReads(locate: readonly Row[], reads: readonly Row[], whole: Size): Row[] {
  return reads.map((read, i) => ({ ...read, fallback: sum([...locate, ...reads.slice(0, i + 1), whole]) }))
}

function row(phase: string, item: string, kind: Kind, size: Size, copies = 1): Row {
  return { phase, item, kind, bytes: size.bytes * copies }
}

function sum(rows: readonly Size[]): number {
  return rows.reduce((total, { bytes }) => total + bytes, 0)
}

function sharedRows(command: Command, body: string): Row[] {
  const { knowledge } = scenario
  const locate = row('Context', 'Rules locate', 'locator output', knowledge.locate)
  return [
    row('Start', `/${command} body`, 'command body', { bytes: Buffer.byteLength(body) }),
    row('Context', 'Decisions', 'index', knowledge.decisionsIndex),
    row('Context', 'Features', 'index', knowledge.featuresIndex),
    locate,
    ...knowledge.books.map((book, i): Row => ({
      ...row('Context', `Rules range ${i + 1}`, 'file read', book.rules),
      bound: { anchor: 'Read Rules with the Read tool, using `offset` and `limit`' },
      fallback: sum([locate, book.rules, book.total]),
    })),
  ]
}

function formatRow({ phase, item, kind, bytes, bound, fallback }: Row): string {
  const scope = bound ? `${bound.limit === undefined ? 'range' : `capped at ${bound.limit}`}: ${bound.anchor}` : 'whole'
  return `| ${phase} | ${item} | ${kind} | ${bytes} | ${scope.replaceAll('|', '\\|')} | ${fallback ?? '—'} |`
}

function table(command: Command, { fixed, cases }: Budget): string[] {
  return [
    `### /${command}`, '',
    '| Phase | Item | Kind | Bytes | Bound | Fallback |',
    '| --- | --- | --- | ---: | --- | ---: |',
    ...fixed.map(formatRow),
    ...cases.flatMap(({ name, rows, extra = [] }) => {
      const total = sum(fixed) + sum(rows)
      return [
        ...rows.map(formatRow),
        `| Total | ${name} | — | ${total} | — | — |`,
        ...extra.map(formatRow),
        ...(extra.length === 0 ? [] : [`| Total | ${name}, render counted | — | ${total + sum(extra)} | — | — |`]),
      ]
    }),
    '',
  ]
}

const implementCases = [
  ['small', 'small'],
  ['large', 'large, legacy'],
  ['overview', 'large, with Overview'],
] as const
const implementRanges = ['Overview', 'Problem Statement', 'Acceptance Criteria', 'Subtask Breakdown',
  'Known limits and deferrals', 'PR Description Guidance'] as const

function implementPlanRows(key: typeof implementCases[number][0], label: string): Row[] {
  const artifact = scenario.artifacts[key]
  const locate = row('1', `Plan locate (${label})`, 'locator output', artifact.locate)
  const approval = key === 'overview' ? scenario.implement.approvalStatusDelta.bytes : 0
  const whole = { bytes: artifact.total.bytes + approval }
  if (key === 'large') {
    return [locate, row('1', `Plan (${label})`, 'file read', whole)]
  }

  // Both range cases carry a Steps column. Include the prefix as if the plan were approved.
  const sections: Readonly<Partial<Record<typeof implementRanges[number], Size>>> = artifact.sections
  const prefix = row('1', `Plan prefix (${label})`, 'file read', { bytes: artifact.prefix.bytes + approval })
  const ranges = implementRanges.flatMap(heading => {
    const size = sections[heading]
    return size === undefined ? [] : [{
      ...row('1', `Plan ${heading} (${label})`, 'file read', size),
      bound: { anchor: 'Read each present range once' },
    }]
  })
  return [locate, ...rangeReads([locate], [
    { ...prefix, bound: { anchor: 'Read lines before the first heading', limit: 60 } },
    ...ranges,
  ], whole)]
}

function implement(fixed: Row[]): Budget {
  const f = scenario.implement
  return { fixed: [
    ...fixed,
    row('1–12', 'Main tool results', 'locator output', f.plumbing),
    row('1–12', 'Replies', 'agent reply', f.replies),
    row('1–12', 'Spawn payloads', 'prompt', f.prompts),
    row('2–12', 'Decisions slices', 'prompt', f.decisionsSlices),
    row('1', 'Evidence seed call', 'prompt', f.seedCall),
    row('1', 'Evidence seed reply', 'locator output', f.seedReply),
    row('2–12', 'Plan intent section names', 'prompt', f.overviewSectionNames),
    row('4', 'Harden intent path', 'prompt', f.hardenOverviewPath),
    row('7', 'Test Plan path and digest', 'prompt', f.testPathLines),
  ], cases: implementCases.map(([key, name]) => ({
    name,
    rows: implementPlanRows(key, name),
    extra: [
      row('1', `Render stdout (${name})`, 'agent reply', f.render[key]),
      row('9', `Git render paste (${name})`, 'prompt', f.render[key]),
    ],
  })) }
}

function codeReview(fixed: Row[]): Budget {
  const f = scenario.codeReview
  const design = scenario.artifacts.small
  // One candidate matches both lookups. Reuse its heading list and prefix in Step 0d.
  const locate = [
    row('0c', 'PR guidance candidate locate', 'locator output', f.designCandidateLocate),
    row('0c', 'Design range locate', 'locator output', design.locate),
  ]
  const reads = rangeReads(locate, [
    { ...row('0c', 'Design prefix', 'file read', design.prefix),
      bound: { anchor: 'Read the leading frontmatter before the first unfenced heading', limit: 60 } },
    { ...row('0c', 'PR guidance', 'file read', design.sections['PR Description Guidance']),
      bound: { anchor: 'Read only its range' } },
  ], design.total)
  return { fixed, cases: [{ name: `${f.focuses} focuses, prompt text only`, rows: [
    ...locate,
    ...reads,
    row('0d', 'Design issue locate', 'locator output', f.designIssueLocate),
    row('0e', 'Prior resolution summary', 'file read', f.priorSummary),
    row('0e', 'Prior resolution copy', 'Write payload', f.priorSummary),
    row('1.1', 'Changed paths', 'file read', f.paths),
    row('0–4', 'Main tool results', 'locator output', f.otherOutput),
    row('0–4', 'Other replies', 'agent reply', f.otherReplies),
    row('0–4', 'Other spawn payloads', 'prompt', f.otherPrompts),
    row('2', `Focus replies (${f.focuses})`, 'agent reply', f.focusReply, f.focuses),
    row('2', `Focus spawn payloads (${f.focuses})`, 'prompt', f.focusPrompt, f.focuses),
    row('2', 'Decisions slices', 'prompt', f.focusDecisions, f.focuses),
    row('2', `Overview paths (${f.focuses})`, 'prompt', f.overviewPathLine, f.focuses),
  ] }] }
}

function resolve(fixed: Row[]): Budget {
  const f = scenario.resolve
  return { fixed: [
    ...fixed,
    // The head-facts call is separate from the body fetch. Count the new call and path reply.
    row('0', 'PR head facts call', 'prompt', f.prHeadFactsCall),
    row('0', 'PR body path reply', 'locator output', f.prBodyPathReply),
    row('0', 'PR body', 'file read', f.prBody),
    row('1a', 'Lean level reference', 'reference', f.levels),
    row('2', 'PR body path', 'prompt', f.prBodyPath),
    row('2–3', 'Known limits paste', 'prompt', f.knownLimitsSection.bytes > 0 ? f.knownLimitsSection : f.absentKnownLimits, 2),
    row('1–10', 'Main tool results', 'locator output', f.plumbing),
    row('1–10', 'Replies', 'agent reply', f.replies),
    row('1–10', 'Spawn payloads', 'prompt', f.prompts),
    row('2–10', 'Decisions slices', 'prompt', f.decisionsSlices),
    row('5', 'Resolution summary', 'Write payload', f.summary),
    row('5–10', 'Resolution summary patches', 'Edit payload', f.summaryEdits),
  ], cases: Object.entries(scenario.reviewSets).map(([name, set]) => {
    const locate = row('1', `Review anchors (${name})`, 'locator output', set.anchorLocate)
    return {
      name: `${name}, ${set.reports.length} focuses`,
      rows: [{ ...locate, fallback: locate.bytes + sum(set.reports) }],
    }
  }) }
}

function plan(fixed: Row[]): Budget {
  const f = scenario.plan
  return { fixed: [
    ...fixed,
    row('1–14', 'Main tool results', 'locator output', f.plumbing),
    row('1–14', 'Replies', 'agent reply', f.replies),
    row('1–14', 'Spawn payloads', 'prompt', f.prompts),
    row('5', 'Decisions slices', 'prompt', f.decisionsSlices),
    row('4–11', 'Pasted replies', 'prompt', f.pastedReplies),
    row('8–13', 'Gate reads', 'file read', f.gateReads),
    row('2', 'Skim report path', 'prompt', f.skimPathLine),
  ], cases: (['small', 'large'] as const).map(name => ({
    name,
    rows: [
      row('14', `Final DRAFT artifact (${name})`, 'Write payload', scenario.artifacts[name].total),
      row('14', `Approve artifact (${name})`, 'Edit payload', f.statusEdits),
    ],
  })) }
}

const tables = { implement, 'code-review': codeReview, resolve, plan }

function currentTables(): { ok: true; lines: string[] } | { ok: false; message: string } {
  const lines: string[] = []
  for (const command of commands) {
    const url = new URL(`../dist/commands/${command}.md`, import.meta.url)
    const body = readFileSync(url, 'utf-8')
    const budget = tables[command](sharedRows(command, body))
    const rows = [...budget.fixed, ...budget.cases.flatMap(({ rows, extra = [] }) => [...rows, ...extra])]
    for (const { bound } of rows) {
      if (bound && !body.includes(bound.anchor)) {
        return { ok: false, message: `/${command}: missing budget anchor ${bound.anchor}` }
      }
    }
    lines.push(...table(command, budget))
  }
  return { ok: true, lines }
}

try {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length === 1 && args[0] !== '--current-only')) {
    console.error('Usage: npm run budget:context [-- --current-only]')
    process.exitCode = 2
  } else {
    const current = currentTables()
    if (!current.ok) {
      console.error(current.message)
      process.exitCode = 1
    } else {
      const before = args.length === 0
        ? readFileSync(new URL('../tests/fixtures/context-budget-before.md', import.meta.url), 'utf-8') + '\n'
        : ''
      process.stdout.write(before + ['## Current build', '', ...current.lines].join('\n'))
    }
  }
} catch (error) {
  console.error('Cannot read context budget inputs. Run `npm run build` first.', error)
  process.exitCode = 1
}
