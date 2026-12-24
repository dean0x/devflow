/**
 * Size ceilings of the agents that have no ceiling elsewhere: those that #718 (lean other
 * targets) cut, and Harden and Polish. Each agent body in every curation build has one. A
 * spawn reads these bytes again in every turn, so each ceiling holds the measured size: after
 * the lean cut for the #718 agents, as found for Harden and Polish. Validate and Synthesize keep
 * their ceilings in validate-lint-pack.test.ts and agent-references.test.ts. Each row is
 * registered in `tests/fixtures/numeric-floors.json`. A value may move either way; its
 * description and the PR give the old value, the new value and the reason. Each ceiling counts
 * the whole compiled file, frontmatter included.
 */

import { describe, it, expect } from 'vitest'
import { resolveAgentSource, resolveCurationOffSource, resolveVariantOffSource } from '../helpers.js'

type Build = 'on' | 'off' | 'design-off' | 'design-on'

/**
 * [agent, curation build, ceiling of its shipped file in bytes]. `on` is the default build.
 * It reads the compiled file for a generator host, such as Evaluate, and the source file for a hand-authored agent.
 * Each row's text is the pattern its numeric-floors.json entry pins.
 */
const AGENT_MAX_BYTES: ReadonlyArray<readonly [string, Build, number]> = [
  ['research', 'on', 4_860],
  ['research', 'off', 4_576],
  ['evaluate', 'design-off', 4_318],
  ['evaluate', 'design-on', 6_121],
  ['debug', 'on', 9_208],
  ['debug', 'off', 8_848],
  ['skim', 'on', 7_163],
  ['skim', 'off', 6_041],
  ['setup', 'on', 17_465],
  ['harden', 'on', 5_071],
  ['harden', 'off', 4_503],
  ['polish', 'on', 4_580],
]

/** Named collector: the file is over its ceiling. */
function collectSizeDefects(label: string, text: string, ceiling: number): string[] {
  const bytes = Buffer.byteLength(text)
  return bytes > ceiling ? [`${label} is ${bytes} bytes, ceiling ${ceiling}`] : []
}

function bodyOf(agent: string, build: Build): string {
  if (build === 'on' || build === 'design-on') return resolveAgentSource(agent).content
  const off = build === 'design-off'
    ? resolveVariantOffSource(build, 'agents', agent)
    : resolveCurationOffSource('agents', agent)
  if (off === null) throw new Error(`the ${build} build of ${agent}.md is absent: run \`npm run build:mds\``)
  return off
}

describe('the agents with no ceiling elsewhere sit under their ceilings', () => {
  it.each(AGENT_MAX_BYTES)('%s.md (%s) fits its ceiling', (agent, build, ceiling) => {
    const text = bodyOf(agent, build)
    expect(Buffer.byteLength(text), 'the body is read: the guard would pass vacuously on an empty one').toBeGreaterThan(2_000)
    expect(collectSizeDefects(`${agent}.md (${build})`, text, ceiling)).toEqual([])
  })

  it.each([['evaluate', 'design-on'], ['setup', 'on']] as const)(
    'the %s %s ceiling equals the measured bytes', (agent, build) => {
      const row = AGENT_MAX_BYTES.find(([name, key]) => name === agent && key === build)
      expect(row?.[2]).toBe(Buffer.byteLength(bodyOf(agent, build)))
    },
  )

  it('probes: one byte over a ceiling is reported, and the ceiling itself passes', () => {
    const [agent, build, ceiling] = AGENT_MAX_BYTES[0]
    const label = `${agent}.md (${build})`
    const text = bodyOf(agent, build)
    const over = `${text}${'x'.repeat(ceiling - Buffer.byteLength(text) + 1)}`
    expect(Buffer.byteLength(over)).toBe(ceiling + 1)
    expect(collectSizeDefects(label, over, ceiling)).toEqual([`${label} is ${ceiling + 1} bytes, ceiling ${ceiling}`])
    expect(collectSizeDefects(label, over.slice(0, -1), ceiling)).toEqual([])
  })
})
