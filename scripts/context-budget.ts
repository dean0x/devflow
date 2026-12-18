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
      bound: { anchor: 'Read the `## Rules` range' },
      fallback: sum([locate, book.rules, book.total]),
    })),
  ]
}

function formatRow({ phase, item, kind, bytes, bound, fallback }: Row): string {
  const scope = bound ? `${bound.limit === undefined ? 'range' : `capped at ${bound.limit}`}: ${bound.anchor}` : 'whole'
  return `| ${phase} | ${item} | ${kind} | ${bytes} | ${scope.replaceAll('|', '\\|')} | ${fallback ?? '—'} |`
}

function table(command: Command, fixed: Row[], cases: ReadonlyArray<{ name: string; rows: Row[]; extra?: Row[] }>): string[] {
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

function implement(fixed: Row[]): string[] {
  const f = scenario.implement
  return table('implement', [
    ...fixed,
    row('1–12', 'Main tool results', 'locator output', f.plumbing),
    row('1–12', 'Replies', 'agent reply', f.replies),
    row('1–12', 'Spawn payloads', 'prompt', f.prompts),
    row('2–12', 'Decisions slices', 'prompt', f.decisionsSlices),
  ], (['small', 'large'] as const).map(name => {
    const artifact = scenario.artifacts[name]
    const tp = artifact.sections['Test Plan']
    return { name, rows: [
      row('1', `Plan (${name})`, 'file read', artifact.total),
      row('1', `Evidence Test Plan (${name})`, 'Write payload', tp),
      row('7', `Test Plan paste (${name})`, 'prompt', tp),
    ], extra: [
      row('1', `Render stdout (${name})`, 'agent reply', f.render[name]),
      row('9', `Git render paste (${name})`, 'prompt', f.render[name]),
    ] }
  }))
}

function codeReview(fixed: Row[]): string[] {
  const f = scenario.codeReview
  return table('code-review', fixed, [{ name: `${f.focuses} focuses`, rows: [
    row('0c', 'Design with PR guidance', 'file read', scenario.artifacts.small.total),
    row('0e', 'Prior resolution summary', 'file read', f.priorSummary),
    row('0e', 'Prior resolution copy', 'Write payload', f.priorSummary),
    row('1.1', 'Changed paths', 'file read', f.paths),
    row('0–4', 'Main tool results', 'locator output', f.otherOutput),
    row('0–4', 'Other replies', 'agent reply', f.otherReplies),
    row('0–4', 'Other spawn payloads', 'prompt', f.otherPrompts),
    row('2', `Focus replies (${f.focuses})`, 'agent reply', f.focusReply, f.focuses),
    row('2', `Focus spawn payloads (${f.focuses})`, 'prompt', f.focusPrompt, f.focuses),
    row('2', 'Decisions slices', 'prompt', f.focusDecisions, f.focuses),
  ] }])
}

function resolve(fixed: Row[]): string[] {
  const f = scenario.resolve
  return table('resolve', [
    ...fixed,
    row('0', 'PR body', 'file read', f.prBody),
    row('1a', 'Lean level reference', 'reference', f.levels),
    row('2', 'PR body paste', 'prompt', f.prBody),
    row('2–3', 'Known limits paste', 'prompt', f.knownLimitsSection.bytes > 0 ? f.knownLimitsSection : f.absentKnownLimits, 2),
    row('1–10', 'Main tool results', 'locator output', f.plumbing),
    row('1–10', 'Replies', 'agent reply', f.replies),
    row('1–10', 'Spawn payloads', 'prompt', f.prompts),
    row('2–10', 'Decisions slices', 'prompt', f.decisionsSlices),
    row('5', 'Resolution summary', 'Write payload', f.summary),
    row('5–10', 'Resolution summary patches', 'Edit payload', f.summaryEdits),
  ], Object.entries(scenario.reviewSets).map(([name, set]) => ({
    name: `${name}, ${set.reports.length} focuses`,
    rows: [row('1', `Review reports (${name})`, 'file read', { bytes: sum(set.reports) })],
  })))
}

function plan(fixed: Row[]): string[] {
  const f = scenario.plan
  return table('plan', [
    ...fixed,
    row('1–14', 'Main tool results', 'locator output', f.plumbing),
    row('1–14', 'Replies', 'agent reply', f.replies),
    row('1–14', 'Spawn payloads', 'prompt', f.prompts),
    row('5', 'Decisions slices', 'prompt', f.decisionsSlices),
    row('4–11', 'Pasted replies', 'prompt', f.pastedReplies),
    row('8–13', 'Gate reads', 'file read', f.gateReads),
  ], (['small', 'large'] as const).map(name => {
    const artifact = scenario.artifacts[name]
    return { name, rows: [
      row('14', `Temporary artifact (${name})`, 'Write payload', artifact.total),
      row('14', `Temporary Test Plan (${name})`, 'Write payload', artifact.sections['Test Plan']),
      row('14', `Final artifact (${name})`, 'Write payload', artifact.total),
    ] }
  }))
}

const tables = { implement, 'code-review': codeReview, resolve, plan }

function currentTables(): { ok: true; lines: string[] } | { ok: false; message: string } {
  const lines: string[] = []
  for (const command of commands) {
    const url = new URL(`../dist/commands/${command}.md`, import.meta.url)
    const body = readFileSync(url, 'utf-8')
    const fixed = sharedRows(command, body)
    for (const { bound } of fixed) {
      if (bound && !body.includes(bound.anchor)) {
        return { ok: false, message: `/${command}: missing budget anchor ${bound.anchor}` }
      }
    }
    lines.push(...tables[command](fixed))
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
