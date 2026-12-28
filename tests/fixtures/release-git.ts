import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { scopedEnv } from '../evidence-policy/scripted-shim.js'

export function releaseGitEnv(home: string, extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env = scopedEnv(home, extra)
  delete env.GIT_CONFIG_COUNT
  delete env.GIT_CONFIG_PARAMETERS
  delete env.GIT_CONFIG
  return { ...env, GIT_ALLOW_PROTOCOL: '' }
}

/** Isolate Git from the real HOME and give each child a hard limit. */
export function fixtureGit(home: string) {
  return (repo: string, args: readonly string[], extra: Readonly<Record<string, string>> = {}, input?: string): string => {
    const result = spawnSync('git', args, {
      cwd: repo,
      env: releaseGitEnv(home, extra),
      encoding: 'utf8',
      input,
      timeout: 20_000,
      killSignal: 'SIGKILL',
    })
    if (result.status !== 0) throw new Error(`fixture: git ${args.join(' ')} failed (${result.status}): ${result.stderr}`)
    return result.stdout
  }
}

interface CommitSpec {
  readonly subject: string
  readonly body?: string
  readonly files?: Readonly<Record<string, string>>
  readonly mv?: readonly [string, string]
  readonly author?: { readonly name: string; readonly email: string }
  readonly allowEmpty?: boolean
}

/** Commit a verbatim message through stdin and return the commit ID. */
export function commit(git: ReturnType<typeof fixtureGit>, repo: string, spec: CommitSpec): string {
  for (const [rel, content] of Object.entries(spec.files ?? {})) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
    fs.writeFileSync(path.join(repo, rel), content)
  }
  if (spec.mv !== undefined) {
    fs.mkdirSync(path.dirname(path.join(repo, spec.mv[1])), { recursive: true })
    git(repo, ['mv', spec.mv[0], spec.mv[1]])
  }
  git(repo, ['add', '-A'])
  const message = `${spec.subject}${spec.body === undefined ? '' : `\n\n${spec.body}`}\n`
  const author: Readonly<Record<string, string>> = spec.author === undefined
    ? {}
    : { GIT_AUTHOR_NAME: spec.author.name, GIT_AUTHOR_EMAIL: spec.author.email }
  git(repo, ['commit', '-q', '--cleanup=verbatim', '-F', '-', ...(spec.allowEmpty ? ['--allow-empty'] : [])], author, message)
  return git(repo, ['rev-parse', 'HEAD']).trim()
}
