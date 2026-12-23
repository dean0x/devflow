/**
 * Write-set fence (#406 item 19; audit appendix 09-tests.md, strategy item 3).
 *
 * D-WRITE-SET-FENCE: every CLI toggle — each `--enable`, `--disable` and `--set`
 * a command defines, plus the state-clearing and read-only actions beside them —
 * runs once, in table order, against one sandbox installed by the BUILT CLI
 * (`init --recommended --security user`; `npm run build` first). Around each run
 * the whole sandbox is walked with contents (HOME, the repo, its subdirectory and
 * worktree, the non-git dir, TMPDIR, the fake `claude`'s call log; `.git` is not
 * walked), and every path the run added, modified or removed must fall inside that
 * row's declared allowlist. A write outside it fails with the path named. A row
 * marked `mustWrite` must also change something, so a toggle that silently
 * stopped writing fails too, and the table leaves every toggle flipped
 * back to its installed state, so each row starts from a known one.
 *
 * D-LEARNING-VARIANT-FENCE: The curation, compliance, tdd and design switches
 * converge the installed prompt variants (D-LEARNING-VARIANT-INSTALL). Their rows
 * allow the manifest, the compliance rule and skill where the row writes them, and
 * one shared surface. The surface covers the built prompt roster, gated skill
 * directories, and the git references the compliance switch moves. The fence checks
 * prompt and reference paths file by file, so writes outside the roster still fail.
 * {@link PROMPT_VARIANT_SURFACE} counts once toward the footprint ceiling.
 *
 * Coverage is held to the CLI's own definitions, not to this table: every
 * top-level command in `devflow --help` has a row or a reason in UNFENCED_COMMANDS,
 * and every `--enable` / `--disable` / `--set` option a command defines has a row
 * or a reason in UNFENCED_ACTIONS. Every spawn runs under `sandboxEnv`'s temp HOME;
 * no row reaches a real `claude` (the sandbox's fake records any call) or a
 * real `gh` (the sandbox's fake fails like an unauthenticated one and writes nothing).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import * as path from 'path'
import type { Command } from 'commander'
import { requireBuiltCli, ROOT } from './helpers.js'
import {
  SUBPROCESS_TIMEOUT_MS, createSandbox, diffTree, excludeGit, readTree, removeSandbox, resolveOnPath, runCli,
  runCliOk, sandboxChildEnv, type Sandbox,
} from './install-snapshot-helpers.js'
import { bothOffDir, complianceOffDir, curationOffDir, variantOffDir } from '../src/core/assets.js'
import { COMPLIANCE_OFF_REMOVED_SKILL_FILES } from '../src/core/compliance-off-files.js'
import { generatedReferenceManifest, SKILL_REFS_SKILL_NAME } from '../src/core/mds-variants.js'
import { CURATION_GATED_AGENTS, CURATION_GATED_SKILLS, TDD_GATED_SKILLS, prefixSkillName } from '../src/core/plugins.js'
import { initCommand } from '../src/cli/commands/init.js'
import { uninstallCommand } from '../src/cli/commands/uninstall.js'
import { ambientCommand } from '../src/cli/commands/ambient.js'
import { memoryCommand } from '../src/cli/commands/memory.js'
import { skillsCommand } from '../src/cli/commands/skills.js'
import { hudCommand } from '../src/cli/commands/hud.js'
import { flagsCommand } from '../src/cli/commands/flags.js'
import { knowledgeCommand } from '../src/cli/commands/knowledge/index.js'
import { curationCommand } from '../src/cli/commands/curation.js'
import { rulesCommand } from '../src/cli/commands/rules.js'
import { debugCommand } from '../src/cli/commands/debug.js'
import { securityCommand } from '../src/cli/commands/security.js'
import { safeDeleteCommand } from '../src/cli/commands/safe-delete.js'
import { proxyCommand } from '../src/cli/commands/proxy.js'
import { agentsCommand } from '../src/cli/commands/agents.js'
import { complianceCommand } from '../src/cli/commands/compliance.js'
import { trackerCommand } from '../src/cli/commands/tracker.js'
import { behaviorCommand } from '../src/cli/commands/behavior.js'
import { tddCommand } from '../src/cli/commands/tdd.js'
import { createDesignCommand } from '../src/cli/commands/design.js'
import { gatesCommand } from '../src/cli/commands/gates.js'
import { archiveCommand } from '../src/cli/commands/archive.js'
import { loadArchiveConsent } from '../src/core/archive-consent.js'

const CLI = requireBuiltCli()

// ── The fence table ─────────────────────────────────────────────────────────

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

const SETTINGS = '<HOME>/.claude/settings.json'
const MANIFEST = '<HOME>/.devflow/manifest.json'
const HUD_CONFIG = '<HOME>/.devflow/hud.json'
const RULES_DIR = '<HOME>/.claude/rules/devflow/**'
const COMPLIANCE_RULE = '<HOME>/.claude/rules/devflow/compliance.md'
const COMPLIANCE_SKILL = '<HOME>/.claude/skills/devflow:compliance/SKILL.md'
const TRACKER_SENTINEL = '<HOME>/.devflow/.tracker.enabled'
const SKILL_SHADOWS = '<HOME>/.devflow/skills/**'
const AGENT_MODELS = '<HOME>/.devflow/agent-models.json'
const PROVIDER_OVERRIDES = '<HOME>/.devflow/proxy-providers.json'
const REPO_MEMORY = '<REPO>/.devflow/memory/**'
const REPO_CURATION = '<REPO>/.devflow/curation/**'
const ARCHIVE_CONSENT = '<HOME>/.devflow/archive/consent.json'

const NONE: readonly string[] = []

/** The prompt kinds the variant converge rewrites, installed at `<HOME>/.claude/<kind>/devflow/<file>`. */
const PROMPT_VARIANT_KINDS = ['commands', 'agents'] as const

