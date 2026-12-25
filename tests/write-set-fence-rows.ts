import { ok } from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { loadArchiveConsent } from '../src/core/archive-consent.js'
import type { Sandbox } from './install-snapshot-helpers.js'

export const FENCE_INIT_ARGS = ['init', '--recommended', '--security', 'user', '--ambient', '--curation'] as const

/** One allowlist entry for the built prompt-variant roster. */
export const PROMPT_VARIANT_SURFACE = '<PROMPT-VARIANT-SURFACE>'

export interface FenceRow {
  readonly args: readonly string[]
  /**
   * The paths the command may change, as `<HOME>/…`, `<REPO>/…` or `<SANDBOX>/…`.
   * An entry ending in `/**` admits that path and everything under it.
   * {@link PROMPT_VARIANT_SURFACE} admits the prompt-variant roster (see there).
   * Any other entry admits exactly that path.
   */
  readonly allow: readonly string[]
  /** The row must change at least one path (the non-vacuity check). */
  readonly mustWrite: boolean
  /** State the row needs before its before-walk, e.g. a queue to clear. */
  readonly seed?: (sb: Sandbox) => void
  /** Names the row apart from another row with the same args. */
  readonly label?: string
  /** The exit status the row expects; 0 when absent. A rejected `--set` value exits 1. */
  readonly exitCode?: number
}

export const SETTINGS = '<HOME>/.claude/settings.json'
export const MANIFEST = '<HOME>/.devflow/manifest.json'
const HUD_CONFIG = '<HOME>/.devflow/hud.json'
export const RULES_DIR = '<HOME>/.claude/rules/devflow/**'
const COMPLIANCE_RULE = '<HOME>/.claude/rules/devflow/compliance.md'
const COMPLIANCE_SKILL = '<HOME>/.claude/skills/devflow:compliance/SKILL.md'
const TRACKER_SENTINEL = '<HOME>/.devflow/.tracker.enabled'
const SKILL_SHADOWS = '<HOME>/.devflow/skills/**'
const AGENT_MODELS = '<HOME>/.devflow/agent-models.json'
const PROVIDER_OVERRIDES = '<HOME>/.devflow/proxy-providers.json'
const REPO_MEMORY = '<REPO>/.devflow/memory/**'
const REPO_CURATION = '<REPO>/.devflow/curation/**'
const ARCHIVE_CONSENT = '<HOME>/.devflow/archive/consent.json'

export const NONE: readonly string[] = []

function seedFile(sb: Sandbox, rel: string, content: string): void {
  const abs = path.join(sb.repo, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content)
}

const seedMemoryQueue = (sb: Sandbox): void =>
  seedFile(sb, '.devflow/memory/.pending-turns.jsonl', `${JSON.stringify({ role: 'user', content: 'fence', ts: 1 })}\n`)

const seedCurationState = (sb: Sandbox): void => {
  seedFile(sb, '.devflow/curation/decisions-log.jsonl', `${JSON.stringify({ id: 'obs_fence', type: 'decision' })}\n`)
  seedFile(sb, '.devflow/curation/.pending-turns.jsonl', `${JSON.stringify({ role: 'user', content: 'fence', ts: 1 })}\n`)
}

/** The fenced entry: a v2 pitfall, retired, with the observation it projects. */
const FENCE_ENTRY = 'PF-001'
const FENCE_CONTENT = {
  type: 'pitfall',
  title: 'Fenced entry',
  rule: 'A curation command writes only inside the curation directory.',
  why: 'A write anywhere else is a write nothing reads back.',
  scope: ['area:fence'],
  provenance: 'write-set fence',
}

/** A retired entry and its observation, for --restore to bring back; --list and --show then read what it left. */
const seedRetiredEntry = (sb: Sandbox): void => {
  seedFile(sb, '.devflow/curation/decisions-log.jsonl', `${JSON.stringify({
    schema: 2, id: 'obs_fence_entry', ...FENCE_CONTENT,
    observations: 1, first_seen: '2026-01-01T00:00:00.000Z', last_seen: '2026-01-01T00:00:00.000Z',
  })}\n`)
  seedFile(sb, '.devflow/curation/decisions-ledger.jsonl', `${JSON.stringify({
    schema: 2, id: 'obs_fence_entry', type: 'pitfall', anchor_id: FENCE_ENTRY, decisions_status: 'Retired',
    title: FENCE_CONTENT.title, rule: FENCE_CONTENT.rule, why: FENCE_CONTENT.why, scope: FENCE_CONTENT.scope,
    provenance: FENCE_CONTENT.provenance, date: '2026-01-01', status_note: 'fence', retired_on: '2026-01-02',
  })}\n`)
}

