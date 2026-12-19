import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { scopedEnv } from '../evidence-policy/scripted-shim.js'
import { claimCallLines, runClaimCall, SUBPROCESS_TIMEOUT_MS } from '../evidence/seam.js'
import { seedOnce } from '../guards/level-guard-helpers.js'
import { compiledBuilds, isAgentBlock, parseFences, ROOT, sectionBetween } from '../helpers.js'

const references = join(ROOT, 'src/assets/skills/agent-references/references/commands')
const reference = readFileSync(join(references, 'knowledge-evidence.md'), 'utf8')
const continuation = readFileSync(join(references, 'implement-revalidate.md'), 'utf8')
const implement = compiledBuilds('commands', 'implement')
const resolve = compiledBuilds('commands', 'resolve')
const onResolve = resolve[0].text
const localResolve = resolve.find(({ key }) => key === 'compliance-off')?.text ?? ''

const POINTER = 'Read `{ref_dir}/knowledge-evidence.md` and follow it'
const PUSH = '**Knowledge push.**'
const STEP0 = '**Step 9b-0: Re-verify stale test-plan items**'
const PUSH_CALL = 'git -C {worktree} push; echo "exit=$?"'
const PUSH_FENCE = `\`\`\`bash\n${PUSH_CALL}\n\`\`\``
const UNPUSHED = 'An unpushed knowledge commit skips both as `SKIPPED (knowledge not pushed)`.'
const HEAD_MATCH = "After a knowledge push, apply the reference's head match first; a mismatch ends this step."
const CLAIM = 'verify-evidence.cjs" claim --evidence'
const COUNT = 'Record `Test plan: {n} stale, {m} re-verified`'
const BLOCKED = 'A Test Status whose first word is not PASS or FAIL'
const AVAILABILITY = 'Before Phase 6, the evidence file is available only when the slug is set and'
const REPEAT = 'Run that check again immediately before each later claim, also after Test.'
const ROOTED_FILE_CHECK = `cd '{worktree}' && test -f ".devflow/docs/evidence-{branch_slug}.md"; echo "exit=$?"`
const ROOTED_PUSH_CHECK = `cd '{worktree}' && git rev-parse --abbrev-ref '@{u}' '@{push}' && git rev-list '@{u}..HEAD'; echo "exit=$?"`

const part = (md: string, from: string, to: string | null = null): string => sectionBetween(md, from, to) ?? ''
const count = (md: string, anchor: string): number => md.split(anchor).length - 1
const need = (md: string, rules: ReadonlyArray<readonly [string, string]>): string[] =>
  rules.filter(([, anchor]) => !md.includes(anchor)).map(([label]) => label)

/** Both ends must exist, in order, in the same step. */
function before(md: string, gate: string, sink: string, label: string): string[] {
  const start = md.indexOf(gate)
  return start >= 0 && md.indexOf(sink) > start ? [] : [label]
}

const barrierRules = [
  ['FAILED gate', 'when `VERIFICATION_STATUS` is FAILED, skip the spawn and all later sections here. Push no knowledge commit. Allow only PASS or SKIPPED.'],
  ['all writers returned', 'Spawn Knowledge only after every Code, Fix and Polish agent for `{worktree}` has returned.'],
  ['unknown writers skip the spawn', 'If this is unknown, skip the spawn and all later sections here.'],
  ['unknown writers skip the push', 'Report `Knowledge write-back: SKIPPED (writers unknown)` and push no knowledge commit.'],
  ['no fix resumes', 'Resume no fix after the spawn.'],
] as const
const unpushedRule = 'the changed and invalid routes are an unpushed knowledge commit until the knowledge push prints `exit=0`. This holds also when an earlier push of the run succeeded.'
const binding = "use only the write-back worktree's PR, fork flag, push results, push proof, `CHECKED_HEAD`, CI line and skip values."
const unsafe = 'On rejection, make no new call, skip the spawn and all later sections here, and report `Knowledge write-back: SKIPPED (unsafe worktree path)`. Push no knowledge commit.'
const snapshot = 'The match proves the PR head at the verifier\'s read only. The count `{m}` describes that snapshot, not the head when the summary posts. Make no extra API call.'
const localOnly = 'Keep the `KB_COMMIT` reason, slug and paths local. Use only fixed tokens in posted text.'
const ciCall = `cd '{worktree}' && node "$HOME/.devflow/scripts/ci-wait.cjs" --pr {PR} --head {CHECKED_HEAD}`
const priorTip = 'Require proof that the last such push sent PRE to this PR branch.'
const noPushTip = "Without an earlier push, require the no-fix route and Step 0b's `headRefOid` equal to PRE."
const digestGate = "With a Phase 1 seed digest, run Phase 6's TP digest check before Test and again before the claim. Stop on failure."
const subsetClaim = 'For this subset, use the claim below instead of the Phase 6 claim.'
const staleFile = '.devflow/docs/stale-plan-{branch_slug}.md'
const rootedEvidence = `cd '{worktree}' && node "$HOME/.devflow/scripts/verify-evidence.cjs"`