/** The directory of each off tree the converge reads its roster from, by kind. */
const OFF_TREE_DIRS: ReadonlyArray<(kind: (typeof PROMPT_VARIANT_KINDS)[number]) => string> = [
  kind => curationOffDir(kind),
  kind => complianceOffDir(kind),
  kind => bothOffDir(kind),
  // Every prompt with a design arm has a file here. Combined design trees hold subsets.
  kind => variantOffDir('design-off', kind),
]

/**
 * The tdd trees that hold files, agents only: the Code agent (curation arm, no compliance
 * arm) and Triage (curation and compliance arms) are the hosts with tdd arms, so all four
 * tdd trees hold an agent.
 */
const TDD_AGENT_TREE_DIRS: readonly string[] = [
  variantOffDir('tdd-off', 'agents'),
  variantOffDir('curation-tdd-off', 'agents'),
  variantOffDir('compliance-tdd-off', 'agents'),
  variantOffDir('curation-compliance-tdd-off', 'agents'),
]

/** The installed path of every `.md` file in one off tree directory; an absent directory throws. */
function offTreeFiles(dir: string, kind: (typeof PROMPT_VARIANT_KINDS)[number]): string[] {
  let names: string[]
  try {
    names = readdirSync(dir).filter(name => name.endsWith('.md')).sort()
  } catch (err) {
    throw new Error(`the prompt-variant roster is unreadable (${dir}) — run \`npm run build:mds\`: ${String(err)}`)
  }
  return names.map(name => `<HOME>/.claude/${kind}/devflow/${name}`)
}

/**
 * The surfaces a variant toggle's converge may write (D-LEARNING-VARIANT-FENCE): each
 * roster file's installed path, each curation-gated agent file and each gated skill directory.
 *
 * The roster is the union of the `.md` files in the off trees, read through the
 * converge's directory helpers. Each host has one installed path, even if files
 * for that host occur in more than one tree.
 * An absent directory throws rather than yielding an empty roster, which would fence
 * the toggle to the manifest and fail every row for a reason that names no cause.
 */
