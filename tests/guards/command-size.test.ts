/**
 * D-CMD-SIZE (#456, AC-401, AC-402): every compiled command carries a byte ceiling, in every build.
 *
 * A command is the main session's standing context: its whole text is read on the first turn and
 * re-read from cache on every later one, so a command that grows pays on every turn of every run.
 * The compliance-off and design-on ceilings have zero headroom.
 * The manifest, tests/fixtures/numeric-floors.json, registers `command-<name>-max` for the default
 * build. A ceiling may move either way. Its manifest description and PR give the old value, new value
 * and reason. A command that needs more bytes first moves a rare branch to a reference
 * (D-CMD-REF-HAND) or condenses text a line of the same command already states.
 *
 *   - AC-402. All 10 compiled commands have a ceiling in each build they have, and nothing else does.
 *   - AC-401. /implement, /resolve, /plan and /code-review end below the size main held.
 *
 * Two base builds exist (`Build`): `on`, the default, and `compliance-off`. A command with a compliance
 * arm has a compliance-off build (#648, AC-33), and /implement has a design-on build of each. The
 * manifest registers `command-<name>-compliance-off-max`. The rule does not compare compliance-off to
 * the default: a compliance-off command can carry a local line the on build replaces with a posting
 * step, so it can be larger (/implement is).
 *
 * Every guard has a named collector, a non-empty-corpus assertion and a known-bad probe run through the
 * same collector.
 */

import { describe, it, expect } from 'vitest'

import { COMPLIANCE_VARIANT_HOSTS, DESIGN_VARIANT_HOSTS, MDS_COMMAND_HOSTS } from '../fixtures/mds-manifest.js'
import { requireDistFile, resolveVariantOffSource } from '../helpers.js'
import type { VariantKey } from '../../src/core/curation-variants.js'

type BaseBuild = 'on' | 'compliance-off'
type Build = BaseBuild | `${BaseBuild}-design-on`

const BASE_VARIANTS: Readonly<Partial<Record<Build, VariantKey>>> = {
  'on': 'on', 'compliance-off': 'compliance-off',
}

const DESIGN_VARIANTS: Readonly<Record<Build, VariantKey>> = {
  'on': 'design-off', 'compliance-off': 'compliance-design-off',
  'on-design-on': 'on', 'compliance-off-design-on': 'compliance-off',
}

/** [command, build, ceiling in bytes]. Each row's text is the pattern its numeric-floors.json entry pins. */
const COMMAND_MAX_BYTES: ReadonlyArray<readonly [string, Build, number]> = [
  ['bug-analysis', 'on', 24_225],
  ['bug-analysis', 'compliance-off', 23_686],
  ['code-review', 'on', 33_835],
  ['code-review', 'compliance-off', 31_408],
  ['debug', 'on', 17_746],
  ['explore', 'on', 9_253],
  ['implement', 'on', 45_371],
  ['implement', 'compliance-off', 47_417],
  ['implement', 'on-design-on', 46_815],
  ['implement', 'compliance-off-design-on', 48_861],
  ['plan', 'on', 33_784],
  ['plan', 'compliance-off', 33_639],
  ['release', 'on', 16_947],
  ['release', 'compliance-off', 12_197],
  ['research', 'on', 12_717],
  ['resolve', 'on', 46_858],
  ['resolve', 'compliance-off', 40_461],
  ['self-review', 'on', 10_053],
]

/** The four commands #456 trims, and the size main held before wave 4C. */
const MAIN_BYTES: Readonly<Record<string, number>> = {
  'implement': 54_369,
  'resolve': 51_692,
  'plan': 36_166,
  'code-review': 33_996,
}

const key = (command: string, build: Build): string => `${command}/${build}`

/** The compiled size of one command in one build, or null when the build has no such file. */
function builtBytes(command: string, build: Build): number | null {
  const variant = DESIGN_VARIANT_HOSTS.includes(`commands/${command}`)
    ? DESIGN_VARIANTS[build]
    : BASE_VARIANTS[build]
  if (variant === undefined) return null
  const text = variant === 'on' ? requireDistFile(`${command}.md`) : resolveVariantOffSource(variant, 'commands', command)
  return text === null ? null : Buffer.byteLength(text, 'utf-8')
}

/**
 * The builds a command is held to: `on` for every compiled command, and compliance-off for one with a
 * compliance arm. A design host is also held to the design-on build of each. Named sets from the host
 * rosters, which the build's own variant manifest is asserted against in both directions.
 */