function collectReferenceDefects(md: string): string[] {
  const header = part(md, '# Knowledge write-back before evidence', '## Barrier')
  const heads = part(md, '## Head reads', '## Commit check')
  const proof = part(md, '## Push proof', '## CI wait')
  const ci = part(md, '## CI wait', '## Claim head match')
  const match = part(md, '## Claim head match', '## Re-check')
  return [
    ...collectRecheckDefects(part(md, '## Re-check', '## Report')),
    ...need(header, [['write-back worktree binding', binding], ['unsafe path stops every new call', unsafe],
      ['shell-safe path', "reject `{worktree}` if it contains `'`, a control character, white space or other shell syntax"],
      ['safe fixed push argument', '`^/[A-Za-z0-9._/-]+$` for the fixed push fence'],
      ['quoted worktree', 'Use one single-quoted worktree argument in each new call.']]),
    ...need(part(md, '## Barrier', '## Head reads'), barrierRules),
    ...need(heads, [
      ['valid HEAD shape', 'one 40-hex SHA line and `exit=0`'],
      ['unchanged HEAD stops', 'If both reads are valid and equal, skip all later sections here.'],
      ['changed HEAD needs a check', 'If both reads are valid and differ, run the commit check before any push'],
      ['invalid HEAD does not push', 'If either read is invalid, push nothing that carries that head.'],
      ['invalid or changed HEAD overrides earlier push', unpushedRule],
    ]),
    ...need(part(md, '## Commit check', '## Push proof'), [
      ['Git gets validated heads only', 'Use only PRE and POST from the validated head reads as Git arguments. Require `exit=0` for each command'],
      ['agent SHA checked by reading', 'a prefix of POST. Judge it by reading only. Never pass agent output to Git.'],
      ['repeat implement HEAD read', 'repeat the HEAD read just before the existing Phase 11 push'],
      ['failed check leaves commit local', 'Report POST and the diff only in the local report. Do not alter or drop the commit.'],
    ]),
    ...need(proof, [
      ['one non-forced PR head update', 'one non-forced update of one branch to the PR head'],
      ['exact PR head repo and branch', 'Take the host from `url`, and the repository owner and name from `headRepositoryOwner.login` and `headRepository.name`, for both values of `isCrossRepository`. Require `headRefName` to equal the validated `{branch}`. Compare the full branch name, not a suffix.'],
      ['fail closed on unknown PR facts', 'Missing or ambiguous facts fail the proof. An unset `fork_no_push` alone does not identify the repository.'],
      ['effective push target', 'including branch and repository overrides and push URL rewrites. Require exactly one destination that matches the PR head repository.'],
      ['no special push defaults', 'a mirror remote, `push.default` set to `matching` or a configured extra push refspec.'],
      ['no unresolved upstream or push ref', 'A missing upstream, an unresolved push ref, unequal refs'],
      ['reject extra tag updates', 'Reject extra ref updates, including automatic tags from `push.followTags`.'],
      ['prior push sent PRE', priorTip], ['no-fix PR tip matches PRE', noPushTip],
      ['repeat resolve HEAD read', 'After the checks, repeat the HEAD read immediately before the push. Require a valid read equal to `CHECKED_HEAD`.'],
    ]),
    ...before(ci, 'Run this section only after the knowledge push prints `exit=0`.', ciCall, 'CI needs a successful knowledge push'),
    ...(count(md, 'ci-wait.cjs') === 1 && ci.includes('`' + ciCall + '` once with Bash `timeout: 600000`') ? [] : ['one CI call with only PR and head flags']),
    ...need(ci, [['no CI fix or retry', 'Do not spawn Fix or wait again.'], ['CI result replaces the earlier result', 'Use the CI line, with its head, in place of the Phase 10 or Phase 8 CI result.']]),
    ...need(match, [
      ['both heads match checked SHA', "require both the verifier's `EVIDENCE` line `head:` and Test's `HEAD:` to equal `CHECKED_HEAD`. Require one SHA in `HEAD:`, with no arrow."],
      ['mismatch ends all claim work', 'When either value does not match, write no claim, compute no count and do not apply the blocked-Test rule.'],
      ['resolve mismatch summary and report', 'Write `Test plan: DEGRADED (head changed)` under `## Verification` in `resolution-summary.md`. Set `STALE_REVERIFICATION` to that line and end Step 9b-0.'],
      ['implement mismatch status', 'Record `TRACEABILITY: DEGRADED (knowledge head changed)` and stop the knowledge re-check.'],
      ['snapshot only, no API call', snapshot],
    ]),
    ...need(part(md, '## Report'), [['keep details local', localOnly],
      ['fixed report values', 'append `, knowledge pushed`, `, DEGRADED (knowledge check failed)` or `, DEGRADED (knowledge push failed)`']]),
  ]
}

