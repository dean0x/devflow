/**
 * Shared plugin registry — single source of truth for all CLI commands.
 */

import { VARIANT_AXES, type VariantAxis, type VariantSwitches } from './curation-variants.js';
import { WORKFLOW_FOLDERS } from './mds-variants.js';

/**
 * Namespace prefix for Devflow skills installed to ~/.claude/skills/.
 * Skills are installed as `devflow:{skill-name}` to avoid collisions with
 * other plugin ecosystems. Source dirs in src/assets/skills/ stay unprefixed.
 */
export const SKILL_NAMESPACE = 'devflow:';

/**
 * Add the `devflow:` namespace prefix to a bare skill name.
 * No-op if already prefixed.
 */
export function prefixSkillName(name: string): string {
  return name.startsWith(SKILL_NAMESPACE) ? name : `${SKILL_NAMESPACE}${name}`;
}

/**
 * Strip the `devflow:` namespace prefix from a skill name.
 * No-op if not prefixed.
 */
export function unprefixSkillName(name: string): string {
  return name.startsWith(SKILL_NAMESPACE) ? name.slice(SKILL_NAMESPACE.length) : name;
}

/**
 * The start of each Devflow skill folder name under `skills/`.
 *
 * D-SKILL-FOLDER-NAME: Windows allows no `:` in a file name, so a skill folder there starts with
 * `devflow.`. The name that users, commands and agents use stays `devflow:{skill-name}` on every
 * system, because Claude Code also takes it from `name:` in the skill's `SKILL.md`, which the install
 * sets there (D-WINDOWS-PROMPT-TEXT in targets/claude-code/prompt-text.ts).
 */
export function skillFolderPrefix(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'devflow.' : SKILL_NAMESPACE;
}

/** The folder name of a skill under `skills/`, from its bare or `devflow:`-prefixed name. */
export function skillFolderName(name: string, platform: NodeJS.Platform = process.platform): string {
  const bare = unprefixSkillName(name);
  return `${skillFolderPrefix(platform)}${platform === 'win32' ? bare.replaceAll(':', '.') : bare}`;
}

/** The bare skill name of a folder under `skills/`, or null when the folder is not in the Devflow namespace. */
export function skillNameOfFolder(folder: string, platform: NodeJS.Platform = process.platform): string | null {
  const prefix = skillFolderPrefix(platform);
  return folder.startsWith(prefix) ? folder.slice(prefix.length) : null;
}

/**
 * Plugin definition with metadata
 */
export interface PluginDefinition {
  name: string;
  description: string;
  commands: string[];
  /**
   * Agents spawned by this plugin's commands. Must exactly match the set of
   * subagent_type values used in the compiled dist/commands/{name}.md output.
   * Guarded by registry-integrity.test.ts Guard 5 (bidirectional spawn check).
   */
  agents: string[];
  /**
   * Skills OWNED by this plugin — the declaration that makes the skill exist in
   * the registry at all, and the source of its install when any selection pulls
   * it in. Guard 1/2 in registry-integrity.test.ts enforce set-completeness
   * (no orphans on disk, no declarations without a directory).
   *
   * Ownership is not usage. What this plugin installs is `skills ∪ requires`.
   */
  skills: string[];
  /**
   * Skills this plugin USES but does not own — the rest of its install closure.
   *
   * D-SCOPED-SKILLS: skills became plugin-scoped (rules already were, agents and
   * commands always have been), so a selection now has to name everything it
   * needs. This field is HAND-DECLARED rather than derived: the corpus contains
   * one reference that no mechanical scan can resolve (`devflow:{focus}`, see
   * {@link TEMPLATE_SKILL_REFS}), so a generated closure would be incomplete by
   * construction, and splitting the prohibition from its exemption across two
   * mechanisms would let a reader of one half find a violation the other permits.
   *
   * The table is EVIDENCE-DERIVED and bidirectionally guarded
   * (tests/guards/requires-closure.test.ts) over the corpus a selection actually
   * installs: `dist/commands/*.md` ∪ agent sources ∪ `SKILL.md` + `references/**`
   * of every skill already in the closure, iterated to a fixed point. Both
   * directions matter — a missing entry is a prompt pointing at an absent skill,
   * an unreferenced entry is a skill the user installs for no reason.
   *
   * Never contains a {@link FEATURE_OWNED_SKILLS} entry (the feature installs
   * those) nor a {@link PRESENCE_GATED_SKILLS} entry (those are stamped, not required).
   */
  requires: readonly string[];
  /** Optional plugins are not installed by default — require explicit --plugin flag */
  optional?: boolean;
  /** Rules installed from this plugin (flat .md files in ~/.claude/rules/devflow/) */
  rules: string[];
}

/** Workflow plugins selected on a new install. */
export const STARTER_COMMAND_PLUGINS: readonly string[] = [
  'devflow-plan', 'devflow-implement', 'devflow-code-review', 'devflow-resolve',
];

/** The fixed set of workflow plugins known before init asked about new commands. */
export const PREVIOUS_COMMAND_PLUGINS: readonly string[] = [
  'devflow-plan', 'devflow-implement', 'devflow-code-review', 'devflow-resolve',
  'devflow-debug', 'devflow-explore', 'devflow-research', 'devflow-release', 'devflow-self-review', 'devflow-bug-analysis',
];

/**
 * Available Devflow plugins
 */
