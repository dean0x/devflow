/**
 * /implement and /resolve spawn fences at `full` (#480, part of epic #468).
 *
 * `/implement` and `/resolve` read `GATE_LEVEL` and apply the rows of a level reference at `standard` and `lean`.
 * At `full` they read no reference and run as written. This file holds the claim that a change to either command
 * leaves every fenced `Agent(` spawn as it was: the sha256 of each such fence, in both builds of both commands, as
 * last pinned. A fence that is added, removed or edited by one character fails here, and the failure names the file,
 * the phase heading and the agent type.
 *
 * Scope: fenced spawns only. A spawn written in prose is not covered.
 *
 * One more arm covers the text between two spawns (#483): the `full` re-check loop of /implement Phase 5. A fence digest
 * does not see it, because the loop is prose. `collectFullLoopDefects` holds each of its lines once, in this order, in both builds.
 *
 * A change that edits a fence on purpose repins only that fence: run the repin case and apply what it prints to
 * `PINNED_FENCES`. It prints only the rows that changed or were added, to paste over the row with the same heading,
 * agent type and ordinal, and a `gone` line for each pinned row that has no fence, to delete. It writes no file.
 */

import { createHash } from 'crypto'
import { describe, it, expect } from 'vitest'

import { isAgentBlock, parseFences, requireDistFile, resolveCurationOffSource } from '../helpers.js'
import { FULL_LOOP_LINES, countOf, headingSection } from './level-guard-helpers.js'

const REPIN_COMMAND = 'REPIN_FENCES=1 npx vitest run tests/guards/implement-resolve-full-fences.test.ts --reporter=verbose'

/** One pinned fence: the nearest heading above it, its agent type(s), its ordinal under that heading and agent type, and the sha256 of the fence text. */
type PinnedFence = readonly [heading: string, agent: string, ordinal: number, sha256: string]

/** The four compiled files, by the label that every failure names. */
const FILES: ReadonlyArray<{ readonly label: string; readonly text: string }> = (() => {
  const off = (name: string): string => {
    const text = resolveCurationOffSource('commands', name)
    if (text === null) throw new Error(`dist/curation-off/commands/${name}.md is absent: run \`npm run build:mds\``)
    return text
  }
  return [
    { label: 'dist/commands/implement.md', text: requireDistFile('implement.md') },
    { label: 'dist/commands/resolve.md', text: requireDistFile('resolve.md') },
    { label: 'dist/curation-off/commands/implement.md', text: off('implement') },
    { label: 'dist/curation-off/commands/resolve.md', text: off('resolve') },
  ]
})()

/**
 * The fence table of the four compiled files as last pinned, from the parser below.
 * The Knowledge spawn sits in Implement Phase 6 and Resolve Phase 9b. In Implement, Validate, CI and evidence see its commit.
 * At those phase keys the OKF index line changes the on digest from bed1e6fb to 53e748a4,
 * and the curation-off digest from 0796535f to 884b91b7, in both commands.
 * Triage takes the PR body path and keeps its input rules in the agent body.
 */
