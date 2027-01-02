# File Organization

Detailed source tree, plugin structure, build distribution, and installation paths.

## Source Structure

```
devflow/
├── src/
│   ├── cli.ts                        # CLI entry point
│   ├── cli/                          # CLI command modules
│   │   ├── commands/                 # init.ts, init-seed.ts, init-questions.ts, curation-move-step.ts,
│   │   │                             #   curation-move-io.ts, memory.ts, curation.ts, ambient.ts,
│   │   │                             #   flags.ts, rules.ts, skills.ts, context.ts, hud.ts,
│   │   │                             #   uninstall.ts, safe-delete.ts, security.ts, debug.ts,
│   │   │                             #   capture.ts, legacy-hooks.ts, compliance.ts,
│   │   │                             #   compliance-prompts.ts, tracker-prompts.ts, gate-level-prompts.ts,
│   │   │                             #   prompt-io.ts, install-report.ts, archive-copy.ts, proxy.ts, agents.ts, gates.ts, knowledge/
│   │   ├── tui/                      # Generic TUI shell — runTui<S,A> driver, normalizeKey, cell helpers
│   │   ├── flags-view/               # Claude Code flags editor TUI — standalone `devflow flags` command, inline screen mode (state.ts, render.ts, terminal.ts, index.ts)
│   │   └── agents-view/              # Per-agent model config TUI (state.ts, render.ts, terminal.ts)
│   ├── core/                         # Shared logic (single source of truth for registry + utilities)
│   │   ├── plugins.ts                # DEVFLOW_PLUGINS registry — 20 plugin entries
│   │   ├── paths.ts                  # getPackageRoot + asset path helpers
│   │   ├── assets.ts                 # skillsDir, agentsDir, rulesDir, scriptsDir, commandsDir,
│   │   │                             #   compiledAgentsDir, agentSourceDirs (dist-first order owner)
│   │   ├── flags.ts                  # Claude Code flag registry (33 flags)
│   │   ├── code-mode.ts              # Code Mode checks, warnings, and refusal messages
│   │   ├── fs-atomic.ts              # Atomic write helper (D34)
│   │   ├── claude-md-audit.ts        # Typed seam onto scripts/claude-md-audit.cjs: roots, the one init note, the stamp write (lstat-checked)
│   │   ├── manifest.ts               # Manifest read/write
│   │   ├── migrations.ts             # Run-once migration registry (2.x entries only; first: canonicalise-agent-keys-v1)
│   │   ├── pool.ts                   # pooled: bounded concurrency over an array, settled in input order
│   │   ├── git.ts                    # getGitRoot
│   │   ├── project-paths.ts          # Per-project .devflow/ path construction
│   │   ├── curation-store.ts         # Typed seam onto hooks/lib/curation-store.cjs, the store `devflow curation` runs
│   │   ├── curation-move.ts          # Typed seam onto hooks/lib/curation-move.cjs, the one-time move of the old ledger folder
│   │   ├── curation-move-notice.ts   # The pointer, refused and skipped lines for a project still on the old ledger folder, and the shim's marker paths; the HUD and `devflow curation` share it
│   │   ├── curation-move-skip.ts     # The fixed notice of a skipped move (git tracks files in a data folder, or git did not answer)
│   │   ├── tracked-areas.ts          # Typed seam onto hooks/lib/tracked-areas.cjs: the bounded answer (`probeTrackedArea`) that the CLI, the HUD and uninstall read for a data area, curation or memory
│   │   ├── area-pause-notice.ts      # The fixed notice of a paused data area (git tracks files in its folders, or git did not answer), one text for each area and reason
│   │   ├── compliance-off-files.ts   # COMPLIANCE_OFF_REMOVED_SKILL_FILES: the one list of skill files a compliance-off install removes by exact name
│   │   └── ...                       # feature-config.ts, curate-tuning-config.ts, …
│   ├── hud/                          # HUD module (TypeScript source)
│   │   ├── index.ts                  # Entry point: stdin → gather → render → stdout
│   │   ├── part-limit.ts             # The time limit of each part of the line
│   │   ├── transcript.ts             # Incremental transcript reader: skills and todo progress
│   │   ├── render.ts                 # Smart multi-line layout assembly
│   │   ├── config.ts                 # HUD_COMPONENTS, loadConfig, saveConfig
│   │   └── components/               # 18 component renderers
│   ├── targets/claude-code/          # Claude Code install target
│   │   ├── installer.ts              # installViaFileCopy, composeScripts, installScripts
│   │   ├── claude-paths.ts           # getInstallationPaths
│   │   ├── install-targets.ts        # Claude Code target paths and atomic settings writes
│   │   ├── hooks.ts                  # Hook registration helpers
│   │   ├── post-install.ts           # Post-install setup
│   │   ├── legacy.ts                 # Legacy hook cleanup
│   │   ├── tracker-servers.ts        # Adds the configured tracker servers to Track and Setup
│   │   ├── agent-type-owner.ts       # Skips Explore, Plan, Setup or Track when the user owns an agent of that type
│   │   └── templates/                # Settings and config templates
│   └── assets/                       # SINGLE SOURCE OF TRUTH for all installable assets
│       ├── skills/                   # 42 skills
│       │   ├── git/
│       │   │   ├── SKILL.md
│       │   │   └── references/       # Static: github-api.md, github-posting.md (GitHub posting recipes; installed with compliance on only), patterns.md, detection.md, violations.md, sources.md
│       │   ├── agent-references/     # Reference-only skill: never preloaded; read by explicit path
│       │   │   └── references/       # synthesize/, curate/, validate/, triage/, commands/ (rare command branches)
│       │   ├── software-design/
│       │   └── ...
│       ├── agents/                   # 23 agents: .md files and .mds generator hosts
│       │   ├── git.mds                 # Branches, PRs and releases
│       │   ├── track.mds               # Issue tracker operations
│       │   ├── setup.md                # Background tracker conventions
│       │   ├── code.mds                # Code host; fix.mds and refactor.mds are the other variants
│       │   ├── _partials/_code.mds     # Partial the three Code hosts import (no output-dir:, never compiled directly)
│       │   ├── synthesize.md
│       │   └── ...
│       ├── rules/                    # 15 rules (flat .md files)
│       │   ├── engineering.md
│       │   ├── security.md
│       │   └── ...
│       ├── commands/                 # Command sources
│       │   ├── *.mds                 # MDS command hosts (compiled to dist/commands/ by build:mds)
│       │   └── _partials/            # MDS partials (no output-dir:, never compiled directly)
│       ├── mds/                      # MDS reference modules (compiled to dist/skills/git/references/ by build:mds)
│       │   ├── tracker/_github.mds     # One file per GitHub tracker operation
│       │   ├── tracker/_jira.mds       # One file per Jira tracker operation
│       │   ├── tracker/_linear.mds     # One file per Linear tracker operation
│       │   ├── tracker/_mcp.mds        # Provider-independent tool-call contract (emitted as tracker/_mcp.md)
│       │   ├── tracker/_contract.mds   # Common tracker contract; Track reads it once per spawn
│       │   ├── tracker/_contract_offgithub.mds # Conventions contract, read once by Jira and Linear spawns
│       │   ├── tracker/_common.mds     # Partial: lines the tracker modules share (no output-dir:, never compiled directly)
│       │   ├── tracker/_steps.mds      # Partial: provider-neutral step text of the tracker operations (no output-dir:, never compiled directly)
│       │   ├── git/_references.mds     # Documents at the references root
│       │   ├── git/_setup_task.mds     # Partial: branch setup and its issue-facts call
│       │   ├── git/_pr.mds             # One file per PR-host operation (provider-independent)
│       │   ├── git/_ops.mds            # Partial: the contracts of the tracker operations and learn-conventions, written once (no output-dir:, never compiled directly)
│       │   ├── git/_ops_pr.mds         # Partial: the contracts of the PR-host operations (no output-dir:, never compiled directly)
│       │   ├── git/_ops_steps.mds      # Partial: the steps the tracker operations run under every provider (no output-dir:, never compiled directly)
│       │   └── .mdsroot                # Pins the MDS project root to src/assets/mds/, so the tracker and git modules can import each other's partials
│       └── scripts/                  # Installed verbatim to ~/.devflow/scripts/, except hooks/assets/orchestrator-charter.md, which devflow init writes
│           ├── archive.mjs            # Starts the selected session archive bundle when the consent file is valid
│           ├── archive-start.cjs      # Checks archive consent and sets up a project after session start
│           ├── hud.sh                # HUD status-line entry script
│           ├── redact-secrets.cjs    # D11 secret scrubber for every posted body and notes file
│           ├── resolve-evidence-policy.cjs # Resolves EVIDENCE_POLICY from .devflow/project.json `evidence` (a retired .devflow/policy.json counts by presence only: required); writes nothing
│           ├── resolve-settings.cjs  # Local settings resolver: folds project.json, config.json and the machine manifest into one settings line, the gate level included; no network, writes nothing
│           ├── resolve-root.cjs      # Root resolver: one call prints the checkout root (`WORKTREE=`) and the ledger root (`LEDGER=`) a command works from; it requires resolve-settings.cjs for the git call and the ledger rule; no network, writes nothing
│           ├── plan-files.cjs        # `claim` makes run folders and prepares report copies. `store` keeps a temporary copy. `collect <run-dir> [--head <commit>] <name>=<value> ...` checks and saves each report by its pair, and with a commit marks each finding whose location is not in it. `locate <commit> <file>:<line> ...` tests locations. `check` validates plan and design paths. `forecast` checks the Overview and Size forecast. `hash` prints a SHA-256. `list reviews open|resolved` selects a review for the current branch. No network calls.
│           ├── review-verdict.cjs    # Prints the merge verdict from the Blocking counts and the security report flag
│           ├── pr-evidence.cjs       # Pure core of test-plan evidence: grammars, markers, the state ladder
│           ├── verify-evidence.cjs   # I/O half of test-plan evidence: check, render, verify, splice, readback, publish, readiness, claim (`readiness --out` and `verify --stale-out` write local files only; `claim` appends claim lines to the local evidence file)
│           ├── release-trace.cjs     # Git-only release trace: last release tag + per-commit trace map
│           ├── claude-md-audit.cjs   # CLAUDE.md @path import audit (read-only): grammar, bounds, display text and stamp format; run by session-start-context and, through the facade, init
│           ├── ci-wait.cjs           # Bounded CI wait for one pushed head: reads gh only, prints one status line, plus a NEXT line with --waits and --fixes; /implement and /resolve call it inline
│           ├── resolve-base.cjs      # Base resolver for branch diffs: at most one bounded fetch of the base per run (none with no origin or a cross-repository PR), one status line (`BASE_REF=<hex|none> …`); /implement calls it inline in `local` mode, where a local base ahead of origin stays the base (keep-local policy), and in `pr` mode on re-validation when `gh` returned a PR; the Git agent's PR operations call it in `pr` mode, where origin's tip wins when it resolves; a fetch killed at its bound can leave a `refs/remotes/origin/<name>.lock` file, which later runs read as fetch-failed until the file is deleted
│           ├── knowledge-okf.cjs    # Checks the .devflow/features/ bundle before a write. It removes a stale migration lock only on proof that its owner ended. Migration uses a journal for recovery and commits only its exact path list.
│           ├── lib/archive-consent.cjs # Reads and writes the private archive consent file
│           ├── lib/archive-runtime.cjs # Checks the archive platform, Node version and installed entry
│           ├── lib/archive-setup.cjs # Checks committed project settings and runs archive setup or cleanup
│           ├── lib/knowledge-format.cjs # Shared format module. The index cache uses `* [{areas}]({slug}/KNOWLEDGE.md) - {description}`. KB frontmatter is authoritative.
│           ├── lib/project-config.cjs # The one parser of .devflow/project.json and .devflow/config.json (installed beside its two callers)
│           └── hooks/                # Capture + memory + curation + ambient hooks
│               ├── capture-prompt        # UserPromptSubmit hook: appends user turn to memory + curation queues (independently gated)
│               ├── capture-turn          # Stop hook: appends assistant turn to memory + curation queues; never spawns
│               ├── capture-question      # PostToolUse hook (matcher: AskUserQuestion): appends answered questions to both queues
│               ├── queue-append          # Shared helper: queue_append_row / queue_append_both / queue_read_gates, and queue_tracked_area, the shell twin of the tracked-areas leaf that gates each append
│               ├── memory-permission     # Sourced helper: the memory worker's staged-path check, allow and deny rule settings JSON, guarded removal at the staged path, result line and one-time notice
│               ├── memory-worker         # Stop hook (runs in parallel with capture-turn): 120s throttle, spawns background-memory-update
│               ├── background-memory-update # Detached worker: claims a batch and installs the checked note (8,192 bytes max)
│               ├── curation-lock         # Shared helper: mkdir-based locking
│               ├── curation-move         # Sourced helper: df_curation_move — the one-time move of the old ledger folder, run by session-start-context and ensure-devflow-init before any folder is created
│               ├── session-start-memory  # SessionStart hook: injects memory + git state; recovers orphaned .pending-turns.processing itself
│               ├── session-start-context # SessionStart hook: when curation is on, adds decision counts and the index path; requests Curate when work is due
│               ├── session-start-orchestrator # SessionStart hook (ambient, presence-gated): injects orchestrator charter (git repos only)
│               ├── pre-compact-memory    # PreCompact hook: saves Git state; creates a stamped note with two sections if there is a HEAD commit and no note
│               ├── preamble              # UserPromptSubmit hook (ambient, presence-gated): slash skip + orchestrator reminder (git repos only)
│               ├── git-marker            # Sourced helper: df_has_git_marker — bounded upward walk to detect git repos (no subprocess)
│               ├── get-mtime             # Shared helper: portable mtime (BSD/GNU stat)
│               ├── hook-bootstrap        # Shared helper: sources debug-trace + common setup
│               ├── hook-log-init         # Shared helper: log initialization
│               ├── debug-trace           # Shared helper: debug tracing (sourced via hook-bootstrap)
│               ├── run-hook              # Shared helper: hook runner with logging; exits 0 when the named script is absent
│               ├── log-paths             # Shared helper: per-project log path resolution
│               ├── ensure-devflow-init   # Shared helper: lazy .devflow/ directory creation
│               ├── ensure-root-gitignore # Maintains the root .gitignore devflow carve-out block (not when git ignores .devflow/ already)
│               ├── json-helper.cjs       # Node.js jq-equivalent operations
│               ├── json-parse            # Shell wrapper: jq with node fallback
│               ├── assets/               # Static prose assets shipped with hooks
│               │   └── orchestrator-charter.md  # Charter source (the full text): devflow init installs a copy rendered for the installed plugins; session-start-orchestrator injects that copy
│               └── lib/                  # Node.js helper modules
│                   ├── decisions-format.cjs # Entry body, Inactive table and index line formatters
│                   ├── curation-store.cjs  # The curation store: validation, projection, history, the lock; every curation read and write
│                   ├── curation-move.cjs   # The one-time move of the old ledger folder to its new name, the backup sweep, the backup row count and the list of the backups' queue files
│                   ├── mkdir-lock.cjs      # mkdir-based lock helpers
│                   ├── project-paths.cjs   # Project slug + path resolution
│                   ├── render-decisions.cjs # Renders decisions.md, pitfalls.md and index.md from the ledger (render / --check CLI)
│                   ├── safe-path.cjs       # Path safety validation
│                   └── tracked-areas.cjs   # Leaf: does git track any entry under the data folders of an area (curation: `.devflow/learning/`, `.devflow/curation/` and the backup folders; memory: `.devflow/memory/`) or at `.devflow` itself? One bounded `git ls-files` call for each area; the store ops, the capture gate, the session start hooks, the memory worker, the settings resolver, the CLI, the HUD and uninstall ask it first
├── scripts/                          # Dev tooling
│   ├── build-mds.ts                  # MDS compiler: command hosts → dist/commands/*.md, agent generator hosts → dist/agents/*.md, reference modules → dist/skills/git/references/**, the off-variant trees and dist/variant-axes.json (see Variant build)
│   ├── bump-version.ts               # Version bump script
│   ├── token-audit/                  # `npm run audit:tokens`: token spend from local transcripts (not shipped)
│   └── update-golden.ts              # Golden fixture regeneration (git-agent target; github-status-lines refuses without --unfreeze)
├── templates/                        # Project-owned templates that ship in the npm package and are never installed
│   └── lint-pack/                    # lint-pack.sh, .lint-pack.conf, README.md: the lean lint pack template
├── tests/                            # Test harness
│   ├── helpers.ts                    # Shared helpers: resolveAgentSource, resolveAllAgents, extractOpSectionFromCorpus, gitAgentSinkCorpus, walkFiles, loadGolden, extractStatusLines, parseFences, isAgentBlock, requireDistFile/requireDistFiles
│   ├── seams/                        # Command→agent input contract
│   ├── goldens/                      # Byte-equality against tests/fixtures/golden/
│   ├── docs/                         # Docs guards — the CLAUDE.md Tracker block cap and the selection-scoped naming
│   ├── guards/                       # Named-collector guards with known-bad probes: literal-agent-paths, retired-wording, numeric-floor-manifest, agent-source-resolver, agent-source-precedence, dist-agents, extended-references, capability-hoist, heredoc-quoting, fence-grammar, provider-scope, requires-closure, no-permission-skip-in-hooks (no hook script spells a permission-skip flag, the skip-all mode or an allow-list flag)
│   ├── tracker/                      # Tracker contract/mechanics split — byte budget, schema scope, hostile values, single-authority registries, reference reachability
│   ├── installer/                    # Generated-reference overlay (converge-not-merge, atomic per-unit swap)
│   ├── integration/                  # Real claude / tarball installs
│   └── fixtures/
│       ├── golden/                   # git-agent.md (regenerated in fixture-only commits); github-status-lines.txt (frozen)
│       └── numeric-floors.json       # Hand-registered ratchet manifest — a floor or ceiling moves either way; its description and the PR give the old value, the new value and the reason (lean-prompts.md, rule 1)
├── docs/
│   └── reference/                    # Extracted reference docs
```