export const DEVFLOW_PLUGINS: PluginDefinition[] = [
  {
    name: 'devflow-core-skills',
    description: 'Auto-activating quality enforcement skills - foundation layer for all Devflow plugins',
    commands: [],
    /**
     * Hook-spawned agents live here, and `commands: []` above is why that works.
     *
     * Guard 5 reverse (registry-integrity.test.ts, "declared agents are spawned")
     * skips a plugin with no harvested command spawns — `if (aggregate ===
     * undefined) continue` — and this plugin ships no commands at all. So `curate` and
     * `tracker`, which are spawned by a SessionStart directive rather than by any
     * command, satisfy the reverse check STRUCTURALLY.
     *
     * Recorded because the alternative looks equivalent and is not: adding either
     * name to an exemption list would make the guard pass by being told to ignore
     * them, which is the vacuous-guard trap this repo polices everywhere else. If
     * this plugin ever gains a command, the right fix is a new commands-less
     * plugin for the hook-spawned agents — never an exemption.
     *
     * No command spawns either agent, so no command names either `agentType`.
     */
    agents: ['curate', 'setup'],
    /**
     * D-AGENT-REFS: `agent-references` is a reference-only skill. It holds the Synthesize mode
     * templates, the Curate maintain step and the Validate passed-alone re-run steps, which those
     * three agents read by explicit path, and the command branches that D-CMD-REF-HAND moves out
     * of a command (`references/commands/`), which a command reads by explicit path, so it sits
     * here (core-skills is always installed) and no other plugin lists or requires it.
     * It is never preloaded: tests/guards/agent-references.test.ts holds that, and the one
     * exception to the repo-wide ban on `disable-model-invocation` names this skill alone.
     */
    skills: ['apply-decisions', 'apply-feature-knowledge', 'software-design', 'docs-framework', 'git', 'boundary-validation', 'test-driven-development', 'testing', 'dependency-research', 'agent-references'],
    requires: [
      'architecture',
      'complexity',
      'consistency',
      'database',
      'dependencies',
      'documentation',
      'performance',
      'regression',
      'reliability',
      'review-methodology',
      'security',
      'worktree-support',
    ],
    // D-CONTEXT-ECONOMY-RULE: reading discipline is a core rule, not a skill, because it
    // must reach every session and every spawned agent without an activation step. It
    // tells the model to list a large file's headings and read ranges, and to count
    // search matches before printing them. Its body stays near 400 characters (ceiling
    // 450) and names no search binary, since the rule is loaded into every session;
    // tests/rules.test.ts enforces the length, the directives and this registration.
    rules: ['security', 'engineering', 'quality', 'reliability', 'context-economy'],
  },
  {
    name: 'devflow-plan',
    description: 'Unified design planning with gap analysis and design review',
    commands: ['/plan'],
    // 'plan' is devflow's override of Claude Code's built-in Plan agent, spawned by type name in
    // Phase 10 (D-EXPLORE-OVERRIDE and D-EXPLORE-NO-CLOBBER, targets/claude-code/agent-type-owner.ts).
    agents: ['track', 'skim', 'synthesize', 'design', 'architect', 'explore', 'plan'],
    skills: ['gap-analysis', 'design-review', 'patterns', 'worktree-support', 'feature-knowledge', 'apply-feature-knowledge'],
    // D-CHARTER-BOUNDED-INLINE: /plan's main thread orchestrates and loads no
    // companion skills, so `requires:` lists only skills this plugin's command,
    // agents and skills reference. `software-design` and `test-driven-development`
    // have no reader here; the closure guard's reverse arm rejects an unread entry.
    // `docs-framework` is read: Phase 14 loads it at the step that names the
    // design document (D-DOCS-NAMES-AUTHORITY). `dependency-research` is read: the Plan
    // agent's ladder says a new package must pass it before install.
    requires: [
      'apply-decisions',
      'dependency-research',
      'docs-framework',
      'git',
    ],
    rules: [],
  },
  {
    name: 'devflow-implement',
    description: 'Complete task implementation workflow - accepts plan documents, issues, or task descriptions',
    commands: ['/implement'],
    agents: ['git', 'track', 'code', 'fix', 'polish', 'harden', 'evaluate', 'test', 'validate', 'knowledge'],
    skills: ['patterns', 'qa', 'quality-gates', 'worktree-support', 'feature-knowledge', 'apply-feature-knowledge'],
    requires: [
      'apply-decisions',
      'architecture',
      'complexity',
      'consistency',
      'database',
      'dependencies',
      'documentation',
      'git',
      'performance',
      'regression',
      'reliability',
      'review-methodology',
      'security',
      'software-design',
      'test-driven-development',
      'testing',
    ],
    rules: [],
  },
  {
    name: 'devflow-code-review',
    description: 'Comprehensive code review with parallel specialized agents',
    commands: ['/code-review'],
    agents: ['git', 'review', 'synthesize'],
    skills: ['architecture', 'complexity', 'consistency', 'database', 'dependencies', 'documentation', 'performance', 'regression', 'reliability', 'review-methodology', 'security', 'testing', 'worktree-support', 'apply-feature-knowledge'],
    // D-CHARTER-BOUNDED-INLINE: /code-review's main thread orchestrates and loads
    // no companion skills, so `requires:` lists only skills this plugin's command,
    // agents and skills reference. `quality-gates` and `software-design` have no
    // reader here; the closure guard's reverse arm rejects an unread entry.
    requires: ['apply-decisions', 'git'],
    rules: [],
  },
  {
    name: 'devflow-resolve',
    description: 'Process and fix code review issues with blast-radius triage, Code agent fixes, and Validate agent verification',
    commands: ['/resolve'],
    agents: ['git', 'track', 'triage', 'code', 'fix', 'polish', 'validate', 'test', 'knowledge'],
    skills: ['patterns', 'worktree-support', 'feature-knowledge', 'apply-feature-knowledge', 'apply-decisions'],
    requires: [
      'architecture',
      'complexity',
      'consistency',
      'database',
      'dependencies',
      'documentation',
      'git',
      'performance',
      'qa',
      'regression',
      'reliability',
      'review-methodology',
      'security',
      'software-design',
      'test-driven-development',
      'testing',
    ],
    rules: [],
  },
  {
    name: 'devflow-debug',
    description: 'Debugging workflows with competing hypothesis investigation via parallel subagents',
    commands: ['/debug'],
    // D-DEBUG-JUDGE-MAIN: The main session already holds every report, so it judges the cause.
    // It does not investigate and does not fix.
    agents: ['track', 'polish', 'knowledge', 'explore', 'code', 'git', 'validate', 'fix'],
    skills: ['git', 'worktree-support', 'feature-knowledge', 'apply-feature-knowledge'],
    // D-DEBUG-FIX-VIA-CODE: the fix is a Code spawn. Code loads no skill by language or mode
    // (D-NO-RUNTIME-SKILLS), so `requires:` lists only the skills this command, its agents and the
    // skills they preload reference; the closure guard rejects an entry nothing reads.
    requires: [
      'apply-decisions',
      'architecture',
      'complexity',
      'consistency',
      'database',
      'dependencies',
      'documentation',
      'performance',
      'regression',
      'reliability',
      'review-methodology',
      'security',
      'software-design',
      'test-driven-development',
      'testing',
    ],
    rules: [],
  },
  {
    name: 'devflow-explore',
    description: 'Codebase exploration with structured analysis and optional knowledge base creation',
    commands: ['/explore'],
    // 'explore' is devflow's override of Claude Code's built-in Explore agent, spawned by
    // type name (D-EXPLORE-OVERRIDE and D-EXPLORE-NO-CLOBBER, targets/claude-code/agent-type-owner.ts).
    agents: ['skim', 'synthesize', 'knowledge', 'explore'],
    skills: ['worktree-support', 'apply-feature-knowledge', 'feature-knowledge'],
    requires: [
      'apply-decisions',
    ],
    rules: [],
  },
  {
    name: 'devflow-research',
    description: 'Multi-type research with parallel Research agents and trust-aware synthesis',
    commands: ['/research'],
    agents: ['research', 'skim', 'synthesize', 'knowledge'],
    skills: ['worktree-support', 'apply-feature-knowledge', 'feature-knowledge', 'research-codebase', 'research-external', 'research-market', 'research-competitor', 'research-technology'],
    // `docs-framework` is read: Phase 2 loads it at the step that names the
    // research directory (D-DOCS-NAMES-AUTHORITY).
    requires: [
      'apply-decisions',
      'docs-framework',
    ],
    rules: [],
  },
  {
    name: 'devflow-release',
    description: 'Adaptive project release with learned configuration',
    commands: ['/release'],
    agents: ['git', 'track', 'validate'],
    skills: ['git', 'worktree-support'],
    // D-PRELOAD-TRIM: nothing in this plugin's corpus reads `testing` (Validate
    // preloads only `worktree-support`), so the closure guard's reverse arm holds
    // this list empty.
    requires: [],
    rules: [],
  },
  {
    name: 'devflow-self-review',
    description: 'Self-review workflow: Polish agent + Harden agent for code quality',
    commands: ['/self-review'],
    agents: ['polish', 'harden', 'validate', 'knowledge'],
    skills: ['quality-gates', 'software-design', 'worktree-support', 'feature-knowledge', 'apply-feature-knowledge'],
    // D-PRELOAD-TRIM: no agent, command or skill in this plugin's corpus names
    // `testing` (Validate preloads only `worktree-support`), so it is not required here.
    requires: ['apply-decisions'],
    rules: [],
  },
  {
    name: 'devflow-bug-analysis',
    description: 'Proactive bug finding with static and semantic analysis',
    commands: ['/bug-analysis'],
    agents: ['git', 'debug', 'synthesize'],
    skills: [
      'apply-decisions',
      'apply-feature-knowledge',
      'complexity',
      'consistency',
      'regression',
      'reliability',
      'security',
      'worktree-support',
    ],
    requires: [
      'architecture',
      'database',
      'dependencies',
      'documentation',
      'git',
      'performance',
      'review-methodology',
      'testing',
    ],
    rules: [],
  },
  {
    name: 'devflow-ambient',
    description: 'Orchestrator ambient mode — session charter, per-prompt reminder',
    commands: [],
    agents: ['code', 'refactor', 'validate', 'polish', 'harden', 'evaluate', 'test', 'skim', 'review', 'git', 'track', 'synthesize', 'triage', 'design', 'architect', 'knowledge', 'research', 'curate', 'explore'],
    skills: [
      'review-methodology',
      'security',
      'architecture',
      'performance',
      'complexity',
      'consistency',
      'reliability',
      'regression',
      'testing',
      'database',
      'dependencies',
      'documentation',
      'patterns',
      'qa',
      'worktree-support',
      'gap-analysis',
      'design-review',
      'feature-knowledge',
      'apply-feature-knowledge',
    ],
    requires: [
      'apply-decisions',
      'git',
      'quality-gates',
      'research-codebase',
      'research-competitor',
      'research-external',
      'research-market',
      'research-technology',
      'software-design',
      'test-driven-development',
    ],
    rules: [],
  },
  {
    name: 'devflow-typescript',
    description: 'TypeScript language patterns - type safety, generics, utility types, type guards',
    commands: [],
    agents: [],
    skills: ['typescript'],
    requires: [],
    optional: true,
    rules: ['typescript'],
  },
  {
    name: 'devflow-react',
    description: 'React framework patterns - hooks, state management, composition, performance',
    commands: [],
    agents: [],
    skills: ['react'],
    requires: [],
    optional: true,
    rules: ['react'],
  },
  {
    name: 'devflow-accessibility',
    description: 'Web accessibility patterns - WCAG compliance, ARIA roles, keyboard navigation, focus management',
    commands: [],
    agents: [],
    skills: ['accessibility'],
    requires: [],
    optional: true,
    rules: ['accessibility'],
  },
  {
    name: 'devflow-ui-design',
    description: 'UI design patterns - typography, color systems, spacing, motion, responsive design',
    commands: [],
    agents: [],
    skills: ['ui-design'],
    requires: [],
    optional: true,
    rules: ['ui-design'],
  },
  {
    name: 'devflow-go',
    description: 'Go language patterns - error handling, interfaces, concurrency, package design',
    commands: [],
    agents: [],
    skills: ['go'],
    requires: [],
    optional: true,
    rules: ['go'],
  },
  {
    name: 'devflow-java',
    description: 'Java language patterns - records, sealed classes, composition, modern Java features',
    commands: [],
    agents: [],
    skills: ['java'],
    requires: [],
    optional: true,
    rules: ['java'],
  },
  {
    name: 'devflow-python',
    description: 'Python language patterns - type hints, protocols, dataclasses, async programming',
    commands: [],
    agents: [],
    skills: ['python'],
    requires: [],
    optional: true,
    rules: ['python'],
  },
  {
    name: 'devflow-rust',
    description: 'Rust language patterns - ownership, borrowing, error handling, type-driven design',
    commands: [],
    agents: [],
    skills: ['rust'],
    requires: [],
    optional: true,
    rules: ['rust'],
  },
];

