---
type: Feature Knowledge
feature: installer-shadowing-init-seed
title: Init Seeding, Manifest & Managed Config
description: "Use when changing init seeding (resolveInitSeed), --reset, --recommended, language detection, manifest self-heal, writeManagedConfig, old-entry lines, --hud-only, proxy preflight or migrations. Keywords: init-seed."
tags: [architecture]
directories: [src/cli/commands/init.ts, src/cli/commands/init-seed.ts, src/core/project-languages.ts, src/core/manifest.ts, src/core/feature-config.ts, src/core/migrations.ts, src/core/old-project-data.ts, src/cli/commands/proxy.ts]
created: 2026-10-10
updated: 2026-12-31
---

# Init Seeding, Manifest & Managed Config

## Rules

- **KB-AP-1** `--reset` and `--plugin` never combine: factory reset and partial install are mutually exclusive, and init rejects the pair before seeding.
- **KB-AP-2** `resolveSeedFlags` does not adopt only default-ON flags: it adopts EVERY absent registry flag at its `defaultValue`. Default-OFF flags arrive as `false`/`null` (inactive), not missing; a `null` value means deliberately unset.
- **KB-AP-3** Never run `reapplyAgentMapping` before proxy preflight resolves: GPT model lines would materialise in agent files even after a preflight failure, breaking dormancy.
- **KB-AP-5** Never write `.devflow/config.json` as a full-file overwrite: it drops the hand-written per-repo `tracker` override and every key Devflow does not manage. Go through `mergeManagedConfig` (`D-CONFIG-PRESERVE-UNMANAGED`).
- **KB-AP-6** Seed `FeatureSeed` from the manifest, not a per-repo file. A repository can narrow knowledge at run time, not set machine defaults.
- **KB-AP-8** `--hud-only` over a prior install never rewrites the manifest as a fresh HUD-only install: it keeps every recorded choice and turns on `features.hud`. Only a HUD-only record also gets the current `version` and `installFormat`; a plugin install keeps both, because its prompts did not change (`D-HUD-ONLY-PRESERVE`).
- **KB-AP-9** init never repairs a personal `config.json`: a malformed, duplicate-key or unreadable file is left byte for byte and a warning is printed (`D-CONFIG-STRICT-PARSE`, `D-CONFIG-NO-REPAIR`).
- **KB-AP-10** init writes no repository file at HOME (`D-INIT-NOT-HOME`): a git root whose realpath is HOME's counts as no repository.
- **KB-AP-11** Never write `settings.json` non-atomically: every writer goes through `writeSettingsFileAtomic` (`D-SETTINGS-ATOMIC`).
- **KB-AP-12** `resolveSeedFeatures` spreads the tracker object and never returns `FEATURE_DEFAULTS.tracker` by reference: a downstream mutation would corrupt the module-level default for every later call.
- **KB-AP-13** Never gate a prompt outside the Advanced questions on `process.stdin.isTTY` alone: use `canAsk` or `modePromptShown`, or `--recommended` asks a question in a terminal.
- **KB-AP-14** The language scan reads a rule's `paths:` only as a one-line JSON array: another YAML form gives no globs, and that plugin is silently never detected.
- **KB-INV-1** Every `FeatureSeed` field seeds from the manifest alone and falls back to `FEATURE_DEFAULTS`; `--reset` null-seeds the manifest so every field collapses to its registry default.
- **KB-INV-2** `FlagsRecord` key-presence encodes "known to this install": present = known, absent = adopt on next init, `null` = neutral; there is no `knownFlags` field.
- **KB-INV-3** The seeding helpers in `init-seed.ts` are pure and I/O-free.
- **KB-INV-4** The manifest records the FINAL resolved value after preflight (a failed proxy preflight forces `proxyEnabled = false` before the write).
- **KB-INV-5** `mergeManagedConfig` is the single merge site: it keeps every key the file has, drops `RETIRED_CONFIG_KEYS`, and overwrites only `reviewPublication` by name.
- **KB-INV-6** Init applies flags non-interactively: no TUI opens in either init path; `devflow flags` bare on a TTY is the sole TUI entry.
- **KB-INV-7** Init's summary and status lines come from the state the run acts on (`D-INIT-REAL-OUTCOME`).
- **KB-INV-8** The migration runner marks a migration applied for each return that does not throw and has no `retry: true`; a throw or `retry: true` leaves it pending until the next init, with no cap or backoff.
- **KB-INV-9** Adoption at the registry default never overwrites a user-owned setting: `resolveInitSeed` applies `respectUserOwnedSettings` after `resolveSeedFlags`, and `--reset` (empty snapshot) is the one path that restores the factory default over a user value (`tests/init-seed.test.ts`).
- **KB-INV-10** init carries `manifest.features.tracker.servers` through untouched (it is set by `devflow tracker --servers` alone): the seed's tracker spread keeps it, the install stamps the agents with it, the final manifest write puts it back, and an absent value stays absent.
- **KB-INV-11** Full init carries the stored gate level as a raw value (`carriedGateLevel`) unless `--reset`, `--gate-level` or a prompt answer replaces it. The seed stays manifest-only and pure (wizard-flags KB).
- **KB-INV-12** When init asks no plugin question, a saved selection stays (a language plugin the user left out does not come back); only a run with none takes the default workflow plugins plus the language plugins that fit the project. A saved HUD-only install stays HUD-only when such a run has no install option (only `--recommended` or `--verbose`).
- **KB-INV-14** The install warnings print on every exit after the install, also when the manifest step stops init (`reportInstallWarnings`).
- **KB-INV-13** A run that cannot ask, with no `--security` flag, leaves the deny list where it is when the saved mode and disk disagree, or when a managed list stays managed (`tests/init-recommended-e2e.test.ts`).
- **KB-INV-15** The manifest lock `manifest.json.lock` (`src/core/manifest-lock.ts`) covers the switch writes (`writeMachineFeature`, the compliance switch), the installed-variants record and the `readManifest` heal; the other manifest writers take no lock. A stale lock is broken by rename-then-verify, and a writer checks `stillHeld()` before it writes (`tests/core/manifest-lock.test.ts`).
- **KB-INV-16** `writeMachineFeature` (`devflow knowledge|behavior|tdd|design --enable/--disable`) writes nothing when the manifest already records the value (`D-NOOP-TOGGLE`), so a no-op leaves `updatedAt` unmoved. After its bounded wait it writes without the lock rather than refuse a switch; the heal skips a busy lock and writes only while the file still holds the bytes it read.