export function buildsOf(command: string): readonly Build[] {
  const host = `commands/${command}`
  const base: BaseBuild[] = [
    'on',
    ...(COMPLIANCE_VARIANT_HOSTS.includes(host) ? (['compliance-off'] as const) : []),
  ]
  return DESIGN_VARIANT_HOSTS.includes(host) ? [...base, ...base.map(b => `${b}-design-on` as const)] : base
}

/** Named collector: the command/build pairs the table does not cover, and the rows that cover none. */
export function collectCoverageDefects(
  rows: ReadonlyArray<readonly [string, Build, number]>,
  commands: readonly string[],
): string[] {
  const have = rows.map(([command, build]) => key(command, build))
  const want = commands.flatMap(command => buildsOf(command).map(build => key(command, build)))
  return [
    ...want.filter(k => !have.includes(k)).map(k => `${k}: no ceiling`),
    ...have.filter(k => !want.includes(k)).map(k => `${k}: a ceiling for no compiled command`),
    ...have.filter((k, i) => have.indexOf(k) !== i).map(k => `${k}: two ceilings`),
  ]
}

/** Named collector: the compiled commands above their ceiling, and the builds that are missing. */
export function collectOversize(
  rows: ReadonlyArray<readonly [string, Build, number]>,
  measure: (command: string, build: Build) => number | null,
): string[] {
  const out: string[] = []
  for (const [command, build, max] of rows) {
    const bytes = measure(command, build)
    if (bytes === null) out.push(`${key(command, build)}: the build has no file`)
    else if (bytes > max) out.push(`${key(command, build)}: ${bytes} bytes, ceiling ${max}`)
  }
  return out
}

/** The ceiling the table holds for one command and build, or null. */
const ceilingOf = (command: string, build: Build): number | null =>
  COMMAND_MAX_BYTES.find(([c, b]) => c === command && b === build)?.[2] ?? null

/** Named collector: the ceilings that sit above the measured size, for the builds that carry no headroom. */
export function collectHeadroom(
  rows: ReadonlyArray<readonly [string, Build, number]>,
  builds: readonly Build[],
  measure: (command: string, build: Build) => number | null,
): string[] {
  return rows
    .filter(([, build]) => builds.includes(build))
    .flatMap(([command, build, max]) => {
      const bytes = measure(command, build)
      return bytes === null || bytes === max ? [] : [`${key(command, build)}: ${bytes} bytes, ceiling ${max}`]
    })
}

/** The builds #648 added: their ceilings are set at the measured size, so the figure and the ceiling are equal. */
const COMPLIANCE_BUILDS: readonly Build[] = ['compliance-off']
const DESIGN_ON_BUILDS: readonly Build[] = ['on-design-on', 'compliance-off-design-on']

/** The command names among the compliance-armed hosts, in roster order. */
const COMPLIANCE_COMMANDS: readonly string[] = COMPLIANCE_VARIANT_HOSTS
  .filter(host => host.startsWith('commands/'))
  .map(host => host.slice('commands/'.length))

describe('AC-402: all 10 compiled commands have a byte ceiling in each build they have', () => {
  it('the table covers exactly the compiled commands, in each build they have', () => {
    // LOWERED 14 -> 10 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the four
    // dynamic command hosts left the roster, so the counted code is removed and no coverage is lost.
    expect(MDS_COMMAND_HOSTS.length, 'the roster is empty, so this guard proves nothing').toBeGreaterThanOrEqual(10)
    expect(COMMAND_MAX_BYTES).toHaveLength(MDS_COMMAND_HOSTS.reduce((rows, command) => rows + buildsOf(command).length, 0))
    expect(collectCoverageDefects(COMMAND_MAX_BYTES, MDS_COMMAND_HOSTS)).toEqual([])
  })

  it('no compiled command is above its ceiling', () => {
    expect(collectOversize(COMMAND_MAX_BYTES, builtBytes)).toEqual([])
  })

  it('known-bad probes: a missing row, a stray row, a duplicate, an over-size command and a missing build are each reported', () => {
    const rows = COMMAND_MAX_BYTES
    expect(collectCoverageDefects(rows.filter(([c, b]) => !(c === 'plan' && b === 'compliance-off')), MDS_COMMAND_HOSTS)).toEqual(['plan/compliance-off: no ceiling'])
    expect(collectCoverageDefects([...rows, ['gone', 'on', 1]], MDS_COMMAND_HOSTS)).toEqual(['gone/on: a ceiling for no compiled command'])
    expect(collectCoverageDefects([...rows, ['debug', 'compliance-off', 1]], MDS_COMMAND_HOSTS), 'a host with no compliance arm has no compliance-off build').toEqual(['debug/compliance-off: a ceiling for no compiled command'])
    expect(collectCoverageDefects([...rows, ['plan', 'on', 1]], MDS_COMMAND_HOSTS)).toEqual(['plan/on: two ceilings'])
    expect(collectOversize(rows, (c, b) => (c === 'plan' && b === 'on' ? ceilingOf('plan', 'on')! + 1 : 0))).toEqual([
      `plan/on: ${ceilingOf('plan', 'on')! + 1} bytes, ceiling ${ceilingOf('plan', 'on')}`,
    ])
    expect(collectOversize(rows, (c, b) => (c === 'plan' && b === 'compliance-off' ? null : 0))).toEqual(['plan/compliance-off: the build has no file'])
  })
})