## Plugin Registry

Plugins are entries in `DEVFLOW_PLUGINS` in `src/core/plugins.ts` — no per-plugin directory structure required. Each entry declares:

```typescript
{
  name: 'devflow-implement',
  description: 'Complete task implementation workflow - accepts plan documents, issues, or task descriptions',
  commands: ['/implement'],
  agents: ['git', 'code', 'fix', 'polish', 'harden', 'evaluate', 'test', 'validate', 'knowledge'],
  skills: ['patterns', 'qa', 'quality-gates', 'worktree-support', 'feature-knowledge', 'apply-feature-knowledge'],
  requires: ['git', 'testing', 'test-driven-development', 'software-design', /* … */],
  rules: [],
}
```

The `commands` array lists slash-command names (e.g., `'/implement'`). The installer maps each command name to a compiled `.md` file in `dist/commands/` and copies it to `~/.claude/commands/devflow/`. Skills and rules are copied directly from `src/assets/` with no build step. `skills` are the skills a plugin OWNS and `requires` the ones it uses without owning; the install set is the closure of both over the selected plugins, and a bidirectional guard holds `requires` against what the plugin's commands, agents and skill bodies actually name. Agents are mixed: a hand-authored `src/assets/agents/{name}.md` is copied directly, while an `.mds` generator host is installed from the `dist/agents/{name}.md` it compiles to.

