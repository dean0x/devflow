import { describe, expect, it } from 'vitest'
import { GIT_OPERATIONS } from '../../src/core/mds-variants.js'
import { collectCodeSpawnSites, compiledBuilds, requireDistFile, requireDistFiles } from '../helpers.js'
import type { CodeSpawnSite } from '../helpers.js'

const OPERATIONS = new Set<string>(GIT_OPERATIONS)
const FENCED = 'Agent(subagent_type="Git"'
const TEMPLATE = 'agent(`'

function firstNonEmptyLine(prompt: string): string | undefined {
  return prompt.split('\n').map(line => line.trim()).find(line => line !== '')
}

function firstPromptLine(site: CodeSpawnSite): string | undefined {
  const { payload } = site
  if (payload.startsWith(FENCED)) {
    const open = payload.indexOf('"', payload.indexOf('\n'))
    return firstNonEmptyLine(payload.slice(open + 1, payload.lastIndexOf('"')))
  }
  if (payload.startsWith(TEMPLATE)) {
    const prompt = payload.slice(TEMPLATE.length).split(/`,\s*\{/)[0]
    return firstNonEmptyLine(prompt)
  }
  return /`(OPERATION: [^`]+)` (?:on prompt line 1|as line 1)\b/.exec(payload)?.[1]
}

function collectGitOperationDefects(sites: readonly CodeSpawnSite[]): string[] {
  return sites.flatMap(site => {
    const first = firstPromptLine(site)
    const op = /^OPERATION: (\S+)$/.exec(first ?? '')?.[1]
    return op !== undefined && OPERATIONS.has(op)
      ? []
      : [`${site.file}:${site.line}: expected a known Git OPERATION on prompt line 1; found ${first ?? 'no first-line instruction'}`]
  })
}

function collectGitSpawns(file: string, text: string): CodeSpawnSite[] {
  const sites = collectCodeSpawnSites(file, text, 'Git')
  const lines = text.split('\n')
  const fenced = new Map(sites.filter(site => site.payload.startsWith(FENCED))
    .map(site => [site.line, firstPromptLine(site)]))
  // A colon before a Git fence can introduce its payload. It is not a second spawn.
  return sites.filter(({ line, payload }) => {
    const intro = /^Spawn a Git agent with `(OPERATION: \S+)`:$/.exec(payload)?.[1]
    return intro === undefined || lines[line]?.trim() !== '' || lines[line + 1]?.trim() !== '```'
      || fenced.get(line + 3) !== intro
  })
}

function seeded(file: string, from: string, to: string): string[] {
  const text = requireDistFile(file)
  expect(text.split(from), `${file}: the seed anchor must occur once`).toHaveLength(2)
  return collectGitOperationDefects(collectGitSpawns(file, text.replace(from, to)))
}

describe('compiled Git spawns place a known OPERATION on prompt line 1', () => {
  it('checks the Git spawn sites in every command build', () => {
    const sites = requireDistFiles().flatMap(file => compiledBuilds('commands', file.slice(0, -3))
      .flatMap(({ label, text }) => collectGitSpawns(label, text)))
    expect([...new Set(sites.map(site => site.file))]).toEqual(expect.arrayContaining([
      'bug-analysis (on)', 'code-review (on)', 'debug (on)', 'implement (on)', 'plan (on)', 'release (on)', 'resolve (on)',
      'release (curation-off)', 'release (compliance-off)', 'release (both-off)',
    ]))
    expect(collectGitOperationDefects(sites)).toEqual([])
  })

  it('rejects a known operation on a later fenced prompt line', () => {
    expect(seeded('debug.md', '"OPERATION: fetch-issue\n', '"Read the issue.\nOPERATION: fetch-issue\n'))
      .toEqual([expect.stringMatching(/^debug\.md:\d+: .*found Read the issue\.$/)])
  })

  it('rejects an unknown operation on the first fenced prompt line', () => {
    expect(seeded('debug.md', '"OPERATION: fetch-issue\n', '"OPERATION: not-a-git-operation\n'))
      .toEqual([expect.stringMatching(/^debug\.md:\d+: .*found OPERATION: not-a-git-operation$/)])
  })

  it('rejects a prose spawn that names the operation but loses its first-line instruction', () => {
    expect(seeded('release.md', '`OPERATION: gather-release-evidence` on prompt line 1', '`OPERATION: gather-release-evidence`'))
      .toEqual([expect.stringMatching(/^release\.md:\d+: .*found no first-line instruction$/)])
  })
})
