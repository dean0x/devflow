import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ROOT } from './helpers.js'
import * as snapshots from './install-snapshot-helpers.js'
import { assetDiff, renderFixture, SETTINGS_FIXTURE_DIR, writeSettingsAdapterFixtures } from './settings-adapter-fixture-helpers.js'

const GENERATOR_TIMEOUT_MS = 120_000
const FIXTURE_NAMES = ['baseline.json', 'toggle-diffs.json'] as const

function assertFixture(actual: string, expected: string, label: string): void {
  const lines = actual.split('\n')
  const wanted = expected.split('\n')
  const first = lines.findIndex((line, index) => line !== wanted[index])
  const index = first >= 0 ? first : Math.min(lines.length, wanted.length)
  assert.ok(first < 0 && lines.length === wanted.length,
    `${label} differs at line ${index + 1}: expected ${wanted[index]}, got ${lines[index]}`)
}

const readFixture = (dir: string, name: string): string => readFileSync(join(dir, name), 'utf8')

function runGenerator(outDir: string): void {
  const result = spawnSync(
    join(ROOT, 'node_modules', '.bin', 'tsx'),
    ['scripts/update-golden.ts', 'settings-adapter', '--out-dir', outDir],
    { cwd: ROOT, encoding: 'utf8', timeout: GENERATOR_TIMEOUT_MS },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
}

function snapshotCommittedFixture(name: string): { file: string; bytes: Buffer; mtimeMs: number } {
  const file = join(SETTINGS_FIXTURE_DIR, name)
  return { file, bytes: readFileSync(file), mtimeMs: statSync(file).mtimeMs }
}

it('reports an asset byte change at the same path', () => {
  const before = new Map([['a.cjs', Buffer.from('1')]])
  const after = new Map([['a.cjs', Buffer.from('2')]])
  expect(assetDiff(before, after)).toEqual(['changed a.cjs'])
})

describe('settings adapter fixtures', () => {
  let outDir: string

  beforeAll(() => {
    outDir = mkdtempSync(join(tmpdir(), 'devflow-settings-fixtures-'))
    const otherFile = join(outDir, 'other.json')
    writeFileSync(otherFile, '{}')
    symlinkSync(otherFile, join(outDir, 'baseline.json'))
    const committed = FIXTURE_NAMES.map(snapshotCommittedFixture)
    runGenerator(outDir)
    for (const { file, bytes, mtimeMs } of committed) {
      assert.ok(readFileSync(file).equals(bytes), `${file}: committed fixture bytes changed`)
      assert.equal(statSync(file).mtimeMs, mtimeMs, `${file}: committed fixture was rewritten`)
    }
  }, GENERATOR_TIMEOUT_MS + 5_000)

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