function promptVariantAllow(): string[] {
  const prompts = [
    ...PROMPT_VARIANT_KINDS.flatMap(kind => OFF_TREE_DIRS.flatMap(dirOf => offTreeFiles(dirOf(kind), kind))),
    ...TDD_AGENT_TREE_DIRS.flatMap(dir => offTreeFiles(dir, 'agents')),
    ...CURATION_GATED_AGENTS.map(agent => `<HOME>/.claude/agents/devflow/${agent}.md`),
  ]
  const skills = [...CURATION_GATED_SKILLS, ...TDD_GATED_SKILLS].map(skill => `<HOME>/.claude/skills/${prefixSkillName(skill)}/**`)
  return [...new Set([...prompts, ...skills, ...referenceVariantAllow()])]
}

/**
 * The installed path of every file the compliance switch moves in the skills: each generated
 * git reference (the compliance-on manifest is the union of both states, so it names every file
 * an overlay may write or prune) and each skill file of the removal list. Read from the build and
 * from the one removal constant, file by file, never as a `references/**` subtree, so a stray
 * write to any other reference or skill file still fails the fence.
 */
function referenceVariantAllow(): string[] {
  const generated = generatedReferenceManifest()
    .map(rel => `<HOME>/.claude/skills/${prefixSkillName(SKILL_REFS_SKILL_NAME)}/references/${rel}`)
  const removable = COMPLIANCE_OFF_REMOVED_SKILL_FILES.map(entry => `<HOME>/.claude/skills/${entry}`)
  return [...generated, ...removable]
}

const PROMPT_VARIANT_PATHS: readonly string[] = promptVariantAllow()

/**
 * The prompt-variant surface as ONE allowlist entry. A row names the token; the
 * check expands it to {@link PROMPT_VARIANT_PATHS}, so the surface is matched file
 * by file and counts once in {@link allowlistSize} (D-ALLOWLIST-COUNTING),
 * regardless of the number of rows that use it.
 */
export const PROMPT_VARIANT_SURFACE = '<PROMPT-VARIANT-SURFACE>'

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
    expect(Array.isArray(deny) && deny.length > 0).toBe(true)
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
  { args: ['proxy', '--provider', 'gemini', '--on'], allow: [PROVIDER_OVERRIDES], mustWrite: true },
  { args: ['proxy', '--provider', 'gemini', '--auto'], allow: [PROVIDER_OVERRIDES], mustWrite: true },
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
      expect(loaded.value.machineYes(dir, '1.2.3').ok).toBe(true)
    },
  },
]

/** Top-level commands with no row, and where their writes are held instead. */
export const UNFENCED_COMMANDS: Readonly<Record<string, string>> = {
  init: 'its whole HOME and repo write set is the install-snapshot golden (tests/install-snapshot.test.ts TP-2, TP-5), and its location invariance is tests/init-location-invariance.test.ts',
  uninstall: 'its keep list and removals are the install-snapshot golden\'s uninstall sections (TP-6)',
}

/** Toggle paths without a fence row, each with the reason. */
export const UNFENCED_ACTIONS: Readonly<Record<string, string>> = {
  'security --disable':
    'after stripping the user settings it removes every Devflow deny entry from the platform managed-settings file ' +
    '(getManagedSettingsPath: /Library/Application Support/ClaudeCode or /etc/claude-code), an absolute system path ' +
    'with no seam the sandbox can redirect; on a machine whose managed file carries the deny list, a run would strip ' +
    'that machine\'s protection (or prompt for sudo), and the walk could not see the write anyway',
  'archive --enable': 'the optional archive package performs setup; the archive CLI suite runs its lifecycle with an isolated package',
  'proxy --enable': 'on success it starts the relay process, whose writes outlive the command; the Code Mode refusal has a row',
  'proxy --disable': 'stops the relay process started by --enable',
  'safe-delete --enable': 'writes the shell profile only when the platform trash tool is on PATH, a machine fact the table cannot pin',
  'safe-delete --disable': 'removes what --enable wrote',
}