/**
 * Deprecated plugin names from old installations.
 * Maps old name → new name for migration during init.
 */
export const LEGACY_PLUGIN_NAMES: Record<string, string> = {
  'devflow-frontend-design': 'devflow-ui-design',
  'devflow-specify': 'devflow-plan',
};

/**
 * The registered plugins that `names` select: each legacy name mapped to its current plugin, and every name
 * the registry does not have dropped. Order and repeats are kept.
 *
 * `names` is often file content (a manifest record), so only a name that LEGACY_PLUGIN_NAMES owns maps; a
 * key the table inherits from Object, such as `constructor`, is an unknown name like any other.
 */
export function registeredPluginNames(names: readonly string[]): string[] {
  return names
    .map(name => (Object.hasOwn(LEGACY_PLUGIN_NAMES, name) ? LEGACY_PLUGIN_NAMES[name] : name))
    .filter(name => DEVFLOW_PLUGINS.some(plugin => plugin.name === name));
}

/**
 * Plugin names that have been deleted from the registry.
 * Used during init to prune stale entries from users' manifests on partial
 * reinstalls — the full-reinstall path writes installedPluginNames directly
 * and cannot carry a deleted name. Entries can be removed after 2 major versions.
 */
export const DELETED_PLUGIN_NAMES: readonly string[] = [
  'devflow-audit-claude',
  'devflow-compliance', // D-B2: converted to built-in feature (devflow compliance); skill/rule assets stay in src/assets/ under feature system management
  'devflow-dynamic',
];

