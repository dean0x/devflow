/**
 * The arms of the real prompts (D-PROMPT-VARIANTS; AC-127, AC-131, AC-138, AC-153).
 *
 * tests/curation/curation-variants.test.ts holds the splitter and
 * tests/curation/curation-variants-build.test.ts the build wiring, both over fixtures.
 * This file holds the ARMS THE COMMANDS AND AGENTS ACTUALLY CARRY, read from the built
 * tree:
 *
 *   roster        the hosts whose compiled body carries a marker of an axis are the
 *                 hosts of that axis's roster;
 *   parity        each on file is the compiled host with every arm resolved on, and each
 *                 one-axis off file the same with that axis resolved off (an independent
 *                 line scanner, not the splitter the build uses);
 *   end state     no prompt of any build names the decision-ledger input, its skill or
 *                 its files;
 *   frontmatter   the tdd-off Code frontmatter is the on frontmatter minus the preload line;
 *   settings      the settings block sits once in each of its 7 hosts;
 *   anchors       no status-line anchor the sampler reads sits inside an off arm, and no
 *                 off file repeats one, so the frozen fixture is untouched.
 *
 * Counts are test-local constants beside the assertion that uses them.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import * as path from 'path'
import { init, compileFile } from '@mdscript/mds'

import {
  ROOT,
  parseFrontmatterSkills,
  requireDistFile,
  requireDistFiles,
  resolveAgentSource,
  resolveVariantOffSource,
  walkFiles,
} from '../helpers.js'
import {
  COMPLIANCE_VARIANT_HOSTS,
  DESIGN_VARIANT_HOSTS,
  MDS_COMMAND_HOSTS,
  MDS_GENERATOR_HOSTS,
  SETTINGS_BLOCK_HOSTS,
  TDD_VARIANT_HOSTS,
} from '../fixtures/mds-manifest.js'
import { OFF_OUTPUT_DIRS } from '../../src/core/curation-variants.js'

/** Settings blocks in the build: the hosts with a consumer of the settings line. */
const BLOCK_COUNT = 7

type Axis = 'compliance' | 'tdd' | 'design'
const AXES: readonly Axis[] = ['compliance', 'tdd', 'design']
const ROSTERS: Readonly<Record<Axis, readonly string[]>> = {
  compliance: COMPLIANCE_VARIANT_HOSTS,
  tdd: TDD_VARIANT_HOSTS,
  design: DESIGN_VARIANT_HOSTS,
}

const MARKER_RE = /^[ \t]*<!-- (compliance|tdd|design):(on|off|end) -->[ \t]*$/
const REMOVED_TOKEN_RE = /DECISIONS_CONTEXT|decisions_context|apply-decisions|curation\/index\.md|curation\/decisions\.md/
const SETTINGS_OPENING = '**Resolve the settings line**'
const PRELOAD = 'devflow:test-driven-development'

type Kind = 'commands' | 'agents'
interface Host { readonly kind: Kind; readonly name: string; readonly source: string }

/** Named collector: every host the build compiles into a prompt — the command hosts and the generator-host agents. */
function collectHosts(): Host[] {
  return [
    ...MDS_COMMAND_HOSTS.map(name => ({ kind: 'commands' as const, name, source: path.join(ROOT, 'src/assets/commands', `${name}.mds`) })),
    ...MDS_GENERATOR_HOSTS.map(name => ({ kind: 'agents' as const, name, source: path.join(ROOT, 'src/assets/agents', `${name}.mds`) })),
  ]
}

const keyOf = (host: { readonly kind: Kind; readonly name: string }): string => `${host.kind}/${host.name}`

// ── An independent reader of the arms ───────────────────────────────────────

/** The body with the arms of `off` resolved off and the arms of every other axis resolved on. */
function resolveArms(body: string, off: Axis | null): string {
  const out: string[] = []
  const open = new Map<string, string>()
  for (const line of body.split('\n')) {
    const marker = MARKER_RE.exec(line)
    if (marker !== null) {
      if (marker[2] === 'end') open.delete(marker[1])
      else open.set(marker[1], marker[2])
      continue
    }
    if ([...open].every(([axis, arm]) => arm === (axis === off ? 'off' : 'on'))) out.push(line)
  }
  return out.join('\n')
}

const hasMarkerOf = (body: string, axis: Axis): boolean => body.split('\n').some(line => MARKER_RE.exec(line)?.[1] === axis)

