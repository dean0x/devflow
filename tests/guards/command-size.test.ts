/**
 * D-CMD-SIZE (#456, AC-401, AC-402): every compiled command carries a byte ceiling, in both builds.
 *
 * A command is the main session's standing context: its whole text is read on the first turn and
 * re-read from cache on every later one, so a command that grows pays on every turn of every run.
 * The compliance-off, both-off and design-on ceilings have zero headroom.
 * The manifest, tests/fixtures/numeric-floors.json, registers
 * `command-<name>-max` for the curation-on build and `command-<name>-curation-off-max` for the curation-off build.
 * A ceiling may move either way. Its manifest description and PR give the old value, new value and
 * reason. A command that needs more bytes first moves a rare branch to a reference (D-CMD-REF-HAND)
 * or condenses text a line of the same command already states.
 *
 *   - AC-402. All 10 compiled commands have a ceiling in each build they have, and nothing else does.
 *   - AC-401. /implement, /resolve and /plan stay below their pre-trim sizes in both builds.
 *     The same comparison applies to the all-on /code-review build.
 *   - A curation-off build never exceeds its curation-on build: it is the same host with its curation
 *     arms removed.
 *
 * Four builds exist (`Build`): `on`, `off` (curation off, the name its rows and floor ids have always
 * used), `compliance-off` and `both-off`. A command with a curation arm has a curation-off build (all
 * ten do), a command with a compliance arm has a compliance-off build,
 * and one that also has a curation arm has a both-off build (#648, AC-33). The manifest registers
 * `command-<name>-compliance-off-max` and `command-<name>-both-off-max`. The rule does not compare compliance-off to all-on:
 * a compliance-off command can carry a local line the on build replaces with a posting step, so it can
 * be larger (/implement is).
 *
 * Every guard has a named collector, a non-empty-corpus assertion and a known-bad probe run through the
 * same collector.
 */

import { describe, it, expect } from 'vitest'

import { COMPLIANCE_VARIANT_HOSTS, CURATION_VARIANT_HOSTS, DESIGN_VARIANT_HOSTS, MDS_COMMAND_HOSTS } from '../fixtures/mds-manifest.js'
import { requireDistFile, resolveVariantOffSource } from '../helpers.js'
import type { VariantKey } from '../../src/core/curation-variants.js'

type BaseBuild = 'on' | 'off' | 'compliance-off' | 'both-off'
type Build = BaseBuild | `${BaseBuild}-design-on`

const BASE_VARIANTS: Readonly<Partial<Record<Build, VariantKey>>> = {
  'on': 'on', 'off': 'curation-off', 'compliance-off': 'compliance-off', 'both-off': 'both-off',
}

const DESIGN_VARIANTS: Readonly<Record<Build, VariantKey>> = {
  'on': 'design-off', 'off': 'curation-design-off',
  'compliance-off': 'compliance-design-off', 'both-off': 'curation-compliance-design-off',
  'on-design-on': 'on', 'off-design-on': 'curation-off',
  'compliance-off-design-on': 'compliance-off', 'both-off-design-on': 'both-off',
}

/** [command, build, ceiling in bytes]. Each row's text is the pattern its numeric-floors.json entry pins. */
const COMMAND_MAX_BYTES: ReadonlyArray<readonly [string, Build, number]> = [
  ['bug-analysis', 'on', 25_777],
  ['bug-analysis', 'off', 23_051],
  ['bug-analysis', 'compliance-off', 25_246],
  ['bug-analysis', 'both-off', 22_520],
  ['code-review', 'on', 34_270],
  ['code-review', 'off', 32_787],
  ['code-review', 'compliance-off', 31_803],
  ['code-review', 'both-off', 30_320],
  ['debug', 'on', 15_479],
  ['debug', 'off', 13_577],
  ['explore', 'on', 10_415],
  ['explore', 'off', 8_650],
  ['implement', 'on', 44_645],
  ['implement', 'off', 42_783],
  ['implement', 'compliance-off', 46_625],
  ['implement', 'both-off', 44_763],
  ['implement', 'on-design-on', 46_089],
  ['implement', 'off-design-on', 44_227],
  ['implement', 'compliance-off-design-on', 48_069],
  ['implement', 'both-off-design-on', 46_207],
  ['plan', 'on', 35_047],
  ['plan', 'off', 33_443],
  ['plan', 'compliance-off', 34_587],
  ['plan', 'both-off', 32_983],
  ['release', 'on', 19_347],
  ['release', 'off', 16_965],
  ['release', 'compliance-off', 13_969],
  ['release', 'both-off', 11_587],
  ['research', 'on', 15_225],
  ['research', 'off', 12_381],
  ['resolve', 'on', 47_720],
  ['resolve', 'off', 45_646],
  ['resolve', 'compliance-off', 41_394],
  ['resolve', 'both-off', 39_304],
  ['self-review', 'on', 11_250],
  ['self-review', 'off', 9_588],
]