/**
 * Skills owned by the feature system — not any plugin in DEVFLOW_PLUGINS.
 * These assets live in src/assets/skills/ and are managed by convergeComplianceArtifacts
 * (compliance-install.ts) rather than the plugin registry or installViaFileCopy loop.
 *
 * Used by:
 *   - uninstall.ts: union into prefixedSkillNames for full-uninstall and enumerateDryRunExtras
 *   - uninstall.ts sweepDevflowNamespaces: union into knownNames to spare devflow:compliance
 *     from the post-selective-uninstall sweep (nothing converges after selective uninstall)
 *   - skills.ts: union into allSkills for shadow/unshadow/list
 *   - tests: independent literal ['compliance'] (avoids EXCLUDED-as-oracle trap)
 *
 * D-FO-1: FEATURE_OWNED_SKILLS must be disjoint from getAllSkillNames()
 * (guarded by plugins.test.ts FEATURE_OWNED constants describe block).
 */
export const FEATURE_OWNED_SKILLS = ['compliance'] as const satisfies readonly string[];

/**
 * Rules owned by the feature system — not any plugin in DEVFLOW_PLUGINS.
 * The compliance rule (src/assets/rules/compliance.md) is stamped and installed
 * by convergeComplianceArtifacts, not by the plugin installer. The behavior rule
 * (src/assets/rules/behavior.md) is installed and removed by convergeBehaviorRule.
 *
 * D-BEHAVIOR-OPT-IN: the behavior rule is OPT-IN and default off. How agents reply and
 * act is a taste, so no install carries it until the user asks: `features.behavior` in
 * the machine manifest (`devflow init --behavior`, `devflow behavior --enable`). That is
 * why it sits here and in no plugin's `rules` array: a plugin's rules install for every
 * install that selects the plugin, with no switch, and the core plugin is always
 * selected. The rule is one bullet per behavior and stays small, because every session
 * and every subagent that loads the rules pays for it; tests/rules.test.ts pins the
 * shape, the length and this registration.
 *
 * Used by:
 *   - rules.ts: union into allRules for shadow/unshadow/list
 *   - tests: independent literal ['compliance', 'behavior'] (avoids EXCLUDED-as-oracle trap)
 *
 * D-FO-2: FEATURE_OWNED_RULES must be disjoint from getAllRuleNames()
 * (guarded by plugins.test.ts FEATURE_OWNED constants describe block).
 */
export const FEATURE_OWNED_RULES = ['compliance', 'behavior'] as const satisfies readonly string[];

/**
 * Skills a curation-off machine does not install.
 *
 * D-LEARNING-VARIANT-INSTALL: the curation-off variants of the commands and
 * agents (D-LEARNING-VARIANTS) carry no decisions text and preload no
 * apply-decisions, so the skill has no reader on a machine with curation off. It
 * stays OWNED and REQUIRED by its plugins in the registry — the closure guard
 * reasons over the curation-on variant, the superset — and the install drops it
 * on top of the selection: `installViaFileCopy` skips it when the curation switch is off
 * and `convergeVariantAxes` installs or removes it when the switch flips.
 *
 * This is a machine-switch condition, not a deselection: the plan
 * ({@link resolveSkillInstallPlan}) is untouched, so a curation-off machine never
 * reports the skill as "removed because no selected plugin requires it" nor its
 * shadow as inactive for a plugin that is not selected.
 *
 * Used by:
 *   - installer.ts installViaFileCopy (through omitGatedSkills): omits these from the install loop when curation is off
 *   - curation-install.ts convergeVariantAxes: installs or removes the directory
 *   - tests: independent literal ['apply-decisions'] (avoids the EXCLUDED-as-oracle trap)
 */
export const CURATION_GATED_SKILLS = ['apply-decisions'] as const satisfies readonly string[];