/** The leading frontmatter block of a text, `---` to `---`, or '' when it opens with none. */
function frontmatterOf(text: string): string {
  if (!text.startsWith('---\n')) return ''
  const end = text.indexOf('\n---\n', 4)
  return end === -1 ? '' : text.slice(0, end + 5)
}

/** The text without its first frontmatter block. */
function withoutFirstBlock(text: string): string {
  return text.slice(frontmatterOf(text).length)
}

let rawBodies: ReadonlyMap<string, string>

beforeAll(async () => {
  await init()
  const bodies = new Map<string, string>()
  for (const host of collectHosts()) {
    const result = await compileFile(host.source)
    if (result.kind !== 'markdown') throw new Error(`${host.source} did not compile to Markdown`)
    bodies.set(keyOf(host), result.output)
  }
  rawBodies = bodies
}, 120_000)

const rawBody = (host: Host): string => {
  const body = rawBodies.get(keyOf(host))
  if (body === undefined) throw new Error(`no compiled body for ${keyOf(host)}`)
  return body
}

/** The on file of a host, as the build wrote it. */
const onFile = (host: Host): string => readFileSync(path.join(ROOT, 'dist', host.kind, `${host.name}.md`), 'utf-8')

/** The off file of one axis of a host, as the build wrote it. */
function offFile(host: Host, axis: Exclude<Axis, 'design'>): string {
  const text = resolveVariantOffSource(`${axis}-off`, host.kind, host.name)
  if (text === null) throw new Error(`the ${axis}-off build of ${keyOf(host)} is absent: run \`npm run build:mds\``)
  return text
}

/**
 * The body a built file must equal, past the first frontmatter block. A command host's first block holds its
 * build-owned keys, so the comparison starts after it on both sides; an agent host's first block is its
 * steering block, which the build sheds whole, so only the raw side loses it.
 */
function expectedVariant(raw: string, off: Axis | null): string {
  return withoutFirstBlock(resolveArms(raw, off))
}

/** The built file as it is compared with `expectedVariant`: a command loses its first block as the raw side did. */
function comparable(host: Host, file: string): string {
  return host.kind === 'commands' ? withoutFirstBlock(file) : file
}

describe('the roster of arm-bearing hosts is the hosts whose compiled body carries a marker', () => {
  it.each(AXES)('a host is on the %s roster exactly when its compiled body carries an arm of it', axis => {
    const withArms = collectHosts().filter(h => hasMarkerOf(rawBody(h), axis)).map(keyOf).sort()
    expect(withArms.length).toBeGreaterThan(0)
    expect(withArms).toEqual([...ROSTERS[axis]].sort())
  })
})

describe('parity: each built file is the compiled host with its arms resolved (AC-127)', () => {
  it('the on file of every compiled host equals the body with every arm resolved on', () => {
    for (const host of collectHosts()) {
      expect(comparable(host, onFile(host)), `${keyOf(host)} on`).toBe(expectedVariant(rawBody(host), null))
    }
  })

  it.each(['compliance', 'tdd'] as const)('the %s-off file of every host on that roster equals the body with that axis resolved off', axis => {
    const hosts = collectHosts().filter(h => ROSTERS[axis].includes(keyOf(h)))
    expect(hosts.length).toBeGreaterThan(0)
    for (const host of hosts) {
      expect(comparable(host, offFile(host, axis)), `${keyOf(host)} ${axis}-off`).toBe(expectedVariant(rawBody(host), axis))
    }
  })

  it('known-bad probe: an on file with one extra line, and an off file that is the on file, are reported', () => {
    const host = collectHosts().find(h => h.kind === 'agents' && h.name === 'code') as Host
    const raw = rawBody(host)
    const on = comparable(host, onFile(host))
    expect(on).toBe(expectedVariant(raw, null))
    expect(`${on}\nstray`).not.toBe(expectedVariant(raw, null))
    expect(on).not.toBe(expectedVariant(raw, 'tdd'))
  })

  it('the independent scanner resolves an arm pair, a lone on arm and a nested arm the way the build does', () => {
    const body = [
      'a', '<!-- tdd:on -->', 'x', '<!-- tdd:off -->', 'y', '<!-- tdd:end -->',
      'b', '  <!-- compliance:on -->', 'z', '<!-- tdd:on -->', 'w', '<!-- tdd:end -->', '  <!-- compliance:end -->', 'c',
    ].join('\n')
    expect(resolveArms(body, null)).toBe('a\nx\nb\nz\nw\nc')
    expect(resolveArms(body, 'tdd')).toBe('a\ny\nb\nz\nc')
    expect(resolveArms(body, 'compliance')).toBe('a\nx\nb\nc')
  })
})

