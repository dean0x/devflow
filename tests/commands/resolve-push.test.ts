/**
 * tests/commands/resolve-push.test.ts
 *
 * /resolve pushes one branch in Phases 7 and 8 and sets `push.default` for that push
 * itself, so the `push.default` of the user decides nothing. The model picks one of
 * four fixed words from the PR head facts of Phase 0:
 *
 *   current   no facts, or the PR head has the name of the local branch.
 *   simple    the same, on a cross-repository PR or a branch with an upstream outside
 *             refs/remotes/origin/ (a local one too): Git's own default, which refuses a branch that
 *             tracks another name in the repository it pushes to.
 *   upstream  the local branch tracks a remote branch with the name of the PR head,
 *             and that name is not the base branch or a protected branch.
 *   nothing   each other case: Git refuses the push.
 *
 * The rule text is held in each build. The fence of the build then runs against a
 * bare repository on disk.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { scopedEnv } from '../evidence-policy/scripted-shim.js'
import { SUBPROCESS_TIMEOUT_MS } from '../evidence/seam.js'
import { seedOnce } from '../guards/level-guard-helpers.js'
import { compiledBuilds, parseFences, requireDistFile, sectionBetween } from '../helpers.js'
import { GIT_NO_BACKGROUND_ENV } from '../setup/home-isolation.js'

const PHASE7 = '### Phase 7: Verification Gate'
const PHASE8 = '### Phase 8: CI Status Gate'
const PHASE9 = '### Phase 9'

const PUSH_CALL = 'git -C {worktree} -c push.default={PUSH_DEFAULT} push; echo "exit=$?"'
const PUSH_FENCE = `\`\`\`bash\n${PUSH_CALL}\n\`\`\``

/** The rule that picks the word: [its exact text, the defect when it is gone]. */
const RULE = [
  ['Run `git -C {worktree} rev-parse --symbolic-full-name \'@{upstream}\'`. From it and the PR head facts, set `{PUSH_DEFAULT}` (keep `headRefName` out of commands):', 'the word has no source, or the head name may reach a command'],
  ['- No facts, or `headRefName` is `branch`: `current`, but `simple` if `isCrossRepository` or the branch has an upstream outside `refs/remotes/origin/`.', 'no word for a PR head with the name of the branch'],
  ['- Else `upstream` if the upstream is `refs/remotes/<remote>/<headRefName>` and `headRefName` is not `base_branch`, main, master, develop, integration, trunk, release/*, staging or production; else `nothing`.', 'no word for a PR head with another name, or a shared branch is not barred'],
] as const

/** Named collector: what the push rule of /resolve lacks in one build. */
function collectPushRuleDefects(md: string): string[] {
  const phase7 = sectionBetween(md, PHASE7, PHASE8) ?? ''
  const phase8 = sectionBetween(md, PHASE8, PHASE9) ?? ''
  const out = RULE.filter(([text]) => !phase7.includes(text)).map(([, defect]) => defect)
  for (const [phase, text] of [['Phase 7', phase7], ['Phase 8', phase8]] as const) {
    if (!parseFences(text).includes(PUSH_FENCE)) out.push(`${phase} does not push with the chosen word`)
  }
  return out
}

describe('/resolve sets push.default for its own push', () => {
  it.each(compiledBuilds('commands', 'resolve'))('$label states the four words and uses one in both pushes', ({ text }) => {
    expect(collectPushRuleDefects(text)).toEqual([])
  })

  it('reports a lost rule line, a lost base-branch or protected-branch bar and a bare push', () => {
    const md = requireDistFile('resolve.md')
    for (const [text, defect] of RULE) expect(collectPushRuleDefects(seedOnce(md, text, ''))).toEqual([defect])
    expect(collectPushRuleDefects(seedOnce(md, ' is not `base_branch`, main, master, ', ' is not main, master, '))).toEqual([RULE[2][1]])
    expect(collectPushRuleDefects(seedOnce(md, 'is not `base_branch`, main, master, develop, integration, trunk, release/*, staging or production;', 'is not `base_branch`;'))).toEqual([RULE[2][1]])
    const phase7 = sectionBetween(md, PHASE7, PHASE8) ?? ''
    const bare = seedOnce(md, phase7, seedOnce(phase7, PUSH_CALL, 'git -C {worktree} push; echo "exit=$?"'))
    expect(collectPushRuleDefects(bare)).toEqual(['Phase 7 does not push with the chosen word'])
  })
})