/**
 * Agents a curation-off machine does not install.
 *
 * The session-start curation directive is the only caller of Curate. The directive
 * is off when curation is off. Curate stays in `devflow-core-skills` and
 * `devflow-ambient` in the registry. The machine switch gates it after plugin selection.
 */
export const CURATION_GATED_AGENTS = ['curate'] as const satisfies readonly string[];

/**
 * Skills a tdd-off machine does not install.
 *
 * The tdd-off variant of the Code agent preloads no test-driven-development skill, so
 * the skill has no reader on a machine with tdd off. It stays OWNED and REQUIRED by its
 * plugins in the registry, exactly as {@link CURATION_GATED_SKILLS} do: the install drops
 * it on top of the selection when the tdd switch is off, and `convergeVariantAxes`
 * installs or removes the directory when the switch flips. A machine-switch condition,
 * not a deselection: the plan ({@link resolveSkillInstallPlan}) is untouched.
 *
 * Used by:
 *   - installer.ts installViaFileCopy: omits these from the install loop when tdd is off
 *   - curation-install.ts convergeVariantAxes: installs or removes the directory
 */
export const TDD_GATED_SKILLS = ['test-driven-development'] as const satisfies readonly string[];

/**
 * The skills each axis gates: not installed while the axis is off. Total over the axes, so
 * a new axis cannot go without an answer; compliance gates no skill (its artifacts are
 * feature-owned and converge on their own).
 */
export const AXIS_GATED_SKILLS: Readonly<Record<VariantAxis, readonly string[]>> = {
  curation: CURATION_GATED_SKILLS,
  compliance: [],
  tdd: TDD_GATED_SKILLS,
  design: [],
};

/**
 * A skills map with the skills left out that an off axis gates.
 *
 * Pure: the same map instance comes back when every axis is on or no off axis gates a
 * skill, a copy otherwise.
 */
export function omitGatedSkills<V>(
  skillsMap: ReadonlyMap<string, V>,
  switches: VariantSwitches,
): ReadonlyMap<string, V> {
  const gated = new Set(VARIANT_AXES.filter(axis => !switches[axis]).flatMap(axis => AXIS_GATED_SKILLS[axis]));
  if (gated.size === 0) return skillsMap;
  return new Map([...skillsMap].filter(([skill]) => !gated.has(skill)));
}

// ── Skill-closure boundaries ──────────────────────────────────────────────────

/**
 * Skills that are REFERENCED but never REQUIRED — the presence-gated set.
 *
 * D-PRESENCE-GATED: every language/ecosystem skill ships with an optional,
 * command-less plugin, so a reference to one is a reference to something the
 * user may deliberately not have. The referencing prompts are written to
 * proceed without it: `/code-review` spawns a language focus only when the
 * installer stamped it into the command (D-LANGUAGE-FOCUS-STAMP,
 * {@link installedLanguageFocuses}), and the Review agent continues when the
 * Skill invocation fails. Putting them in a `requires` would reinstate
 * the universal install for exactly the eight skills the selection prompt
 * exists to let a user decline (AC-25).
 *
 * DERIVED from the registry rather than hand-listed: a ninth language plugin is
 * presence-gated by being declared, with no second roster to remember. Guarded
 * against its own definition in tests/guards/requires-closure.test.ts.
 */
export const PRESENCE_GATED_SKILLS: readonly string[] = [
  ...new Set(
    DEVFLOW_PLUGINS
      .filter(plugin => plugin.optional === true && plugin.commands.length === 0)
      .flatMap(plugin => plugin.skills),
  ),
];

/** A skill reference written as a template, with the reason it cannot be resolved. */
export interface TemplateSkillRef {
  /** The reference exactly as it is written in the prompt. */
  readonly literal: string;
  /** Where it is written. */
  readonly site: string;
  /** Why no `requires` entry can satisfy it. */
  readonly why: string;
}

/**
 * The classified exception to the closure guard — declared HERE, at the
 * declaration site of the field it exempts, and imported by the guard.
 *
 * D-TEMPLATE-EXCEPTION (one authority for a prohibition and its
 * exemptions). Every other templated reference in the corpus carries a literal
 * prefix and resolves through it — `devflow:research-{RESEARCH_TYPE}` resolves
 * because five in-scope skills start with `research-`. The Review focus skill is
 * the one reference with NO literal prefix: the whole skill name is substituted
 * at spawn time, and the substitution set spans the presence-gated language
 * skills, so there is nothing a scan or a `requires` entry could resolve it to.
 *
 * Two spellings, one exception: the command writes the placeholder it passes and
 * the agent writes the placeholder it receives.
 *
 * An entry here is NOT permission to stop thinking about the reference — the
 * guard asserts each literal still occurs in the corpus, so an exemption that
 * outlives its site fails rather than rotting.
 */
export const TEMPLATE_SKILL_REFS: readonly TemplateSkillRef[] = [
  {
    literal: 'devflow:{focus}',
    site: 'dist/commands/code-review.md (Review agent spawn prompt)',
    why: 'the whole skill name is substituted per focus; the substitution set includes presence-gated language skills',
  },
  {
    literal: 'devflow:{FOCUS}',
    site: 'src/assets/agents/review.mds (the Review agent loading its own focus skill)',
    why: 'receiving half of the same substitution — the agent is told which focus it is, not which skill exists',
  },
];

// ── Feature redirect ──────────────────────────────────────────────────────────

/**
 * Plugin names (and aliases) that have been converted to built-in features.
 * These names are no longer valid plugin selections; the corresponding feature
 * is now managed via `devflow compliance` (or similar) instead.
 */
const FEATURE_REDIRECTED_NAMES: ReadonlySet<string> = new Set([
  'devflow-compliance', // B2: converted to built-in feature; manage via `devflow compliance`
  'compliance',         // shorthand alias users may type
]);