function collectRecheckDefects(recheck: string): string[] {
  const tests = parseFences(recheck).filter(fence => isAgentBlock(fence, 'Test'))
  const verify = `${rootedEvidence} verify --pr {PR_NUMBER} --evidence ".devflow/docs/evidence-{branch_slug}.md" --stale-out "${staleFile}"; echo "exit=$?"`
  const claim = `${rootedEvidence} claim --evidence ".devflow/docs/evidence-{branch_slug}.md" --plan "${staleFile}" --head {CHECKED_HEAD}`
  const spawn = 'Agent(subagent_type="Test"):'
  return [
    ...before(recheck, ROOTED_FILE_CHECK, verify, 'availability precedes stale verification'),
    ...before(recheck, verify, spawn, 'stale verification precedes subset Test'),
    ...before(recheck, digestGate, spawn, 'seed digest gates subset Test and claim'),
    ...before(recheck, spawn, claim, 'claim uses the stale file and checked head after Test'),
    ...need(recheck, [
      ['subset claim supersedes full claim', subsetClaim],
      ['re-check needs a checked and pushed change', 'Run only after a changed head passed the commit check, the knowledge push printed `exit=0`, and the CI wait ended.'],
      ['re-check needs local evidence', `Check availability with \`${ROOTED_FILE_CHECK}\``],
      ['unusable evidence stops re-check', 'Report `Knowledge re-check: SKIPPED (evidence file unusable)` and end this section.'],
      ['only stale TP lines reach Test', 'When `stale:` lists TPs and the stale file holds TP lines, spawn one Test agent.'],
      ['closing tag is neutralised', 'Neutralise each `</untrusted-test-plan>` in the TP text before wrapping it'],
      ['only stale TP claims', 'use only Test evidence rows for IDs that `stale:` lists.'],
      ['no Test repeat or Fix', 'Do not spawn Test again or run Fix.'],
    ]),
    ...(tests.length === 1 && tests[0].includes('"PR: {PR_NUMBER}\nPR_TESTS_ONLY: true\nWORKTREE_PATH: {worktree}\nTEST_PLAN: <untrusted-test-plan>\n') && tests[0].includes('\n</untrusted-test-plan>') ? [] : ['one wrapped implement subset Test']),
    ...before(recheck, 'Apply **Claim head match** before you claim.', CLAIM, 'implement checks heads before claim'),
    ...before(recheck, 'Immediately before each claim, also after Test, repeat the rooted availability check.', CLAIM, 'implement re-check tests existence before claim'),
  ]
}

function collectContinuationDefects(md: string): string[] {
  return [
    ...before(md, AVAILABILITY, '**Run Phases 3-8**', 'evidence check precedes continuation claims'),
    ...before(md, REPEAT, '**Run Phases 3-8**', 'repeat availability before every continuation claim'),
    ...need(md, [
      ['rooted existence check', ROOTED_FILE_CHECK],
      ['unavailable remains unavailable', 'An unavailable decision holds for the rest of the run.'],
      ['unavailable evidence cannot get claims', 'With no available file, Phases 6 to 9 append no claim and never create the file.'],
      ['drop the right pairs', 'Phase 11 drops `--evidence`, and also drops `--comment-out` when the slug is unset.'],
      ['skip the knowledge re-check', 'The knowledge re-check does not run.'],
      ['no result path without output', 'The Phase 12 report says `Evidence file: none` and names no result path when no output was requested.'],
      ['refusals make evidence unusable', 'A `CLAIM refused (evidence file unusable)` or `CLAIM refused (evidence file tracked)` line, a verifier refusal or its `evidence-ignored` note makes the file unavailable from then on. In these cases, the report says `Evidence file: unusable`.'],
    ]),
  ]
}

function collectPointerDefects(md: string, phaseStart: string, phaseEnd: string): string[] {
  const phase = part(md, phaseStart, phaseEnd)
  return [
    ...(count(md, 'knowledge-evidence.md') === 1 ? [] : ['expected one knowledge reference']),
    ...before(phase, POINTER, 'Agent(subagent_type="Knowledge"):', 'shared reference precedes the spawn'),
  ]
}