## Installation Paths

Devflow has one install location per machine. `~/.claude` below is the Claude Code directory: `$CLAUDE_CONFIG_DIR` when it is set to an absolute path, else `~/.claude` (D-CLAUDE-CONFIG-DIR). `~/.devflow` is always the machine root; no environment variable relocates it (D-ONE-HOME).

| Asset | Path | Notes |
|-------|------|-------|
| Commands | `~/.claude/commands/devflow/` | Namespaced; installed from `dist/commands/*.md` |
| Agents | `~/.claude/agents/devflow/` | Namespaced; resolved most-preferred-first over `dist/agents/` then `src/assets/agents/`, first hit wins |
| Skills | `~/.claude/skills/devflow:*/` | Namespaced (`devflow:` prefix); installed from `src/assets/skills/`, scoped to the selected plugins and their declared `requires:` |
| Rules | `~/.claude/rules/devflow/` | Flat `.md`; installed from `src/assets/rules/` (plugin-scoped) |
| Scripts | `~/.devflow/scripts/` | Helper scripts |
| Session archive | `~/.devflow/archive/` | Private consent file and versioned bundles. A script update keeps this folder. |
| Session archive store | `<main checkout>/.git/archive-store/` | Private session copies and lessons of one clone. Disable and uninstall keep it. Deletion of the clone deletes it. |
| Session archive code | `<main checkout>/.git/devflow-archive-code` | The last failed setup or curator code. A later successful check deletes the file. |
| Install backups | `~/.devflow/install-backups/<UTC stamp>-<8 hex>/` | Devflow moves files with other names here. With no install record, `init` saves copies in `copies/` under the run folder. |
| Hooks | `~/.devflow/scripts/hooks/` | Installed from `src/assets/scripts/hooks/`; Working Memory hooks |
| Settings | `~/.claude/settings.json` | Devflow configuration |