describe('no prompt of any build names the removed decision-ledger input', () => {
  /** Every prompt an install can lay down: the compiled commands and agents, each off tree, and the hand-authored agents. */
  function collectPrompts(): Array<{ rel: string; text: string }> {
    const commands = requireDistFiles().map(f => ({ rel: `dist/commands/${f}`, text: requireDistFile(f) }))
    const trees = ['dist/agents', ...Object.values(OFF_OUTPUT_DIRS), 'src/assets/agents']
    const files = trees
      .map(tree => path.join(ROOT, tree))
      .filter(dir => existsSync(dir))
      .flatMap(dir => walkFiles(dir, f => f.endsWith('.md')))
      .map(file => ({ rel: path.relative(ROOT, file), text: readFileSync(file, 'utf-8') }))
    return [...commands, ...files]
  }

  const collectHits = (prompts: ReadonlyArray<{ rel: string; text: string }>): string[] =>
    prompts.filter(p => REMOVED_TOKEN_RE.test(p.text)).map(p => p.rel)

  it('holds in every prompt', () => {
    const prompts = collectPrompts()
    expect(prompts.length, 'prompts scanned').toBeGreaterThanOrEqual(35)
    expect(prompts.some(p => p.rel.startsWith('dist/compliance-off/')), 'an off tree is scanned').toBe(true)
    expect(collectHits(prompts)).toEqual([])
  })

  it('known-bad probe: a prompt that names the input is reported', () => {
    expect(collectHits([{ rel: 'a.md', text: 'Pass `DECISIONS_CONTEXT` on.' }, { rel: 'b.md', text: 'Nothing.' }])).toEqual(['a.md'])
  })
})

describe('the tdd-off Code frontmatter is its on frontmatter minus the preload line (AC-131)', () => {
  /** Named collector: how an off frontmatter differs from the on frontmatter beyond the preload line. */
  function collectFrontmatterDefects(name: string, on: string, off: string): string[] {
    const expected = frontmatterOf(on).split('\n').filter(l => l.trim() !== `- ${PRELOAD}`).join('\n')
    const actual = frontmatterOf(off)
    return actual === expected ? [] : [`${name}: the off frontmatter is not the on frontmatter minus the preload line`]
  }

  const codeOff = (): string => offFile({ kind: 'agents', name: 'code', source: '' }, 'tdd')

  it('holds for Code, which preloads the skill when tdd is on', () => {
    const on = resolveAgentSource('code').content
    expect(parseFrontmatterSkills(on)).toContain('test-driven-development')
    expect(parseFrontmatterSkills(codeOff())).not.toContain('test-driven-development')
    expect(collectFrontmatterDefects('code', on, codeOff())).toEqual([])
  })

  it('known-bad probes: a model change in the off frontmatter, and a kept preload, are reported', () => {
    const on = resolveAgentSource('code').content
    expect(collectFrontmatterDefects('code', on, codeOff().replace(/^model: \w+$/m, 'model: haiku'))).toHaveLength(1)
    expect(collectFrontmatterDefects('code', on, on)).toHaveLength(1)
  })
})

describe('settings blocks (AC-138)', () => {
  const carrying = (): string[] => MDS_COMMAND_HOSTS.filter(h => requireDistFile(`${h}.md`).includes(SETTINGS_OPENING)).sort()

  it('the build carries the block in 7 hosts, once each', () => {
    expect(carrying()).toEqual([...SETTINGS_BLOCK_HOSTS].sort())
    expect(SETTINGS_BLOCK_HOSTS).toHaveLength(BLOCK_COUNT)
    for (const h of SETTINGS_BLOCK_HOSTS) expect(requireDistFile(`${h}.md`).split(SETTINGS_OPENING).length - 1, h).toBe(1)
  })

  it('each host that carries the block has a consumer of the settings line', () => {
    for (const h of SETTINGS_BLOCK_HOSTS) {
      const text = requireDistFile(`${h}.md`)
      const consumers = ['**Resolve the compliance lens**', '**Resolve `REVIEW_PUBLICATION` per worktree:**', 'take the settings line resolved above for that root']
      expect(consumers.some(c => text.includes(c)), `${h}: a consumer of the settings line`).toBe(true)
    }
  })
})

