import { strict as assert } from 'node:assert'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicExclusive } from '../src/core/fs-atomic.js'
import { ROOT } from './helpers.js'
import {
  createSandbox, lineDiff, readTree, removeSandbox, runCli, runCliOk, sandboxChildEnv,
  type Sandbox,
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
type AssetBytes = ReadonlyMap<string, Buffer>
type AssetChange = `${'added' | 'removed' | 'changed'} ${string}`

interface SettingsAdapterFixtures {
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

function captureAssets(sb: Sandbox): ByKind<AssetBytes> {
  return Object.fromEntries(ASSET_KINDS.map(kind => {
    const assets = new Map<string, Buffer>()
    for (const [rel, entry] of readTree(join(sb.home, ASSET_DIRS[kind]), () => false, true)) {
      if (entry.kind === 'dir') continue
      assert.ok(entry.content, `missing bytes for ${kind}: ${rel}`)
      assets.set(`${ASSET_DIRS[kind]}/${rel}`, entry.content)
    }
    return [kind, assets]
  }))
}

export function assetDiff(before: AssetBytes, after: AssetBytes): AssetChange[] {
  // Both captures use the same sandbox. Asset bytes need no normalization.
  const added: AssetChange[] = []
  const changed: AssetChange[] = []
  for (const [rel, bytes] of after) {
    const original = before.get(rel)
    if (!original) added.push(`added ${rel}`)
    else if (!original.equals(bytes)) changed.push(`changed ${rel}`)
  }
  const removed = [...before.keys()].filter(rel => !after.has(rel)).map(rel => `removed ${rel}` as const)
  return [...added, ...removed, ...changed]
}

function diffAssets(before: ByKind<AssetBytes>, after: ByKind<AssetBytes>): ByKind<readonly AssetChange[]> {
  return Object.fromEntries(ASSET_KINDS.flatMap(kind => {
    const first = before[kind]
    const last = after[kind]
    assert.ok(first && last, `missing asset kind: ${kind}`)
    const changes = assetDiff(first, last)
    return changes.length > 0 ? [[kind, changes]] : []
  }))
}

/** Use the fence order and seeds. Every result is a difference from init, not from the previous row. */
function captureSettingsAdapterFixtures(): SettingsAdapterFixtures {
  assert.ok(FENCE_ROWS.length > 0, 'the write-set fence must have rows')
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

/** Capture and render both files before any output. Replace each file without a write through a link. */
export async function writeSettingsAdapterFixtures(outDir: string): Promise<readonly string[]> {
  const { baseline, toggles } = captureSettingsAdapterFixtures()
  const files = [
    [join(outDir, 'baseline.json'), renderFixture(baseline)],
    [join(outDir, 'toggle-diffs.json'), renderFixture(toggles)],
  ] as const
  mkdirSync(outDir, { recursive: true })
  for (const [file, data] of files) await writeFileAtomicExclusive(file, data)
  return files.map(([file]) => file)
}