An archive update keeps each earlier version because a worker can still use it. To repair a bundle with a missing entry file, run `devflow init` with the optional archive package available. Devflow prepares a complete copy before it replaces an incomplete folder of the same version.

## Asset Distribution

Assets live once in `src/assets/` and install to the user's `~/.claude/` — no duplication in the repo. Three host kinds pass through a build first, all compiled by `npm run build:mds`: `.mds` command hosts to `dist/commands/`, `.mds` agent generator hosts to `dist/agents/`, and `.mds` reference modules to `dist/skills/git/references/`. Everything else installs straight from its source file.

| Asset type | Source | Install path | Build step |
|------------|--------|--------------|-----------|
| Skills | `src/assets/skills/{name}/` | `~/.claude/skills/devflow:{name}/` | None — edit → init |
| Agents (hand-authored) | `src/assets/agents/{name}.md` | `~/.claude/agents/devflow/{name}.md` | None — edit → init |
| Agents (generator host) | `src/assets/agents/{name}.mds` → `dist/agents/{name}.md` | `~/.claude/agents/devflow/{name}.md` | `npm run build:mds` |
| Rules | `src/assets/rules/{name}.md` | `~/.claude/rules/devflow/{name}.md` | None — edit → init |
| Commands | `src/assets/commands/{name}.mds` → `dist/commands/{name}.md` | `~/.claude/commands/devflow/{name}.md` | `npm run build:mds` |
| Off variants | `dist/<axes>-off/{commands,agents}/{name}.md`, for hosts with an arm on each axis the tree turns off | `~/.claude/{commands,agents}/devflow/{name}.md`, in place of the normal file for those switches | `npm run build:mds` |
| Variant manifest | `dist/variant-axes.json`, written by every build | Not installed; the installer reads it when any axis is off | `npm run build:mds` |
| Skill references (generated) | `src/assets/mds/**/*.mds` → `dist/skills/git/references/**` | `~/.claude/skills/devflow:git/references/**` | `npm run build:mds` |
| Skill references (generated, compliance off) | The same modules → `dist/compliance-off/skills/git/references/**` | `~/.claude/skills/devflow:git/references/**`, in place of the row above, on a machine with compliance off | `npm run build:mds` |
| GitHub posting recipes (static) | `src/assets/skills/git/references/github-posting.md` | `~/.claude/skills/devflow:git/references/github-posting.md` with compliance on; removed by exact name with compliance off | None — edit → init |
| Scripts (root) | `src/assets/scripts/*.cjs`, `lib/`, `archive.mjs`, `hud.sh` | `~/.devflow/scripts/` | None — edit → init |
| Scripts (hooks) | `src/assets/scripts/hooks/` | `~/.devflow/scripts/hooks/` | None — edit → init |

`templates/lint-pack/` is not an asset. It ships in the npm package, `devflow init` never installs it, and devflow never runs the template itself. A project copies the folder, owns the copy and wires it as a root `lint-pack` script or `Makefile` target, which Validate runs last at the `lean` gate level and at no other level. The script finds the faults a linter does not in the branch diff. A project clears an accepted match with an allow glob in `.lint-pack.conf`. The template README describes the wiring.

### Variant build

The build splits prompts on four axes: curation, compliance, tdd and design. `VARIANT_AXES` and `VARIANT_STATES` in `src/core/curation-variants.ts` define the axes and their order. A marker sits alone on its line in a host or a partial that the host uses.

| Axis | Markers |
|------|---------|
| Curation | `<!-- curation:on -->`, `<!-- curation:off -->`, `<!-- curation:end -->` |
| Compliance | `<!-- compliance:on -->`, `<!-- compliance:off -->`, `<!-- compliance:end -->` |
| TDD | `<!-- tdd:on -->`, `<!-- tdd:off -->`, `<!-- tdd:end -->` |
| Design | `<!-- design:on -->`, `<!-- design:end -->` |

An `on` arm stays only in variants with its axis on. An `off` arm stays only in variants with its axis off. Design has no `off` arm. One axis can nest inside an arm of another axis, but their markers must not overlap. A tdd or design marker in a reference module or a workflow folder file causes a build error. Workflow folders have no tdd or design arms, so the build writes them only under tdd-on and design-on keys.

`scripts/build-mds.ts` writes the all-on prompt to `dist/commands/` or `dist/agents/`. It writes one off variant for each non-empty subset of the host's arms. The tree name joins the off axes in table order and adds `-off`. An axis with no arm does not affect the file that the host uses. The off trees are siblings. The build removes stale files from each tree separately.

Only Code and Triage have tdd arms. Triage also has curation and compliance arms, so it alone uses `dist/compliance-tdd-off/` and `dist/curation-compliance-tdd-off/`. Only `/implement` and Evaluate have design arms. Both have a file in `dist/design-off/`. Only `/implement` has files in `dist/curation-design-off/`, `dist/compliance-design-off/` and `dist/curation-compliance-design-off/`.

The compliance-off references tree is complete, not a patch over `dist/skills/git/references/`. It holds every file of `installedReferenceManifest({ compliance: false })` in `src/core/mds-variants.ts`: the files of the posting operations (`POSTING_OPS`) and the publication-gate document are absent, and a module with no compliance arm is a byte copy of the compliance-on file. It is the one source root of a compliance-off install (`COMPLIANCE_OFF_SKILL_REFS_OUTPUT_DIR`, chosen by `skillRefsSourceDir` in `src/core/assets.ts`). When that root is absent, the install refuses before it writes a file and never falls back to the compliance-on references. The build records each off reference as written, so the orphan prune of `dist/compliance-off/` keeps it. Three flat files sit outside the pruned `pr/` and `tracker/` subtrees, and a compliance-off install keeps them out of the skill copy and removes any an earlier install left, by exact name, through `COMPLIANCE_OFF_REMOVED_SKILL_FILES` in `src/core/compliance-off-files.ts`: `publication-gate.md`, `github-posting.md` and `implement-evidence-asks.md`. The copy exclusion, the removal and the restore are in `src/targets/claude-code/compliance-off-files.ts`.

The build writes `dist/variant-axes.json` after the output trees. Its shape is `{ "version": 1, "hosts": { "<kind>/<name>": { "curation": <bool>, "compliance": <bool>, "tdd": <bool>, "design": <bool> } } }`. Each flag says whether the host has an arm on that axis. An absent `tdd` or `design` flag means the host has no arm on that axis.

The installer checks trees with only off machine axes, in order from most to fewest off axes. It checks the normal file last. `offVariantDirs` in `src/core/assets.ts` defines this order. For example, with compliance and design off, it checks these trees in order:

1. `dist/compliance-design-off/`
2. `dist/compliance-off/`
3. `dist/design-off/`
4. The normal output tree.

If any axis is off, the installer first reads the variant manifest. `requiredVariantFiles` lists each file for the exact set of off axes that the host has arms for. In the example, `/implement` needs its `compliance-design-off` file and Evaluate needs its `design-off` file. `requireVariantFiles` checks that each required file exists and that the copy will use it. If the manifest is absent or invalid, or if either check fails, the installer refuses before it writes any file. The error tells you to run `npm run build:mds`. The installer reads no variant manifest when all four axes are on. `npm run build:cli` does not write the manifest or the prompt trees.