/** The command objects the CLI registers, for their option definitions. */
const COMMANDS: readonly Command[] = [
  initCommand, uninstallCommand, ambientCommand, memoryCommand, skillsCommand, hudCommand, flagsCommand,
  knowledgeCommand, curationCommand, rulesCommand, debugCommand, securityCommand, safeDeleteCommand,
  proxyCommand, agentsCommand, complianceCommand, trackerCommand, behaviorCommand, gatesCommand, tddCommand, archiveCommand,
  createDesignCommand(ROOT),
]

/** The options that make a command a toggle. */
const TOGGLE_OPTIONS = ['--enable', '--disable', '--set'] as const

// ── The fence check (pure) ──────────────────────────────────────────────────

/** A sandbox-relative walk path as `<HOME>/…`, `<REPO>/…` or `<SANDBOX>/…`. */
export function fencePath(rel: string): string {
  if (rel === 'home' || rel.startsWith('home/')) return `<HOME>${rel.slice('home'.length)}`
  if (rel === 'repo' || rel.startsWith('repo/')) return `<REPO>${rel.slice('repo'.length)}`
  return `<SANDBOX>/${rel}`
}

/** The allowlist with {@link PROMPT_VARIANT_SURFACE} replaced by the paths it stands for. */
function expandAllow(allow: readonly string[]): string[] {
  return allow.flatMap(entry => (entry === PROMPT_VARIANT_SURFACE ? PROMPT_VARIANT_PATHS : [entry]))
}

function allowed(p: string, allow: readonly string[]): boolean {
  return expandAllow(allow).some(entry => {
    if (!entry.endsWith('/**')) return p === entry
    const dir = entry.slice(0, -'/**'.length)
    return p === dir || p.startsWith(`${dir}/`)
  })
}

/** The changed paths outside `allow`, sorted. Empty means the fence holds. */
export function fenceViolations(changed: readonly string[], allow: readonly string[]): string[] {
  return changed.filter(p => !allowed(p, allow)).sort()
}

/**
 * The number of distinct allowlist entries across the table — the fence's footprint.
 *
 * D-ALLOWLIST-COUNTING: counted as declared, before expansion. A roster-derived
 * surface ({@link PROMPT_VARIANT_SURFACE}) is ONE entry, because its members come
 * from the build and not from hand edits: a new arm grows the roster with no one
 * touching this file, so the count measures the paths a person has declared. Every
 * hand-written path is one entry each, so a new hand-written path still moves the
 * count and the ceiling in numeric-floors.json says so out loud.
 */
export function allowlistSize(rows: readonly FenceRow[]): number {
  return new Set(rows.flatMap(r => r.allow)).size
}

const rowName = (row: FenceRow): string =>
  `devflow ${row.args.map(a => (a === '' ? '""' : a)).join(' ')}${row.label ? ` (${row.label})` : ''}`

