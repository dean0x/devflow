/**
 * A scratch repository with a local bare remote, for running the shell commands that a
 * release prompt states. Git reads no configuration of the machine (`scopedEnv`).
 */

import { spawnSync } from 'child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import * as path from 'path'

import { scopedEnv } from '../evidence-policy/scripted-shim.js'
import { GIT_NO_BACKGROUND_ENV } from '../setup/home-isolation.js'

export interface CommandResult {
  readonly status: number | null
  readonly stdout: string
}

export interface ScratchRelease {
  /** Run one command line in the work repository. */
  sh(command: string): CommandResult
  /** The same, and throw when it fails. Returns the trimmed stdout. */
  ok(command: string): string
  write(file: string, text: string): void
  /** Make the remote refuse every push. */
  refusePushes(): void
  /** `main` refuses each push with the message of a branch that takes only pull requests. */
  protectMain(): void
  remove(): void
}

/** A work repository on `main` with one commit, pushed to a bare remote named `origin`. */
export function scratchRelease(): ScratchRelease {
  const root = mkdtempSync(path.join(tmpdir(), 'devflow-release-'))
  const repo = path.join(root, 'repo')
  const remote = path.join(root, 'remote.git')
  mkdirSync(repo)

  const run = (command: string, cwd: string): CommandResult => {
    const result = spawnSync(command, {
      shell: true, cwd, env: scopedEnv(root, GIT_NO_BACKGROUND_ENV), encoding: 'utf-8', timeout: 30_000,
    })
    return { status: result.status, stdout: result.stdout }
  }
  const ok = (command: string): string => {
    const result = run(command, repo)
    if (result.status !== 0) throw new Error(`${command}: exit ${result.status}`)
    return result.stdout.trim()
  }
  const write = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
    writeFileSync(path.join(repo, file), text)
  }

  if (run(`git init -q --bare -b main "${remote}"`, root).status !== 0) throw new Error('git init --bare failed')
  ok('git init -q -b main')
  ok('git config user.email release@example.invalid')
  ok('git config user.name release')
  write('version.txt', '1.0.0\n')
  ok('git add version.txt')
  ok('git commit -q -m init')
  ok(`git remote add origin "${remote}"`)
  ok('git push -q -u origin main')

  return {
    sh: command => run(command, repo),
    ok,
    write,
    refusePushes() {
      const hook = path.join(remote, 'hooks', 'pre-receive')
      writeFileSync(hook, '#!/bin/sh\nexit 1\n')
      chmodSync(hook, 0o755)
    },
    protectMain() {
      const hook = path.join(remote, 'hooks', 'update')
      writeFileSync(hook, '#!/bin/sh\n[ "$1" = refs/heads/main ] || exit 0\necho "error: GH006: Protected branch update failed for $1." >&2\necho "error: Changes must be made through a pull request." >&2\nexit 1\n')
      chmodSync(hook, 0o755)
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  }
}

/** The first code span of a text that starts with `prefix`. Throws when the text states no such command. */
export function statedCommand(text: string, prefix: string): string {
  const span = [...text.matchAll(/`([^`\n]+)`/g)].map(m => m[1]).find(s => s.startsWith(prefix))
  if (span === undefined) throw new Error(`the prompt states no command that starts with: ${prefix}`)
  return span
}
