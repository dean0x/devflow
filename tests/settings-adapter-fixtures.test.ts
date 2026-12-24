import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  captureSettingsAdapterFixtures, renderFixture, SETTINGS_FIXTURE_DIR, type SettingsAdapterFixtures,
} from './settings-adapter-fixture-helpers.js'

function assertFixture(actual: string, expected: string, label: string): void {
  const lines = actual.split('\n')
  const wanted = expected.split('\n')
  const first = lines.findIndex((line, index) => line !== wanted[index])
  const index = first >= 0 ? first : Math.min(lines.length, wanted.length)
  assert.ok(first < 0 && lines.length === wanted.length,
    `${label} differs at line ${index + 1}: expected ${wanted[index]}, got ${lines[index]}`)
}

const readFixture = (name: string): string => readFileSync(join(SETTINGS_FIXTURE_DIR, name), 'utf8')

describe('settings adapter fixtures', () => {
  let actual: SettingsAdapterFixtures

  beforeAll(() => {
    actual = captureSettingsAdapterFixtures()
  }, 120_000)

  it('matches the init settings bytes and asset paths', () => {
    assertFixture(renderFixture(actual.baseline), readFixture('baseline.json'), 'init baseline')
  })

  it('matches the settings and asset path difference for every fence row', () => {
    assertFixture(renderFixture(actual.toggles), readFixture('toggle-diffs.json'), 'switch differences')
  })

  it('rejects a fixture with a missing fence row', () => {
    const missingRow = Object.fromEntries(Object.entries(actual.toggles).slice(1))
    expect(() => assertFixture(renderFixture(actual.toggles), renderFixture(missingRow), 'switch differences'))
      .toThrow(/switch differences differs at line/)
  })

  it('rejects a one-byte difference in the expected settings', () => {
    const rendered = renderFixture(actual.baseline)
    const bad = rendered.replace('fullscreen', 'fullscreem')
    expect(bad === rendered).toBe(false)
    expect(() => assertFixture(rendered, bad, 'init baseline')).toThrow(/init baseline differs at line/)
  })
})