/**
 * Resolve feature redirects from a requested plugin list.
 *
 * Identifies retired plugin names (converted to built-in features), strips them
 * from the list, and returns the remaining plugins along with a notice when any
 * were found. Callers should:
 *   1. Print `notice` when present.
 *   2. Continue with `remaining` (pass to parsePluginSelection).
 *   3. Exit only when `remaining` is empty (nothing else to install/uninstall).
 *
 * This prevents a mixed --plugin list like `devflow-implement,devflow-compliance`
 * from silently no-oping: the compliance redirect fires, the notice is emitted,
 * and devflow-implement is still installed/uninstalled correctly.
 */
export function resolveFeatureRedirect(
  requested: string[],
): { redirected: string[]; remaining: string[]; notice?: string } {
  const redirected: string[] = [];
  const remaining: string[] = [];
  for (const name of requested) {
    if (FEATURE_REDIRECTED_NAMES.has(name)) {
      redirected.push(name);
    } else {
      remaining.push(name);
    }
  }
  const notice = redirected.length > 0
    ? 'compliance is now a built-in feature — manage it with `devflow compliance`'
    : undefined;
  return { redirected, remaining, notice };
}

/**
 * Parse a comma-separated plugin selection string into normalized plugin names.
 * Validates against known plugins; returns invalid names as errors.
 *
 * D-MOVE: moved from src/cli/commands/init.ts so uninstall can share it
 * without creating a command→command import cycle.
 */
export function parsePluginSelection(
  input: string,
  validPlugins: PluginDefinition[],
): { selected: string[]; invalid: string[] } {
  const selected = input.split(',').map(raw => {
    const trimmed = raw.trim();
    const normalized = trimmed.startsWith('devflow-') ? trimmed : `devflow-${trimmed}`;
    return LEGACY_PLUGIN_NAMES[normalized] ?? normalized;
  });

  const validNames = validPlugins.map(pl => pl.name);
  const invalid = selected.filter(name => !validNames.includes(name));
  return { selected, invalid };
}

/**
 * Deprecated command names from old installations.
 * Used during init to clean up stale command files on upgrade.
 *
 * Each name is a command file that a release installed. The cleanup removes such a file with no
 * backup, so a name that no release shipped does not belong here.
 */
export const LEGACY_COMMAND_NAMES: readonly string[] = [
  'specify',
];

/** A command entry of a plugin without its leading `/`. */
function commandName(cmd: string): string {
  return cmd.startsWith('/') ? cmd.slice(1) : cmd;
}

/**
 * The names of the workflows that ship as skill folders: the target-layer set.
 *
 * D-WORKFLOW-FOLDER-SET: a workflow in this set installs as `skills/devflow:<name>/`
 * from the build's folder tree and has no command file, so the readers that name
 * commands and skills take the set as a PARAMETER and their default is the real set.
 * The set derives from the build registry (WORKFLOW_FOLDERS, empty today), so the
 * folder the build compiles and the folder the install ships cannot disagree. It is
 * data for the readers below and is not a skill classification: a folder name is in
 * no plugin's `skills` or `requires`. Core reads the registry in src/core and imports
 * nothing from src/targets, which tests/plugins.test.ts proves.
 */
export type WorkflowFolderNames = ReadonlySet<string>;

/** The set of the folders in a registry; tests pass a fixture registry to get a fixture set. */
export function workflowFolderNames(folders: readonly { readonly name: string }[]): WorkflowFolderNames {
  return new Set(folders.map(folder => folder.name));
}

/** The real set: empty until a workflow is registered as a folder. */
export const WORKFLOW_FOLDER_NAMES: WorkflowFolderNames = workflowFolderNames(WORKFLOW_FOLDERS);

/**
 * The folder workflows that some plugin of `plugins` owns as a command. A plugin that
 * declares `/name` for a name in the set owns the folder `devflow:name`.
 */
export function selectedWorkflowFolders(
  plugins: readonly PluginDefinition[],
  folderWorkflows: WorkflowFolderNames = WORKFLOW_FOLDER_NAMES,
): Set<string> {
  const selected = new Set<string>();
  for (const plugin of plugins) {
    for (const cmd of plugin.commands) {
      const name = commandName(cmd);
      if (folderWorkflows.has(name)) selected.add(name);
    }
  }
  return selected;
}

/**
 * Derive unique command names (without leading /) from all plugins.
 * Returns one entry per distinct command, preserving DEVFLOW_PLUGINS declaration order.
 *
 * A workflow in `folderWorkflows` is not a command file, so it is left out: the
 * command sweeps then treat a stale command file of a folder workflow as an orphan.
 */
export function getAllCommandNames(folderWorkflows: WorkflowFolderNames = WORKFLOW_FOLDER_NAMES): string[] {
  const commands = new Set<string>();
  for (const plugin of DEVFLOW_PLUGINS) {
    for (const cmd of plugin.commands) {
      const name = commandName(cmd);
      if (!folderWorkflows.has(name)) commands.add(name);
    }
  }
  return [...commands];
}

/**
 * Derive unique skill names from all plugins.
 *
 * The folders of `folderWorkflows` install as `devflow:<name>`, so they join the names
 * the skill sweeps treat as known.
 */
export function getAllSkillNames(folderWorkflows: WorkflowFolderNames = WORKFLOW_FOLDER_NAMES): string[] {
  const skills = new Set<string>();
  for (const plugin of DEVFLOW_PLUGINS) {
    for (const skill of plugin.skills) {
      skills.add(skill);
    }
  }
  for (const name of folderWorkflows) skills.add(name);
  return [...skills];
}

/**
 * Derive unique agent names from all plugins.
 */
export function getAllAgentNames(): string[] {
  const agents = new Set<string>();
  for (const plugin of DEVFLOW_PLUGINS) {
    for (const agent of plugin.agents) {
      agents.add(agent);
    }
  }
  return [...agents];
}

/**
 * Build maps of unique assets to their source plugin (first plugin that declares them).
 * This ensures each skill/agent is copied only once during installation.
 */