function rewriteHomeJson(sb: Sandbox, rel: string, edit: (json: Record<string, unknown>) => void): void {
  const abs = path.join(sb.home, rel)
  const json = JSON.parse(readFileSync(abs, 'utf-8')) as Record<string, unknown>
  edit(json)
  writeFileSync(abs, `${JSON.stringify(json, null, 2)}\n`)
}

/** The stored machine gate level a repeat `gates --set lean` finds, so the row does not depend on the row before it. */
const seedGateLevelLean = (sb: Sandbox): void => {
  rewriteHomeJson(sb, '.devflow/manifest.json', manifest => {
    (manifest.features as Record<string, unknown>).gateLevel = 'lean'
  })
}

/**
 * The state `init --security none` leaves in HOME: no deny list in the user
 * settings and `none` in the manifest. Seeded rather than installed because
 * `init --security none` also strips the Devflow deny list from the platform
 * managed-settings file, an absolute system path the sandbox cannot redirect.
 */
const seedNoDenyList = (sb: Sandbox): void => {
  rewriteHomeJson(sb, '.claude/settings.json', settings => {
    const permissions = settings.permissions as Record<string, unknown> | undefined
    // Non-vacuity: init's `--security user` really installed the list being removed.
    const deny = permissions?.deny
    ok(Array.isArray(deny) && deny.length > 0, 'init must install a user deny list')
    if (permissions) delete permissions.deny
  })
  rewriteHomeJson(sb, '.devflow/manifest.json', manifest => {
    (manifest.features as Record<string, unknown>).security = 'none'
  })
}

/**
 * One row per toggle action, in run order. Each enable/disable (and set) pair
 * leaves the install where it found it.
 */