/** Pre-trim sizes in bytes. The curation-off /code-review build uses its exact ceiling above. */
const MAIN_BYTES: ReadonlyArray<readonly [string, Build, number]> = [
  ['implement', 'on', 57_212],
  ['implement', 'off', 54_369],
  ['resolve', 'on', 54_899],
  ['resolve', 'off', 51_692],
  ['plan', 'on', 39_153],
  ['plan', 'off', 36_166],
  ['code-review', 'on', 36_680],
]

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
 * The builds a command is held to: `on` for every compiled command, curation-off for a command with a
 * curation arm, compliance-off for one with a compliance arm, and both-off for one with both. Named sets from
 * the host rosters, which the build's own variant manifest is asserted against in both directions.
 */
export function buildsOf(command: string): readonly Build[] {
  const host = `commands/${command}`
  const compliance = COMPLIANCE_VARIANT_HOSTS.includes(host)
  const curation = CURATION_VARIANT_HOSTS.includes(host)
  const base: BaseBuild[] = [
    'on',
    ...(curation ? (['off'] as const) : []),
    ...(compliance ? (['compliance-off'] as const) : []),
    ...(compliance && curation ? (['both-off'] as const) : []),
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

/** Named collector: the commands whose curation-off figure exceeds the curation-on figure. */
export function collectOffAboveOn(figure: (command: string, build: Build) => number | null, commands: readonly string[]): string[] {
  return commands.flatMap(command => {
    const on = figure(command, 'on')
    const off = figure(command, 'off')
    return on === null || off === null || off > on ? [`${command}: curation-off ${off} bytes, curation-on ${on}`] : []
  })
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
const COMPLIANCE_BUILDS: readonly Build[] = ['compliance-off', 'both-off']
const DESIGN_ON_BUILDS: readonly Build[] = ['on-design-on', 'off-design-on', 'compliance-off-design-on', 'both-off-design-on']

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
    expect(collectCoverageDefects(rows.filter(([c, b]) => !(c === 'plan' && b === 'off')), MDS_COMMAND_HOSTS)).toEqual(['plan/off: no ceiling'])
    expect(collectCoverageDefects([...rows, ['gone', 'on', 1]], MDS_COMMAND_HOSTS)).toEqual(['gone/on: a ceiling for no compiled command'])
    expect(collectCoverageDefects([...rows, ['debug', 'compliance-off', 1]], MDS_COMMAND_HOSTS), 'a host with no compliance arm has no compliance-off build').toEqual(['debug/compliance-off: a ceiling for no compiled command'])
    expect(collectCoverageDefects([...rows, ['plan', 'on', 1]], MDS_COMMAND_HOSTS)).toEqual(['plan/on: two ceilings'])
    expect(collectOversize(rows, (c, b) => (c === 'plan' && b === 'on' ? ceilingOf('plan', 'on')! + 1 : 0))).toEqual([
      `plan/on: ${ceilingOf('plan', 'on')! + 1} bytes, ceiling ${ceilingOf('plan', 'on')}`,
    ])
    expect(collectOversize(rows, (c, b) => (c === 'plan' && b === 'off' ? null : 0))).toEqual(['plan/off: the build has no file'])
  })
})