Eight hosts have a compliance arm: `/implement`, `/resolve`, `/code-review`, `/bug-analysis`, `/plan`, `/release`, Git and Triage. `COMPLIANCE_VARIANT_HOSTS` in `tests/fixtures/mds-manifest.ts` lists them. Git has no curation or design arm, so its `compliance-off` prompt also serves a machine with curation and design off.

The markers are interim. Native conditionals in the MDS compiler replace them later. The header comment of `src/core/curation-variants.ts` gives the one-to-one mapping.

### Packaging

`npm pack` ships `dist/` (compiled JS, commands, compiled agents, the off-variant trees with the compliance-off skill references among them, the variant manifest `dist/variant-axes.json`, and generated skill references), `src/assets/` (skills, agents — hand-authored `.md` and `.mds` generator hosts alike — rules, scripts), `src/targets/claude-code/templates/` (the install templates) and `templates/lint-pack/` (the lint pack template: a script, an example config and a README). No `plugins/` or `shared/` directories are included. The `files` field lists `dist/` whole, so a new tree under `dist/` ships with no change to it. `tests/packaging.test.ts` checks that the pack list holds the manifest and the variants that the rosters name. It also packs seeded files, to show that a file under each off tree ships.

### Adding a Skill to a Plugin

1. Ensure skill exists in `src/assets/skills/{skill-name}/`
2. Add skill name to the plugin entry's `skills` array in DEVFLOW_PLUGINS (`src/core/plugins.ts`)
3. Run `node dist/cli.js init` to install

### Adding an Agent to a Plugin

1. Ensure the agent source exists in `src/assets/agents/` — either a hand-authored `{agent-name}.md`, or an `.mds` generator host `{agent-name}.mds` declaring `output-dir: dist/agents` in its leading steering block
2. Add agent name to the plugin entry's `agents` array in DEVFLOW_PLUGINS
3. For a generator host, run `npm run build:mds` to compile it to `dist/agents/{agent-name}.md`
4. Run `node dist/cli.js init` to install

### Agents

All agent sources live in `src/assets/agents/`. Eight (`synthesize`, `polish`, `test`, `validate`, `curate`, `setup`, `explore`, `plan`) are hand-authored `.md` files. The other fifteen (`git`, `track`, `code`, `fix`, `refactor`, `design`, `architect`, `debug`, `knowledge`, `research`, `review`, `harden`, `triage`, `skim`, `evaluate`) are `.mds` generator hosts. `npm run build:mds` compiles them to `dist/agents/{name}.md`. The three Code hosts import `_partials/_code.mds`. Design and Architect import `_partials/_design.mds`. A partial declares no `output-dir:`. The build does not compile it directly.

The installer resolves each declared agent over `agentSourceDirs()` in `src/core/assets.ts` — `dist/agents/`, then `src/assets/agents/` — and copies the first hit, so a compiled artifact supersedes a hand-authored file of the same name. When neither directory has the agent, the install throws naming both candidate paths and `npm run build:mds` rather than silently skipping it. `npm run build:cli` alone (TypeScript) does not produce installable agents; `npm run build` runs both steps.

