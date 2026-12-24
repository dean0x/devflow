import { strict as assert } from 'node:assert'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './helpers.js'
import {
  createSandbox, lineDiff, readTree, removeSandbox, runCli, runCliOk, sandboxChildEnv,
  type Sandbox, type TreeState,
} from './install-snapshot-helpers.js'
import { FENCE_INIT_ARGS, FENCE_ROWS, rowName } from './write-set-fence-rows.js'

export const SETTINGS_FIXTURE_DIR = join(ROOT, 'tests', 'fixtures', 'settings-bytes')
const ASSET_DIRS = {
  agents: '.claude/agents',
  commands: '.claude/commands',
  skills: '.claude/skills',
  rules: '.claude/rules',
  scripts: '.devflow/scripts',
} as const
const ASSET_KINDS = Object.keys(ASSET_DIRS) as (keyof typeof ASSET_DIRS)[]
type ByKind<T> = Readonly<Partial<Record<keyof typeof ASSET_DIRS, T>>>
type AssetChange = `added ${string}` | `removed ${string}`

export interface SettingsAdapterFixtures {
  readonly baseline: {
    readonly init: readonly string[]
    /** Join with LF to recover the normalized settings bytes, including any final LF. */
    readonly settings: readonly string[]
    readonly assets: ByKind<readonly string[]>
  }
  readonly toggles: Readonly<Record<string, {
    readonly settings: readonly string[]
    readonly assets: ByKind<readonly AssetChange[]>
  }>>
}

function captureSettings(sb: Sandbox): string {
  const file = join(sb.home, '.claude', 'settings.json')
  let text = readFileSync(file, 'utf8')
  // Only statusLine.command and hooks.*[].hooks[].command carry a variable value:
  // the sandbox HOME prefix (logical or physical). Do not reserialize settings.
  // There is no clock, platform name or package version field in these settings.
  for (const home of new Set([sb.home, realpathSync(sb.home)])) {
    const prefix = JSON.stringify(`${home}/.devflow/scripts/`).slice(1, -1)
    text = text.replaceAll(`"command": "${prefix}`, '"command": "<HOME>/.devflow/scripts/')
  }
  return text
}

function captureAssets(sb: Sandbox): ByKind<TreeState> {
  return Object.fromEntries(ASSET_KINDS.map(kind => [kind, new Map(
    [...readTree(join(sb.home, ASSET_DIRS[kind]), () => false, false)]
      .filter(([, entry]) => entry.kind !== 'dir')
      .map(([rel, entry]) => [`${ASSET_DIRS[kind]}/${rel}`, entry]),
  )]))
}

function assetDiff(before: TreeState, after: TreeState): AssetChange[] {
  return [
    ...[...after.keys()].filter(rel => !before.has(rel)).map(rel => `added ${rel}` as const),
    ...[...before.keys()].filter(rel => !after.has(rel)).map(rel => `removed ${rel}` as const),
  ]
}

function diffAssets(before: ByKind<TreeState>, after: ByKind<TreeState>): ByKind<readonly AssetChange[]> {
  return Object.fromEntries(ASSET_KINDS.flatMap(kind => {
    const first = before[kind]
    const last = after[kind]
    assert.ok(first && last, `missing asset kind: ${kind}`)
    const changes = assetDiff(first, last)
    return changes.length > 0 ? [[kind, changes]] : []
  }))
}

/** Use the fence order and seeds. Every result is a difference from init, not from the previous row. */
export function captureSettingsAdapterFixtures(): SettingsAdapterFixtures {
  const sb = createSandbox()
  try {
    assert.equal(sandboxChildEnv(sb).HOME, sb.home)
    runCliOk(sb, FENCE_INIT_ARGS)
    const settings = captureSettings(sb)
    const assets = captureAssets(sb)
    assert.ok(settings.length > 0, 'init must write Claude settings')
    const settingsLines = settings.split('\n')
    const baseline = {
      init: FENCE_INIT_ARGS,
      settings: settingsLines,
      assets: Object.fromEntries(ASSET_KINDS.map(kind => {
        const tree = assets[kind]
        assert.ok(tree && tree.size > 0, `init must install ${kind}`)
        return [kind, [...tree.keys()]]
      })),
    }
    const toggles: Record<string, SettingsAdapterFixtures['toggles'][string]> = {}
    for (const row of FENCE_ROWS) {
      const name = rowName(row)
      assert.ok(!Object.hasOwn(toggles, name), `duplicate fence row: ${name}`)
      row.seed?.(sb)
      const run = runCli(sb, row.args)
      assert.equal(run.status, row.exitCode ?? 0, `${name}: ${run.output}`)
      const after = captureAssets(sb)
      const afterSettings = captureSettings(sb)
      toggles[name] = {
        settings: afterSettings === settings ? [] : lineDiff(settingsLines, afterSettings.split('\n')),
        assets: diffAssets(assets, after),
      }
    }
    return { baseline, toggles }
  } finally {
    removeSandbox(sb)
  }
}

export const renderFixture = (data: unknown): string => `${JSON.stringify(data, null, 2)}\n`

export function writeSettingsAdapterFixtures(outDir: string): readonly string[] {
  const { baseline, toggles } = captureSettingsAdapterFixtures()
  mkdirSync(outDir, { recursive: true })
  return Object.entries({ 'baseline.json': baseline, 'toggle-diffs.json': toggles }).map(([name, data]) => {
    const file = join(outDir, name)
    writeFileSync(file, renderFixture(data))
    return file
  })
}
