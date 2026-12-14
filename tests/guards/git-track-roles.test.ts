/** AC-27: Git owns branch, PR and code-host work. Track owns issue work. */
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { TRACK_OPERATIONS } from '../../src/core/mds-variants.js'
import { ROOT, compiledCommandTrees, walkFiles } from '../helpers.js'

const GIT_AGENT = /\bGit[- ]agent\b|\bsubagent_type\s*=\s*"Git"|\bagentType\s*:\s*"Git"/i
const TRACK_ROLE = /\bTrack\b/
const TRACK_TERM = new RegExp(`(?<![\\w-])(?:${[
  ...TRACK_OPERATIONS.map(op => op.replaceAll('-', '[- ]')),
  'back[- ]link(?:s|ed|ing)?', 'associat(?:e|es|ing|ion)', 'tracker', 'issue[- ]first', 'fetch issue', 'issue content',
].join('|')})(?![\\w-])`, 'i')
const GIT_TRACK_OPERATION = new RegExp('\\bGit[ \\t]+`(?:' + TRACK_OPERATIONS.join('|') + ')`', 'i')

const ROLE_EXCEPTIONS: readonly { file: string; pattern: RegExp; reason: string }[] = [
  { file: 'implement.md', pattern: /^Spawn Git agent:$/, reason: 'Track returns issue facts first; Git then sets up the branch.' },
]

function roleViolations(file: string, content: string, corpus: 'command' | 'docs' = 'command'): string[] {
  const defects: string[] = []
  let nearestSpawn: string | undefined
  for (const [index, line] of content.split('\n').entries()) {
    if (/^#{1,6}[ \t]/.test(line)) nearestSpawn = undefined
    // Fences are deliberately not stripped: the commands also describe routes in diagrams.
    const spawn = /\bAgent\(subagent_type\s*=\s*"([^"]+)"/.exec(line)?.[1]
    if (spawn !== undefined) nearestSpawn = spawn
    const gitAgent = GIT_AGENT.test(line)
    const gitTrackOperation = corpus === 'docs' && GIT_TRACK_OPERATION.test(line)
    if (!gitAgent && !gitTrackOperation) continue
    if (ROLE_EXCEPTIONS.some(row => (row.file === path.basename(file) && file.startsWith('dist/')) && row.pattern.test(line))) continue
    const location = `${file}:${index + 1}`
    if (gitTrackOperation || TRACK_TERM.test(line)) defects.push(`${location}: term: ${line.trim()}`)
    if (gitAgent && nearestSpawn === 'Track') defects.push(`${location}: section: ${line.trim()}`)
  }
  return defects
}

interface ListedLine {
  readonly file: string
  readonly anchor: RegExp
  readonly onOnly?: true
}

