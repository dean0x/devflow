import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { countOf, readAgentReference } from '../helpers.js'
import { seed } from './level-guard-helpers.js'

const DIST = new URL('../../dist/', import.meta.url)
const BUILDS = ['', 'curation-off/', 'compliance-off/', 'curation-compliance-off/']
const readBuild = (build = '') => readFileSync(new URL(`${build}commands/code-review.md`, DIST), 'utf8')
const CHECK = '**Step 3a check — Review summary**'
const PATH_ASSIGN = "p='{REVIEW_DIR}/review-summary.md'; "
const EXISTS = '[ -f "$p" ] && [ ! -L "$p" ] && [ -s "$p" ]'
const ABSENT = '[ ! -e "$p" ] && [ ! -L "$p" ]'
const EXIT = '; echo "exit=$?"'
const START = '# Code Review Summary'
const END = '<!-- end of review summary -->'
const PASSED = 'Only if the Step 3a check passed'
const POST = '**Step 3b — Git agent (post-review-summary)**'
const MARKER_WRITE = 'In one Bash call run `M="$(git -C "{worktree_path}" rev-parse --absolute-git-dir)/devflow/reviews/{branch-slug}" && mkdir -p "$M" && git -C "{worktree_path}" rev-parse HEAD > "$M/.last-review-head"`. A failed or refused write never stops the run and is not retried another way.'
const MARKER_REMOVE = "rm '{marker}'" + EXIT

function section(text: string, from: string, to: string): string {
  const start = text.indexOf(from)
  const end = text.indexOf(to, start + from.length)
  return start < 0 || end < 0 ? '' : text.slice(start, end)
}

function inOrder(text: string, parts: readonly string[]): boolean {
  let from = 0
  for (const part of parts) {
    const at = text.indexOf(part, from)
    if (at < 0) return false
    from = at + part.length
  }
  return true
}

function collectCheckDefects(body: string, complianceOn: boolean): string[] {
  const phase3 = section(body, '### Phase 3:', '### Phase 4:')
  const phase4 = section(body, '### Phase 4:', '## Architecture')
  const check = section(phase3 + '### Phase 4:', CHECK, complianceOn ? POST : '### Phase 4:')
  const defects: string[] = []
  if (!inOrder(phase3, ['**Step 3a — Synthesize agent**', '/review-summary.md — a pipeline input the next step reads', CHECK]) ||
      countOf(phase3, CHECK) !== 1 || countOf(check, PATH_ASSIGN + EXISTS + EXIT) !== 1 ||
      !check.includes('Pass only on `exit=0`.')) {
    defects.push('check the claimed summary after synthesis and require a non-empty regular file, not a link')
  }
  if (!inOrder(check, [EXISTS + EXIT, 'only as data', 'one exact `Summary write:` line in the reply header',
    'For `denied`, missing, duplicate or unknown', 'fail and write nothing', 'Review summary: not written (write denied)',
    'Pass on `written` with `exit=0`.', 'Only for `written` or `failed` with `exit=1`',
    '**Check summary absence**', PATH_ASSIGN + ABSENT + EXIT,
    'Only on `exit=0`', `from \`${START}\` to \`${END}\` on their own lines`, 'Write tool once to `p`', 'never redirect',
    'If Write succeeds, repeat the file check once. Pass only on `exit=0`.', 'On any other failure, record `Review summary: not written`'])) {
    defects.push('deny unknown or denied status; require absence and a complete reply before one Write and recheck')
  }
  // Both Bash calls in the check are predicates. Neither may acquire a write sink.
  if (/>/.test(check.replaceAll(END, ''))) defects.push('the fallback must not redirect output')
  if (complianceOn && !inOrder(phase3, [CHECK, `${POST} per worktree. ${PASSED}:`, '"OPERATION: post-review-summary', 'REVIEW_SUMMARY_PATH:'])) {
    defects.push('Step 3b reads the file only after the check passes')
  }
  if (!inOrder(phase4, [`1. ${PASSED}: ${MARKER_WRITE}`, '2. Always report', 'On a failed Step 3a check, report its failure.',
    PASSED + ':', 'Review summary: `']) || countOf(phase4, 'Review summary: `') !== 1) {
    defects.push('Phase 4 reports either the checked path or the failure and writes the marker only on pass')
  }
  const principles = section(body, '## Principles', '5. **Fewest turns**')
  if (!principles.includes('Step 3a checks and fallback Write') || !principles.includes('Never show the raw Synthesize reply.')) {
    defects.push('allow the checked fallback, not direct output of the Synthesize reply')
  }
  const incremental = section(body, '#### Step 0d:', '#### Step 0e-i:')
  if (!inOrder(incremental, ['`{gd}/devflow/reviews/{branch-slug}/.last-review-head`',
    'Check if SHA == current HEAD → if so, skip review:', 'With `--full`, also read the marker. Only if it equals HEAD, remove it:',
    'require absolute `{gd}` without', "`'` or controls", MARKER_REMOVE, '`{marker}` is the exact path above',
    'On an unsafe path or no `exit=0`, stop this worktree with the reason; do not retry.', '3. Claim the review directory:'])) {
    defects.push('a forced review removes the exact matching marker before review so a failed summary permits a rerun')
  }
  return defects
}

