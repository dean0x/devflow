import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as snapshots from './install-snapshot-helpers.js'
import { renderFixture, SETTINGS_FIXTURE_DIR, writeSettingsAdapterFixtures } from './settings-adapter-fixture-helpers.js'

function assertFixture(actual: string, expected: string, label: string): void {
  const lines = actual.split('\n')
  const wanted = expected.split('\n')
  const first = lines.findIndex((line, index) => line !== wanted[index])
  const index = first >= 0 ? first : Math.min(lines.length, wanted.length)
  assert.ok(first < 0 && lines.length === wanted.length,
    `${label} differs at line ${index + 1}: expected ${wanted[index]}, got ${lines[index]}`)
}

const readFixture = (dir: string, name: string): string => readFileSync(join(dir, name), 'utf8')

it('rejects an asset content change at the same path', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'devflow-settings-content-'))
  const asset = '.devflow/scripts/ci-wait.cjs'
  const runCli = snapshots.runCli
  const probe = vi.spyOn(snapshots, 'runCli').mockImplementation((sb, args) => {
    const result = runCli(sb, args)
    if (args.length === 1 && args[0] === 'gates') {
      const file = join(sb.home, asset)
      writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('\n// Probe\n')]))
    }
    return result
  })
  try {
    await writeSettingsAdapterFixtures(outDir)
    const actual = readFixture(outDir, 'toggle-diffs.json')
    expect(actual.includes(`"changed ${asset}"`)).toBe(true)
    const expected = readFixture(SETTINGS_FIXTURE_DIR, 'toggle-diffs.json')
    expect(() => assertFixture(actual, expected, 'switch differences')).toThrow(/switch differences differs at line/)
  } finally {
    probe.mockRestore()
    rmSync(outDir, { recursive: true, force: true })
  }
}, 120_000)

describe('settings adapter fixtures', () => {
  let outDir: string

  beforeAll(async () => {
    outDir = mkdtempSync(join(tmpdir(), 'devflow-settings-fixtures-'))
    const otherFile = join(outDir, 'other.json')
    writeFileSync(otherFile, '{}')
    symlinkSync(otherFile, join(outDir, 'baseline.json'))
    await writeSettingsAdapterFixtures(outDir)
  }, 120_000)

  afterAll(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true })
  })

  it('matches the init settings bytes and asset paths', () => {
    assertFixture(readFixture(outDir, 'baseline.json'), readFixture(SETTINGS_FIXTURE_DIR, 'baseline.json'), 'init baseline')
  })

  it('matches settings and asset differences for every fence row', () => {
    assertFixture(readFixture(outDir, 'toggle-diffs.json'), readFixture(SETTINGS_FIXTURE_DIR, 'toggle-diffs.json'), 'switch differences')
  })

  it('does not write through a link at the fixture path', () => {
    expect(readFixture(outDir, 'other.json')).toBe('{}')
  })

  it('leaves the output folder absent if capture fails', async () => {
    const missing = join(outDir, 'missing')
    const capture = vi.spyOn(snapshots, 'createSandbox').mockImplementationOnce(() => { throw new Error('capture failed') })
    try {
      await expect(writeSettingsAdapterFixtures(missing)).rejects.toThrow('capture failed')
    } finally {
      capture.mockRestore()
    }
    expect(existsSync(missing)).toBe(false)
  })

  it('rejects a fixture with a missing fence row', () => {
    const toggles = readFixture(outDir, 'toggle-diffs.json')
    const rows: Record<string, unknown> = JSON.parse(toggles)
    const missingRow = Object.fromEntries(Object.entries(rows).slice(1))
    expect(() => assertFixture(toggles, renderFixture(missingRow), 'switch differences'))
      .toThrow(/switch differences differs at line/)
  })

  it('rejects a one-byte difference in the expected settings', () => {
    const rendered = readFixture(outDir, 'baseline.json')
    const bad = rendered.replace('fullscreen', 'fullscreem')
    expect(bad === rendered).toBe(false)
    expect(() => assertFixture(rendered, bad, 'init baseline')).toThrow(/init baseline differs at line/)
  })
})