describe('AC-33: each compliance-off command build has a ceiling at its measured size', () => {
  it('the compliance commands are the roster hosts of kind commands, and each is a compiled command', () => {
    // LOWERED 8 -> 6 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the two
    // compliance-armed dynamic hosts left the roster, so the counted code is removed and no coverage is lost.
    expect(COMPLIANCE_COMMANDS.length, 'the compliance roster holds no command, so this guard proves nothing').toBeGreaterThanOrEqual(6)
    for (const command of COMPLIANCE_COMMANDS) expect(MDS_COMMAND_HOSTS, command).toContain(command)
  })

  it('each of them has a compliance-off ceiling', () => {
    for (const command of COMPLIANCE_COMMANDS) {
      expect(ceilingOf(command, 'compliance-off'), `${command}/compliance-off`).not.toBeNull()
    }
  })

  it('no compliance build is above its ceiling, and none has headroom over it', () => {
    const rows = COMMAND_MAX_BYTES.filter(([, build]) => COMPLIANCE_BUILDS.includes(build))
    expect(rows.length, 'the table holds no compliance row, so this guard proves nothing').toBeGreaterThanOrEqual(COMPLIANCE_COMMANDS.length)
    expect(collectOversize(rows, builtBytes)).toEqual([])
    expect(collectHeadroom(COMMAND_MAX_BYTES, COMPLIANCE_BUILDS, builtBytes)).toEqual([])
  })

  it('known-bad probes: a ceiling above the measured size and a missing compliance build are each reported', () => {
    const above = (c: string, b: Build): number | null => (c === 'plan' && b === 'compliance-off' ? ceilingOf('plan', 'compliance-off')! - 1 : ceilingOf(c, b))
    expect(collectHeadroom(COMMAND_MAX_BYTES, COMPLIANCE_BUILDS, above)).toEqual([
      `plan/compliance-off: ${ceilingOf('plan', 'compliance-off')! - 1} bytes, ceiling ${ceilingOf('plan', 'compliance-off')}`,
    ])
    expect(collectHeadroom(COMMAND_MAX_BYTES, ['on'], above), 'a build outside the listed ones is not held to equality').toEqual([])
    expect(collectCoverageDefects(COMMAND_MAX_BYTES.filter(([c, b]) => !(c === 'release' && b === 'compliance-off')), MDS_COMMAND_HOSTS)).toEqual(['release/compliance-off: no ceiling'])
    expect(collectOversize(COMMAND_MAX_BYTES, (c, b) => (c === 'release' && b === 'compliance-off' ? ceilingOf('release', 'compliance-off')! + 1 : 0))).toEqual([
      `release/compliance-off: ${ceilingOf('release', 'compliance-off')! + 1} bytes, ceiling ${ceilingOf('release', 'compliance-off')}`,
    ])
  })
})

describe('AC-401: the four trimmed commands end below main', () => {
  it('each ceiling is below the size main held', () => {
    expect(Object.keys(MAIN_BYTES), 'the comparison table is empty').toEqual(['implement', 'resolve', 'plan', 'code-review'])
    for (const [command, held] of Object.entries(MAIN_BYTES)) {
      expect(ceilingOf(command, 'on'), command).toBeLessThan(held)
    }
  })

  it('each built command is below the size main held', () => {
    for (const [command, held] of Object.entries(MAIN_BYTES)) {
      expect(builtBytes(command, 'on'), command).toBeLessThan(held)
    }
  })
})

it('the design-on ceilings equal the measured sizes', () => {
  expect(COMMAND_MAX_BYTES.filter(([, build]) => DESIGN_ON_BUILDS.includes(build)), 'no design-on row, so this guard proves nothing').toHaveLength(2)
  expect(collectHeadroom(COMMAND_MAX_BYTES, DESIGN_ON_BUILDS, builtBytes)).toEqual([])
})