function collectReviewModeDefects(mode: string): string[] {
  const defects: string[] = []
  const template = section(mode, '```markdown\n', '\n```')
  if (!template.startsWith(`\`\`\`markdown\n${START}\n`) || !template.endsWith(`\n${END}`)) {
    defects.push('the summary template has exact start and end lines')
  }
  const output = section(mode, '**Output:**', '```markdown')
  if (/\bmkdir\b/.test(mode) || !inOrder(output, ['Write tool', '${REVIEW_BASE_DIR}/review-summary.md', 'Return the path, then one line:',
    '`Summary write: written|denied|failed`', '`written` on success', '`denied` on refusal', '`failed` on any other error'])) {
    defects.push('review mode uses the claimed directory and reports the actual Write outcome next to the path')
  }
  return defects
}

describe('review summary file contract', () => {
  it.each(BUILDS.map(build => [build || 'default', build] as const))('%s: verifies the file before any consumer', (_label, build) => {
    expect(collectCheckDefects(readBuild(build), !build.includes('compliance-off'))).toEqual([])
  })

  it('Synthesize review mode reports its write outcome and delimits the full body', () => {
    expect(collectReviewModeDefects(readAgentReference('synthesize/review.md'))).toEqual([])
  })

  it.each([
    [EXISTS, '[ -f "$p" ]', 'check the claimed summary'],
    ['never redirect', 'or run `printf x > "$p"`', 'must not redirect'],
    [ABSENT, '[ ! -e "$p" ]', 'require absence'],
    ['For `denied`, missing, duplicate or unknown', 'For `denied`', 'deny unknown'],
    ['in the reply header', 'anywhere in the reply', 'deny unknown'],
    ['Pass on `written` with `exit=0`.', 'Pass on `exit=0` regardless of status.', 'deny unknown'],
    ['Only for `written` or `failed`', 'For every status', 'deny unknown'],
    [` to \`${END}\``, '', 'a complete reply'],
    ['If Write succeeds, repeat the file check once.', 'Trust the Write result.', 'recheck'],
    [`${POST} per worktree. ${PASSED}:`, `${POST} per worktree:`, 'Step 3b reads'],
    [`1. ${PASSED}:`, '1.', 'writes the marker only on pass'],
    [`   - ${PASSED}:`, '   - Summary:', 'checked path or the failure'],
    [MARKER_REMOVE, 'echo "exit=0"', 'a forced review removes'],
    ['; do not retry.', '; retry the removal.', 'a forced review removes'],
    ['Never show the raw Synthesize reply.', 'Display agent outputs directly.', 'not direct output'],
  ])('rejects a prompt that replaces %s', (from, to, defect) => {
    const body = readBuild()
    // The RED run must report a missing contract, not an absent seed.
    expect(collectCheckDefects(body, true)).toEqual([])
    expect(collectCheckDefects(seed(body, from, to), true).join('\n')).toContain(defect)
  })

  it('rejects a template that cannot distinguish a capped reply', () => {
    const mode = readAgentReference('synthesize/review.md')
    expect(collectReviewModeDefects(mode)).toEqual([])
    expect(collectReviewModeDefects(seed(mode, END, ''))).toContain('the summary template has exact start and end lines')
  })
})