// ---------------------------------------------------------------------------
// The fence of the build, against a bare repository on disk
// ---------------------------------------------------------------------------

interface Repo {
  readonly root: string
  readonly work: string
  readonly git: (...args: string[]) => string
  /** The commit a branch of the remote points at, or '' when the remote has no such branch. */
  readonly onRemote: (branch: string, remote?: string) => string
  /** Run the push fence of the build with this word. */
  readonly push: (word: string, fence?: string) => number
}

const builtFence = (): string => {
  const phase7 = sectionBetween(requireDistFile('resolve.md'), PHASE7, PHASE8) ?? ''
  const fences = parseFences(phase7).filter(f => /\bpush; echo/.test(f))
  expect(fences, 'the build holds one Phase 7 push fence').toHaveLength(1)
  return fences[0].replace(/^```bash\n/, '').replace(/\n```$/, '')
}

/** A clone of a bare remote with one commit on main, both in a scratch folder with its own HOME. */
function withRepo(check: (repo: Repo) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'resolve-push-'))
  const env = scopedEnv(root, { ...GIT_NO_BACKGROUND_ENV, GIT_ALLOW_PROTOCOL: 'file', LC_ALL: 'C' })
  const run = (command: string, args: readonly string[]) => {
    const result = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL' })
    // A timeout or a launch error is not a push that Git refused.
    expect(result.error).toBeUndefined()
    expect(result.status).not.toBeNull()
    return result
  }
  const must = (args: readonly string[]): string => {
    const result = run('git', args)
    expect(result.status, `git ${args.join(' ')}: ${result.stderr}`).toBe(0)
    return result.stdout.trim()
  }
  const work = join(root, 'work')
  const git = (...args: string[]): string => must(['-C', work, ...args])
  try {
    must(['init', '--bare', '--initial-branch=main', join(root, 'origin.git')])
    must(['clone', join(root, 'origin.git'), work])
    git('commit', '--allow-empty', '-m', 'base')
    git('push', 'origin', 'HEAD:main')
    git('fetch', 'origin')
    check({
      root,
      work,
      git,
      onRemote: (branch, remote = 'origin') =>
        run('git', ['-C', join(root, `${remote}.git`), 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).stdout.trim(),
      push: (word, fence = builtFence()) => {
        const script = fence.replaceAll('{worktree}', work).replaceAll('{PUSH_DEFAULT}', word)
        const status = /^exit=(\d+)$/m.exec(run('bash', ['-c', script]).stdout)?.[1]
        expect(status, 'the fence prints its exit status').toBeDefined()
        return Number(status)
      },
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** A new local branch with one commit, checked out. Returns its HEAD. */
function branchWithWork(repo: Repo, branch: string, from = 'main', track = false): string {
  repo.git('checkout', track ? '--track' : '--no-track', '-b', branch, from)
  repo.git('commit', '--allow-empty', '-m', `work on ${branch}`)
  return repo.git('rev-parse', 'HEAD')
}

describe('the push fence of the build, against a bare repository', () => {
  it('current: a branch with no upstream reaches the same name, and main does not move', () => {
    withRepo(repo => {
      const main = repo.onRemote('main')
      const head = branchWithWork(repo, 'feat')
      expect(repo.push('current')).toBe(0)
      expect(repo.onRemote('feat')).toBe(head)
      expect(repo.onRemote('main')).toBe(main)
    })
  })

  it('current: a branch that tracks origin/main reaches its own name, never main', () => {
    withRepo(repo => {
      const main = repo.onRemote('main')
      const head = branchWithWork(repo, 'feat', 'origin/main', true)
      expect(repo.push('current')).toBe(0)
      expect(repo.onRemote('feat')).toBe(head)
      expect(repo.onRemote('main')).toBe(main)
    })
  })

  it('current: matching in the repository config does not move a second branch', () => {
    withRepo(repo => {
      // Two branches that the remote also has, each one commit ahead of it.
      branchWithWork(repo, 'other')
      repo.git('push', 'origin', 'other')
      const published = repo.onRemote('other')
      repo.git('commit', '--allow-empty', '-m', 'not for this push')
      repo.git('config', 'push.default', 'matching')
      const head = branchWithWork(repo, 'feat')
      expect(repo.push('current')).toBe(0)
      expect(repo.onRemote('feat')).toBe(head)
      expect(repo.onRemote('other')).toBe(published)
      // Probe: a bare push under the same config does move the second branch.
      expect(repo.push('current', 'git -C {worktree} push; echo "exit=$?"')).toBe(0)
      expect(repo.onRemote('other')).not.toBe(published)
    })
  })

  it('upstream: a branch that tracks a head with another name reaches that head', () => {
    withRepo(repo => {
      repo.git('push', 'origin', 'main:pr-head')
      repo.git('fetch', 'origin')
      const head = branchWithWork(repo, 'local', 'origin/pr-head', true)
      expect(repo.git('rev-parse', '--symbolic-full-name', '@{upstream}')).toBe('refs/remotes/origin/pr-head')
      expect(repo.push('upstream')).toBe(0)
      expect(repo.onRemote('pr-head')).toBe(head)
      expect(repo.onRemote('local')).toBe('')
    })
  })

  it('upstream: a separate push remote refuses the push', () => {
    withRepo(repo => {
      repo.git('clone', '--bare', join(repo.root, 'origin.git'), join(repo.root, 'fork.git'))
      repo.git('remote', 'add', 'fork', join(repo.root, 'fork.git'))
      repo.git('config', 'remote.pushDefault', 'fork')
      repo.git('push', 'origin', 'main:pr-head')
      repo.git('fetch', 'origin')
      const published = repo.onRemote('pr-head')
      branchWithWork(repo, 'local', 'origin/pr-head', true)
      expect(repo.push('upstream')).not.toBe(0)
      expect(repo.onRemote('pr-head')).toBe(published)
      expect(repo.onRemote('pr-head', 'fork')).toBe('')
      expect(repo.onRemote('local', 'fork')).toBe('')
    })
  })

  it('simple: a branch that tracks another name is refused, and a separate push remote gets the same name', () => {
    withRepo(repo => {
      const main = repo.onRemote('main')
      const head = branchWithWork(repo, 'feat', 'origin/main', true)
      expect(repo.push('simple')).not.toBe(0)
      expect(repo.onRemote('feat')).toBe('')
      expect(repo.onRemote('main')).toBe(main)

      repo.git('clone', '--bare', join(repo.root, 'origin.git'), join(repo.root, 'fork.git'))
      repo.git('remote', 'add', 'fork', join(repo.root, 'fork.git'))
      repo.git('config', 'branch.feat.pushRemote', 'fork')
      expect(repo.push('simple')).toBe(0)
      expect(repo.onRemote('feat', 'fork')).toBe(head)
      expect(repo.onRemote('feat')).toBe('')
    })
  })

  it('simple: a branch that tracks a second remote makes no branch there', () => {
    withRepo(repo => {
      repo.git('clone', '--bare', join(repo.root, 'origin.git'), join(repo.root, 'second.git'))
      repo.git('remote', 'add', 'second', join(repo.root, 'second.git'))
      repo.git('fetch', 'second')
      const head = branchWithWork(repo, 'feat', 'second/main', true)
      expect(repo.push('simple')).not.toBe(0)
      expect(repo.onRemote('feat', 'second')).toBe('')
      // Probe: `current` would make that branch.
      expect(repo.push('current')).toBe(0)
      expect(repo.onRemote('feat', 'second')).toBe(head)
    })
  })

  it('simple: a branch that tracks a local branch is refused, not reported as pushed', () => {
    withRepo(repo => {
      branchWithWork(repo, 'feat', 'main', true)
      expect(repo.git('rev-parse', '--symbolic-full-name', '@{upstream}')).toBe('refs/heads/main')
      expect(repo.push('simple')).not.toBe(0)
      // Probe: `current` pushes into the local repository and reports success.
      expect(repo.push('current')).toBe(0)
      expect(repo.onRemote('feat')).toBe('')
    })
  })

  it('nothing: the push is refused and the remote keeps each branch', () => {
    withRepo(repo => {
      const main = repo.onRemote('main')
      branchWithWork(repo, 'feat', 'origin/main', true)
      expect(repo.push('nothing')).not.toBe(0)
      expect(repo.onRemote('feat')).toBe('')
      expect(repo.onRemote('main')).toBe(main)
    })
  })
})