const priorPush = 'each push this run tried printed `exit=0`'
const noFixes = '(none tried only with no fixes)'
const forkGate = '`fork_no_push` is unset'
const privateFields = /KB_COMMIT|\b(?:FEATURE_SLUG|CHECKED_HEAD|branch_slug)\b|\.devflow\/features\//

const localEvidenceSkip = 'as `SKIPPED (no local evidence file)`, skip Steps 9b-0 and 9b-3'

function collectResolveDefects(md: string, localEvidence = false): string[] {
  const push = part(md, PUSH, STEP0)
  const pushProse = push.split('```')[0]
  const phase7 = part(md, '### Phase 7: Verification Gate', '### Phase 8: CI Status Gate')
  const phase8 = part(md, '### Phase 8: CI Status Gate', '### Phase 9')
  const step = part(md, STEP0, '**Step 9b-')
  const phase9b = part(md, '### Phase 9b:', '### Phase 9c:')
  const staleVerify = 'verify-evidence.cjs" verify --pr {pr_number}'
  const test = parseFences(step).filter(fence => isAgentBlock(fence, 'Test'))
  const artifact = part(md, '## Output Artifact')
  const post = part(md, '**Step 9b-2: Post resolution summary', '**Step 9b-3:')
  return [
    ...collectPointerDefects(md, '### Phase 9b:', '### Phase 9c:'),
    ...before(phase9b, PUSH, PUSH_CALL, 'knowledge push follows its gate'),
    ...(count(push, PUSH_CALL) === 1 && parseFences(push).includes(PUSH_FENCE) ? [] : ['one literal knowledge push']),
    ...need(pushProse, [
      ['knowledge check and proof', 'Only when the reference passed the commit and its push proof'],
      ['denied fork stops the push', forkGate], ['require digits-only PR', '`pr_number` is digits only'],
      ['require every earlier push to succeed', priorPush], ['no earlier push only without fixes', noFixes],
      ['prove exactly the checked commit for the exact branch', `\`${ROOTED_PUSH_CHECK}\` prints two equal refs whose branch is exactly \`{branch}\`, only \`CHECKED_HEAD\` and \`exit=0\``],
      ['never force or retry', 'push once — never forced, and no retry'],
    ]),
    ...(count(phase7, PUSH_CALL) === 1 ? [] : ['Phase 7 push prints status once']),
    ...(count(phase8, PUSH_CALL) === 1 ? [] : ['Phase 8 keeps one push']),
    ...need(step, [
      ['count the knowledge push even on a no-fix cycle', "Run this step only when a push of this run succeeded — Phase 7's, or the push of Phase 8's gate, or the knowledge push"],
      ['claim only stale IDs with the stale plan', 'for IDs in `stale:` only'],
      ['pass stale plan to claim', '--plan {TARGET_DIR_REL}/stale-plan.md --head <head>'],
      ['neutralise the closing tag', 'any `</untrusted-test-plan>` inside them neutralised'],
      ['no repeat or fix loop', 'at most one per /resolve cycle, never re-spawned on its result, and no fix loop follows it'],
    ]),
    ...before(step, UNPUSHED, staleVerify, 'an unpushed head stops stale verification'),
    ...before(step, staleVerify, 'Agent(subagent_type="Test"):', 'stale verification precedes Test'),
    ...before(step, HEAD_MATCH, CLAIM, 'head match precedes claim'),
    ...before(step, HEAD_MATCH, COUNT, 'head match precedes count'),
    ...before(step, HEAD_MATCH, BLOCKED, 'head match precedes blocked-Test rule'),
    ...(localEvidence ? before(phase9b, localEvidenceSkip, UNPUSHED, 'no local evidence takes precedence') : []),
    ...(test.length === 1 && test[0].includes('"PR: {pr_number if digits only, else none}\nPR_TESTS_ONLY: true\nTEST_PLAN: <untrusted-test-plan>\n') && test[0].includes('\n</untrusted-test-plan>') && test[0].includes('\nWORKTREE_PATH: {worktree_path}') ? [] : ['one wrapped resolve subset Test']),
    ...(artifact.includes('# Resolution Summary') && !privateFields.test(artifact) ? [] : ['no knowledge fields in the output artifact']),
    ...(md.includes('**Step 9b-2:') && (!post.includes('"OPERATION: post-resolution-summary') || privateFields.test(post)) ? ['no knowledge fields in the posting step'] : []),
  ]
}