describe('no status-line anchor sits inside an off arm, and no off file repeats one (AC-153)', () => {
  /** The anchors the status-line sampler reads from a source file, taken from the sampler itself. */
  function collectSamplerAnchors(): Array<{ target: 'prReady' | 'resolveMds'; anchor: string }> {
    const helpers = readFileSync(path.join(ROOT, 'tests/helpers.ts'), 'utf-8')
    return [...helpers.matchAll(/singleLine\((gitOp\('ensure-pr-ready'\)|resolveMds), '((?:[^'\\]|\\.)*)'\)/g)]
      .map(m => ({ target: (m[1] === "gitOp('ensure-pr-ready')" ? 'prReady' : m[1]) as 'prReady' | 'resolveMds', anchor: m[2].replace(/\\'/g, "'") }))
  }

  // The three PR-body lines live in ensure-pr-ready's PR skeleton (D-PR-BY-GIT). That
  // skeleton is a reference partial.
  const SOURCE_OF = {
    prReady: 'src/assets/mds/git/_ops_steps.mds',
    resolveMds: 'src/assets/commands/resolve.mds',
  } as const

  /** Named collector: anchors that are absent, repeated, or inside an off arm of their source file. */
  function collectAnchorDefects(anchors: ReadonlyArray<{ target: keyof typeof SOURCE_OF; anchor: string }>, read: (rel: string) => string): string[] {
    const out: string[] = []
    for (const { target, anchor } of anchors) {
      const rel = SOURCE_OF[target]
      const lines = read(rel).split('\n')
      const hits = lines.map((l, i) => [l, i] as const).filter(([l]) => l.includes(anchor)).map(([, i]) => i)
      if (hits.length !== 1) { out.push(`${rel}: "${anchor.slice(0, 50)}" appears ${hits.length} times, expected once`); continue }
      let arm: string | null = null
      for (let i = 0; i < hits[0]; i++) {
        const m = MARKER_RE.exec(lines[i])
        if (m !== null) arm = m[2] === 'end' ? null : `${m[1]}:${m[2]}`
      }
      if (arm?.endsWith(':off')) out.push(`${rel}: "${anchor.slice(0, 50)}" sits inside a ${arm} arm`)
    }
    return out
  }

  const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf-8')

  it('the sampler reads 9 source anchors: 3 from the ensure-pr-ready skeleton and 6 from resolve', () => {
    const anchors = collectSamplerAnchors()
    expect(anchors.filter(a => a.target === 'prReady')).toHaveLength(3)
    expect(anchors.filter(a => a.target === 'resolveMds')).toHaveLength(6)
  })

  it('no anchor is inside an off arm and each appears once in its source', () => {
    expect(collectAnchorDefects(collectSamplerAnchors(), read)).toEqual([])
  })

  it('no compliance-off file repeats an anchor line, so the sampler reading the on file meets each once', () => {
    const off = offFile({ kind: 'commands', name: 'resolve', source: '' }, 'compliance')
    for (const { target, anchor } of collectSamplerAnchors()) {
      if (target === 'prReady') continue // a reference partial, not this command
      const copies = off.split('\n').filter(l => l.includes(anchor)).length
      expect(copies, `"${anchor.slice(0, 50)}" in the compliance-off build`).toBeLessThanOrEqual(1)
    }
  })

  it('known-bad probes: an anchor inside an off arm, a repeated anchor and a vanished anchor are reported', () => {
    const anchors = [{ target: 'prReady' as const, anchor: 'ANCHOR LINE' }]
    const at = (body: string): string[] => collectAnchorDefects(anchors, () => body)
    const src = 'src/assets/mds/git/_ops_steps.mds'
    expect(at('a\nANCHOR LINE\nb')).toEqual([])
    expect(at('a\n<!-- compliance:off -->\nANCHOR LINE\n<!-- compliance:end -->\nb')).toEqual([`${src}: "ANCHOR LINE" sits inside a compliance:off arm`])
    expect(at('ANCHOR LINE\nANCHOR LINE')).toEqual([`${src}: "ANCHOR LINE" appears 2 times, expected once`])
    expect(at('nothing')).toEqual([`${src}: "ANCHOR LINE" appears 0 times, expected once`])
  })
})
