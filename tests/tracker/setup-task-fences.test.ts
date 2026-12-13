import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compiledSkillRefsDir } from '../../src/core/assets.js'
import { RESOLVE_BASE_SCRIPT, SUBPROCESS_TIMEOUT_MS } from '../evidence/seam.js'
import { realGit, scopedEnv } from '../evidence-policy/scripted-shim.js'

function fence(step: 2 | 4): string {
  const ref = join(compiledSkillRefsDir(), 'setup-task.md')
  const body = readFileSync(ref, 'utf8')
  const text = body.match(new RegExp(`^${step}\\. [^\\n]+\\n\\n\x60\x60\x60bash\\n([\\s\\S]+?)\\n\x60\x60\x60$`, 'm'))?.[1]
  if (text === undefined) throw new Error(`Step ${step} has no Bash fence in setup-task.md`)
  return text
}

function inRepo(check: (fixture: { root: string; home: string; repo: string }) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'devflow-setup-task-'))
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  try {
    mkdirSync(repo)
    mkdirSync(home)
    realGit(repo, home, ['init', '-q', '-b', 'main'])
    realGit(repo, home, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture'])
    check({ root, home, repo })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function runFence(repo: string, home: string, script: string) {
  const result = spawnSync('/bin/bash', ['-s'], {
    cwd: repo, env: scopedEnv(home, { PATH: `${join(process.execPath, '..')}:${process.env.PATH ?? ''}` }),
    input: script, encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS,
  })
  return { status: result.status, stdout: result.stdout }
}

// The remote-ref case (84 ms alone) has the most timed calls: seven to Git and one to Bash.
describe.skipIf(process.platform === 'win32')('setup-task Bash fences', { timeout: 8 * SUBPROCESS_TIMEOUT_MS }, () => {
  it('reports only raw prefix and separator counts from remote refs', () => {
    inRepo(({ home, repo }) => {
      for (const ref of ['feat/42_login', 'feat/43_docs', 'feat/TEAM-44_wide', 'fix/2-typo']) {
        realGit(repo, home, ['update-ref', `refs/remotes/origin/${ref}`, 'HEAD'])
      }
      realGit(repo, home, ['branch', 'feature/5-local'])
      expect(runFence(repo, home, fence(2))).toEqual({
        status: 0,
        stdout: 'feat/ 3\nfeature/ 0\nfix/ 1\nbugfix/ 0\nhotfix/ 0\ndocs/ 0\nrefactor/ 0\nchore/ 0\n- 1\n_ 3\n',
      })
    })
  })

  it.each([
    { template: 'feat/42_login', description: 'feature/login', branch: /^feat\/42_login$/, resolver: true, refused: false },
    { template: '', description: 'feature/login', branch: /^feature\/login$/, resolver: true, refused: false },
    { template: 'feat/42_login\n', description: 'feature/login', branch: /^feature\/login$/, resolver: true, refused: true },
    { template: 'feat/$(printf harmless)', description: 'feature/login', branch: /^feature\/login$/, resolver: true, refused: true },
    { template: '-feat', description: 'feat/bad\nname', branch: /^task-\d{4}-\d{2}-\d{2}_\d{4}$/, resolver: true, refused: true },
    { template: '-feat', description: 'origin/other', branch: /^main$/, resolver: false, refused: true },
  ])('reports refused templates and removes both name folders (template: $template, resolver: $resolver)', ({ template, description, branch, resolver, refused }) => {
    inRepo(({ root, home, repo }) => {
      const scripts = join(home, '.devflow', 'scripts')
      mkdirSync(scripts, { recursive: true })
      if (resolver) copyFileSync(RESOLVE_BASE_SCRIPT, join(scripts, 'resolve-base.cjs'))
      const nameFile = (name: string) => {
        const file = join(mkdtempSync(join(root, 'name-')), 'name')
        writeFileSync(file, name)
        return file
      }
      const text = fence(4).replaceAll('{template file}', nameFile(template))
        .replaceAll('{description file}', nameFile(description))
      const result = runFence(repo, home, text)
      const refs = realGit(repo, home, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).trim().split('\n')
      const currentBranch = realGit(repo, home, ['branch', '--show-current']).trim()
      expect(currentBranch).toMatch(branch)
      expect(refs).toHaveLength(resolver ? 2 : 1)
      expect(readdirSync(root).sort()).toEqual(['home', 'repo'])
      const expectedLines = [
        ...(refused ? ['TRACEABILITY: DEGRADED (branch template refused)'] : []),
        resolver ? `DEVFLOW_BRANCH=${currentBranch}` : 'TRACEABILITY: DEGRADED (branch not created)',
      ]
      expect(result).toEqual({ status: 0, stdout: `${expectedLines.join('\n')}\n` })
    })
  })
})