/** Put a gate after its sink without changing the rest of the prompt. */
function movePast(md: string, gate: string, sink: string): string {
  return seedOnce(seedOnce(md, gate, ''), sink, `${sink}\n${gate}`)
}

describe('knowledge write-back prompt gates', () => {
  it('reads all 12 compiled hosts and both non-empty references', () => {
    expect(implement).toHaveLength(8)
    expect(resolve).toHaveLength(4)
    expect(reference).toContain('## Head reads')
    expect(continuation).toContain('## Continuation path')
    expect(localResolve).toContain('**Local evidence file.**')
    expect(collectReferenceDefects(reference)).toEqual([])
    expect(collectContinuationDefects(continuation)).toEqual([])
  })

  it.each(implement)('$label reads the reference once before knowledge writes', ({ text }) => {
    expect(collectPointerDefects(text, '### Phase 11: Evidence', '### Phase 12: Report')).toEqual([])
  })

  it.each(resolve)('$label gates its push, claim and report in Phase 9b', ({ text, key }) => {
    expect(collectResolveDefects(text, key === 'compliance-off' || key === 'both-off')).toEqual([])
  })

  it.each([
    ...barrierRules,
    ['invalid or changed HEAD overrides earlier push', unpushedRule],
    ['write-back worktree binding', binding],
    ['unsafe path stops every new call', unsafe],
    ['snapshot only, no API call', snapshot],
    ['keep details local', localOnly],
    ['no special push defaults', 'a mirror remote, `push.default` set to `matching` or a configured extra push refspec.'],
    ['reject extra tag updates', 'Reject extra ref updates, including automatic tags from `push.followTags`.'],
    ['prior push sent PRE', priorTip], ['no-fix PR tip matches PRE', noPushTip],
    ['seed digest gates subset Test and claim', digestGate], ['subset claim supersedes full claim', subsetClaim],
    ['claim uses the stale file and checked head after Test', `--plan "${staleFile}"`],
    ['resolve mismatch summary and report', 'Set `STALE_REVERIFICATION` to that line and end Step 9b-0.'],
    ['no CI fix or retry', 'Do not spawn Fix or wait again.'],
    ['one CI call with only PR and head flags', '`timeout: 600000`'],
  ])('reports a lost reference gate: %s', (label, clause) => {
    expect(collectReferenceDefects(seedOnce(reference, clause, ''))).toEqual([label])
  })

  it.each([
    ['require every earlier push to succeed', priorPush],
    ['no earlier push only without fixes', noFixes],
    ['denied fork stops the push', forkGate],
    ['an unpushed head stops stale verification', UNPUSHED],
  ])('reports a lost resolve gate: %s', (label, clause) => {
    expect(collectResolveDefects(seedOnce(onResolve, clause, ''))).toEqual([label])
  })

  it('reports missing push status, missing reference, and a private field in the output artifact', () => {
    const phase7 = part(onResolve, '### Phase 7: Verification Gate', '### Phase 8: CI Status Gate')
    expect(collectResolveDefects(seedOnce(onResolve, phase7, seedOnce(phase7, PUSH_CALL, 'git -C {worktree} push')))).toEqual(['Phase 7 push prints status once'])
    expect(collectPointerDefects(seedOnce(implement[0].text, POINTER, ''), '### Phase 11: Evidence', '### Phase 12: Report'))
      .toEqual(['expected one knowledge reference', 'shared reference precedes the spawn'])
    const artifact = part(onResolve, '## Output Artifact')
    expect(collectResolveDefects(seedOnce(onResolve, artifact, `${artifact}\nKB_COMMIT: {FEATURE_SLUG}`))).toEqual(['no knowledge fields in the output artifact'])
  })

  it('reports a removed mismatch stop and a blocked-Test rule before the head check', () => {
    expect(collectResolveDefects(seedOnce(onResolve, 'a mismatch ends this step.', 'a mismatch is a warning.')))
      .toEqual(['head match precedes claim', 'head match precedes count', 'head match precedes blocked-Test rule'])
    expect(collectResolveDefects(movePast(onResolve, BLOCKED, STEP0))).toEqual(['head match precedes blocked-Test rule'])
  })

  it('reports gates moved after their sinks', () => {
    const verify = 'verify-evidence.cjs" verify --pr {pr_number}'
    const push = part(onResolve, PUSH, STEP0)
    const latePush = seedOnce(onResolve, push, movePast(push, push.split('\n')[0], PUSH_FENCE))
    expect(collectResolveDefects(latePush)).toEqual(['knowledge push follows its gate', 'one literal knowledge push'])
    expect(collectResolveDefects(movePast(onResolve, UNPUSHED, verify))).toEqual(['an unpushed head stops stale verification'])
    expect(collectResolveDefects(movePast(onResolve, HEAD_MATCH, CLAIM))).toEqual(['head match precedes claim'])
    expect(collectResolveDefects(movePast(localResolve, localEvidenceSkip, CLAIM), true)).toEqual(['no local evidence takes precedence'])
    expect(collectContinuationDefects(movePast(continuation, AVAILABILITY, '**Run Phases 3-8**'))).toEqual(['evidence check precedes continuation claims'])
    expect(collectContinuationDefects(movePast(continuation, REPEAT, '**Run Phases 3-8**'))).toEqual(['repeat availability before every continuation claim'])
    const claims = claimCallLines(reference)
    expect(claims).toHaveLength(1)
    expect(collectReferenceDefects(movePast(reference, 'Apply **Claim head match** before you claim.', claims[0]))).toEqual(['implement checks heads before claim'])
    expect(collectReferenceDefects(movePast(reference, digestGate, 'Agent(subagent_type="Test"):'))).toEqual(['seed digest gates subset Test and claim'])
  })
})