The curation, compliance, tdd and design switches select the installed variants. See [Variant build](#variant-build) for the source order. `devflow init` and the four switch commands use `convergeVariantAxes`. The switch commands update the installed prompt variants without adding prompts for unrelated plugins. A repository can narrow curation at run time but cannot change the installed files.

With the machine's curation switch off, init omits Curate and `devflow:apply-decisions`. This applies with ambient mode on or off. With curation on, Devflow installs Curate if a selected plugin owns it. `devflow curation --enable` and `devflow init --curation` restore it and apply any saved Curate model choice again. The Curate removal step affects only `agents/devflow/curate.md` in the Claude Code config directory. It removes a link at that path without following it. It refuses a linked `agents/devflow` folder and leaves user agents elsewhere alone.

The manifest records `installedVariants` (`{ curation, compliance, tdd, design }`) only after a clean update. If the Curate step fails, that run skips its path in every model update pass. The failure does not stop model updates for other agents. See [Architecture](architecture.md) for the update and status rules.

## Settings

`devflow init` gets the destination `settings.json` path from `getInstallTarget`. If that file does not exist, init uses `src/targets/claude-code/templates/settings.json`; otherwise, it merges into the existing file if init can read and parse it. If init cannot read or parse a user or managed settings file, it leaves that file alone and reports what it could not apply. The template's `${DEVFLOW_DIR}` placeholder is an install-time token, replaced with the machine root (`~/.devflow`) as the file is written; it is not read from the environment.

Included settings:
- `statusLine` - Configurable HUD with presets (replaces legacy statusline.sh)
- `hooks` - Capture + Curation hooks (UserPromptSubmit, PostToolUse, Stop, SessionStart, PreCompact)
- `env.ENABLE_TOOL_SEARCH` - Deferred MCP tool loading (~85% token savings)
- `env.ENABLE_LSP_TOOL` - Language Server Protocol support
- `env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` - Agent Teams (not in settings template by default; enabled on demand via the optional `agent-teams` Claude Code flag — `devflow flags --enable agent-teams`)
- `permissions.deny` - Optional deny list with `Bash` and `Read` rules. A fresh Recommended install leaves it off. Init keeps any existing list in its current place unless you choose to change it.

The package does not ship a `.claudeignore` template. Init does not create or edit that file.

## Capture + Curation Hooks

After a successful init, the capture hooks stay registered. Each queue write uses its own switch in `~/.devflow/manifest.json`: `features.memory` or `features.curation`. Devflow keeps `features.learning` equal to `features.curation`. If they disagree, curation is off. At run time, the capture hooks treat a missing manifest or switch as on. The checkout's `.devflow/project.json` or `.devflow/config.json` can turn a feature off with `features.<name>: false`. These files cannot turn a feature on (D-FEATURES-NARROW-ONLY).

Working memory and curation are off on new installs and after `devflow init --reset` without feature overrides. When both are off, the capture hooks run but add no queue rows. With working memory on and curation off, the hooks can still add memory rows. Use `devflow memory --enable/--disable/--status` or `devflow init --memory/--no-memory` for memory. Use `devflow curation --enable/--disable/--status` or `devflow init --curation/--no-curation` for curation.

| Hook / Worker | Event | Purpose |
|---------------|-------|---------|
| `capture-prompt` | UserPromptSubmit | Appends the user turn to `.devflow/memory/.pending-turns.jsonl` and `.devflow/curation/.pending-turns.jsonl` (each gated independently); emits no directive |
| `capture-turn` | Stop | Appends the assistant turn to both queues; never spawns anything |
| `capture-question` | PostToolUse (matcher: `AskUserQuestion`) | Appends each answered question as a `{role:"qa"}` row to both queues |
| `memory-worker` | Stop (runs in parallel with `capture-turn`; the worker leaves a queue holding only user rows for its next run) | After the 120s throttle (keyed by `.working-memory-last-trigger` mtime), spawns `background-memory-update` as a detached `nohup` worker, a `claude -p` run on `agents.memory` (default `claude-sonnet-5-5`, high effort; `devflow agents` overrides it) |
| `background-memory-update` | Detached worker (started by `memory-worker`) | Claims a batch under the queue lock and pairs turns by session. Runs `claude -p` on `agents.memory` (default `claude-sonnet-5-5`, high effort). The model writes to `WORKING-MEMORY.md.new`. The worker stamps a copy and checks its sections and its 8,192-byte limit. It swaps the copy into place only if the current note checksum still matches. |
| `session-start-memory` | SessionStart | Loads the note as `additionalContext` with a Git state header. Skips notes above 8,192 bytes. The header shows a mark for four hours after the last batch that mixes sessions, in the batch or with the session ID in the note stamp. It advises one worktree for each parallel session. Recovers orphaned batches. Shows each worker notice (`path`, `denied`, or `note`) once as `systemMessage`, even if there is no note. |
| `session-start-context` | SessionStart | When curation is on in the checkout, adds decision counts and the path of `index.md`. With pending work and no fresh claim, adds the `--- CURATION MAINTENANCE ---` directive to start Curate in the background without a message to the user. See [model selection](hooks.md#curation-pipeline). |
| `pre-compact-memory` | PreCompact | Saves Git state to `backup.json`. If there is a HEAD commit and no note, creates a stamped note with `## Now` and `## Progress`. For a detached HEAD, the stamp uses `branch: (detached)`. |
| `session-start-orchestrator` | SessionStart (ambient, presence-gated) | Injects the installed orchestrator charter (rendered for the installed plugins by `devflow init`) as `additionalContext`; silent outside git repos |
| `preamble` | UserPromptSubmit (ambient, presence-gated) | Slash skip and orchestrator reminder; silent outside git repos |

**Memory flow:** When memory is on, the capture hooks add events to the checkout's memory queue. The worker uses this queue to update `WORKING-MEMORY.md`. SessionStart loads the current note. See [Working Memory](../working-memory.md).

**Curation flow:** Only when curation is on in the checkout can `session-start-context` ask the main model to start Curate. Devflow installs Curate only when the machine's curation switch is on and a selected plugin owns the agent. When the main model starts Curate, the agent claims the queue. It updates entries through the curation ops, releases the claim, and gives a short report.

`devflow memory --disable` writes `features.memory: false` to `~/.devflow/manifest.json`, removes the three memory hooks and drains the current repo's memory queue; the always-on capture hooks stay registered (shared with curation) and stop appending to the memory queue. Use `devflow memory --clear` to clean up pending memory queue files across all projects, or `devflow curation --clear`/`--reset` for the curation queue and curation state.

Hooks auto-create `.devflow/` on first run — no manual setup needed per project.

**Data folders that git tracks.** A folder that git tracks holds the repository's own content, not devflow's data. While git tracks a file in `.devflow/memory/` (the memory area), or in the curation, old ledger or backup folders at the ledger root (the curation area), or a `.git` entry stands and git does not answer, devflow reads and writes no file in that area's folders. `unknown` pauses like `tracked`. Each area is judged on its own, at each event. The settings line reads `MEMORY=off` or `CURATION=off`; the capture hooks append no row to the queue of the area; the curation store ops, the memory hooks and the memory worker leave the folders alone; the session start hooks send one fixed notice; `devflow curation` and `devflow memory` print the same notice and change nothing; the HUD shows no curation counts; and `devflow uninstall` keeps the folders. The notice tells the user to run `git ls-files .devflow` to find the files and `git rm --cached <file>` to untrack them. The pause leaves no marker, so untracking the files ends it at the next event. The rules are in the Tracked data folders paragraph of `docs/reference/architecture.md`.

Before 3.8 the folder was `.devflow/learning/`. A project that still has it moves it to `.devflow/curation/` at the next `devflow init` or session start, and a move that finds both folders keeps the loser as `.devflow/learning.backup-<stamp>-<8 hex>` (see the Curation Pipeline section of `docs/reference/hooks.md`). No devflow command deletes a backup, except `devflow uninstall`. It removes the backup with the project data, after you confirm. `devflow curation --reset` and `devflow curation --clear` leave the backup in place. `devflow curation --status` prints its pending rows, and you delete it by hand when it shows none.

## Project Knowledge

Knowledge files in `.devflow/curation/` capture decisions and pitfalls that agents can't rediscover at runtime. Three are rendered:

| File | Format | Source | Purpose |
|------|--------|--------|---------|
| `decisions.md` | ADR-NNN (sequential) | Rendered by `render-decisions.cjs` from `decisions-ledger.jsonl` after every ledger write | Architectural decisions — why choices were made |
| `pitfalls.md` | PF-NNN (sequential) | Rendered by `render-decisions.cjs` from `decisions-ledger.jsonl` after every ledger write | Known gotchas, fragile areas, past bugs |
| `index.md` | Compact ADR/PF index | Rendered by `render-decisions.cjs` from `decisions-ledger.jsonl` alongside `decisions.md`/`pitfalls.md` | Compact write-time index consumed by workflow commands via plain Read |

The data behind them is gitignored. Apart from the queue, which the capture hooks append to and `devflow curation` can drain or reset, only the curation store (`src/assets/scripts/hooks/lib/curation-store.cjs`) writes it, under the one `.decisions.lock` (D-ONE-LEARNING-LOCK):

| File | Holds |
|------|-------|
| `decisions-log.jsonl` | Observations, the content authority. A v2 row holds `schema: 2`, `id`, `type`, `title`, `rule`, `why`, `scope`, `provenance`, an optional `evidence` list, and the counters plumbing keeps (`observations`, `first_seen`, `last_seen`) |
| `decisions-ledger.jsonl` | Entries. Each row is its log row's projection plus what is about the entry rather than in it: the anchor, `decisions_status` and the ledger-owned `date`, `last_verified`, `last_attempt`, `status_note`, `superseded_by`, `encoded_at` and `retired_on` |
| `decisions-log.archive.jsonl` | Observations rotated out of the log |
| `decisions-history.jsonl` | The last three prior versions of each observation whose content a write replaced, with its entries (D-CONTENT-HISTORY) |
| `*.rejected.jsonl` | Malformed lines a writer moved aside before rewriting their file (D-QUARANTINE-MALFORMED) |
| `*.pre-v2.jsonl` | Copies of the log, the ledger and the archive, made once by the first write to a tree that still held v1 rows (D-V1-BACKUP-ONCE) |
| `.pending-turns.jsonl`, `.pending-turns.processing`, `.pending-turns.owner` | The queue, the claimed batch and its owner's token (D-OWNED-CLAIM) |

The Curate agent writes only through `json-helper.cjs` ops. Each runs from the project root, takes any text it needs as one JSON object on stdin, and never creates `.devflow/curation/`: where it is absent, a writer refuses (D-NO-STRAY-TREE), and where git tracks a file in the curation folders, or does not answer, every op refuses and reads and writes nothing:

- `put-observation --create|--update|--reinforce` validates and stores an observation. An update carries the whole content and never merges (D-PUT-NOT-MERGE), and the active entries the observation backs are re-projected and re-rendered under the same lock (D-PUT-REPROJECTS).
- `assign-anchor <decision|pitfall> <obs_id>` promotes an observation the ledger does not carry yet, numbering by the ledger registry and skipping any number a tracked file cites (D-LEDGER-REGISTRY, D-E4-SKIP).
- `refresh-anchor <anchor>…` re-projects active v2 entries from their log rows; with `--verified` it stamps only `last_verified`.
- `retire-anchor <anchor> <Encoded|Superseded|Retired|Deprecated>` takes a path and a quote checked at the verify ref (D-ENCODED-QUOTE), an active successor, or a reason; `restore-anchor <anchor>` makes an inactive entry active again and due for review.
- `claim-due` names the verify ref and hands out, and leases for a day, the entries maintenance checks next (D-DUE-ORDER); `rotate-observations` archives the observations no entry carries once they have been idle 30 days (D-ROTATE-UNREFERENCED).
- `claim-queue` and `release-claim` take and release the queue; `list` and `show` only read.

An entry's content changes only by re-projection from its log row (D-LOG-CONTENT-AUTHORITY). A v1 row (`pattern` and `details`) renders exactly as before (D-V1-BYTE-STABLE) until maintenance rewrites it as a v2 observation.

`decisions.md` and `pitfalls.md` open with `<!-- TL;DR: N decisions -->` or `<!-- TL;DR: N pitfalls -->`, the count of active entries and nothing else, then a notice that the file is generated. Active entries render in full, and each file ends with an Inactive table (anchor, status, note) listing its inactive entries, which keep their numbers. SessionStart injects the two TL;DR counts and the path of `index.md`. Agents read full files when relevant to their work. `index.md` lists active entries only, has no TL;DR line and is not injected at SessionStart — it is the write-time artifact consumed via plain Read by workflow commands at invocation time.

## HUD (Heads-Up Display)

The HUD (`dist/hud/index.js`) is a configurable TypeScript status line. `HUD_COMPONENTS` in `src/hud/config.ts` lists the default components:

- Directory, Git branch, Git ahead/behind, diff stats, release info, and worktree count.
- Model, context usage, version badge, and session cost.
- Claude and Codex quota, provider quota rows (`limitQuota`), provider sign-in state, todo progress, config counts, and curation counts.

The HUD stores `{ enabled, detail, forecast }` in `~/.devflow/hud.json`. Use `devflow hud` with `--status`, `--enable`, `--disable`, `--detail`, `--no-detail`, `--forecast`, or `--no-forecast`.

The `weekForecast` component is off by default. The HUD adds it only when the HUD is on and `forecast` is `true`. The component uses `rate_limits.seven_day` from stdin. The `sessionDuration` component is not in the default list.

The HUD reads `context_window.current_usage` and `rate_limits` from Claude Code's JSON stdin. The context part shows the tokens in the context against the window size, for example `210k / 1M`. The tokens are the sum of `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens`. Without `current_usage` or the window size, it shows `used_percentage`. For Codex and other provider quotas, the HUD runs `tokenmeter hud` once on a cache miss. `devflow init` saves the tool path in `~/.devflow/tokenmeter.json`. The HUD omits each quota without a valid reading. The `limitQuota` component shows one row per provider after the capacity line, in Gemini, Kimi, Cursor order. See [HUD (Status Line)](../cli-reference.md#hud-status-line) for the switches and refresh rules.

**Time limits.** Each part of the line has a limit of 0.9 seconds, and all Git commands of one draw share 0.8 seconds. The limit cannot stop the `config` and `cost` parts, which read small local files in one step. If there are more than 500 cost files, each draw moves up to 500 of them into the cost archive. Until 500 or fewer are left, the HUD omits the weekly and monthly totals. When a part fails or is late, the HUD shows the other parts and adds `not ready: <parts>` to the first line. The parts are `git`, `transcript`, `curation`, `quota`, `providers`, `config` and `cost`. When Git does not give a value, the HUD omits it or marks it with `?`: `main?` is a branch with an unknown tree state. If a whole draw fails or takes 2 seconds, the HUD prints `Devflow: status line not ready`.

**Transcript.** A draw reads only the text that the session added since the last draw, and at most 32 MiB. The HUD saves its position and its totals for each session in `~/.devflow/cache/transcripts/`. The files hold skill names and counts, but no session text. When the HUD sees a long session for the first time, it needs several draws to read it. Until then, it omits the skill count and the todo progress. When a new session starts, the HUD removes positions that are more than seven days old.

**Update check.** No draw waits for npm. A process of its own asks npm for the newest version once a day, or once an hour after a failure. The badge uses the last known version.

## Namespace Ownership and Orphan Sweep

### Devflow-Owned Namespaces

Devflow claims four namespaces inside `~/.claude/`:

| Namespace | Path | Content |
|-----------|------|---------|
| Commands | `~/.claude/commands/devflow/` | One `.md` file per command (e.g., `implement.md`) |
| Agents | `~/.claude/agents/devflow/` | One `.md` file per agent (e.g., `code.md`) |
| Rules | `~/.claude/rules/devflow/` | One `.md` file per rule (e.g., `security.md`) |
| Skills | `~/.claude/skills/devflow:*/` | One directory per skill (e.g., `devflow:software-design/`; `devflow.software-design/` on Windows) |

These four namespaces hold the installed asset files. `devflow init` also writes `~/.claude/settings.json` (hook registrations, flags — including the `view-mode` enum flag, whose `viewMode` settings key is written only when non-default; `neutralValue: 'default'` suppresses the key when view-mode is left at its default value) and `~/.devflow/` state files (manifest, migrations tracking, proxy config). The `devflow:` prefix on skills prevents collisions with other tool ecosystems.

Do not keep your own files in Devflow install folders.
Use shadows in `~/.devflow/skills/<name>/` and `~/.devflow/rules/` to change installed skills and rules.
Keep your commands and agents in the top-level `commands/` and `agents/` folders of the Claude directory.
Do not use the `devflow/` subfolders.

With an install record, `init` replaces changed Devflow files without a copy.
Without one, `init` can save and name copies before it changes the install.
An install moves files with other names from these folders to `~/.devflow/install-backups/`.
A bare legacy skill folder, such as `skills/python`, moves too, but only when its `SKILL.md` is a copy that a release of devflow installed.
See [Files that devflow did not ship](../cli-reference.md#files-that-devflow-did-not-ship) for the backup rules.

### Orphan Sweep (install and selective uninstall)

An orphan is an installed asset whose name is no longer in the plugin registry — typically a retired or renamed agent/command/skill. Without active cleanup, orphans accumulate on disk indefinitely.

**Mechanism** (`src/core/orphan-sweep.ts: sweepOrphanedAssets`):

1. Read the directory listing for the target namespace.
2. Apply a name extractor (strips `.md` for agents/commands; strips `devflow:` prefix for skills).
3. Delete every entry whose extracted name is **not** in the `knownNames` set and that the caller's `mayRemove` check allows. An install allows only a name that an earlier release shipped, or a leftover of an interrupted install. It moves every other entry to the install backup folder first.
4. Return a `SweepResult` with counts and per-item errors — failures are non-fatal.

**When it runs** (`src/targets/claude-code/installer.ts: installViaFileCopy` and `src/cli/commands/uninstall.ts: sweepDevflowNamespaces`):

- **On every install** (`devflow init`): `installViaFileCopy` runs three sweeps — skills are swept before the skill-copy phase; commands and agents are swept after their respective copy phases. Either way, retired assets are removed on every `devflow init`, including partial installs.
- **On full uninstall** (`devflow uninstall`): `removeAllDevFlow` calls `sweepDevflowNamespaces` after removing its registry-and-legacy-list entries so that any orphaned `devflow:*` skill directories that left the registry are also cleaned up.
- **On selective uninstall** (`devflow uninstall --plugin <name>`): `sweepDevflowNamespaces` runs after per-plugin file removal. `knownNames` spans ALL plugins (not just the ones being uninstalled), so assets belonging to non-selected plugins are never swept.

The skills sweep matches entries starting with `devflow:` against `getAllSkillNames()` — non-Devflow skill directories are untouched.

### Full Uninstall (`devflow uninstall`)

With no terminal, a full uninstall needs `--yes` (D-UNINSTALL-NEEDS-YES). Before the first change in the user scope, `saveUninstallCopy` copies `manifest.json` and the Claude settings file to `~/.devflow/uninstall-copy/` (D-UNINSTALL-COPY). `devflow init` seeds its choices from that manifest when `~/.devflow/manifest.json` does not exist. The folder is in neither list of uninstall.ts (`userContentPaths`, `installArtifactPaths`): it adds no question, and only a confirmed full wipe removes it.

`removeAllDevFlow` removes the entire owned namespace directories and the scripts directory:

```
rm -rf ~/.claude/commands/devflow/
rm -rf ~/.claude/agents/devflow/
rm -rf ~/.claude/rules/devflow/
rm -rf ~/.devflow/scripts/
```

This removal takes each of these folders whole, with any file in it that devflow did not ship. `~/.devflow/install-backups/` is user content: a keep-data uninstall keeps it, and the full-wipe prompt of an interactive uninstall lists it before the wipe.

If `~/.devflow/archive/` exists, uninstall first turns the archive off. It stops if an archive setup is in progress. It removes the project hooks before it removes the Devflow settings. If either step fails, the scripts and bundles stay, and uninstall exits 1. Uninstall then removes unused bundles, stale setup markers and temporary consent files. It keeps `consent.json` if a store stays, a project folder does not exist, or a project has the state `no`. It removes the selected bundle last, then removes the other Devflow files.

Skills are removed individually rather than by namespace directory, because `~/.claude/skills/` is shared with other tools. Two separate passes run to avoid deleting foreign dirs:
- **Prefixed** (`devflow:name`): removed for every skill in the live registry ∪ `LEGACY_SKILL_NAMES`.
- **Bare** (unprefixed): removed only for entries in the frozen `LEGACY_SKILL_NAMES` list. A bare dir whose name matches a current registry skill is by construction foreign to Devflow (the `devflow:` namespace shipped in commit dcecda3, 2026-03-30) and must not be deleted.

### Selective Uninstall (`devflow uninstall --plugin <name>`)

1. Revert external-model overrides in the installed agents' frontmatter via `revertExternalAgents`, while their files are still present.
2. Compute assets to remove via `computeAssetsToRemove` — skills and agents shared by remaining plugins are retained.
3. Remove individual files for each asset (agents, commands, skills, rules) belonging to the selected plugins.
4. Run `sweepDevflowNamespaces` for a registry-diff sweep across all three namespaces — catches any orphaned files whose names left the registry regardless of this uninstall run.
5. Re-stamp the installed `/code-review` command's language-focus line from the plugins that remain (`restampInstalledCommands`), so a removed language plugin's focus leaves the line with its skill.
6. Re-render the installed orchestrator charter from the manifest record minus the removed plugins (skipped with no record); an uninstall never creates the file.
7. Drop the selected plugins from `manifest.plugins` via `removeManifestPlugins`, so the next `devflow init` does not reinstall them — `knownPlugins` and every other key stay.
8. If `devflow-ambient` was selected, remove its hook from `settings.json`.

### Install Artifacts Removed on Uninstall

`removeDevFlowInstallArtifacts` removes Devflow-generated files from `~/.devflow/` during a full uninstall, even if you keep your documents. Devflow creates them again as needed.

| Artifact | Path | Notes |
|----------|------|-------|
| Manifest | `~/.devflow/manifest.json` | Plugin/feature state |
| Migrations | `~/.devflow/migrations.json` | Run-once migration state |
| Agent overrides | `~/.devflow/agent-models.json` | Stale keys re-apply to renamed agents on reinstall |
| Logs | `~/.devflow/logs/` | Per-project hook logs (capped at the 200 most recently written folders) + `proxy.log` |
| Costs | `~/.devflow/costs/` | Session cost history |
| Report copies | `~/.devflow/report-copies/` | [Temporary agent replies](hooks.md#temporary-report-copies) |
| Cache | `~/.devflow/cache/` | Model-discovery and HUD component caches |
| Provider quota tool path | `~/.devflow/tokenmeter.json` | Path that the HUD uses to run `tokenmeter hud` for Codex and other provider quotas |
| Proxy state | `~/.devflow/proxy.json`, `proxy-routing.json`, `proxy.pid`, `.proxy-spawn.lock/` | Relay runtime state. `proxy.json` can also record the Node.js and Devflow paths for the session-start entry. |
| Provider state | `~/.devflow/proxy-provider-state.json` | Sign-in snapshot for `proxy --status` and the HUD. It also holds the session notice. |
| Held-agent state | `~/.devflow/proxy-relay-hold.json` | Session start records the hold for the HUD. The file has mode `0600` and does not control routes. |
| Provider modes | `~/.devflow/proxy-providers.json` | Saves provider mode overrides. No override means `auto`. |
| Fallback ownership | `~/.devflow/proxy-routing-owned.json` | Records the exact fallback values that Devflow wrote. |
| Provider notice claims | `~/.devflow/.proxy-notice-seen/` | Lets only one session show each provider notice. It also records the one-time routing notices, which two sessions can both show if they start together. |
| Provider check marker | `~/.devflow/.proxy-doctor.json` | Records a check reservation or the process for an active check. |
| Routing update lock | `~/.devflow/.proxy-update.lock/` | Serializes changes to the config, provider records, and agent model files. |
| Manifest lock | `~/.devflow/manifest.json.lock/`, `manifest.json.lock.stale-<pid>-<12 hex>/` | A lock directory (it holds one `holder` token file) that a crash, or a failed cleanup of a stale break, leaves behind. Only a real directory of exactly that name goes |

The provider session-start entry is `dist/provider-session-start.js` in the installed package, next to `dist/cli.js`. It is not an install artifact in `~/.devflow/`.

If a routing update or provider check is active, uninstall keeps the routing files and defers the full wipe. Retry after the check or update ends.

User-authored files (`~/.devflow/skills/`, `~/.devflow/rules/`, `preference-profile.md`, the per-provider tracker conventions in `~/.devflow/tracker/`, an earlier release's `tracker.md` and its `tracker.md.{provider}.bak` copies, `curation.json` and the older `learning.json`, `hud.json`) are **never** removed by `removeDevFlowInstallArtifacts` — only by a confirmed full `~/.devflow/` wipe in an interactive session.