const PINNED_FENCES: Readonly<Record<string, readonly PinnedFence[]>> = {
  'dist/commands/implement.md': [
    ['Phase 1: Setup', 'Track', 1, 'ea704c7b935cf83c521105a19e21573432a8f50dcb05122a45cd824571603778'],
    ['Phase 1: Setup', 'Git', 1, 'fe04ed6f7e1827877920b597da0144de9f36cafa6f7b696f761bda7652698777'],
    ['Phase 2: Implement', 'Code', 1, '582fbdbddc85297ebdc48dbca95acd8d769e19dcf9e38a801344c8756db66857'],
    ['Phase 2: Implement', 'Code', 2, '0bdb69b6c975fbefe0b0cb4fe64ef73df94d238e45b7175d5005169aa9417be1'],
    ['Phase 2: Implement', 'Code', 3, 'f0b72985fccb80b98e79f37eaf863ef15e268c9556d731db0a1f06e215130388'],
    ['Phase 2: Implement', 'Code+Code', 1, 'b215d79cbbcd2396218c1b40b349a4e926d512221ca284422563425887ff1d81'],
    ['Phase 3: Polish', 'Polish', 1, '60c7db5e4783b1bd439683bf984a3871e01ab9c860c5e16aff3e45a4fe888fa5'],
    // Pass the plan Overview by path and line range.
    ['Phase 4: Self-Review', 'Harden', 1, 'a1d15c2c4ad3838f9bd8a62915387007d727e4534ca3420f3412d1d1d9817701'],
    ['Phase 5: Alignment Check', 'Evaluate', 1, 'd3f687a3cfcec0df21fcf3b56360d11e47a8540297ff0c0b9f29b588d079a66b'],
    ['Phase 5: Alignment Check', 'Fix', 1, 'd0d4daa820421f3a96c572ad0b769f887d5e8fca3e3df0a89df494fcd15ffb74'],
    ['Phase 6: Validate', 'Validate', 1, '669c574ebd8f84a83291d73bfaae5136cc48276bcaea85164364007836bbd538'],
    ['Phase 6: Validate', 'Fix', 1, 'd17318934a4de28c478453380f87416155ecbd4f764c25f084b0b5615ddfc66c'],
    // Pass the test plan by path and digest.
    ['Phase 7: QA Testing', 'Test', 1, '265a6cd9e978c29de8684844ac6367d8a2b9743de07614547c866f9c5d86b2fe'],
    ['Phase 7: QA Testing', 'Fix', 1, 'f9f74798fa080320ef76f2b865da6e7a3c26ca9a574db0dc4853dac91aaaf26f'],
    ['Phase 8: Re-Validate (only if a qa-fix committed)', 'Validate', 1, '8f188438e234571d700338e08b96a744ef4406b5cc96ef64df841edbd660d888'],
    ['Phase 9: Open PR', 'Git', 1, '8df48ee78e6f7a30e83b78dcc388942cbdffb159da2817f60424bfe58ba767cf'],
    // Pass the plan, digest and selected TP IDs by field.
    ['Phase 9: Open PR', 'Test', 1, '6f00e1d4a55bc9ddca9de375a9abc4c8e833049531613e75fa77e77b650fa67c'],
    ['Phase 6: Validate', 'Knowledge', 1, '40ab91ec69d9db48c7b492a19726402b17cbf8e0ccaadd286d1d1e94fe2a4c58'],
  ],
  'dist/commands/resolve.md': [
    ['Step 0b: Per-Worktree Pre-Flight (Git Agent)', 'Git', 1, 'df319572ae6c58eb5615cf467fa3df01390f1b03a242e466e5395dda098d5329'],
    ['Phase 1b: Fetch External Review Threads', 'Git', 1, 'b3a3328a3ae352dc08637c75088dfe6fff4d2f94d1bdd29cda71eba29cb12f71'],
    ['Phase 2: Global Triage', 'Triage', 1, 'c3d48f7a3facbcc0f30e67abd8bd593735cd98947724184d186804c69c6b46d3'],
    ['Phase 4: Fix (Code agent × N)', 'Code', 1, '7e54face746737465e47a32bde91082eaea4a935c83dd91e94054bd805a2e0f2'],
    ['Phase 6: Polish', 'Polish', 1, 'ca3932ac5e5c89ddf6aec47bc555932be2894977c45d972d25fe34e555680d58'],
    ['Phase 7: Verification Gate', 'Validate', 1, '32626e7d0678f9248c8f25d7f84a49c9edbe2e59c20ecb094b3d15b64bdffb6d'],
    ['Phase 7: Verification Gate', 'Fix', 1, '4e19778bd39a814eb121710156a3bc4303ef77218d8effab634e9516bfedfa10'],
    ['Phase 9: Manage Debt (Sequential)', 'Track', 1, 'c2069f8d526c5933f38886704c6b5371fe79bdd85143f7e88709cd51e9b116a0'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Knowledge', 1, '40ab91ec69d9db48c7b492a19726402b17cbf8e0ccaadd286d1d1e94fe2a4c58'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Test', 1, 'ea0cc2b7017d9fae7428a8da2327021f3d9ee75b31f90088353e5db2d0f25f9e'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Git', 1, '87cc9e0dd74f4a2097179992b522e3f7ce806ab39b73ca5ca9bac8ee3fb95cc5'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Git', 2, '5a032e03562856fb39f3d6f0e87621521e4029c39b863cf10b621337f668759d'],
  ],
  'dist/curation-off/commands/implement.md': [
    ['Phase 1: Setup', 'Track', 1, 'ea704c7b935cf83c521105a19e21573432a8f50dcb05122a45cd824571603778'],
    ['Phase 1: Setup', 'Git', 1, 'fe04ed6f7e1827877920b597da0144de9f36cafa6f7b696f761bda7652698777'],
    ['Phase 2: Implement', 'Code', 1, '735b5a9556a9525c88c89064be8aba99c60f50f98ad39feb4f778b700f8b38f7'],
    ['Phase 2: Implement', 'Code', 2, '7a6cb6b5d8db4aec72367648c6f2bd04061f0fa5ac5b5718c5de2a6399e587eb'],
    ['Phase 2: Implement', 'Code', 3, '239dd1990b19aeffb09bc68f20ac22fc6c8b56db0d7f20fd187eaeb270b78c9a'],
    ['Phase 2: Implement', 'Code+Code', 1, 'c5f21f99c28f5c32346672b17aaaf7ff095d5480e401ab64fb55b5d7c2b013cf'],
    ['Phase 3: Polish', 'Polish', 1, '60c7db5e4783b1bd439683bf984a3871e01ab9c860c5e16aff3e45a4fe888fa5'],
    // Pass the plan Overview by path and line range.
    ['Phase 4: Self-Review', 'Harden', 1, '8d8a5f8c2983e2da8843f1cfd64ef8c1efab56721893f0b5d46493a777a90aef'],
    ['Phase 5: Alignment Check', 'Evaluate', 1, 'd3f687a3cfcec0df21fcf3b56360d11e47a8540297ff0c0b9f29b588d079a66b'],
    ['Phase 5: Alignment Check', 'Fix', 1, 'b6325379b4c9362f7262a7b71ed97c1c5971045b36674b75cb934e585745b764'],
    ['Phase 6: Validate', 'Validate', 1, '669c574ebd8f84a83291d73bfaae5136cc48276bcaea85164364007836bbd538'],
    ['Phase 6: Validate', 'Fix', 1, 'fec52e68b8f216506b8719e189f5e6ad707eb2ffc5e78d8d2a3bc0a0a12b72be'],
    // Pass the test plan by path and digest.
    ['Phase 7: QA Testing', 'Test', 1, '265a6cd9e978c29de8684844ac6367d8a2b9743de07614547c866f9c5d86b2fe'],
    ['Phase 7: QA Testing', 'Fix', 1, 'ef5701ccb2702459356f4cd1e12db88f19713b777485afbbbe3591d73ee65661'],
    ['Phase 8: Re-Validate (only if a qa-fix committed)', 'Validate', 1, '8f188438e234571d700338e08b96a744ef4406b5cc96ef64df841edbd660d888'],
    ['Phase 9: Open PR', 'Git', 1, '8df48ee78e6f7a30e83b78dcc388942cbdffb159da2817f60424bfe58ba767cf'],
    // Pass the plan, digest and selected TP IDs by field.
    ['Phase 9: Open PR', 'Test', 1, '6f00e1d4a55bc9ddca9de375a9abc4c8e833049531613e75fa77e77b650fa67c'],
    ['Phase 6: Validate', 'Knowledge', 1, '22473cc07377ce704b390a3042dcf2cdc9fcedbd40dff9b9631aaa78d88f151e'],
  ],
  'dist/curation-off/commands/resolve.md': [
    ['Step 0b: Per-Worktree Pre-Flight (Git Agent)', 'Git', 1, 'df319572ae6c58eb5615cf467fa3df01390f1b03a242e466e5395dda098d5329'],
    ['Phase 1b: Fetch External Review Threads', 'Git', 1, 'b3a3328a3ae352dc08637c75088dfe6fff4d2f94d1bdd29cda71eba29cb12f71'],
    ['Phase 2: Global Triage', 'Triage', 1, 'c88dbbc59e5d0f691399dfaa6ea92141a0fe090caeeb2700bc07e2ba70599803'],
    ['Phase 4: Fix (Code agent × N)', 'Code', 1, '17d408509d2bf5ef1f81f5a9ab33d51f0f4afe458f4a12bd6f07109d5c0dd77b'],
    ['Phase 6: Polish', 'Polish', 1, 'ca3932ac5e5c89ddf6aec47bc555932be2894977c45d972d25fe34e555680d58'],
    ['Phase 7: Verification Gate', 'Validate', 1, '32626e7d0678f9248c8f25d7f84a49c9edbe2e59c20ecb094b3d15b64bdffb6d'],
    ['Phase 7: Verification Gate', 'Fix', 1, '6cf4b7ef63e35230adbbe18e1de67d18c2b72899a439fbc38f21592944eb6de6'],
    ['Phase 9: Manage Debt (Sequential)', 'Track', 1, 'c2069f8d526c5933f38886704c6b5371fe79bdd85143f7e88709cd51e9b116a0'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Knowledge', 1, '22473cc07377ce704b390a3042dcf2cdc9fcedbd40dff9b9631aaa78d88f151e'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Test', 1, 'ea0cc2b7017d9fae7428a8da2327021f3d9ee75b31f90088353e5db2d0f25f9e'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Git', 1, '87cc9e0dd74f4a2097179992b522e3f7ce806ab39b73ca5ca9bac8ee3fb95cc5'],
    ['Phase 9b: Thread Resolution + Resolution Comment', 'Git', 2, '5a032e03562856fb39f3d6f0e87621521e4029c39b863cf10b621337f668759d'],
  ],
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** One spawn fence of a compiled command, with the key that pins it. */
interface SpawnFence {
  readonly heading: string
  readonly agent: string
  readonly ordinal: number
  readonly fence: string
}

/** The agent types that a fence spawns, in order: `Agent(subagent_type="X"` and `agentType: "X"`, each confirmed by `isAgentBlock`. */
function spawnTypes(fence: string): string[] {
  const found = [...fence.matchAll(/Agent\(subagent_type="([^"]+)"|agentType:\s*"([^"]+)"/g)].map(m => m[1] ?? m[2])
  return found.filter(type => isAgentBlock(fence, type))
}

/**
 * Every fence that spawns an agent, in order. The key of a fence is the nearest heading above it (a heading inside
 * a fence is text), its agent types joined by `+`, and its ordinal among the fences with that heading and those types.
 */
export function collectSpawnFences(text: string): { fences: SpawnFence[]; unreadable: string[] } {
  const all = parseFences(text)
  const ranges: Array<{ start: number; end: number; fence: string }> = []
  let cursor = 0
  for (const fence of all) {
    const start = text.indexOf(fence, cursor)
    ranges.push({ start, end: start + fence.length, fence })
    cursor = start + fence.length
  }
  const headings = [...text.matchAll(/^#{1,6} (.*)$/gm)]
    .filter(h => !ranges.some(r => (h.index ?? 0) >= r.start && (h.index ?? 0) < r.end))
    .map(h => ({ at: h.index ?? 0, text: h[1] }))
  const seen = new Map<string, number>()
  const fences: SpawnFence[] = []
  const unreadable: string[] = []
  for (const r of ranges) {
    const types = spawnTypes(r.fence)
    const heading = headings.filter(h => h.at < r.start).pop()?.text ?? '(no heading)'
    if (types.length === 0) {
      if (r.fence.includes('Agent(')) unreadable.push(`a fence under "${heading}" holds "Agent(" with no subagent_type`)
      continue
    }
    const agent = types.join('+')
    const key = `${heading}\u0000${agent}`
    const ordinal = (seen.get(key) ?? 0) + 1
    seen.set(key, ordinal)
    fences.push({ heading, agent, ordinal, fence: r.fence })
  }
  return { fences, unreadable }
}

/** The map key of a fence: heading, agent type and ordinal, joined by NUL. */
const keyOf = (heading: string, agent: string, ordinal: number): string => `${heading}\u0000${agent}\u0000${ordinal}`

const where = (heading: string, agent: string, ordinal: number): string => `"${heading}", ${agent} #${ordinal}`

/** One way that a compiled file differs from its pinned table. */
type FenceChange =
  | { readonly kind: 'changed'; readonly fence: SpawnFence; readonly expected: string; readonly actual: string }
  | { readonly kind: 'added'; readonly fence: SpawnFence; readonly actual: string }
  | { readonly kind: 'gone'; readonly pinned: PinnedFence }

/** What differs between the pinned table and the fences of one compiled file: the fences that changed or were added, in order, then the pinned rows that have no fence. The one diff, for the guard and the repin printer. */
function diffFences(text: string, pinned: readonly PinnedFence[]): { unreadable: string[]; changes: FenceChange[] } {
  const { fences, unreadable } = collectSpawnFences(text)
  const want = new Map(pinned.map(([heading, agent, ordinal, digest]) => [keyOf(heading, agent, ordinal), digest] as const))
  const got = new Set(fences.map(f => keyOf(f.heading, f.agent, f.ordinal)))
  const changes: FenceChange[] = []
  for (const fence of fences) {
    const expected = want.get(keyOf(fence.heading, fence.agent, fence.ordinal))
    const actual = sha256(fence.fence)
    if (expected === undefined) changes.push({ kind: 'added', fence, actual })
    else if (expected !== actual) changes.push({ kind: 'changed', fence, expected, actual })
  }
  for (const row of pinned) {
    if (!got.has(keyOf(row[0], row[1], row[2]))) changes.push({ kind: 'gone', pinned: row })
  }
  return { unreadable, changes }
}

/** What differs between the pinned table and the fences of one compiled file. Each defect ends with the repin command. */
export function collectFenceDigestDefects(label: string, text: string, pinned: readonly PinnedFence[]): string[] {
  const { unreadable, changes } = diffFences(text, pinned)
  const end = ` Repin: ${REPIN_COMMAND}`
  return [
    ...unreadable.map(line => `${label}: ${line}.${end}`),
    ...changes.map(change => {
      switch (change.kind) {
        case 'added': return `${label}: a fence was added under ${where(change.fence.heading, change.fence.agent, change.fence.ordinal)}: ${change.actual}.${end}`
        case 'changed': return `${label}: the fence under ${where(change.fence.heading, change.fence.agent, change.fence.ordinal)} changed: expected ${change.expected}, actual ${change.actual}.${end}`
        case 'gone': return `${label}: the fence under ${where(change.pinned[0], change.pinned[1], change.pinned[2])} is gone.${end}`
      }
    }),
  ]
}

/** A row key as source text. The heading is quoted with `JSON.stringify`, so an apostrophe in it stays valid TypeScript. */
const keyText = (heading: string, agent: string, ordinal: number): string => `${JSON.stringify(heading)}, '${agent}', ${ordinal}`

/**
 * The repin lines of one compiled file: a row to paste for each fence that changed or was added, and a `gone` line for
 * each pinned row that has no fence. A fence that holds `Agent(` with no type has no row, so it gets an `unreadable`
 * line. A table that is current gives no line.
 */
export function collectRepinLines(text: string, pinned: readonly PinnedFence[]): string[] {
  const { unreadable, changes } = diffFences(text, pinned)
  return [
    ...unreadable.map(line => `    // unreadable: ${line}`),
    ...changes.map(change => {
      switch (change.kind) {
        case 'added':
        case 'changed': return `    [${keyText(change.fence.heading, change.fence.agent, change.fence.ordinal)}, '${change.actual}'],`
        case 'gone': return `    // gone: [${keyText(change.pinned[0], change.pinned[1], change.pinned[2])}]`
      }
    }),
  ]
}

const REPIN_CURRENT = 'PINNED_FENCES is current: no fence changed, was added or is gone.'

/** The repin report for the compiled files: the lines of each file that differs under its label, or one line when every file is current. */
export function repinReport(files: ReadonlyArray<{ readonly label: string; readonly text: string }>, pinned: Readonly<Record<string, readonly PinnedFence[]>>): string {
  const parts = files.flatMap(({ label, text }) => {
    const lines = collectRepinLines(text, pinned[label])
    return lines.length === 0 ? [] : [`  '${label}':`, ...lines]
  })
  return parts.length === 0 ? REPIN_CURRENT : parts.join('\n')
}

/** Replace `from` with `to` in `text`, failing the test when the seed did not land. */
function seed(text: string, from: string, to: string): string {
  const next = text.replace(from, () => to)
  expect(next, `the seed "${from.slice(0, 40)}" must change the text`).not.toBe(text)
  return next
}

/** The spawn fence of `agent` under `heading` in `text`, failing the test when there is none. */
function fenceOf(text: string, heading: string, agent: string): string {
  const found = collectSpawnFences(text).fences.find(f => f.heading === heading && f.agent === agent)
  expect(found, `a ${agent} fence under "${heading}"`).toBeDefined()
  return (found as SpawnFence).fence
}

const PHASE_5_HEADING = '### Phase 5: Alignment Check'

/** The lines of the Phase 5 section of a compiled /implement, trimmed, up to the next `### ` heading; null when the heading is absent or repeated. */
function phase5Lines(body: string): string[] | null {
  const section = countOf(body, `\n${PHASE_5_HEADING}\n`) === 1 ? headingSection(body, PHASE_5_HEADING, '### ') : null
  return section === null ? null : section.split('\n').slice(1).map(line => line.trim())
}

/** Named collector (AC-3 of #483): each line of the `full` re-check loop appears exactly once in Phase 5 of the compiled /implement, and the lines follow the order of `FULL_LOOP_LINES`. */
export function collectFullLoopDefects(body: string): string[] {
  const section = phase5Lines(body)
  if (section === null) return [`"${PHASE_5_HEADING}" is absent or repeated`]
  const presence = FULL_LOOP_LINES.flatMap(line => {
    const held = section.filter(l => l === line).length
    return held === 1 ? [] : [`Phase 5 holds the line "${line}" ${held} times, expected 1`]
  })
  if (presence.length > 0) return presence
  const at = FULL_LOOP_LINES.map(line => section.indexOf(line))
  return FULL_LOOP_LINES.flatMap((line, i) => (i > 0 && at[i] < at[i - 1] ? [`Phase 5 holds the line "${line}" before the line "${FULL_LOOP_LINES[i - 1]}", expected after`] : []))
}

describe('the corpus is real', () => {
  it('reads the four compiled files, each with spawn fences, and pins every one of them', () => {
    expect(FILES.map(f => f.label)).toEqual(Object.keys(PINNED_FENCES))
    for (const { label, text } of FILES) {
      expect(text.length, `${label}: nothing read`).toBeGreaterThan(5000)
      const { fences, unreadable } = collectSpawnFences(text)
      expect(fences.length, `${label}: no Agent( fence, so this guard proves nothing`).toBeGreaterThan(0)
      expect(unreadable, `${label}: a fence with Agent( and no type`).toEqual([])
      expect(PINNED_FENCES[label].length, `${label}: the pinned rows`).toBe(fences.length)
    }
  })
})

describe('every fenced Agent( spawn equals its pinned sha256 (AC-2)', () => {
  it.each(FILES)('$label: no fence is added, removed or edited', ({ label, text }) => {
    expect(collectFenceDigestDefects(label, text, PINNED_FENCES[label])).toEqual([])
  })

  it('known-bad probes: one edited character, one removed fence, a level line added to a Validate fence, an added fence and an agentType spawn are each reported with the heading and the agent type', () => {
    const [implement, resolve] = FILES
    const polish = fenceOf(implement.text, 'Phase 3: Polish', 'Polish')
    const edited = collectFenceDigestDefects(implement.label, seed(implement.text, polish, polish.replace('Polish recently', 'Polish recentlx')), PINNED_FENCES[implement.label])
    expect(edited, 'one defect').toHaveLength(1)
    expect(edited[0]).toMatch(/^dist\/commands\/implement\.md: the fence under "Phase 3: Polish", Polish #1 changed: expected [0-9a-f]{64}, actual [0-9a-f]{64}\./)
    expect(edited[0].endsWith(`Repin: ${REPIN_COMMAND}`), 'the failure ends with the repin command').toBe(true)

    const harden = fenceOf(implement.text, 'Phase 4: Self-Review', 'Harden')
    const removed = collectFenceDigestDefects(implement.label, seed(implement.text, harden, ''), PINNED_FENCES[implement.label])
    expect(removed).toEqual([`${implement.label}: the fence under "Phase 4: Self-Review", Harden #1 is gone. Repin: ${REPIN_COMMAND}`])

    const validate = fenceOf(resolve.text, 'Phase 7: Verification Gate', 'Validate')
    const leveled = collectFenceDigestDefects(resolve.label, seed(resolve.text, validate, validate.replace('"FILES_CHANGED:', '"GATE_LEVEL: {GATE_LEVEL}\nFILES_CHANGED:')), PINNED_FENCES[resolve.label])
    expect(leveled, 'one defect').toHaveLength(1)
    expect(leveled[0]).toMatch(/^dist\/commands\/resolve\.md: the fence under "Phase 7: Verification Gate", Validate #1 changed:/)

    const added = collectFenceDigestDefects(implement.label, seed(implement.text, '### Phase 12: Report\n', '### Phase 12: Report\n\n```\nAgent(subagent_type="Polish"):\n"x"\n```\n'), PINNED_FENCES[implement.label])
    expect(added).toHaveLength(1)
    expect(added[0]).toMatch(/a fence was added under "Phase 12: Report", Polish #1: [0-9a-f]{64}\./)

    const untyped = collectFenceDigestDefects(implement.label, seed(implement.text, '### Phase 12: Report\n', '### Phase 12: Report\n\n```\nAgent():\n"x"\n```\n'), PINNED_FENCES[implement.label])
    expect(untyped).toHaveLength(1)
    expect(untyped[0]).toMatch(/a fence under "Phase 12: Report" holds "Agent\(" with no subagent_type\./)

    const agentTyped = collectFenceDigestDefects(implement.label, seed(implement.text, '### Phase 12: Report\n', '### Phase 12: Report\n\n```\nagentType: "Polish"\n"x"\n```\n'), PINNED_FENCES[implement.label])
    expect(agentTyped, 'a fence that spawns with agentType is pinned too').toHaveLength(1)
    expect(agentTyped[0]).toMatch(/a fence was added under "Phase 12: Report", Polish #1: [0-9a-f]{64}\./)
  })

  it.each(FILES)('$label: removing the Knowledge fence fails its phase pin', ({ label, text }) => {
    const heading = label.endsWith('/implement.md') ? 'Phase 6: Validate' : 'Phase 9b: Thread Resolution + Resolution Comment'
    const fence = fenceOf(text, heading, 'Knowledge')
    expect(collectFenceDigestDefects(label, seed(text, fence, ''), PINNED_FENCES[label]))
      .toEqual([`${label}: the fence under "${heading}", Knowledge #1 is gone. Repin: ${REPIN_COMMAND}`])
  })

  it.each(FILES.filter(({ label }) => label.endsWith('/resolve.md')))('$label: removing subset mode fails the stale Test fence pin', ({ label, text }) => {
    const heading = 'Phase 9b: Thread Resolution + Resolution Comment'
    const fence = fenceOf(text, heading, 'Test')
    const edited = seed(fence, 'PR_TESTS_ONLY: true\n', '')
    const defects = collectFenceDigestDefects(label, seed(text, fence, edited), PINNED_FENCES[label])
    expect(defects).toHaveLength(1)
    expect(defects[0]).toContain(`the fence under "${heading}", Test #1 changed:`)
  })

  it('a heading inside a fence is text, and a spawn in prose is not a fence', () => {
    const text = '### Phase 1: A\n\n```\n### Phase 9: not a heading\nAgent(subagent_type="Git"):\n"x"\n```\n\nSpawn Agent(subagent_type="Test") in prose.\n'
    const { fences } = collectSpawnFences(text)
    expect(fences.map(f => [f.heading, f.agent, f.ordinal])).toEqual([['Phase 1: A', 'Git', 1]])
  })

  it('known-bad probes: the repin report holds only the rows that changed or were added and a gone line for each removed row', () => {
    const [implement, resolve] = FILES
    expect(repinReport(FILES, PINNED_FENCES), 'every pin is current').toBe(REPIN_CURRENT)

    const polish = fenceOf(implement.text, 'Phase 3: Polish', 'Polish')
    const edited = polish.replace('Polish recently', 'Polish recentlx')
    expect(collectRepinLines(seed(implement.text, polish, edited), PINNED_FENCES[implement.label])).toEqual([`    ["Phase 3: Polish", 'Polish', 1, '${sha256(edited)}'],`])

    const harden = fenceOf(implement.text, 'Phase 4: Self-Review', 'Harden')
    expect(collectRepinLines(seed(implement.text, harden, ''), PINNED_FENCES[implement.label])).toEqual([`    // gone: ["Phase 4: Self-Review", 'Harden', 1]`])

    const quoted = collectRepinLines(seed(implement.text, '### Phase 12: Report\n', '### Phase 12: Don\'t Report\n\n```\nAgent(subagent_type="Polish"):\n"x"\n```\n'), PINNED_FENCES[implement.label])
    expect(quoted, 'one row').toHaveLength(1)
    expect(quoted[0]).toMatch(/^ {4}\["Phase 12: Don't Report", 'Polish', 1, '[0-9a-f]{64}'\],$/)

    const untyped = collectRepinLines(seed(implement.text, '### Phase 12: Report\n', '### Phase 12: Report\n\n```\nAgent():\n"x"\n```\n'), PINNED_FENCES[implement.label])
    expect(untyped).toEqual(['    // unreadable: a fence under "Phase 12: Report" holds "Agent(" with no subagent_type'])

    const report = repinReport([{ label: implement.label, text: seed(implement.text, polish, edited) }, { label: resolve.label, text: resolve.text }], PINNED_FENCES)
    expect(report).toBe(`  '${implement.label}':\n    ["Phase 3: Polish", 'Polish', 1, '${sha256(edited)}'],`)
  })

  it.skipIf(process.env.REPIN_FENCES !== '1')('prints the rows to repin in PINNED_FENCES (set REPIN_FENCES=1; writes no file)', () => {
    console.log(`\n${repinReport(FILES, PINNED_FENCES)}\n`)
  })
})

describe('the full-level Phase 5 re-check loop is as written (AC-3 of #483)', () => {
  const builds = FILES.filter(f => f.label.endsWith('/implement.md'))
  const LOOP_BACK = FULL_LOOP_LINES[2]

  it('reads both builds of /implement', () => {
    expect(builds.map(f => f.label)).toEqual(['dist/commands/implement.md', 'dist/curation-off/commands/implement.md'])
  })

  it.each(builds)('$label: Phase 5 holds the counter, the two-attempt test, the loop-back line and the user report once each', ({ text }) => {
    expect(collectFullLoopDefects(text)).toEqual([])
  })

  it.each(builds)('$label: known-bad probes: a changed cap, a removed loop-back line, a removed re-check, a renumbered report step, a repeated line, a moved line and a loop-back line below step 4 are each reported', ({ text }) => {
    const missing = (line: string): string[] => [`Phase 5 holds the line "${line}" 0 times, expected 1`]
    expect(collectFullLoopDefects(seed(text, FULL_LOOP_LINES[1], '3. If `alignment_fix_count <= 1`:')), 'cap changed from 2 to 1').toEqual(missing(FULL_LOOP_LINES[1]))
    expect(collectFullLoopDefects(seed(text, `   ${LOOP_BACK}\n`, '')), 'loop-back line removed').toEqual(missing(LOOP_BACK))
    expect(collectFullLoopDefects(seed(text, 'Loop back to Phase 5 (re-check alignment).', 'Loop back to Phase 5.')), '"(re-check alignment)" removed').toEqual(missing(LOOP_BACK))
    expect(collectFullLoopDefects(seed(text, FULL_LOOP_LINES[3], FULL_LOOP_LINES[3].replace('4.', '5.'))), 'step 4 renumbered').toEqual(missing(FULL_LOOP_LINES[3]))
    expect(collectFullLoopDefects(seed(text, FULL_LOOP_LINES[0], `${FULL_LOOP_LINES[0]}\n${FULL_LOOP_LINES[0]}`)), 'a repeated line').toEqual([`Phase 5 holds the line "${FULL_LOOP_LINES[0]}" 2 times, expected 1`])
    expect(collectFullLoopDefects(seed(seed(text, `   ${LOOP_BACK}\n`, ''), '### Phase 6: Validate', `### Phase 6: Validate\n\n${LOOP_BACK}`)), 'the line moved out of Phase 5').toEqual(missing(LOOP_BACK))
    expect(collectFullLoopDefects(seed(seed(text, `   ${LOOP_BACK}\n`, ''), FULL_LOOP_LINES[3], `${FULL_LOOP_LINES[3]}\n   ${LOOP_BACK}`)), 'the loop-back line below step 4').toEqual([`Phase 5 holds the line "${FULL_LOOP_LINES[3]}" before the line "${LOOP_BACK}", expected after`])
    expect(collectFullLoopDefects(seed(text, PHASE_5_HEADING, '### Phase 5: Check')), 'heading renamed').toEqual([`"${PHASE_5_HEADING}" is absent or repeated`])
  })
})