export function buildAssetMaps(plugins: PluginDefinition[]): {
  skillsMap: Map<string, string>;
  agentsMap: Map<string, string>;
} {
  const skillsMap = new Map<string, string>();
  const agentsMap = new Map<string, string>();
  for (const plugin of plugins) {
    for (const skill of plugin.skills) {
      if (!skillsMap.has(skill)) {
        skillsMap.set(skill, plugin.name);
      }
    }
    for (const agent of plugin.agents) {
      if (!agentsMap.has(agent)) {
        agentsMap.set(agent, plugin.name);
      }
    }
  }
  return { skillsMap, agentsMap };
}

/**
 * The install closure of a plugin selection: everything those plugins own plus
 * everything they use.
 *
 * ONE spelling of `skills ∪ requires`, because every consumer that spells it
 * inline is a place the two halves can be forgotten apart: the installer's
 * install set, its removal set, the skills-list scope and the closure guard all
 * read this. Pure, order-independent, no I/O.
 */
export function skillsOf(plugins: readonly PluginDefinition[]): Set<string> {
  const skills = new Set<string>();
  for (const plugin of plugins) {
    for (const skill of plugin.skills) skills.add(skill);
    for (const skill of plugin.requires) skills.add(skill);
  }
  return skills;
}

/**
 * Every plugin that OWNS a skill, in registry order.
 *
 * D-ALL-OWNERS: returns all declarers, not the first — `devflow skills list`'s
 * owner column becomes a lie the moment install is scoped, because the answer a
 * user needs from it is "which plugin do I select to keep this?", and a
 * first-wins answer names one plugin out of several that would each do. Empty
 * for a skill no plugin owns, which for a registry-valid name cannot happen:
 * a `requires` entry is guarded to be a known skill, and a known skill is one
 * some plugin declares.
 */
export function skillOwners(name: string): string[] {
  return DEVFLOW_PLUGINS.filter(plugin => plugin.skills.includes(name)).map(plugin => plugin.name);
}

/**
 * Build the skill → source-plugin map for a SELECTION.
 *
 * The key set is the selection's closure ({@link skillsOf}); the value is the
 * plugin the skill is copied on behalf of. A skill the selection only REQUIRES
 * has no owner among the selected plugins, so its owner is resolved from the
 * full registry ({@link skillOwners}) — the map's value is a provenance label,
 * and labelling a required skill with the plugin that happens to need it would
 * misattribute ownership.
 */
export function buildScopedSkillsMap(plugins: readonly PluginDefinition[]): Map<string, string> {
  const skillsMap = new Map<string, string>();
  for (const plugin of plugins) {
    for (const skill of plugin.skills) {
      if (!skillsMap.has(skill)) skillsMap.set(skill, plugin.name);
    }
  }
  for (const skill of skillsOf(plugins)) {
    if (skillsMap.has(skill)) continue;
    const owner = skillOwners(skill)[0];
    if (owner !== undefined) skillsMap.set(skill, owner);
  }
  return skillsMap;
}

/**
 * The language focuses an install selection makes available — the list the
 * installer stamps into the installed /code-review command.
 *
 * D-LANGUAGE-FOCUS-STAMP: the language gate moved from a run-time `test -f`
 * probe of Claude Code's directory to this list, computed once at install time.
 * Pure plumbing and nothing more: the registry's {@link PRESENCE_GATED_SKILLS}
 * filtered to the skills the selection's closure installs
 * ({@link buildScopedSkillsMap}), in registry order. Which focuses a diff gets
 * stays a prompt rule that the orchestrator executes; no code here, or anywhere
 * in the installer, classifies a diff or chooses a focus.
 *
 * The selection is the EFFECTIVE one (`FileCopyOptions.effectivePlugins`), never
 * the plugins one run copies: `--plugin=X` installs X alone while the machine's
 * selection is the manifest's plugins plus X, and the stamp has to describe what
 * is on disk. Selective uninstall passes the plugins that remain.
 *
 * @param effectivePlugins - The plugins whose skill closure is, or stays, installed.
 */
export function installedLanguageFocuses(effectivePlugins: readonly PluginDefinition[]): string[] {
  const installed = buildScopedSkillsMap(effectivePlugins);
  return PRESENCE_GATED_SKILLS.filter(skill => installed.has(skill));
}

/**
 * Build a skills map over the WHOLE registry.
 *
 * The scoped map applied to every plugin: `skills ∪ requires` across the full
 * registry is `skills` across the full registry, since a `requires` entry is
 * always some plugin's owned skill. Retained for the consumers that legitimately
 * want every skill regardless of selection — uninstall's removal manifest and
 * `devflow skills list`'s catalogue.
 */
export function buildFullSkillsMap(): Map<string, string> {
  return buildScopedSkillsMap(DEVFLOW_PLUGINS);
}

/** What a selection installs, what it removes, and which shadows it leaves inert. */
export interface SkillInstallPlan {
  /** Skills to install — the selection's closure. */
  readonly install: ReadonlySet<string>;
  /** Skills to remove because no selected plugin owns or requires them. */
  readonly remove: ReadonlySet<string>;
  /** Shadowed skills outside the install set: kept on disk, applied to nothing. */
  readonly dormantShadows: readonly string[];
  /**
   * Skill folders to remove because no plugin of the selection owns the workflow. Empty on a
   * partial install, for the same reason `remove` is.
   */
  readonly removeFolders: ReadonlySet<string>;
  /**
   * Shadowed names that are skill folders. A folder installs from the build and never from a
   * shadow, so the shadow is applied to nothing, whatever the selection. It is kept on disk.
   */
  readonly ignoredFolderShadows: readonly string[];
}