## Overview

`devflow init` is state-aware: a pure seeding module computes the initial prompt state from the existing manifest, project config, `settings.json` and the registry, so a re-init starts from what the machine already chose and adopts only what is new. The same module family owns the manifest snapshots init reads and writes, the managed per-repo config write, the lines on old entries, `--hud-only`, the proxy preflight ordering, and the one-time migrations. The wizard step modules are in the wizard-flags and tracker-wiring KBs; the `.gitignore` block and CLAUDE.md audit are in the init-artifacts KB.

## Init Seeding Layer (`src/cli/commands/init-seed.ts`)

- **Composition:** `resolveInitSeed(seedManifest, settingsSnapshot, plugins) → InitSeed` carrying `features: FeatureSeed`, `flags: FlagsRecord`, `workflowPlugins: string[]`, `languagePlugins: string[]`. View mode lives in `flags['view-mode']` and attribution suppression in `flags['suppress-attribution']`; there are no separate fields, and `seedManifest?.features.viewMode` is retired.
- **Feature seeding** (`resolveSeedFeatures(manifest: ManifestData | null)`): each feature switch takes its value from the manifest or uses `FEATURE_DEFAULTS` if there is no value. New installs and resets take `FEATURE_DEFAULTS`: feature knowledge and tdd on; behavior, design, proxy and compliance off. `gateLevel` is the one RAW field (type `unknown`, required so the compiler forces every seed site): it copies `manifest.features.gateLevel` as stored with no default operator, so a valid level, a malformed value, `null`, `false`, `0` and `''` all survive a promptless init. The gate-level wizard step and `--gate-level` are the only init paths that change it (`devflow gates --set` writes it too), and `--reset` removes it because the reset seed holds no manifest. The seed stays manifest-only: a manifest `readManifest()` refuses reads as none, so its raw level reaches the wizard step and the manifest write through init's own `readStoredGateLevel` and `carriedGateLevel` override, and this module stays pure (wizard-flags KB). It takes no project config input. Knowledge seeds from the manifest; project settings can narrow it at run time (`D-FEATURES-NARROW-ONLY`). Like `compliance`'s `rawCompliance` spread, `rawTracker` is spread (`{ ...rawTracker }`).
- **Flag seeding** (`resolveSeedFlags(manifestFlags: FlagsRecord | null, registry)`): (1) `null` (fresh install) → all registry flags at `defaultValue`; (2) non-null → spread the manifest record, then adopt `defaultValue` for each registry flag whose key is absent. Unknown IDs from old manifests pass through unchanged (forward compatibility). Then `resolveInitSeed` runs the result through `respectUserOwnedSettings(flags, manifestFlags, settingsSnapshot)` from core (`D-ADOPT-RESPECTS-USER`): a guarded setting flag the manifest does not record, whose key already holds a value that is not its managed shape (a user's own `"1h"` under `subagentPromptCacheTtl`), seeds OFF instead of ON, so adoption never overwrites a deliberate choice. A flag the manifest records keeps its value. `--reset` hands an empty snapshot (`resolveResetGatedInputs`), so nothing is detected and the factory default stands. The flags TUI applies the same rule to its starting rows (wizard-flags KB).
- **Plugin seeding** (`resolveSeedPlugins`): fresh install → non-optional workflow plugins preselected, empty language list. Old manifest (no `knownPlugins`) → split existing into workflow/language buckets, adopt nothing. Re-init with `knownPlugins` → split plus adopt newly-added non-optional selectable plugins not in `knownPlugins`.
- **Selection with no question** (`resolveUnaskedPlugins(saved, projectLanguages, allPlugins)`, pure): `--recommended` and every non-TTY run with no `--plugin`. See "Init That Asks Nothing".
- **Install-time plugin resolution** (`resolvePluginsToInstall(selectedPlugins, allPlugins)`, pure): an empty selection takes all non-optional plugins. Otherwise, it takes only the selected plugins from the registry. A non-empty result always includes `devflow-core-skills` if the registry defines it.
- **Reset gate** (`resolveResetGatedInputs`): `--reset` zeroes `seedManifest`, `seedConfig` AND `seedSettings`. Only `seedManifest` and `seedSettings` feed `resolveInitSeed`; `seedConfig` survives solely to seed `reviewPublication` at the managed-config write site (`seedConfig?.reviewPublication ?? DEFAULT_CONFIG.reviewPublication`).
- **View-mode resolution:** `resolveInitSeed` resolves in three priorities — (1) `resolveExistingViewMode(settingsSnapshot)` (a non-`'default'` value from current `settings.json` wins; it returns `undefined` for `'default'` so the `??` chain falls through); (2) `readViewMode(flags)` from the spread manifest record (non-`'default'` wins); (3) `'default'`. Both resolvers live in `src/core/flags.ts`.
- **suppress-attribution resolution** (`resolveExistingAttributionSuppression`): an exported pure one-liner returning `settingHoldsManagedShape(settingsSnapshot, 'suppress-attribution') ? true : undefined` (type `true | undefined`), delegating to the single equality oracle (wizard-flags KB). Priority in `resolveInitSeed`: (1) the exact shape on disk → `true`; (2) `flags['suppress-attribution']` from the manifest record; (3) `false`. The fold uses `=== true`. `--reset` zeroes the snapshot and manifest, so a factory reset always resolves `false`.
- **CLI toggles** (`applyCliToggles`): explicit feature flags (`--no-knowledge`, `--proxy`, `--tracker <id>`) applied on top of the seed; undefined means not specified and the seed value is kept. It takes `Partial<Omit<FeatureSeed, 'gateLevel'>>` and returns the seed's raw `gateLevel` untouched: `resolveGateLevelForInit` is the one precedence site for the gate level (`--gate-level`, then the wizard answer, then the stored value), so a gate-level arm here would be a second one.
- **Flags applied non-interactively (D40):** after `applyCliToggles`, `init.ts` applies `enabledFlags` directly. Fresh install: all registry flags at `defaultValue`. Re-init: spread the manifest record, adopt defaults only for absent flags. Outcome line: `Flags: ${activeCount} active — customize any time with 'devflow flags'`. `getDefaultFlagsRecord` is not imported by `init.ts`; `viewModeExplicit` is exclusively `!!options.reset`.

## Init That Asks Nothing (`--recommended`, no terminal)

`init.ts` sets `canAsk = isTTY && !--recommended` before the plugin step (`--recommended` with `--advanced` is rejected just above it). It guards the plugin questions, the deny list conflict question and the admin prompt for removing a managed list (`removeManagedDenyList(…, canAsk)`). `resolveSecurityAction`'s last parameter is named `isTTY`, but init passes it `canAsk`.

**Selection.** A saved selection is the seed's workflow and language plugins, so newly added non-optional plugins are still adopted. With none (new install, `--reset`, a fresh HUD-only install), it is the default workflow plugins plus the detected languages.

**Language detection** (`detectLanguagePlugins(root, languagePlugins)`, `src/core/project-languages.ts`): a plugin fits when the repository holds a file, tracked or new and not ignored, that matches the `paths:` globs of one of its rules. The shipped rules are the one record of which files a language covers. There is no scan without a git root (a HOME-rooted repository counts as none), and a project git cannot list gives none. Each listing is bounded by `LIST_TIMEOUT_MS` and `LIST_MAX_BUFFER`; a cut listing with any output still counts as a match. The scan does not take its answer from the shell's or the repository's Git settings (`tests/core/project-languages.test.ts`). It runs Git through `runGit` (`src/core/git.ts`), which stops waiting after its time limit even if Git has not exited; the old-data lookup and the tracked-area probe share it.

**Deny list.** When init keeps the detected state (`denyListKept`), it skips the whole deny list step, so a kept managed list is not refreshed from the template. The manifest records the detected state. An explicit `--security` flag wins. With no Advanced questions there is no managed confirmation, so a `managed` result that is not kept goes to user settings and is recorded as `user`.

**Last lines** (`src/cli/commands/install-report.ts`): `formatUnaskedPlugins` (no `--plugin`) says what is installed and how to change it, and names a fitting language plugin that the saved selection lacks with its `--plugin=` command. `formatUnaskedDenyList` says the kept list's state and the `devflow security` command that changes it.

Choosing Recommended at the Setup-mode prompt is not `--recommended`: the plugin questions have already run, and `modePromptShown` opens the steps gated on it.

## Manifest Snapshots (`src/core/manifest.ts`)

- `ManifestData.features.flags: FlagsRecord` — key-presence = known to this install; `null` = deliberately unset/neutral; absent key = adopt on next init. It replaced the former `knownFlags: string[]`. `parseManifestFlags(features, knownFlags)` handles three on-disk shapes: A — legacy `string[]`, migrated by `migrateLegacyFlagsToRecord` (folding in the separate `features.viewMode`), reports `legacy: true`; B — an object, already a `FlagsRecord`, spread into a fresh record (no mutation), `legacy: false`; C — missing/other, an empty record. The legacy `features.knownFlags` is read only to feed Case A and is NOT carried into `ManifestData`. `readManifest` then runs `sanitizeFlagsRecord` (values back through `coerceFlagValue`) as defence against schema drift.
- `ManifestData.knownPlugins?: string[]` — all `DEVFLOW_PLUGINS` names at the last install. Absent in older manifests; `readManifest` self-heals through a local `asStringArray` (every element must be a string; a mixed/garbage array self-heals to `undefined`). It is a top-level field.
- `ManifestData.features.proxy: boolean` — whether external model routing was enabled at the last install; self-heals to `false`. The written value is the **final resolved value after preflight**.
- Machine switches: `hud`, `rules`, `proxy`, `compliance`, `knowledge`, `behavior`, `tdd`, `design` and `tracker` are machine-wide. The manifest also carries the stored choices of removed features (`CARRIED_CHOICE_KEYS`: `memory`, `curation`, `learning`, `decisions`) as stored, so a return to devflow 3 finds them, and keeps `ambient`; a new install and a reset record them off (`NEW_INSTALL_CHOICES`). A repository can narrow knowledge with `features.knowledge: false` in `.devflow/project.json` or `config.json` (`D-FEATURES-NARROW-ONLY`). `readManifest` treats absent `knowledge` (with no legacy `kb` key) as `true` (`D-FEATURES-ABSENT-ON`). The tracker group's self-heal and its hard-null exemption are in the tracker-wiring KB. `readManifest(devflowDir, { onWarning })` takes an optional warning sink that `normalizeTrackerFeature` uses for a malformed `tracker.servers` (dropped whole, read as the default list); init passes `p.log.warn` for its hoisted manifest read.
- **Machine switch reads** (`src/core/feature-switch.ts`): `knowledge` and `tdd` read ON when absent, `behavior` and `design` read OFF when absent (`D-BEHAVIOR-OPT-IN`, `D-DESIGN-OPT-IN`), and only an explicit boolean decides. `isMachineFeatureOn` reads the raw manifest, not `readManifest`, because a read-only status must not write a heal; `resolve-settings.cjs` mirrors it for `knowledge`.
- `resolvePluginList` (manifest.ts) filters `DELETED_PLUGIN_NAMES` in memory (hub KB).

## Managed Per-Repo Config Write (`src/core/feature-config.ts`, `D-CONFIG-PRESERVE-UNMANAGED`)

`.devflow/config.json` is user-editable and almost entirely NOT Devflow's: `FeatureConfig` holds `reviewPublication` (Devflow-managed) and an optional hand-written per-repo `tracker` override (`TrackerConfigOverride`, never Devflow-written), plus whatever keys a user adds. Knowledge is a machine switch in `~/.devflow/manifest.json`. A repository can narrow it only through `features` (`D-FEATURES-NARROW-ONLY`). The reader ignores the top-level keys in `RETIRED_CONFIG_KEYS`; a managed write drops them.

`mergeManagedConfig(existing, managed: ManagedConfig)` is the single merge site: it starts from every key the file already has, drops `RETIRED_CONFIG_KEYS`, then overwrites only `reviewPublication` by name (`ManagedConfig = Omit<FeatureConfig, 'tracker'>`). `writeManagedConfig` (init's entry point) is the ONLY production caller — there is no full-file writer, and no per-repo toggle command writes this file (`devflow knowledge --enable/--disable` writes `~/.devflow/manifest.json` via `writeMachineFeature`). The merge holds under `--reset`, which restores `reviewPublication` to `'auto'` through `managed` and leaves the rest alone.
- **Strict parse (`D-CONFIG-STRICT-PARSE`, `D-CONFIG-NO-REPAIR`):** `writeManagedConfig` judges the file with the resolvers' strict parser (`lib/project-config.cjs`, loaded through `loadProjectConfigLib`): a malformed, duplicate-key or unreadable file is left byte for byte and a Result names why for init to print as a warning. A bare `JSON.parse` once read a syntax error as empty and the rewrite deleted the user's tracker override.
- **Links (`D-CLI-NO-SYMLINK`):** it reads and writes nothing under a `.devflow` that is a symbolic link; its temp copy is created with `wx` (an entry already at that name is never written through) and removed again when a later write, close or rename fails; the Result names why.
- `readConfig` always returns a config (falling back to `DEFAULT_CONFIG`); `readConfigIfPresent` returns `null` when absent or malformed, so seeding can tell "not configured yet" from "configured with specific values".

## `--hud-only`, Version 3 Updates and Old Entries (`init.ts`)

**Retired flags.** `--ambient`, `--memory`, `--curation` and their `--no-` forms, and `--scope user`, print one line and init goes on. `--scope local` or another value exits 1 before any write (`resolveRetiredScopeOption`).

`buildHudOnlyManifest` (`D-HUD-ONLY-PRESERVE`) builds the manifest that `--hud-only` writes. A readable prior install keeps its `features.gateLevel` value. `--hud-only` refreshes the scripts but not the installed prompts.

**Version 3 updates.** `inspectInstallUpdate(paths, manifest)` (`retired-commands.ts`) returns `needsUpdate` and `hudOnly`; an update is needed where the recorded `installFormat` is below `INSTALL_FORMAT` (raise it when a full init must remove more retired hooks) or the version is empty. A HUD-only install of version 3, or a first HUD-only run that stopped, updates with `--hud-only`; a plugin install needs a full init, and partial commands refuse until then. An unreadable or recovered manifest is never HUD-only. `removeLegacyHookFiles` (`legacy-hooks.ts`) owns the list of retired hook files for the full init and the HUD-only path. It also removes `hooks/assets/` when that folder is empty.

**Old entries** (`reportOldProjectData`, `core/old-project-data.ts`). At the end of a full init, devflow names by path what version 3 left in this project: the ledger and backup folders that hold entries, with the `devflow archive` command for the one folder the archive reads unless the project settings forbid it, and the files with raw turns, which the user can delete. It reads no file content, follows no symbolic link and writes nothing (`tests/old-project-data.test.ts`).

## Proxy Preflight and `reapplyAgentMapping` Ordering (`init.ts`)

When `proxyEnabled` is true entering the install apply pass, `runProxyPreflight` runs **before** the settings mutation block (`buildRealPreflightDeps`, `swallowSettingsReadError: true`). A failed preflight emits `p.log.warn` and forces `proxyEnabled = false` without aborting init. `reapplyAgentMapping` runs **after** the preflight block — load-bearing, since GPT model assignments materialise in agent frontmatter only while proxy is enabled and it must use the final value. **Init-only optimisation:** the call is skipped when `readAgentMapping` returns an empty agents map AND `proxyEnabled` is false (pinned by `tests/init-proxy.test.ts`). The variant converge runs earlier, straight after the file copy, and already carries each agent's `model:`/`effort:` into the variant it writes, so this later reapply is the authority behind that carry (curation-variants KB).

## Other Init Behaviours

- **Atomic settings writes (`D-SETTINGS-ATOMIC`):** init, the toggles, debug and uninstall write `settings.json` through `writeSettingsFileAtomic` (`src/core/fs-atomic.ts`): a sibling temp file renamed into place, and for a symlinked `settings.json` the file the link resolves to, so a dotfiles-managed link survives. `tests/guards/settings-atomic-write.test.ts` holds `src/` to the one helper. `devflow debug` rejects a present `env` that is not an object (`D-DEBUG-ENV-OBJECT`) rather than writing a key `JSON.stringify` drops.
- **Not at HOME (`D-INIT-NOT-HOME`):** a git root whose realpath is HOME's (a dotfiles repository; `isSameLocation` in `src/core/same-location.ts`, shared with uninstall) is treated as no repository: no `.devflow/config.json` (which would land in the machine root), no `.claudeignore`, no `.gitignore` block, no per-project migration, HOME dropped from the discovered `.claudeignore` targets, and one notice. `tests/init-location-invariance.test.ts` pins it as one of its covered locations.
- **Downgrade warning (`D-INIT-DOWNGRADE-WARN`):** `formatDowngradeWarning` fires when the manifest names a newer version than the running CLI, naming both and `npx devflow-kit@latest init`; it does not block.
- **Real outcomes (`D-INIT-REAL-OUTCOME`):** The Recommended summary's `.claudeignore` row reads `will try to create`, `already present` or `skipped`. `resolveClaudeignoreOutcome` checks the same `projectRoots` that init writes to. After the writes, init lists the files it created and counts the failures. The safe-delete status names each startup file that init installed, upgraded or could not change, or says already configured (`SafeDeleteAction`, `formatSafeDeleteStatus`). `safeDeleteTargets` gives the files: the one of the login shell and the one that Claude Code reads (`D-SAFE-DELETE-CLAUDE-SHELL`). A hint names only a step the user can still take.
- **Re-init is idempotent:** the `re-init` section of the `tests/install-snapshot.test.ts` goldens pins an empty diff against the first init. It checks executable modes (`D-SCRIPTS-EXEC-SCOPE`, hub KB) and key order (`D-KEY-ORDER`, wizard-flags KB). The frozen machine-wide snapshot is the regression net for the one-install-scope model.

## Migrations (`src/core/migrations.ts`)

The `MIGRATIONS` registry (typed `readonly AnyMigration[]`) has these global entries: `canonicalise-agent-keys-v1`, which renames legacy keys in `~/.devflow/agent-models.json` to their canonical names, `canonicalise-agent-keys-v2`, which runs the same body (`canonicaliseAgentKeysRun`) under an id of its own so a machine that already recorded v1 still has the keys of the agents whose legacy slugs are still mapped rewritten, and `tracker-conventions-per-provider-v1`, which moves a legacy `~/.devflow/tracker.md` to `~/.devflow/tracker/{provider}.md` by its frontmatter provider through `migrateLegacyTrackerConventions` (`src/core/tracker.ts`; `fs.rename`, so a symlink moves itself; never overwrites; a file with no registry provider stays in place with one warning; the legacy single counter is removed). Its I/O failure THROWS, so the runner does not mark it applied and retries it on the next init.
- **`AnyMigration`** is the discriminated union `Migration<'global'> | Migration<'per-project'>`, so TypeScript narrows `run()` by `scope` and no `as Migration<'global'>` cast is needed.
- **`canonicaliseAgentKeys`** returns `{ agents, didMutate, renamed, dropped, guardDropped }`: which keys were renamed, dropped (canonical key already present, old value discarded) and guard-dropped (prototype-pollution guard). `run()` is one linear flow: parse → canonicalise → write → report.
- **Shared envelope parser:** `parseAgentMappingEnvelope(filePath)` from `agent-models.ts` (I/O, BOM-strip, JSON parse, shape validation) serves both `readAgentMapping` (in-memory canonicalisation) and the migration (disk rewrite).
- **Failure modes:** `runGlobalMigration` marks a migration applied for each return that does not throw and has no `retry: true`. `canonicalise-agent-keys-v1` and `-v2` (one shared body) catch all I/O failures and return them as `warnings`, so a failed write is silently marked applied and never retried. Net impact is low: `readAgentMapping` canonicalises on EVERY read, so the disk file self-heals on the next write. The reverse hazard is known too: the runner leaves a THROWING migration, or one that returns `retry: true`, pending on every `devflow init` forever, with no cap or backoff. The tracker entry is bounded by what can fail (a rename and an rm inside `~/.devflow`). `copy-git-override-to-track-v1` is the user of `retry: true`. It retries the failures that can pass: a busy, unverified or unusable update lock, a group-writable `~/.devflow`, a read error, invalid JSON, a failed write and a lost lock. It applies with one warning that names `devflow agents --set track`, and keeps a paid-model warning, when the file itself breaks the row or byte limit (a mapping at the row limit, a save over the byte limit, an oversized file). A future fix should make genuine I/O failure (as distinct from "malformed file, skip it") throw. `migrations.json` is removed by `removeDevFlowInstallArtifacts`, so migrations re-run cleanly on reinstall.

## Anti-Patterns

- **KB-AP-1** `--reset --plugin` is rejected before reaching seed resolution.
- **KB-AP-2** The correct invariant: an absent key from an old manifest adopts the registry default (whatever it is); a `null` value is deliberately unset.
- **KB-AP-3** Running the mapping earlier materialises GPT model lines after a failed preflight, breaking the dormancy invariant.
- **KB-AP-5, KB-AP-9** A full-file overwrite, or a "repair" of a file the strict parser rejects, destroys user-authored content; the merge keeps unmanaged keys and the strict parser stops the write.
- **KB-AP-7** The drain waits for `manifestWritten: true`.
- **KB-AP-13** The Advanced questions test `isTTY` directly because `--recommended` never reaches them. `tests/init-recommended-e2e.test.ts` makes the built CLI read stdin as a terminal and fails on any prompt that opens.

## Gotchas

- **KB-AP-14** A new language plugin needs a rule with such a `paths:` line; `tests/core/project-languages.test.ts` checks that every language plugin can be detected.

- **KB-INV-8** The failure mode of `canonicalise-agent-keys-v1` and `-v2` (one shared body) is silent (see Migrations); `readAgentMapping`'s in-memory canonicalisation is the safety net.
- **KB-INV-2** `knownPlugins` is top-level; the `knownFlags` array no longer exists in `ManifestData`.
- **KB-AP-6** `resolveSeedFeatures` takes only a `ManifestData | null`: seeding a `FeatureSeed` key from `readConfigIfPresent` lets one repository's value look like the machine choice.
- **`resolveExistingViewMode` returns `undefined` for `'default'`:** the literal is treated as "no opinion" so the `??` chain falls through.
- **Wizard-gate and prompt-IO facts** live in the wizard-flags KB (the compliance, attribution and gate-level steps, and the shared gate predicate) and the tracker-wiring KB (the tracker step); init calls each gate with the same shape so the two paths cannot drift.

## Key Files

- `src/cli/commands/init.ts` — consumes `InstallReport` and `InitSeed`; the proxy preflight block and `reapplyAgentMapping` call (ordering load-bearing); the exhaustive `ShadowSkipReason` switch; `formatSweepSummary`; `reportOldProjectData`; `buildHudOnlyManifest`; `persistManifestThenConvergeTracker`; `formatDowngradeWarning`; `resolveClaudeignoreOutcome`; passes the settled switches to `installViaFileCopy` and calls `convergeVariantAxes` straight after it
- `src/core/project-languages.ts` — `detectLanguagePlugins`
- `src/cli/commands/install-report.ts` — `formatUnaskedPlugins`, `formatUnaskedDenyList`
- `src/targets/claude-code/post-install.ts` — `resolveSecurityAction`, `removeManagedSettings` (`canAsk`)
- `src/cli/commands/init-seed.ts` — `resolveInitSeed`, `resolveSeedFeatures`, `resolveSeedFlags`, `resolveSeedPlugins`, `resolveUnaskedPlugins`, `resolvePluginsToInstall`, `resolveResetGatedInputs`, `applyCliToggles`, `FEATURE_DEFAULTS`, `resolveExistingAttributionSuppression`, `InitSeed`, `FeatureSeed`
- `src/core/manifest.ts` — `ManifestData`, `parseManifestFlags`, `readManifest` (self-heals; optional `onWarning`), `writeManifest`, `syncManifestFeature`, `resolvePluginList`
- `src/core/feature-config.ts` — `FeatureConfig`, `DEFAULT_CONFIG`, `readConfig`, `readConfigIfPresent`, `writeManagedConfig`, `mergeManagedConfig`, `ManagedConfig`, `RETIRED_CONFIG_KEYS`, `classifyConfigBytes`
- `src/core/migrations.ts` — `MIGRATIONS`, `AnyMigration`, `canonicaliseAgentKeys`, `runGlobalMigration`
- `src/cli/commands/proxy.ts` — `applyDisableToSettings`, `buildRealPreflightDeps`, `addProxyHooks`, `removeProxyHooks`, `applyProxyEnv`, `stripProxyEnv`
- `src/core/fs-atomic.ts` — `writeSettingsFileAtomic`, `writeFileAtomicExclusive`
- `src/core/feature-switch.ts` — the machine feature switches: read predicates and the one toggle write
- `src/core/old-project-data.ts` — `findOldProjectData`
- `src/cli/commands/retired-commands.ts` — `INSTALL_FORMAT`, `inspectInstallUpdate`, `RETIRED_COMMAND_LINES`
- `tests/install-snapshot.test.ts`, `tests/init-location-invariance.test.ts`, `tests/init-proxy.test.ts`, `tests/guards/settings-atomic-write.test.ts` — the re-init, location, ordering and atomic-write pins

## Related

- `.devflow/features/installer-shadowing/KNOWLEDGE.md` — hub: install pipeline and the symbol split `resolvePluginList` uses
- `.devflow/features/installer-shadowing-wizard-flags/KNOWLEDGE.md` — wizard gates, prompt IO, flags pipeline and the managed-shape oracle seeding delegates to
- `.devflow/features/installer-shadowing-tracker-wiring/KNOWLEDGE.md` — the tracker group of the manifest and init's tracker convergence
- `.devflow/features/installer-shadowing-curation-variants/KNOWLEDGE.md` — the converge that runs straight after the file copy
- `.devflow/features/installer-shadowing-init-artifacts/KNOWLEDGE.md` — the `.gitignore` block init writes and the audit step init prints
- `.devflow/features/installer-shadowing-uninstall/KNOWLEDGE.md` — the inverse boundaries (artifacts vs user content)
- `.devflow/features/external-model-routing/KNOWLEDGE.md` — proxy lifecycle, preflight protocol, agent frontmatter rewriting
- `.devflow/features/test-harness/KNOWLEDGE.md` — install-snapshot capture and normalisation