// Anchor on the job, never the agent's name. The two policy arms of a plan line
// share one anchor; each build must supply its own line.
const LISTED_LINES: readonly ListedLine[] = [
  { file: 'debug.md', anchor: /returns only a TRACEABILITY: DEGRADED line and no issue content/ },
  { file: 'plan.md', anchor: /returns only a `TRACEABILITY: DEGRADED \(\{reason\}\)` line and no issue content/ },
  { file: 'plan.md', anchor: /^Spawn the \w+ agent:$/ },
  { file: 'plan.md', anchor: /will create a tracker issue \(or enrich an existing one\) using the D3 template/ },
  { file: 'plan.md', anchor: /^Capture `ISSUE_NUMBER` from/ },
  { file: 'plan.md', anchor: /^- Issue URL \(if created or enriched\) — / },
  { file: 'resolve.md', anchor: /spawn .*?\*\*DUPLICATE issues never create their own debt tickets/, onOnly: true },
  { file: 'resolve.md', anchor: /^- \*\*DEGRADED\*\*: if .* returns .*Tracked.* each affected item/, onOnly: true },
  { file: 'resolve.md', anchor: /Phase 9: .*\(manage-debt\)/, onOnly: true },
  { file: 'implement.md', anchor: /\*\*Capture from .* output\*\*, as written/ },
  { file: 'implement.md', anchor: /^ISSUE_ID: \{.*ISSUE_ID, if present\}/ },
  { file: 'implement.md', anchor: /^ISSUE_TYPE: \{.*ISSUE_TYPE, if present\}/ },
  { file: 'implement.md', anchor: /^ISSUE_SLUG: \{.*ISSUE_SLUG, if present\}/ },
  { file: 'implement.md', anchor: /^If any .* agent output emitted `TRACEABILITY: DEGRADED/ },
  { file: 'release.md', anchor: /^\*\*Gather release evidence\*\*/, onOnly: true },
  { file: 'release.md', anchor: /^4b\. \*\*Back-link shipped issues\*\*/, onOnly: true },
  { file: 'release.md', anchor: /^4c\. \*\*Associate shipped issues with the release\*\*/, onOnly: true },
  { file: 'release.md', anchor: /reports DEGRADED while gathering, back-linking or associating/, onOnly: true },
]
const SHARED_PARTIAL_LINES: readonly RegExp[] = [
  /^\*\*Issue-reference grammar\./,
  /^Note: under `github`, only .* decides if a bare digit run is a reference/,
  /^\*\*Capture from .* Output block, as written:/,
  /^\*\*Which operation emits which value:\*\*/,
]

function listedLineViolations(file: string, content: string, anchors: readonly RegExp[]): string[] {
  const lines = content.split('\n')
  return anchors.flatMap(anchor => {
    const matches = lines.flatMap((line, index) => anchor.test(line) ? [{ line, index }] : [])
    if (matches.length === 0) return [`${file}: listed-line: missing ${anchor}`]
    return matches.filter(({ line }) => !TRACK_ROLE.test(line))
      .map(({ line, index }) => `${file}:${index + 1}: listed-line: ${line.trim()}`)
  })
}

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf-8')
const PARTIAL = 'src/assets/commands/_partials/_tracker.mds'

describe('Git and Track roles (AC-27)', () => {
  it('keeps tracker terms and tracker sections clear of Git-agent routing in every compiled tree', () => {
    const defects: string[] = []
    for (const tree of compiledCommandTrees()) {
      const files = walkFiles(path.join(ROOT, tree), file => file.endsWith('.md'))
      expect(files.length, tree).toBeGreaterThan(0)
      for (const abs of files) {
        const file = path.relative(ROOT, abs)
        const body = read(file)
        const anchors = LISTED_LINES.filter(row => row.file === path.basename(file) && !(row.onOnly && tree.includes('compliance')))
        const expected = anchors.map(row => row.anchor)
        if (['debug.md', 'plan.md'].includes(path.basename(file))) expected.push(...SHARED_PARTIAL_LINES)
        defects.push(...roleViolations(file, body), ...listedLineViolations(file, body, expected))
      }
    }
    defects.push(...roleViolations(PARTIAL, read(PARTIAL)), ...listedLineViolations(PARTIAL, read(PARTIAL), SHARED_PARTIAL_LINES))
    expect(defects).toEqual([])
  })

  it('keeps the roles distinct in the public docs and their diagrams', () => {
    const docs = walkFiles(path.join(ROOT, 'docs'), file => file.endsWith('.md'))
    expect(docs.length).toBeGreaterThan(0)
    const files = [...docs.map(file => path.relative(ROOT, file)), 'README.md', 'CLAUDE.md']
    expect(files.flatMap(file => roleViolations(file, read(file), 'docs'))).toEqual([])
  })

  it('reports docs that assign a Track operation to Git', () => {
    const file = 'docs/probe.md'
    for (const op of TRACK_OPERATIONS) {
      const line = `Use the Git \`${op}\` operation.`
      expect(roleViolations(file, line, 'docs')).toEqual([`${file}:1: term: ${line}`])
    }
    expect(roleViolations(file, 'Use the Track `associate-release` operation.\nUse the Git `gather-commit-list` operation.', 'docs')).toEqual([])
  })

  it('reports a tracker term on a Git-agent line inside a diagram', () => {
    expect(roleViolations('probe.md', '```text\n  Git agent: fetch issue\n```')).toEqual([
      'probe.md:2: term: Git agent: fetch issue',
    ])
  })

  it('reports a Git-agent line after a Track spawn, but not in the next section', () => {
    const probe = '## Issue\n```text\nAgent(subagent_type="Track"):\n```\nGit agent returns the result.\n## PR\nGit agent opens the PR.'
    expect(roleViolations('probe.md', probe)).toEqual(['probe.md:5: section: Git agent returns the result.'])
  })

  it('reports a listed line that drops Track or goes missing', () => {
    const anchor = /^Capture `ISSUE_NUMBER` from/
    expect(listedLineViolations('probe.md', 'Capture `ISSUE_NUMBER` from its output.', [anchor])).toEqual([
      'probe.md:1: listed-line: Capture `ISSUE_NUMBER` from its output.',
    ])
    expect(listedLineViolations('probe.md', '', [anchor])).toEqual([`probe.md: listed-line: missing ${anchor}`])
  })
})