describe('AC-33: each compliance-off and both-off command build has a ceiling at its measured size', () => {
  it('the compliance commands are the roster hosts of kind commands, and each is a compiled command', () => {
    // LOWERED 8 -> 6 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the two
    // compliance-armed dynamic hosts left the roster, so the counted code is removed and no coverage is lost.
    expect(COMPLIANCE_COMMANDS.length, 'the compliance roster holds no command, so this guard proves nothing').toBeGreaterThanOrEqual(6)
    for (const command of COMPLIANCE_COMMANDS) expect(MDS_COMMAND_HOSTS, command).toContain(command)
  })

  it('each of them has a compliance-off ceiling, and a both-off ceiling where it also has a curation arm', () => {
    for (const command of COMPLIANCE_COMMANDS) {
      expect(ceilingOf(command, 'compliance-off'), `${command}/compliance-off`).not.toBeNull()
      expect(ceilingOf(command, 'both-off') === null, `${command}/both-off`).toBe(!CURATION_VARIANT_HOSTS.includes(`commands/${command}`))
    }
  })

  it('no compliance build is above its ceiling, and none has headroom over it', () => {
    const rows = COMMAND_MAX_BYTES.filter(([, build]) => COMPLIANCE_BUILDS.includes(build))
    expect(rows.length, 'the table holds no compliance row, so this guard proves nothing').toBeGreaterThanOrEqual(COMPLIANCE_COMMANDS.length * 2)
    expect(collectOversize(rows, builtBytes)).toEqual([])
    expect(collectHeadroom(COMMAND_MAX_BYTES, COMPLIANCE_BUILDS, builtBytes)).toEqual([])
  })

  it('known-bad probes: a ceiling above the measured size and a missing compliance build are each reported', () => {
    const above = (c: string, b: Build): number | null => (c === 'plan' && b === 'compliance-off' ? ceilingOf('plan', 'compliance-off')! - 1 : ceilingOf(c, b))
    expect(collectHeadroom(COMMAND_MAX_BYTES, COMPLIANCE_BUILDS, above)).toEqual([
      `plan/compliance-off: ${ceilingOf('plan', 'compliance-off')! - 1} bytes, ceiling ${ceilingOf('plan', 'compliance-off')}`,
    ])
    expect(collectHeadroom(COMMAND_MAX_BYTES, ['on', 'off'], above), 'a build outside the listed ones is not held to equality').toEqual([])
    expect(collectCoverageDefects(COMMAND_MAX_BYTES.filter(([c, b]) => !(c === 'release' && b === 'both-off')), MDS_COMMAND_HOSTS)).toEqual(['release/both-off: no ceiling'])
    expect(collectOversize(COMMAND_MAX_BYTES, (c, b) => (c === 'release' && b === 'compliance-off' ? ceilingOf('release', 'compliance-off')! + 1 : 0))).toEqual([
      `release/compliance-off: ${ceilingOf('release', 'compliance-off')! + 1} bytes, ceiling ${ceilingOf('release', 'compliance-off')}`,
    ])
  })
})

describe('AC-401: the listed command builds stay below their pre-trim sizes', () => {
  it('each ceiling is below the size main held', () => {
    expect(MAIN_BYTES.map(([command, build]) => key(command, build))).toEqual([
      'implement/on', 'implement/off', 'resolve/on', 'resolve/off', 'plan/on', 'plan/off', 'code-review/on',
    ])
    for (const [command, build, previous] of MAIN_BYTES) {
      expect(ceilingOf(command, build), key(command, build)).toBeLessThan(previous)
    }
  })

  it('each built command is below the size main held', () => {
    for (const [command, build, previous] of MAIN_BYTES) {
      expect(builtBytes(command, build), key(command, build)).toBeLessThan(previous)
    }
  })
})

it('the four design-on ceilings equal the measured sizes and keep the curation order', () => {
  expect(collectHeadroom(COMMAND_MAX_BYTES, DESIGN_ON_BUILDS, builtBytes)).toEqual([])
  for (const figure of [builtBytes, ceilingOf]) {
    for (const [on, off] of [
      ['on-design-on', 'off-design-on'], ['compliance-off-design-on', 'both-off-design-on'],
      ['compliance-off', 'both-off'],
    ] as const) {
      const curationOn = figure('implement', on)
      const curationOff = figure('implement', off)
      expect(curationOn, on).not.toBeNull()
      expect(curationOff, off).toBeLessThanOrEqual(curationOn ?? 0)
    }
  }
})

describe('a curation-off build never exceeds its curation-on build', () => {
  it('holds for the built commands and for their ceilings', () => {
    const armed = MDS_COMMAND_HOSTS.filter(command => buildsOf(command).includes('off'))
    // LOWERED 13 -> 10 by #756 (a deliberate exception to "a floor may only rise") on 2026-11-05: the three
    // curation-armed dynamic hosts left the roster, so the counted code is removed and no coverage is lost.
    expect(armed.length, 'no command has a curation-off build, so this guard proves nothing').toBeGreaterThanOrEqual(10)
    expect(collectOffAboveOn(builtBytes, armed)).toEqual([])
    expect(collectOffAboveOn(ceilingOf, armed)).toEqual([])
  })

  it('known-bad probe: an off build above its on build is reported', () => {
    expect(collectOffAboveOn((c, b) => (c === 'plan' ? (b === 'on' ? 10 : 11) : 5), ['plan', 'debug'])).toEqual(['plan: curation-off 11 bytes, curation-on 10'])
    expect(collectOffAboveOn(() => null, ['plan'])).toEqual(['plan: curation-off null bytes, curation-on null'])
  })
})
