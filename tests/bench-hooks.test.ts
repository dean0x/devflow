/**
 * The pure logic of `scripts/bench-hooks.ts`: the run count, the percentile, the verdict of a
 * row, its printed text and the check that keeps a package with network code from a run. The measurement itself runs real hooks and is a local command
 * (`npm run bench:hooks`), never a test.
 */

import { describe, it, expect } from 'vitest'
import { formatRow, judgeRow, loadsNetworkModule, parseRuns, percentile, type Row } from '../scripts/bench-hooks.js'

const row = (measurement: Row['measurement']): Row => ({
  what: 'one full turn', archive: 'off', limitMs: 104, measurement, notes: [],
})

describe('percentile (nearest rank)', () => {
  it('takes the value at the rank of the share, whatever the order of the samples', () => {
    const samples = [50, 10, 40, 20, 30]
    expect(percentile(samples, 50)).toBe(30)
    expect(percentile(samples, 95)).toBe(50)
    expect(samples, 'the samples are not sorted in place').toEqual([50, 10, 40, 20, 30])
  })

  it('takes the lower middle of an even count, and the one value of a single sample', () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2)
    expect(percentile([7], 95)).toBe(7)
  })

  it('refuses an empty sample list: it has no percentile', () => {
    expect(() => percentile([], 50)).toThrow('no samples')
  })
})

describe('parseRuns', () => {
  it('is 50 without the option', () => {
    expect(parseRuns([])).toEqual({ ok: true, runs: 50 })
  })

  it('takes a whole number from 1 to 1000', () => {
    expect(parseRuns(['--runs', '2'])).toEqual({ ok: true, runs: 2 })
    expect(parseRuns(['--runs', '1000'])).toEqual({ ok: true, runs: 1000 })
  })

  it.each([[['--runs']], [['--runs', '0']], [['--runs', '1001']], [['--runs', '2.5']], [['--runs', 'two']], [['--fast']]])(
    'refuses %j', argv => {
      expect(parseRuns(argv).ok).toBe(false)
    },
  )
})

describe('judgeRow', () => {
  it('passes a median at the limit and fails one above it', () => {
    expect(judgeRow(row({ kind: 'timed', hooks: 1, samples: [104] }))).toBe('PASS')
    expect(judgeRow(row({ kind: 'timed', hooks: 1, samples: [105] }))).toBe('FAIL')
  })

  it('never passes a row that timed nothing', () => {
    expect(judgeRow(row({ kind: 'no-hook' }))).toBe('NO HOOK')
    expect(judgeRow(row({ kind: 'not-measured', reason: 'the archive package is not installed' }))).toBe('NOT MEASURED')
  })
})

describe('formatRow', () => {
  it('prints what was measured, the hook count, the archive state, both percentiles, the limit and the result', () => {
    expect(formatRow(row({ kind: 'timed', hooks: 2, samples: [90, 120, 100] }))).toBe(
      '[archive off] one full turn\n  hooks run: 2 | p50: 100.0 ms | p95: 120.0 ms | limit: p50 <= 104 ms | result: PASS',
    )
  })

  it('says that a row with no hook timed nothing', () => {
    const text = formatRow(row({ kind: 'no-hook' }))
    expect(text).toContain('hooks run: 0 | p50: - | p95: - | limit: p50 <= 104 ms | result: NO HOOK (no time measured)')
    expect(text).not.toContain('PASS')
  })

  it('gives the reason of a row that was not measured, and prints each note on its own line', () => {
    const text = formatRow({ ...row({ kind: 'not-measured', reason: 'no archive package' }), notes: ['first note'] })
    expect(text).toContain('hooks run: - | p50: - | p95: - | limit: p50 <= 104 ms | result: NOT MEASURED (no archive package)')
    expect(text.split('\n').at(-1)).toBe('  note: first note')
  })
})

describe('loadsNetworkModule', () => {
  it.each([
    'import { request } from "node:https";',
    "import net from 'net'",
    'const dns = require("node:dns/promises")',
    'await import("node:http2")',
    'await fetch(url)',
  ])('finds %s', source => {
    expect(loadsNetworkModule(source)).toBe(true)
  })

  it.each([
    'import { readFile } from "node:fs/promises";',
    'import { x } from "./net-names.js"',
    'store.fetch(key)',
    'const http = "https://example.invalid"',
  ])('passes %s', source => {
    expect(loadsNetworkModule(source)).toBe(false)
  })
})
