import { describe, expect, it } from 'vitest'
import { collectOrderViolations, compiledBuilds, countOf, seedOnce } from '../helpers.js'

const PASSED = 'Passed'
const PASS_RULE = '**Passed** means every focus report and the summary have a `saved` line.'
const SAVE_SUMMARY = '**Save the summary.**'
const HEAD_CAPTURE = '`git -C "{worktree}" rev-parse HEAD`'
const MARKER_READ = 'Check if `{gd}/devflow/reviews/{branch-slug}/.last-review-head` exists'
const UNCHANGED_SKIP = 'SHA == `{head_sha}` → if so, skip review:'
const DIRECTORY_CLAIM = '3. Claim the review directory:'
const POST = '**Step 3b — Git agent (post-review-summary)** per worktree.'
const MARKER_WRITE = 'In one Bash call run `M="$(git -C "{worktree_path}" rev-parse --absolute-git-dir)/devflow/reviews/{branch-slug}" && mkdir -p "$M" && printf \'%s\\n\' \'{head_sha}\' > "$M/.last-review-head"`. A failed or refused write never stops the run and is not retried another way.'
const MARKER_REMOVE = 'rm \'{marker}\'; echo "exit=$?"'
const RAW = 'Never show the raw Synthesize reply.'
const REPORT = 'If not Passed, say `Not posted. Head marker not updated.`'
const SUMMARY_READ = 'Only when `review-summary: saved`, Read the first 25 lines'

function collectCheckDefects(body: string, complianceOn: boolean): string[] {
  const defects = collectOrderViolations('code-review', body, [
    { label: 'synthesize even with missing focuses', before: 'Spawn Synthesize also when a focus report is not saved.', after: 'Agent(subagent_type="Synthesize",' },
    { label: 'define the pass gate after the save', before: SAVE_SUMMARY, after: PASS_RULE },
    { label: 'hold the head marker on incomplete saves', before: PASS_RULE, after: `1. Only if ${PASSED}: ${MARKER_WRITE}` },
    { label: 'report incomplete saves', before: `1. Only if ${PASSED}: ${MARKER_WRITE}`, after: REPORT },
  ])
  if (complianceOn && countOf(body, `${POST} Only if ${PASSED}:`) !== 1) defects.push('post only when Passed')
  if (complianceOn) {
    const report = body.split('### Phase 4:')[1]?.split('\n## ')[0] ?? ''
    const statuses = report.split('\n').filter(line => /Review comment status|Publication status/.test(line))
    const [status = ''] = statuses
    if (statuses.length !== 1 || !/^\s*- Only if Passed and Git replied,/.test(status) ||
        !status.includes('Review comment status') || !status.includes('Publication status') ||
        !status.includes('launch receipt sets neither')) {
      defects.push('take both publication statuses only from the Git reply')
    }
  }
  if (countOf(body, SUMMARY_READ) !== 1) defects.push('use the saved summary also on an incomplete run')
  if (countOf(body, RAW) !== 1) defects.push('do not show the raw reply')
  const full = 'With `--full`, also read the marker. Only if it equals `{head_sha}`, remove it: require absolute `{gd}` without `\'` or controls before '
  const remove = `\`${MARKER_REMOVE}\`, where \`{marker}\` is the exact path above. On an unsafe path or no \`exit=0\`, stop this worktree with the reason; do not retry.`
  const setup = body.split('#### Step 0d:')[1]?.split('#### Step 0e-i:')[0] ?? ''
  if (countOf(setup, full + remove) !== 1) defects.push('a forced review removes the exact matching marker before review')
  defects.push(...collectOrderViolations('code-review Step 0d', setup, [
    { label: 'capture the commit before the marker read', before: HEAD_CAPTURE, after: MARKER_READ },
    { label: 'read the marker before the unchanged-head skip', before: MARKER_READ, after: UNCHANGED_SKIP },
    { label: 'skip an unchanged head before the forced removal step', before: UNCHANGED_SKIP, after: MARKER_REMOVE },
    { label: 'remove the marker before the directory claim', before: MARKER_REMOVE, after: DIRECTORY_CLAIM },
  ]))
  return defects
}

const BUILDS = compiledBuilds('commands', 'code-review')

describe('review summary file contract', () => {
  it.each(BUILDS)('$label gates consumers on the save results', ({ key, text }) => {
    expect(collectCheckDefects(text, key === 'on' || key === 'curation-off')).toEqual([])
  })

  it.each([
    [HEAD_CAPTURE, MARKER_READ, 'capture the commit before the marker read'],
    [MARKER_READ, UNCHANGED_SKIP, 'read the marker before the unchanged-head skip'],
    [UNCHANGED_SKIP, MARKER_REMOVE, 'skip an unchanged head before the forced removal step'],
    [MARKER_REMOVE, DIRECTORY_CLAIM, 'remove the marker before the directory claim'],
  ])('rejects reversed Step 0d steps: %s', (before, after, defect) => {
    const { text } = BUILDS[0]
    const lines = text.split('\n')
    const first = lines.findIndex(line => line.includes(before))
    const second = lines.findIndex(line => line.includes(after))
    expect(first).toBeGreaterThanOrEqual(0)
    expect(second).toBeGreaterThan(first)
    const capture = lines[first]
    lines[first] = lines[second]
    lines[second] = capture
    expect(collectCheckDefects(lines.join('\n'), true).join('\n')).toContain(`[${defect}] "${before}" does not precede`)
  })

  it.each([
    [PASS_RULE, '**Passed** means only the summary is saved.', 'define the pass gate after the save'],
    ['Spawn Synthesize also when a focus report is not saved.', 'Stop on any missing focus.', 'synthesize even with missing focuses'],
    [`${POST} Only if ${PASSED}:`, `${POST}:`, 'post only when Passed'],
    ['Git replied', 'Git returned a launch receipt', 'take both publication statuses only from the Git reply'],
    ['Only if Passed and Git replied,', 'If Git replied,', 'take both publication statuses only from the Git reply'],
    [UNCHANGED_SKIP, 'SHA == `{head_sha}` → print a note and continue:', 'read the marker before the unchanged-head skip'],
    [`1. Only if ${PASSED}:`, '1.', 'hold the head marker on incomplete saves'],
    [REPORT, 'Say the review is complete.', 'report incomplete saves'],
    [SUMMARY_READ, 'Only if Passed, Read the first 25 lines', 'use the saved summary also on an incomplete run'],
    [SUMMARY_READ, 'Only when `review-summary: saved`, Read all of', 'use the saved summary also on an incomplete run'],
    [MARKER_REMOVE, 'echo "exit=0"', 'a forced review removes'],
    ['; do not retry.', '; retry the removal.', 'a forced review removes'],
    [RAW, 'Display agent outputs directly.', 'do not show the raw reply'],
  ])('rejects a prompt that replaces %s', (from, to, defect) => {
    expect(collectCheckDefects(seedOnce(BUILDS[0].text, from, to), true).join('\n')).toContain(defect)
  })
})