/**
 * Decide the skill install/remove/dormant sets for one run — pure, no fs.
 *
 * H4: extracted so the decision is unit-testable without a temp tree, and so
 * `installViaFileCopy` consumes a decision rather than growing a fourth set of
 * inline set-arithmetic.
 *
 * The removal set is GATED on a full install. A `--plugin=X` run is a request to
 * add X, not a statement that X is the whole selection, so it may never remove
 * what another plugin contributed (AC-22). {@link FEATURE_OWNED_SKILLS} is
 * subtracted unconditionally: those install and uninstall with their feature,
 * and sweeping them here would delete an artifact this code does not own.
 *
 * A shadow is NEVER removed, whatever the selection — `~/.devflow/skills/` is
 * user content. One that falls outside the install set simply applies to
 * nothing, and is reported so the user can tell "inert" from "ignored".
 */
export function resolveSkillInstallPlan(input: {
  readonly effectivePlugins: readonly PluginDefinition[];
  readonly isPartialInstall: boolean;
  /** Bare skill names with a shadow directory under `~/.devflow/skills/`. */
  readonly shadowedSkills: readonly string[];
  /** The target-layer set; the default is the real set. */
  readonly folderWorkflows?: WorkflowFolderNames;
}): SkillInstallPlan {
  const folderWorkflows = input.folderWorkflows ?? WORKFLOW_FOLDER_NAMES;
  const install = skillsOf(input.effectivePlugins);

  const remove = new Set<string>();
  const removeFolders = new Set<string>();
  if (!input.isPartialInstall) {
    for (const skill of skillsOf(DEVFLOW_PLUGINS)) {
      if (install.has(skill)) continue;
      if ((FEATURE_OWNED_SKILLS as readonly string[]).includes(skill)) continue;
      remove.add(skill);
    }
    const ownedFolders = selectedWorkflowFolders(input.effectivePlugins, folderWorkflows);
    for (const name of folderWorkflows) {
      if (!ownedFolders.has(name)) removeFolders.add(name);
    }
  }

  const shadowed = [...new Set(input.shadowedSkills)];
  const dormantShadows = shadowed
    .filter(skill => !install.has(skill) && !folderWorkflows.has(skill))
    .sort();
  const ignoredFolderShadows = shadowed.filter(skill => folderWorkflows.has(skill)).sort();

  return { install, remove, dormantShadows, removeFolders, ignoredFolderShadows };
}

/**
 * Derive unique rule names from all plugins.
 */
export function getAllRuleNames(): string[] {
  const rules = new Set<string>();
  for (const plugin of DEVFLOW_PLUGINS) {
    for (const rule of plugin.rules) {
      rules.add(rule);
    }
  }
  return [...rules].sort();
}

/**
 * Rule names must be lowercase letters, digits, and hyphens only.
 * Defense-in-depth: prevents path traversal if names ever come from
 * non-static sources (e.g., manifest reads or user overrides).
 */
export function isValidRuleName(name: string): boolean {
  return /^[a-z0-9-]+$/.test(name);
}

/**
 * Build a map of rule name → owner plugin for SELECTED plugins only.
 * Rules are plugin-scoped (unlike skills which install from all plugins).
 * First plugin to declare a rule wins.
 * Throws if any rule name fails the isValidRuleName check — catches
 * misconfigured `DEVFLOW_PLUGINS` rules entries at map-build time rather than at
 * path-construction time.
 */
export function buildRulesMap(plugins: PluginDefinition[]): Map<string, string> {
  const rulesMap = new Map<string, string>();
  for (const plugin of plugins) {
    for (const rule of plugin.rules) {
      if (!isValidRuleName(rule)) {
        throw new Error(`Invalid rule name "${rule}" in plugin "${plugin.name}": must match /^[a-z0-9-]+$/`);
      }
      if (!rulesMap.has(rule)) {
        rulesMap.set(rule, plugin.name);
      }
    }
  }
  return rulesMap;
}

/**
 * Deprecated rule names from old installations.
 * Used during init to clean up stale rule files on upgrade.
 *
 * Pruning: entries can be removed after 2 major versions.
 */
export const LEGACY_RULE_NAMES: readonly string[] = [];

/**
 * Canonical display order for workflow commands shown at end of init.
 * Mirrors the user-facing pipeline: research → explore → plan → implement →
 * code-review → resolve → self-review → bug-analysis → debug → release.
 * Export so init.ts can import it rather than keeping a local copy.
 */
export const WORKFLOW_ORDER: readonly string[] = [
  '/research', '/explore', '/plan', '/implement',
  '/code-review', '/resolve', '/self-review', '/bug-analysis',
  '/debug', '/release',
];

/**
 * Plugin names excluded from the init multiselect buckets.
 * Init adds `devflow-core-skills` to every non-empty selection.
 * It adds `devflow-ambient` when ambient mode is on. An explicit
 * `--plugin=ambient` selects the plugin even when the mode is off.
 *
 * Invariant: EXCLUDED ∩ optional === ∅ — no optional plugin may be excluded from
 * the init UI without a re-init carry mechanism to preserve it across full reinstalls.
 * Guarded by the structural invariant test in tests/plugins.test.ts.
 */
export const EXCLUDED: ReadonlySet<string> = new Set(['devflow-core-skills', 'devflow-ambient']);

/**
 * Partition the selectable plugins into workflow (command-bearing) and language
 * (command-less, optional language/ecosystem) buckets for the two-step init UI.
 *
 * {@link EXCLUDED} keeps the core and ambient plugins out of both wizard lists.
 *
 * Pure function — does not mutate the input array; preserves DEVFLOW_PLUGINS
 * ordering within each bucket; deterministic; no I/O.
 */
export function partitionSelectablePlugins(plugins: PluginDefinition[]): {
  workflow: PluginDefinition[];
  language: PluginDefinition[];
} {
  const workflow: PluginDefinition[] = [];
  const language: PluginDefinition[] = [];

  for (const plugin of plugins) {
    if (EXCLUDED.has(plugin.name)) continue;
    if (plugin.commands.length > 0) {
      workflow.push(plugin);
    } else {
      // "language" bucket: command-less selectable plugins — language/ecosystem
      // plugins (typescript, go, etc.).
      // If a command-less plugin needs a distinct install group, add a category field.
      language.push(plugin);
    }
  }

  return { workflow, language };
}
