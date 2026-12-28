// This test proves that the written rules fit together. It does not prove that a model follows them.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compiledSkillRefsDir } from '../../src/core/assets.js'
import { RELEASE_TRACE_SCRIPT } from '../evidence/seam.js'
import { commit, fixtureGit, releaseGitEnv } from '../fixtures/release-git.js'
import { collectClosingKeywordStep, collectPasteArms, extractCandidates, issueCandidates, parseClosingKeywordRule, TRACKER_FINISH_WORD } from '../fixtures/tracker-rules.js'
import type { TrackerProvider } from '../fixtures/tracker-rules.js'
import { ensurePrReadyReference, requireDistFile } from '../helpers.js'

const PROJECT = 'ACME'
const NUMBER = 142
const TAG = 'v1.0.0'
const PLAN = requireDistFile('plan.md')
const IMPLEMENT = requireDistFile('implement.md')
const ARMS = collectPasteArms(ensurePrReadyReference())
const TITLE = 'Add a retry'

function refFile(provider: TrackerProvider, operation: string): string {
  return readFileSync(join(compiledSkillRefsDir(), 'tracker', provider, `${operation}.md`), 'utf8')
}

function issueLink(provider: TrackerProvider, ref: string): string {
  expect(issueCandidates(PLAN, provider, ref)).toEqual([ref])
  const template = refFile(provider, 'fetch-issue')
    .match(/\*\*Handoff Values:\*\* .*?`PR link line` = `([^`]+)`/)?.[1]
  if (template === undefined) throw new Error(`${provider} does not state a link template`)
  return template.replace(/(?:#|\{(?:KEY|REF)\}-)\{n\}/, ref)
}

const MERGES = ['merge commit', 'commit messages', 'PR description', 'title only'] as const
type Merge = typeof MERGES[number] | 'direct'

const refFor = (provider: TrackerProvider): string => provider === 'github' ? `#${NUMBER}` : `${PROJECT}-${NUMBER}`

/** `built` is the link as fetched, `partial` applies implement's rule, a word replaces the link's own. */
type Link = 'built' | 'partial' | 'Closes' | 'Refs'

function checkRelease(provider: TrackerProvider, merge: Merge, linked: Link): void {
  const ref = refFor(provider)
  const gather = refFile(provider, 'gather-release-evidence')
  const grammar = gather.match(/history grammar[^`\n]*`(\^[^`]+\$)`/)?.[1]
  if (grammar === undefined) throw new Error(`${provider} does not state a history grammar`)
  const accepts = new RegExp(grammar)
  expect(accepts.test(ref)).toBe(true)
  const rule = parseClosingKeywordRule(collectClosingKeywordStep(gather) ?? '')
  if (rule === null) throw new Error(`${provider} does not state step 3a`)

  const link = issueLink(provider, ref)
  const partialVerb = IMPLEMENT.match(/marks a partial PR, replace only the closing word with `([^`]+)`/)?.[1]
  if (partialVerb === undefined) throw new Error('implement does not state the partial link rule')
  const word = linked === 'built' ? undefined : linked === 'partial' ? partialVerb : linked
  const line = word === undefined ? link : link.replace(/^\S+/, word)
  // Step 3a alone says which word finishes an issue. A title-only squash drops the line.
  const shipped = merge !== 'title only' && new RegExp(rule.keyword, 'i').test(line.split(' ')[0])
  // A merge commit keeps the topic commits, but the trace map reads only first parents.
  const traced = merge === 'direct' || merge === 'commit messages' || merge === 'PR description'
  const arm = ARMS.get(provider)
  if (arm === undefined) throw new Error(`${provider} does not have a PR gate row`)
  expect(new RegExp(arm).exec(line)?.[0]).toBe(line)

  const root = mkdtempSync(join(tmpdir(), 'tracker-plan-to-release-'))
  const home = join(root, 'home')
  const repo = join(root, 'repo')
  try {
    mkdirSync(home)
    mkdirSync(repo)
    const git = fixtureGit(home)
    git(repo, ['init', '-q', '--template=', '-b', 'main'])
    commit(git, repo, { subject: 'Add base', files: { 'base.txt': 'base' } })
    git(repo, ['tag', TAG])
    if (merge !== 'direct') git(repo, ['checkout', '-qb', 'topic'])
    commit(git, repo, { subject: TITLE, body: line, files: { 'retry.txt': 'retry' } })
    expect(git(repo, ['log', '-1', '--format=%B']).trimEnd().split('\n').at(-1)).toBe(line)
    if (merge !== 'direct') {
      commit(git, repo, { subject: 'Add a test', files: { 'retry-test.txt': 'test' } })
      const messages = git(repo, ['log', '--reverse', '--format=%B', `${TAG}..HEAD`]).trimEnd()
      git(repo, ['checkout', '-q', 'main'])
      if (merge === 'merge commit') {
        git(repo, ['merge', '-q', '--no-ff', '-m', `Merge pull request #1\n\n${TITLE}`, 'topic'])
      } else {
        git(repo, ['merge', '-q', '--squash', 'topic'])
        const body = merge === 'commit messages' ? messages : merge === 'PR description' ? `## Related Issues\n\n${line}` : undefined
        commit(git, repo, { subject: TITLE, body })
      }
    }

    const history = git(repo, ['log', '--format=%B', `${TAG}..HEAD`])
    const candidates = extractCandidates(history, rule).filter(candidate => accepts.test(candidate))
    expect([...new Set(candidates)]).toEqual(shipped ? [ref] : [])

    const result = spawnSync(process.execPath, [RELEASE_TRACE_SCRIPT, 'map', '--from', TAG, '--grammar', provider,
      ...(provider === 'github' ? [] : ['--key', PROJECT])], {
      cwd: repo, env: releaseGitEnv(home), encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL',
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.split('\n')[0]).toMatch(new RegExp(`^TRACE from:${TAG.replaceAll('.', '\\.')} scanned:1 traced:${traced ? 1 : 0} `))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

it.each(['jira', 'linear', 'github'] as const)('%s carries a finished issue from plan to traced history', provider => {
  const word = provider === 'github' ? 'Closes' : TRACKER_FINISH_WORD
  expect(issueLink(provider, refFor(provider))).toBe(`${word} ${refFor(provider)}`)
  checkRelease(provider, 'direct', 'built')
})

it.each(['jira', 'linear', 'github'] as const)('%s traces a partial issue', provider => {
  checkRelease(provider, 'direct', 'partial')
})

for (const provider of ['jira', 'linear'] as const) {
  for (const linked of ['Refs', 'Closes'] as const) {
    it.each(MERGES)(`${provider} keeps a ${linked} link according to the %s message`, merge => {
      checkRelease(provider, merge, linked)
    })
  }
}