export const FENCE_ROWS: readonly FenceRow[] = [
  { args: ['memory', '--enable'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['memory', '--disable'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['memory', '--clear'], allow: [REPO_MEMORY], mustWrite: true, seed: seedMemoryQueue },
  { args: ['memory', '--status'], allow: NONE, mustWrite: false },

  { args: ['curation', '--disable'], allow: [MANIFEST, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['curation', '--enable'], allow: [MANIFEST, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['curation', '--restore', FENCE_ENTRY], allow: [REPO_CURATION], mustWrite: true, seed: seedRetiredEntry },
  { args: ['curation', '--list'], allow: NONE, mustWrite: false },
  { args: ['curation', '--show', FENCE_ENTRY], allow: NONE, mustWrite: false },
  { args: ['curation', '--clear'], allow: [REPO_CURATION], mustWrite: true, seed: seedCurationState },
  { args: ['curation', '--reset'], allow: [REPO_CURATION], mustWrite: true, seed: seedCurationState },
  // The reset above left no curation directory: a reset with nothing to reset writes nothing.
  { args: ['curation', '--reset'], allow: NONE, mustWrite: false, label: 'with no curation data' },
  { args: ['curation', '--status'], allow: NONE, mustWrite: false },

  { args: ['knowledge', '--disable'], allow: [MANIFEST], mustWrite: true },
  { args: ['knowledge', '--enable'], allow: [MANIFEST], mustWrite: true },
  { args: ['knowledge', '--status'], allow: NONE, mustWrite: false },

  { args: ['ambient', '--disable'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['ambient', '--enable'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['ambient', '--status'], allow: NONE, mustWrite: false },

  { args: ['hud', '--disable'], allow: [SETTINGS, HUD_CONFIG, MANIFEST], mustWrite: true },
  { args: ['hud', '--enable'], allow: [SETTINGS, HUD_CONFIG, MANIFEST], mustWrite: true },
  { args: ['hud', '--detail'], allow: [HUD_CONFIG], mustWrite: true },
  { args: ['hud', '--no-detail'], allow: [HUD_CONFIG], mustWrite: true },
  { args: ['hud', '--status'], allow: NONE, mustWrite: false },

  { args: ['rules', '--disable'], allow: [RULES_DIR, MANIFEST], mustWrite: true },
  { args: ['rules', '--enable'], allow: [RULES_DIR, MANIFEST], mustWrite: true },
  { args: ['rules', '--status'], allow: NONE, mustWrite: false },

  { args: ['tracker', '--set', 'jira'], allow: [MANIFEST, TRACKER_SENTINEL], mustWrite: true },
  { args: ['tracker', '--set', 'github'], allow: [MANIFEST, TRACKER_SENTINEL], mustWrite: true },
  { args: ['tracker', '--status'], allow: NONE, mustWrite: false },

  // Every compliance action also converges the installed prompts of the compliance-armed hosts (the posting
  // steps), so it may write them through the shared prompt-variant surface, which counts once.
  { args: ['compliance', '--set', 'hipaa'], allow: [MANIFEST, COMPLIANCE_RULE, COMPLIANCE_SKILL, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['compliance', '--set', ''], allow: [MANIFEST, COMPLIANCE_RULE, COMPLIANCE_SKILL, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['compliance', '--disable'], allow: [MANIFEST, COMPLIANCE_RULE, COMPLIANCE_SKILL, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['compliance', '--enable'], allow: [MANIFEST, COMPLIANCE_RULE, COMPLIANCE_SKILL, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['compliance', '--disable'], allow: [MANIFEST, COMPLIANCE_RULE, COMPLIANCE_SKILL, PROMPT_VARIANT_SURFACE], mustWrite: true, label: 'after --enable' },
  { args: ['compliance', '--status'], allow: NONE, mustWrite: false },

  // The one rule file the converge writes (rules/devflow/behavior.md) sits under RULES_DIR; the entry already
  // counts once, so the allowlist footprint (write-fence-allowlist-size) does not move.
  { args: ['behavior', '--enable'], allow: [MANIFEST, RULES_DIR], mustWrite: true },
  { args: ['behavior', '--disable'], allow: [MANIFEST, RULES_DIR], mustWrite: true },
  { args: ['behavior', '--status'], allow: NONE, mustWrite: false },

  // The tdd switch converges the Code agent and its gated skill through the same prompt-variant surface.
  { args: ['tdd', '--disable'], allow: [MANIFEST, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['tdd', '--enable'], allow: [MANIFEST, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['tdd', '--status'], allow: NONE, mustWrite: false },

  { args: ['design', '--enable'], allow: [MANIFEST, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['design', '--disable'], allow: [MANIFEST, PROMPT_VARIANT_SURFACE], mustWrite: true },
  { args: ['design', '--status'], allow: NONE, mustWrite: false },

  // Already installed by init's `--security user`: re-enabling may restamp the manifest only.
  { args: ['security', '--enable', '--user'], allow: [SETTINGS, MANIFEST], mustWrite: false },
  // From no deny list: enabling installs it in the user settings and records `user`.
  { args: ['security', '--enable', '--user'], allow: [SETTINGS, MANIFEST], mustWrite: true, seed: seedNoDenyList, label: 'from no deny list' },
  { args: ['security', '--status'], allow: NONE, mustWrite: false },

  { args: ['flags', '--disable', 'tui'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['flags', '--enable', 'tui'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['flags', '--set', 'max-concurrent-subagents=4'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['flags', '--unset', 'max-concurrent-subagents'], allow: [SETTINGS, MANIFEST], mustWrite: true },
  { args: ['flags', '--status'], allow: NONE, mustWrite: false },
  { args: ['flags', '--list'], allow: NONE, mustWrite: false },
  {
    args: ['flags', '--enable', 'code-mode'], allow: NONE, mustWrite: false, exitCode: 1,
    seed: sb => writeFileSync(path.join(sb.home, '.devflow', 'proxy.json'), '{"enabled":true}\n'),
  },
  {
    args: ['proxy', '--enable'], allow: NONE, mustWrite: false, exitCode: 1,
    seed: sb => {
      writeFileSync(path.join(sb.home, '.devflow', 'proxy.json'), '{"enabled":false}\n')
      rewriteHomeJson(sb, '.devflow/manifest.json', manifest => {
        ((manifest.features as Record<string, unknown>).flags as Record<string, unknown>)['code-mode'] = true
      })
    },
  },
  {
    args: ['flags', '--disable', 'code-mode'], allow: [SETTINGS, MANIFEST], mustWrite: true,
    seed: sb => {
      rewriteHomeJson(sb, '.claude/settings.json', settings => {
        (settings.env as Record<string, unknown>).CLAUDE_CODE_EXPERIMENTAL_CODE_MODE = '1'
      })
      rewriteHomeJson(sb, '.devflow/manifest.json', manifest => {
        ((manifest.features as Record<string, unknown>).flags as Record<string, unknown>)['code-mode'] = true
      })
    },
  },

  { args: ['debug', '--enable'], allow: [SETTINGS], mustWrite: true },
  { args: ['debug', '--disable'], allow: [SETTINGS], mustWrite: true },
  { args: ['debug', '--status'], allow: NONE, mustWrite: false },

  { args: ['skills', 'shadow', 'testing'], allow: [SKILL_SHADOWS], mustWrite: true },
  { args: ['skills', 'unshadow', 'testing'], allow: [SKILL_SHADOWS], mustWrite: true },
  { args: ['skills', 'list'], allow: NONE, mustWrite: false },

  {
    args: ['agents', '--set', 'code', '--model', 'sonnet'], allow: [AGENT_MODELS], mustWrite: true,
    seed: sb => seedFile(sb, '.devflow/proxy-routing.json', '{"authFallbacks":{"cursor:sample":"sonnet"},"hints":{"notEnabled":"Example."}}\n'),
  },
  {
    args: ['agents', '--set', 'code', '--fallback', 'sol'], allow: [AGENT_MODELS], mustWrite: true,
    seed: sb => seedFile(sb, '.devflow/proxy-routing.json', '{"modelRedirects":{"opus":{"target":"user-route"}}}\n'),
  },
  {
    args: ['agents', '--reset', '--yes'], allow: [AGENT_MODELS], mustWrite: true,
    seed: sb => {
      seedFile(sb, '.devflow/agent-models.json', '{"version":1,"agents":{"code":{"fallback":["sol"]}}}\n')
      seedFile(sb, '.devflow/proxy-routing.json', '{"modelRedirects":{"opus":{"target":"user-route"}}}\n')
    },
  },
  { args: ['agents', '--list'], allow: NONE, mustWrite: false },

  // The tree diff counts files that remain after the command, not its lock or doctor marker.
  { args: ['proxy', '--provider', 'kimi', '--off'], allow: [PROVIDER_OVERRIDES], mustWrite: true },
  { args: ['proxy', '--provider', 'gemini', '--on'], allow: NONE, mustWrite: false, exitCode: 1 },
  { args: ['proxy', '--provider', 'gemini', '--auto'], allow: NONE, mustWrite: false, exitCode: 1 },
  { args: ['proxy', '--provider', 'gemini', '--off'], allow: NONE, mustWrite: false, exitCode: 1 },
  { args: ['proxy', '--provider', 'gemini'], allow: NONE, mustWrite: false, exitCode: 1 },
  { args: ['proxy', '--provider', 'together', '--on'], allow: NONE, mustWrite: false, exitCode: 1 },
  { args: ['proxy', '--status'], allow: NONE, mustWrite: false },
  { args: ['safe-delete', '--status'], allow: NONE, mustWrite: false },

  // Of the fenced commands, only `gates --set` writes the machine gate level (init, unfenced, also sets it), and only
  // in the manifest. No command removes the key but `init --reset`, so these rows come last and leave the stored
  // `lean` in place for no row to depend on.
  { args: ['gates', '--set', 'lean'], allow: [MANIFEST], mustWrite: true },
  { args: ['gates', '--set', 'lean'], allow: NONE, mustWrite: false, seed: seedGateLevelLean, label: 'repeat' },
  // A rejected level writes nothing and exits 1.
  { args: ['gates', '--set', 'Lean'], allow: NONE, mustWrite: false, exitCode: 1, label: 'wrong case' },
  { args: ['gates', '--set', 'lean '], allow: NONE, mustWrite: false, exitCode: 1, label: 'trailing space' },
  { args: ['gates', '--set', ''], allow: NONE, mustWrite: false, exitCode: 1, label: 'empty value' },
  { args: ['gates', '--set'], allow: NONE, mustWrite: false, exitCode: 1, label: 'no value' },
  { args: ['gates', '--status', '--set', 'full'], allow: NONE, mustWrite: false, label: 'status wins' },
  { args: ['gates', '--status'], allow: NONE, mustWrite: false },
  { args: ['gates'], allow: NONE, mustWrite: false, label: 'usage' },
  { args: ['archive', '--status'], allow: NONE, mustWrite: false },
  {
    args: ['archive', '--disable'], allow: [ARCHIVE_CONSENT], mustWrite: true,
    seed: (sb) => {
      const loaded = loadArchiveConsent()
      if (!loaded.ok) throw new Error('Could not load the archive consent writer.')
      const dir = path.join(sb.home, '.devflow')
      mkdirSync(dir, { recursive: true })
      ok(loaded.value.machineYes(dir, '1.2.3').ok, 'the seed must turn the archive on')
    },
  },
]

export const rowName = (row: FenceRow): string =>
  `devflow ${row.args.map(a => (a === '' ? '""' : a)).join(' ')}${row.label ? ` (${row.label})` : ''}`