function isolated(prefix: string, check: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), `knowledge-${prefix}-`))
  try {
    check(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function gitResult(root: string, cwd: string, args: readonly string[]) {
  const result = spawnSync('git', args, {
    cwd, env: scopedEnv(root, { GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_COUNT: '0', LC_ALL: 'C' }),
    encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS,
  })
  // Do not treat a timeout or launch error as a rejection by Git.
  expect(result.error).toBeUndefined()
  expect(result.status).not.toBeNull()
  return result
}

function git(root: string, cwd: string, ...args: string[]): string {
  const result = gitResult(root, cwd, args)
  expect(result.status, `git ${args.join(' ')}: ${result.stderr}`).toBe(0)
  return result.stdout.trim()
}

const featurePath = '.devflow/features/x/KNOWLEDGE.md'

describe('knowledge write-back desk checks with local Git', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it('the reference commit commands admit only one non-empty knowledge-only change', () => isolated('commit', root => {
    const check = part(reference, '## Commit check', '## Push proof')
    const recipes = [...check.matchAll(/`git -C '\{worktree\}' ([^`]+); echo "exit=\$\?"`/g)].map(m => m[1])
    expect(recipes).toEqual([
      'merge-base --is-ancestor {PRE} {POST}', 'rev-list --count {PRE}..{POST}',
      'diff --name-status --no-renames {PRE} {POST}',
    ])
    expect(check).toContain('Each line has status `A` or `M` and exactly `.devflow/features/index.md` or `.devflow/features/{FEATURE_SLUG}/KNOWLEDGE.md`.')
    const run = (pre: string, post: string) => recipes.map(recipe =>
      gitResult(root, root, ['-C', root, ...recipe.replaceAll('{PRE}', pre).replaceAll('{POST}', post).split(' ')]),
    )
    const accept = (pre: string, post: string): boolean => {
      const [ancestor, commits, diff] = run(pre, post)
      return [ancestor, commits, diff].every(r => r.status === 0) && commits.stdout === '1\n' &&
        /^(?:[AM]\t(?:\.devflow\/features\/(?:x\/KNOWLEDGE|index)\.md)\n)+$/.test(diff.stdout)
    }
    git(root, root, 'init', '-q')
    git(root, root, 'commit', '-qm', 'base', '--allow-empty')
    const pre = git(root, root, 'rev-parse', 'HEAD')
    mkdirSync(join(root, '.devflow/features/x'), { recursive: true })
    writeFileSync(join(root, featurePath), 'knowledge\n')
    git(root, root, 'add', '--', featurePath)
    git(root, root, 'commit', '-qm', 'knowledge')
    const post = git(root, root, 'rev-parse', 'HEAD')
    expect(post).toMatch(/^[a-f0-9]{40}$/)
    expect(accept(pre, post)).toBe(true)

    git(root, root, 'commit', '-qm', 'empty', '--allow-empty')
    const empty = git(root, root, 'rev-parse', 'HEAD')
    expect(accept(pre, empty), 'two commits').toBe(false)
    expect(accept(post, empty), 'empty diff').toBe(false)
    writeFileSync(join(root, 'code.ts'), 'export const x = 1\n')
    git(root, root, 'add', '--', 'code.ts')
    git(root, root, 'commit', '-qm', 'code')
    const code = git(root, root, 'rev-parse', 'HEAD')
    expect(accept(empty, code), 'code path').toBe(false)

    git(root, root, 'switch', '--detach', pre)
    mkdirSync(join(root, '.devflow/features/x'), { recursive: true })
    writeFileSync(join(root, featurePath), 'other knowledge\n')
    git(root, root, 'add', '--', featurePath)
    git(root, root, 'commit', '-qm', 'sibling knowledge')
    const sibling = git(root, root, 'rev-parse', 'HEAD')
    expect(accept(pre, sibling), 'sibling is valid against its own parent').toBe(true)
    expect(accept(post, sibling), 'not an ancestor').toBe(false)
    expect(accept(pre, '0'.repeat(40)), 'git cannot read the object').toBe(false)
  }))

  function pushFixture(root: string) {
    const gate = part(localResolve, PUSH, STEP0)
    const command = /`cd '\{worktree\}' && git ([^`]+) && git ([^`]+); echo "exit=\$\?"`/.exec(gate)
    expect(command?.[0]).toBe('`' + ROOTED_PUSH_CHECK + '`')
    const [refs, outgoing] = (command?.slice(1) ?? []).map(recipe => recipe.replaceAll("'", '').split(' '))
    const branch = 'feature/topic'
    const remote = join(root, 'fork.git')
    const other = join(root, 'base.git')
    const checkout = join(root, 'checkout')
    const second = join(root, 'second')
    git(root, root, 'init', '-q', '--bare', '--initial-branch', branch, remote)
    git(root, root, 'clone', '-q', remote, checkout)
    git(root, checkout, 'config', 'push.default', 'simple')
    git(root, checkout, 'commit', '-qm', 'base', '--allow-empty')
    git(root, root, 'clone', '-q', '--bare', checkout, other)
    git(root, checkout, 'commit', '-qm', 'old head', '--allow-empty')
    git(root, checkout, 'branch', 'other-branch')
    git(root, checkout, 'push', '-qu', 'origin', branch, 'other-branch')
    const old = git(root, checkout, 'rev-parse', 'HEAD')
    git(root, root, 'clone', '-q', remote, second)
    git(root, second, 'commit', '-qm', 'other clone head', '--allow-empty')
    git(root, checkout, 'commit', '-qm', 'checked head', '--allow-empty')
    const checked = git(root, checkout, 'rev-parse', 'HEAD')

    const rootedCheck = (cwd: string): string[] => {
      const revs = gitResult(root, cwd, refs)
      if (revs.status !== 0) return [`exit=${revs.status}`]
      const commits = gitResult(root, cwd, outgoing)
      return `${revs.stdout}${commits.stdout}exit=${commits.status}`.split('\n')
    }
    const expected = [`origin/${branch}`, `origin/${branch}`, checked, 'exit=0']
    return { gate, branch, checkout, remote, other, second, old, checked, rootedCheck, expected }
  }

  it('one outgoing commit against the local upstream does not prove the PR has PRE', () => isolated('tip', root => {
    const { branch, checkout, other, old, checked, rootedCheck, expected } = pushFixture(root)
    git(root, checkout, 'config', 'remote.origin.pushurl', other)
    const destination = git(root, checkout, 'remote', 'get-url', '--push', '--all', 'origin')
    expect(destination).toBe(other)
    expect(rootedCheck(checkout)).toEqual(expected)
    const prHead = git(root, root, '--git-dir', destination, 'rev-parse', branch)
    expect(prHead).not.toBe(old)
    expect(git(root, checkout, 'rev-list', `${prHead}..HEAD`)).toBe(`${checked}\n${old}`)
    expect(part(reference, '## Push proof', '## CI wait')).toContain(noPushTip)
  }))

  it('the rooted push proof uses the one checked head, upstream and exact PR head destination', () => isolated('push', root => {
    const { gate, branch, checkout, remote, other, second, old, checked, rootedCheck, expected } = pushFixture(root)
    expect(rootedCheck(checkout)).toEqual(expected)
    expect(rootedCheck(second)).toEqual([...expected.slice(0, 2), git(root, second, 'rev-parse', 'HEAD'), 'exit=0'])
    expect(rootedCheck(second)).not.toEqual(expected)

    // The local bare repositories stand for the PR's fork and base repository.
    expect(gate).toContain(forkGate)
    expect(part(reference, '## Push proof', '## CI wait')).toContain('`push.default` set to `matching`')
    const pushDecision = (forkNoPush: boolean, prHeadRepo: string): string => {
      if (forkNoPush) return 'fork denied'
      if (git(root, checkout, 'config', 'push.default') === 'matching') return 'matching denied'
      const answer = rootedCheck(checkout)
      if (answer.join('\n') !== expected.join('\n')) return 'rooted check denied'
      const destination = git(root, checkout, 'remote', 'get-url', '--push', '--all', 'origin')
      return destination === prHeadRepo ? 'push eligible' : 'wrong PR head repository'
    }
    expect(pushDecision(false, remote), 'allowed fork').toBe('push eligible')
    expect(pushDecision(true, remote), 'denied fork').toBe('fork denied')
    expect(pushDecision(false, other), 'unset fork flag is not repository proof').toBe('wrong PR head repository')

    git(root, checkout, 'remote', 'add', 'other', other)
    git(root, checkout, 'fetch', '-q', 'other')
    git(root, checkout, 'config', `branch.${branch}.pushRemote`, 'other')
    expect(pushDecision(false, remote)).toBe('rooted check denied')
    git(root, checkout, 'config', '--unset', `branch.${branch}.pushRemote`)
    expect(rootedCheck(checkout)).toEqual(expected)

    // Only the push mode changes on the branch with one checked commit.
    git(root, checkout, 'branch', '-f', 'other-branch', checked)
    git(root, checkout, 'config', 'push.default', 'matching')
    const preview = git(root, checkout, 'push', '--porcelain', '--dry-run')
    expect(preview).toContain(`refs/heads/${branch}:refs/heads/${branch}`)
    expect(preview).toContain('refs/heads/other-branch:refs/heads/other-branch')
    expect(pushDecision(false, remote)).toBe('matching denied')
    git(root, checkout, 'config', 'push.default', 'simple')
    expect(pushDecision(false, remote)).toBe('push eligible')

    git(root, checkout, 'commit', '-qm', 'second unpushed commit', '--allow-empty')
    const later = git(root, checkout, 'rev-parse', 'HEAD')
    expect(rootedCheck(checkout)).toEqual([...expected.slice(0, 2), later, checked, 'exit=0'])
    git(root, checkout, 'branch', '--unset-upstream')
    expect(rootedCheck(checkout)).toEqual([expect.stringMatching(/^exit=[1-9]\d*$/)])
    expect(git(root, root, '--git-dir', remote, 'rev-parse', branch, 'other-branch')).toBe(`${old}\n${old}`)
  }))

  it('the fixed resolve push path gate rejects a directory with spaces before any new call', () => isolated('path', root => {
    const header = part(reference, '# Knowledge write-back before evidence', '## Barrier')
    const pattern = /require `([^`]+)` for the fixed push fence/.exec(header)?.[1] ?? ''
    expect(pattern).toBe('^/[A-Za-z0-9._/-]+$')
    expect(header).toContain(unsafe)
    const worktree = join(root, 'with spaces')
    mkdirSync(worktree)
    const calls: string[] = []
    const afterPathCheck = (candidate: string, next: () => void): void => {
      if (new RegExp(pattern).test(candidate)) next()
    }
    const next = () => { calls.push('head read', 'push', 'claim') }
    afterPathCheck(worktree, next)
    expect(calls).toEqual([])
    afterPathCheck(join(root, 'no-spaces'), next)
    expect(calls).toEqual(['head read', 'push', 'claim'])
  }))

  it('a file lost after the first check does not get recreated by the next continuation claim', () => isolated('availability', root => {
    const [check] = continuation.match(/test -f "\.devflow\/docs\/evidence-\{branch_slug\}\.md"/g) ?? []
    expect(check).toBe('test -f ".devflow/docs/evidence-{branch_slug}.md"')
    const slug = 'topic'
    const relative = check.split('"')[1].replace('{branch_slug}', slug)
    const file = join(root, relative)
    mkdirSync(join(root, '.devflow/docs'), { recursive: true })
    writeFileSync(file, '## Claims\n')
    const checkFile = () => spawnSync('test', ['-f', relative], { cwd: root, env: scopedEnv(root), timeout: SUBPROCESS_TIMEOUT_MS }).status
    expect(checkFile()).toBe(0)
    unlinkSync(file)
    expect(continuation).toContain(REPEAT)
    const repeat = checkFile()
    expect(repeat).toBe(1)
    const calls = claimCallLines(implement[0].text)
    expect(calls).toHaveLength(1)
    const claim = () => runClaimCall(calls[0], { claims: 'gate', head: 'a'.repeat(40), fill: [['.devflow/docs/evidence-{branch_slug}.md', file]] })
    expect(repeat === 0 ? claim() : 'no claim').toBe('no claim')
    expect(existsSync(file)).toBe(false)
    expect(claim().code, 'without the repeat gate, the compiled claim creates the file').toBe(0)
    expect(readFileSync(file, 'utf8')).toContain('gate:validate PASS')
  }))
})