/** Every test name more than one row would register; a repeat needs a `label`. */
function duplicateRowNames(rows: readonly FenceRow[]): string[] {
  const names = rows.map(rowName)
  return [...new Set(names.filter((name, i) => names.indexOf(name) !== i))]
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('write-set fence check', () => {
  it('names a write outside the allowlist, and admits one inside it', () => {
    const changed = ['<HOME>/.devflow/manifest.json', '<HOME>/.claude/rules/devflow/a.md', '<REPO>/.gitignore']
    expect(fenceViolations(changed, [MANIFEST, RULES_DIR])).toEqual(['<REPO>/.gitignore'])
  })

  it('a subtree entry admits the directory itself and nothing beside it', () => {
    expect(fenceViolations(['<HOME>/.claude/rules/devflow'], [RULES_DIR])).toEqual([])
    expect(fenceViolations(['<HOME>/.claude/rules/devflowx'], [RULES_DIR])).toEqual(['<HOME>/.claude/rules/devflowx'])
  })

  it('maps walk paths to their sandbox tokens', () => {
    expect(fencePath('home/.claude/settings.json')).toBe(SETTINGS)
    expect(fencePath('repo/sub/x')).toBe('<REPO>/sub/x')
    expect(fencePath('fake-claude.calls')).toBe('<SANDBOX>/fake-claude.calls')
    expect(fencePath('wt/.devflow')).toBe('<SANDBOX>/wt/.devflow')
  })
})

describe('write-set fence: the prompt-variant allowlist', () => {
  const ROW_ALLOW = [MANIFEST, PROMPT_VARIANT_SURFACE]
  const roster = (kind: 'commands' | 'agents'): string[] =>
    PROMPT_VARIANT_PATHS.filter(entry => entry.startsWith(`<HOME>/.claude/${kind}/devflow/`))
  const treeFiles = (dir: string): string[] => readdirSync(dir).filter(name => name.endsWith('.md'))

  it('is the off-tree union plus the Curate agent file and the gated skill directories', () => {
    // Non-vacuity: the roster really was read, and carries both kinds.
    expect(roster('commands').length).toBeGreaterThan(0)
    expect(roster('agents').length).toBeGreaterThan(0)
    for (const kind of PROMPT_VARIANT_KINDS) {
      const files = OFF_TREE_DIRS.flatMap(dirOf => treeFiles(dirOf(kind)))
      if (kind === 'agents') files.push('curate.md')
      expect(roster(kind).map(entry => path.posix.basename(entry)).sort()).toEqual([...new Set(files)].sort())
    }
    expect(PROMPT_VARIANT_PATHS).toContain('<HOME>/.claude/skills/devflow:apply-decisions/**')
    expect(PROMPT_VARIANT_PATHS).toContain('<HOME>/.claude/skills/devflow:test-driven-development/**')
    expect(roster('agents')).toContain('<HOME>/.claude/agents/devflow/code.md')
  })

  it('covers the compliance-armed hosts, including the Git agent that no curation tree holds', () => {
    expect(treeFiles(curationOffDir('agents')), 'non-vacuity: the Git agent has no curation arm').not.toContain('git.md')
    expect(treeFiles(complianceOffDir('agents'))).toContain('git.md')
    expect(roster('agents')).toContain('<HOME>/.claude/agents/devflow/git.md')
    for (const name of treeFiles(complianceOffDir('commands'))) {
      expect(roster('commands'), name).toContain(`<HOME>/.claude/commands/devflow/${name}`)
    }
    for (const name of treeFiles(bothOffDir('commands'))) {
      expect(roster('commands'), name).toContain(`<HOME>/.claude/commands/devflow/${name}`)
    }
  })

  it('admits no subtree of the commands, agents or skills directories', () => {
    const subtrees = PROMPT_VARIANT_PATHS.filter(entry => entry.endsWith('/**'))
    expect(subtrees).toEqual([
      '<HOME>/.claude/skills/devflow:apply-decisions/**',
      '<HOME>/.claude/skills/devflow:test-driven-development/**',
    ])
  })

  it('admits a roster agent, a roster command and the skill, and nothing beside them', () => {
    const [agent] = roster('agents')
    const [command] = roster('commands')
    const admitted = [
      agent, command,
      '<HOME>/.claude/agents/devflow/curate.md',
      '<HOME>/.claude/skills/devflow:apply-decisions',
      '<HOME>/.claude/skills/devflow:apply-decisions/SKILL.md',
      '<HOME>/.devflow/manifest.json',
    ]
    expect(fenceViolations(admitted, ROW_ALLOW)).toEqual([])
  })

  // Known-bad probes: a write the converge never makes must still fail the fence.
  it('rejects a write to an agent outside the roster', () => {
    const stray = '<HOME>/.claude/agents/devflow/not-in-the-roster.md'
    expect(PROMPT_VARIANT_PATHS).not.toContain(stray)
    expect(fenceViolations([stray], ROW_ALLOW)).toEqual([stray])
  })

  it('rejects a write to the user-level Curate file', () => {
    const userAgent = '<HOME>/.claude/agents/curate.md'
    expect(fenceViolations([userAgent], ROW_ALLOW)).toEqual([userAgent])
  })

  it('rejects a write to a command outside the roster, and to another skill', () => {
    const strayCommand = '<HOME>/.claude/commands/devflow/not-in-the-roster.md'
    const otherSkill = '<HOME>/.claude/skills/devflow:testing/SKILL.md'
    // Joined so the skill-reference scan over tests/**/*.ts does not read the neighbour as a skill name.
    const neighbourSkill = ['<HOME>/.claude/skills/devflow', 'apply-decisions-x/SKILL.md'].join(':')
    expect(fenceViolations([strayCommand, otherSkill, neighbourSkill], ROW_ALLOW))
      .toEqual([strayCommand, neighbourSkill, otherSkill].sort())
  })

  it('rejects a roster file name under the wrong kind', () => {
    const commandNames = new Set(roster('commands').map(entry => path.posix.basename(entry)))
    const agentOnly = roster('agents').map(entry => path.posix.basename(entry)).find(name => !commandNames.has(name))
    // Non-vacuity: the roster really holds an agent that has no command of the same name.
    expect(agentOnly).toBeDefined()
    const misplaced = `<HOME>/.claude/commands/devflow/${agentOnly}`
    expect(fenceViolations([misplaced], ROW_ALLOW)).toEqual([misplaced])
  })
})

describe('write-set fence coverage', () => {
  it('fences every command the CLI registers, or says why not', () => {
    const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS })
    if (r.error) throw r.error
    const section = /\nCommands:\n([\s\S]*?)(?:\n\n|\n?$)/.exec(r.stdout)?.[1] ?? ''
    const listed = [...section.matchAll(/^ {2}([a-z][a-z-]*) /gm)].map(m => m[1]).filter(name => name !== 'help')
    // Non-vacuity: the help really listed the commands.
    expect(listed).toContain('memory')
    expect(listed.sort()).toEqual(COMMANDS.map(c => c.name()).sort())
    const fenced = new Set(FENCE_ROWS.map(row => row.args[0]))
    expect(listed.filter(name => !fenced.has(name) && !(name in UNFENCED_COMMANDS))).toEqual([])
  })

  it('fences every --enable, --disable and --set a command defines, or says why not', () => {
    const missing: string[] = []
    let toggles = 0
    for (const command of COMMANDS.filter(c => !(c.name() in UNFENCED_COMMANDS))) {
      for (const option of command.options.map(o => o.long).filter(long => TOGGLE_OPTIONS.some(t => t === long))) {
        toggles++
        const action = `${command.name()} ${option}`
        const hasRow = FENCE_ROWS.some(row => row.args[0] === command.name() && row.args.includes(option ?? ''))
        if (!hasRow && !(action in UNFENCED_ACTIONS)) missing.push(action)
      }
    }
    expect(toggles).toBeGreaterThan(0)
    expect(missing).toEqual([])
  })

  it('every unfenced action names an option the CLI really defines', () => {
    for (const action of Object.keys(UNFENCED_ACTIONS)) {
      const [name, option] = action.split(' ')
      const command = COMMANDS.find(c => c.name() === name)
      expect(command?.options.map(o => o.long), action).toContain(option)
    }
  })

  it('every row registers a test name no other row has', () => {
    expect(duplicateRowNames(FENCE_ROWS)).toEqual([])
    // Red probe: two unlabelled rows with the same args are caught.
    const twin: FenceRow = { args: ['hud', '--status'], allow: NONE, mustWrite: false }
    expect(duplicateRowNames([twin, twin])).toEqual(['devflow hud --status'])
    expect(duplicateRowNames([twin, { ...twin, label: 'again' }])).toEqual([])
  })

  it('the table and its footprint stay registered in numeric-floors.json', () => {
    expect(FENCE_ROWS.length).toBeGreaterThanOrEqual(65)
    expect(new Set(FENCE_ROWS.map(row => row.args[0])).size).toBeGreaterThanOrEqual(16)
    expect(allowlistSize(FENCE_ROWS)).toBeLessThanOrEqual(14)
  })

  it('counts the shared prompt-variant surface once, and every hand-written entry once each', () => {
    const surfaceRows = FENCE_ROWS.filter(row => row.allow.includes(PROMPT_VARIANT_SURFACE))
    const curationRows = surfaceRows.filter(row => row.args[0] === 'curation')
    const complianceRows = surfaceRows.filter(row => row.args[0] === 'compliance')
    const tddRows = surfaceRows.filter(row => row.args[0] === 'tdd')
    const designRows = surfaceRows.filter(row => row.args[0] === 'design')
    // Non-vacuity: the surface really is in the table, in both curation toggles and in every compliance action
    // that converges the prompts.
    expect(curationRows.map(rowName)).toEqual(['devflow curation --disable', 'devflow curation --enable'])
    expect(complianceRows.map(rowName)).toEqual([
      'devflow compliance --set hipaa',
      'devflow compliance --set ""',
      'devflow compliance --disable',
      'devflow compliance --enable',
      'devflow compliance --disable (after --enable)',
    ])
    expect(tddRows.map(rowName)).toEqual(['devflow tdd --disable', 'devflow tdd --enable'])
    expect(designRows.map(rowName)).toEqual(['devflow design --enable', 'devflow design --disable'])
    expect(surfaceRows).toHaveLength(curationRows.length + complianceRows.length + tddRows.length + designRows.length)
    expect(allowlistSize([...curationRows, ...tddRows, ...designRows])).toBe(2) // the manifest and the surface
    // The posting axis adds the compliance rule and skill, and nothing for the prompts: they ride the surface.
    expect(allowlistSize([...curationRows, ...complianceRows])).toBe(4) // manifest, surface, rule, skill
    // The compliance rows derive their prompt paths from the surface: none lists a command or an agent by hand.
    for (const row of complianceRows) {
      expect(row.allow.filter(entry => /\/(?:commands|agents)\//.test(entry)), rowName(row)).toEqual([])
    }
    // One more entry takes the footprint to 15, above the ceiling.
    const extra: FenceRow = { args: ['hud', '--status'], allow: ['<HOME>/.claude/hand-written.json'], mustWrite: false }
    expect(allowlistSize([...FENCE_ROWS, extra])).toBe(allowlistSize(FENCE_ROWS) + 1)
    expect(allowlistSize([...FENCE_ROWS, extra])).toBe(15)
    expect(() => expect(allowlistSize([...FENCE_ROWS, extra])).toBeLessThanOrEqual(14)).toThrow()
  })
})

describe('write-set fence: every toggle writes only inside its allowlist', () => {
  let sb: Sandbox | undefined
  const sandbox = (): Sandbox => {
    if (!sb) throw new Error('the fence sandbox was not created — see the beforeAll failure')
    return sb
  }

  beforeAll(() => {
    sb = createSandbox()
    runCliOk(sb, ['init', '--recommended', '--security', 'user', '--ambient', '--curation'])
    // Non-vacuity: the child env really is the sandbox HOME, never the real one, and
    // its gh is the sandbox's fake, never a machine gh whose first run writes to HOME.
    expect(sandboxChildEnv(sb).HOME).toBe(sb.home)
    expect(resolveOnPath('gh', sandboxChildEnv(sb))).toBe(path.join(sb.bin, 'gh'))
  }, SUBPROCESS_TIMEOUT_MS)

  afterAll(() => removeSandbox(sb))

  for (const row of FENCE_ROWS) {
    it(rowName(row), () => {
      const s = sandbox()
      row.seed?.(s)
      const before = readTree(s.root, excludeGit, true)
      const run = runCli(s, row.args)
      expect(run.status, run.output).toBe(row.exitCode ?? 0)
      const { added, modified, removed } = diffTree(before, readTree(s.root, excludeGit, true))
      const changed = [...added, ...modified, ...removed].map(fencePath)
      expect(fenceViolations(changed, row.allow), `${rowName(row)} wrote outside its allowlist`).toEqual([])
      if (row.mustWrite) expect(changed.length, `${rowName(row)} changed nothing`).toBeGreaterThan(0)
    }, SUBPROCESS_TIMEOUT_MS)
  }
})
