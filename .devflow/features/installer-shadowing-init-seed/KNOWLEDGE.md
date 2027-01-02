---
type: Feature Knowledge
feature: installer-shadowing-init-seed
title: Init Seeding, Manifest & Managed Config
description: "Use when changing init seeding (resolveInitSeed), --reset, --recommended, language detection, manifest self-heal, writeManagedConfig, queue drain, --hud-only, proxy preflight or migrations. Keywords: init-seed."
tags: [architecture]
directories: [src/cli/commands/init.ts, src/cli/commands/init-seed.ts, src/core/project-languages.ts, src/core/manifest.ts, src/core/feature-config.ts, src/core/migrations.ts, src/cli/commands/proxy.ts]
created: 2026-10-10
updated: 2026-12-25
---

# Init Seeding, Manifest & Managed Config

## Rules

- **KB-AP-1** `--reset` and `--plugin` never combine: factory reset and partial install are mutually exclusive, and init rejects the pair before seeding.
- **KB-AP-2** Do not apply an absent active flag default on a saved install. Ask about it or leave it untouched and name it. Absent neutral defaults can seed silently; `null` is deliberately unset.
- **KB-AP-3** Never run `reapplyAgentMapping` before proxy preflight resolves: GPT model lines would materialise in agent files even after a preflight failure, breaking dormancy.
- **KB-AP-4** No default selection (seeded, unasked or the empty-selection fallback) may include `devflow-ambient` while the ambient switch is off (`D-AMBIENT-FOLLOWS-SWITCH`). An explicit `--plugin=ambient` installs it even then.
- **KB-AP-5** Never write `.devflow/config.json` as a full-file overwrite: it drops the hand-written per-repo `tracker` override and every key Devflow does not manage. Go through `mergeManagedConfig` (`D-CONFIG-PRESERVE-UNMANAGED`).
- **KB-AP-6** Never reintroduce a `readConfigIfPresent` branch for any `FeatureSeed` key, and never seed `memory`/`curation`/`knowledge` from a per-repo file: whichever repo init runs in would override every other repo's choice.
- **KB-AP-7** Never drain a switched-off feature's queue before the manifest write lands: a concurrent session still reading "on" would append turns that survive the disable.
- **KB-AP-8** `--hud-only` over a prior install never rewrites the manifest as a fresh HUD-only install: it keeps every recorded value and flips only `features.hud` (`D-HUD-ONLY-PRESERVE`).
- **KB-AP-9** init never repairs a personal `config.json`: a malformed, duplicate-key or unreadable file is left byte for byte and a warning is printed (`D-CONFIG-STRICT-PARSE`, `D-CONFIG-NO-REPAIR`).
- **KB-AP-10** init writes no repository file at HOME (`D-INIT-NOT-HOME`): a git root whose realpath is HOME's counts as no repository.
- **KB-AP-11** Never write `settings.json` non-atomically: every writer goes through `writeSettingsFileAtomic` (`D-SETTINGS-ATOMIC`).
- **KB-AP-12** `resolveSeedFeatures` spreads the tracker object and never returns `FEATURE_DEFAULTS.tracker` by reference: a downstream mutation would corrupt the module-level default for every later call.
- **KB-AP-13** Do not gate a setting on terminal presence alone. Use `resolveAsk` and `shouldAsk`. A CLI override or platform limit suppresses its question. A terminal `--recommended` run stays promptless.
- **KB-AP-14** The language scan reads a rule's `paths:` only as a one-line JSON array: another YAML form gives no globs, and that plugin is silently never detected.
- **KB-INV-1** Seed machine choices from the saved manifest or uninstall copy, never from repository config. Each setting in `INIT_SETTINGS` has a `start` and a `recommended` value. Only a fresh full install uses the Recommended profile; reset discards the seed choices.
- **KB-INV-2** `knownSettings` maps each setting ID to the version of its question or description the person has seen. A manifest without the map infers old settings from its version. An empty map means nothing is known. The flags record tracks seen flags by key, and `knownPlugins` tracks seen commands.
- **KB-INV-3** The seeding helpers in `init-seed.ts` are pure and I/O-free.
- **KB-INV-4** The manifest records the FINAL resolved value after preflight (a failed proxy preflight forces `proxyEnabled = false` before the write).
- **KB-INV-5** `mergeManagedConfig` is the single merge site: it keeps every key the file has, drops `RETIRED_CONFIG_KEYS`, and overwrites only `reviewPublication` by name.
- **KB-INV-6** Init does not open the flags TUI. It can ask one question about newly active flag defaults and a separate attribution question. `devflow flags` on a terminal opens the TUI.
- **KB-INV-7** Init's summary and status lines come from the state the run acts on (`D-INIT-REAL-OUTCOME`).
- **KB-INV-8** The migration runner marks a migration applied for each return that does not throw and has no `retry: true`; a throw or `retry: true` leaves it pending until the next init, with no cap or backoff.
- **KB-INV-9** `seedInitFlags` uses the init write rule. The final `convergeFlagsIntoSettings` folds the latest settings before it strips flags. Init keeps a hand value that differs from the desired and last owned values. Reset replaces eligible flag values; it does not bypass the settings read check.
- **KB-INV-10** init carries `manifest.features.tracker.servers` through untouched (it is set by `devflow tracker --servers` alone): the seed's tracker spread keeps it, the install stamps the agents with it, the final manifest write puts it back, and an absent value stays absent.
- **KB-INV-11** Explicit `--gate-level` wins, then the question answer, then a carried value. Recommended on a fresh install records `lean` if no level is carried. Other runs with no stored level leave the key absent until a choice. Init can carry a raw level from a rejected manifest; reset discards it.
- **KB-INV-12** Without a plugin question, init preserves the saved command and language selection. A fresh selection uses starter commands and detected languages. An unseen workflow command is offered on re-init or named without install; the choice record does not mark a deferred command as seen.
- **KB-INV-13** An explicit deny-list choice wins when init can verify the files. Without one, init keeps any list it finds in its current place. A saved user list can get missing shipped rules; an existing managed list does not refresh. A fresh Recommended install starts with no list.

## Overview

`resolveInitSource` distinguishes a new install, a saved install, an uninstall copy and a rejected manifest. A HUD-only record does not count as a full install. `resolveInitSeed` reads no files. It takes saved choices, the settings snapshot and the plugin registry; `init.ts` owns reads and writes.

## Init Profiles and Questions

- `resolveInitProfile` selects `recommended` only for a new install with `--recommended` or a Yes answer. All other runs use `start` for missing choices. A fresh reset follows the same profile rule. A rejected manifest uses start values and gets a warning.
- `resolveAsk` yields `all`, `new` or `none`. A fresh terminal run asks for commands, languages and whether to use Recommended. No or `--customize` gives all applicable questions. A plain saved run asks only about new settings. No terminal, `--recommended` or `--plugin` gives none. A rejected manifest in a terminal gets all applicable questions without the Recommended question.
- A new setting that defaults to on needs a question. A new active flag default on a saved install stays untouched unless the person accepts it. An applicable new switch without a saved value stays off and is named if init cannot ask. Do not mark a skipped question as seen. Keep the version baseline only for a manifest with no `knownSettings` map.
- A saved choice or explicit flag wins over a profile default. A platform limit still wins over each choice. For example, do not ask about or start external models on a platform that cannot run the relay.
- `resolveResetGatedInputs` discards the manifest, project config and settings snapshot for the seed. Init still uses live disk data to check ownership, deny placement and file write safety.
- `resolvePluginsToInstall` includes core skills and adds the ambient plugin when its switch is on. An empty explicit selection adds no commands. An explicit `--plugin=ambient` can install the plugin with its switch off.
- `detectLanguagePlugins` uses tracked files and unignored new files. It reads rules' `paths:` as one-line JSON arrays. A promptless saved run reports a suitable missing language without installing it.

## Settings and Result Notes

- Never write a user or managed settings file that init cannot read or parse. This rule also applies to `--hud-only`. Continue the parts that do not need that file. Name the file and the skipped effects. If JSON parses but the deny list has the wrong type, keep that list and allow unrelated user settings changes.
- `resolveSecurityAction` uses the CLI flag, a prompt answer, then disk and saved state. With no choice, it can restore to user settings from an uninstall copy or when the user file is absent. It does not restore a list removed from an existing user file. If a deny file cannot be checked, preserve the saved deny choice and its seen record.
- Use the saved-version crossing for a one-time line, not a new field or stamp. `initFlowNoticeDue` requires a prior version below the threshold and a running version at or above it. The archive and project file notices use the new init release. Moved defaults use their own release threshold.

## Manifest Snapshots (`src/core/manifest.ts`)

- `ManifestData.features.flags: FlagsRecord`: a key records a flag choice; `null` means unset. An absent active default is still pending on a saved install.
- `ManifestData.knownPlugins?: string[]` records seen commands. `ManifestData.knownSettings` records seen setting versions, not the selected values.
- `ManifestData.features.proxy: boolean` — whether external model routing was enabled at the last install; self-heals to `false`. The written value is the **final resolved value after preflight**.
- Machine switches: `ambient`, `hud`, `rules`, `proxy`, `compliance`, `memory`, `curation`, `knowledge` and `tracker` are all manifest-group and machine-wide. `memory` / `curation` / `knowledge` can only be narrowed per repository by `features.<x>: false` in `.devflow/project.json` / `config.json` (`D-FEATURES-NARROW-ONLY`; mechanics in the `curation-capture-system` KB). For curation, a `false` in `curation` or in its manifest mirror `learning` narrows (see the `curation-capture-system` KB). `readManifest` treats absent `knowledge` / `curation` (with no legacy `kb` / `decisions` key) as `true` (`D-FEATURES-ABSENT-ON`), and `writeManifest` writes both curation keys, equal. The tracker group's self-heal and its hard-null exemption are in the tracker-wiring KB. `readManifest(devflowDir, { onWarning })` takes an optional warning sink that `normalizeTrackerFeature` uses for a malformed `tracker.servers` (dropped whole, read as the default list); init passes `p.log.warn` for its hoisted manifest read.
- `resolvePluginList` (manifest.ts) filters `DELETED_PLUGIN_NAMES` in memory (hub KB).

## Managed Per-Repo Config Write (`src/core/feature-config.ts`, `D-CONFIG-PRESERVE-UNMANAGED`)

`.devflow/config.json` is user-editable and almost entirely NOT Devflow's: `FeatureConfig` holds `reviewPublication` (Devflow-managed) and an optional hand-written per-repo `tracker` override (`TrackerConfigOverride`, never Devflow-written), plus whatever keys a user adds. `memory`, `curation` and `knowledge` are machine switches in `~/.devflow/manifest.json` (`D-FEATURES-NARROW-ONLY`), narrowed by a repository only through the `features` namespace — a per-repo config gate for a feature every OTHER repo shares was the root cause of the report that one repo's `--disable` looked like it worked while every other repo kept the feature running. Their retired per-repo keys are `RETIRED_CONFIG_KEYS` (`memory`, `learning`, `knowledge`, plus the pre-rename `decisions` and the inert `autoCommit`), dropped on the next managed write, never carried, never read by any gate.

`mergeManagedConfig(existing, managed: ManagedConfig)` is the single merge site: it starts from every key the file already has, drops `RETIRED_CONFIG_KEYS`, then overwrites only `reviewPublication` by name (`ManagedConfig = Omit<FeatureConfig, 'tracker'>`). `writeManagedConfig` (init's entry point) is the ONLY production caller — there is no full-file writer, and no per-repo toggle command writes this file (`devflow memory|curation|knowledge --enable/--disable` write `~/.devflow/manifest.json` via `writeMachineFeature`). The merge holds under `--reset`, which restores `reviewPublication` to `'auto'` through `managed` and leaves the rest alone.
- **Strict parse (`D-CONFIG-STRICT-PARSE`, `D-CONFIG-NO-REPAIR`):** `writeManagedConfig` judges the file with the resolvers' strict parser (`lib/project-config.cjs`, loaded through `loadProjectConfigLib`): a malformed, duplicate-key or unreadable file is left byte for byte and a Result names why for init to print as a warning. A bare `JSON.parse` once read a syntax error as empty and the rewrite deleted the user's tracker override.
- **Links (`D-CLI-NO-SYMLINK`):** it reads and writes nothing under a `.devflow` that is a symbolic link; its temp copy is created with `wx` (an entry already at that name is never written through) and removed again when a later write, close or rename fails; the Result names why (link rules: `curation-capture-system` KB).
- `readConfig` always returns a config (falling back to `DEFAULT_CONFIG`); `readConfigIfPresent` returns `null` when absent or malformed, so seeding can tell "not configured yet" from "configured with specific values".

## Disabled-Feature Drain and `--hud-only` (`init.ts`)

`drainDisabledFeatureQueues(opts, io?)` (`D-INIT-DRAIN-AFTER-SWITCH`) drains this repo's memory and/or curation queue for any feature init just switched OFF — the same drain `devflow memory --disable` / `devflow curation --disable` perform. It runs ONLY after `persistManifestThenConvergeTracker` reports `manifestWritten: true`: draining first opens a window where a concurrent session, still reading the old "on" value, appends turns that then survive the disable; a failed manifest write leaves the feature on everywhere, so its queue is correctly left alone. Other repos need no drain: every gate reads the one machine-wide switch, so nothing appends to or processes an inert queue. It takes an injectable `DisabledQueueDrainIO` seam. A drain refused because `.devflow` or the queue's folder is a symbolic link deletes nothing and comes back as a warning init prints (`D-CLI-NO-SYMLINK`).

`buildHudOnlyManifest(existing, version, now, refusedGateLevel?)` (`D-HUD-ONLY-PRESERVE`) is the manifest `--hud-only` writes: pure, and over a prior install it keeps EVERY recorded value (plugins, version, scope, installedAt, every other feature) and flips only `features.hud`. Rewriting it as a fresh HUD-only install (every other feature `false`, `plugins: []`) left those features' artifacts on disk while, with memory/curation/knowledge switched by the manifest alone, silently disabling them machine-wide. With no prior manifest the fresh HUD-only record is exactly what gets installed. The kept values include `features.gateLevel`, whatever it holds. `readManifest()` also reads a manifest it refuses as no prior manifest, though the file may still store a level, so `--hud-only` reads the level through `readStoredGateLevel` and `refusedGateLevel` puts it in the fresh record exactly as stored (malformed and `null` included; `undefined` adds no key). A prior install's own level wins over it. A file that cannot be read at all, or whose level cannot be written back as JSON, gets no level, and `--hud-only` warns with the `devflow gates --set <level>` hint (wizard-flags KB). `--hud-only` refreshes the scripts but not the installed prompts, so over a readable prior manifest whose recorded `version` differs from the running version (in either direction) it prints one `formatHudOnlySkew` line telling the user to run `devflow init`; the recorded version is kept, so the line repeats until a full init.

## Proxy Preflight and `reapplyAgentMapping` Ordering (`init.ts`)

When `proxyEnabled` is true entering the install apply pass, `runProxyPreflight` runs **before** the settings mutation block (`buildRealPreflightDeps`, `swallowSettingsReadError: true`). A failed preflight emits `p.log.warn` and forces `proxyEnabled = false` without aborting init. `reapplyAgentMapping` runs **after** the preflight block — load-bearing, since GPT model assignments materialise in agent frontmatter only while proxy is enabled and it must use the final value. **Init-only optimisation:** the call is skipped when `readAgentMapping` returns an empty agents map AND `proxyEnabled` is false (pinned by `tests/init-proxy.test.ts`). The curation converge runs earlier, straight after the file copy, and already carries each agent's `model:`/`effort:` into the variant it writes, so this later reapply is the authority behind that carry (curation-variants KB).

## Other Init Behaviours

- **Atomic settings writes (`D-SETTINGS-ATOMIC`):** init, the toggles, debug and uninstall write `settings.json` through `writeSettingsFileAtomic` (`src/core/fs-atomic.ts`): a sibling temp file renamed into place, and for a symlinked `settings.json` the file the link resolves to, so a dotfiles-managed link survives. `tests/guards/settings-atomic-write.test.ts` holds `src/` to the one helper. `devflow debug` rejects a present `env` that is not an object (`D-DEBUG-ENV-OBJECT`) rather than writing a key `JSON.stringify` drops.
- **Not at HOME:** Init treats a Git root that resolves to HOME as no repository. It reports this condition and skips repo config, `.gitignore`, and per-project migrations or drains. `tests/init-location-invariance.test.ts` checks these effects.
- **Downgrade warning (`D-INIT-DOWNGRADE-WARN`):** `formatDowngradeWarning` fires when the manifest names a newer version than the running CLI, naming both and `npx devflow-kit@latest init`; it does not block.
- **Real outcomes:** The result names effects the run applied or could not apply. Init leaves `.claudeignore` alone. `formatSafeDeleteStatus` reports shell startup changes from the run. `safeDeleteTargets` selects the login shell file and the one that Claude Code reads. A hint only names a step the user can still take.
- **Re-init is idempotent:** the `re-init` section of the `tests/install-snapshot.test.ts` goldens pins an empty diff against the first init. Three bugs it caught before any scope code changed: `D-SCRIPTS-EXEC-SCOPE` (hub KB), `D-KEY-ORDER` (wizard-flags KB) and `D-AMBIENT-FOLLOWS-SWITCH` (above). The frozen machine-wide snapshot is the regression net for the one-install-scope model.

## Migrations (`src/core/migrations.ts`)

The `MIGRATIONS` registry (typed `readonly AnyMigration[]`) has these global entries: `canonicalise-agent-keys-v1`, which renames legacy keys in `~/.devflow/agent-models.json` to their canonical names, `canonicalise-agent-keys-v2`, which runs the same body (`canonicaliseAgentKeysRun`) under an id of its own so a machine that already recorded v1 still has the keys of the six agents renamed to state their job rewritten, and `tracker-conventions-per-provider-v1`, which moves a legacy `~/.devflow/tracker.md` to `~/.devflow/tracker/{provider}.md` by its frontmatter provider through `migrateLegacyTrackerConventions` (`src/core/tracker.ts`; `fs.rename`, so a symlink moves itself; never overwrites; a file with no registry provider stays in place with one warning; the legacy single counter is removed). Its I/O failure THROWS, so the runner does not mark it applied and retries it on the next init.
- **`AnyMigration`** is the discriminated union `Migration<'global'> | Migration<'per-project'>`, so TypeScript narrows `run()` by `scope` and no `as Migration<'global'>` cast is needed.
- **`canonicaliseAgentKeys`** returns `{ agents, didMutate, renamed, dropped, guardDropped }`: which keys were renamed, dropped (canonical key already present, old value discarded) and guard-dropped (prototype-pollution guard). `run()` is one linear flow: parse → canonicalise → write → report.
- **Shared envelope parser:** `parseAgentMappingEnvelope(filePath)` from `agent-models.ts` (I/O, BOM-strip, JSON parse, shape validation) serves both `readAgentMapping` (in-memory canonicalisation) and the migration (disk rewrite).
- **Failure modes:** `runGlobalMigration` marks a migration applied for each return that does not throw and has no `retry: true`. `canonicalise-agent-keys-v1` and `-v2` (one shared body) catch all I/O failures and return them as `warnings`, so a failed write is silently marked applied and never retried. Net impact is low: `readAgentMapping` canonicalises on EVERY read, so the disk file self-heals on the next write. The reverse hazard is known too: the runner leaves a THROWING migration, or one that returns `retry: true`, pending on every `devflow init` forever, with no cap or backoff. The tracker entry is bounded by what can fail (a rename and an rm inside `~/.devflow`). `copy-git-override-to-track-v1` is the user of `retry: true`. It retries the failures that can pass: a busy, unverified or unusable update lock, a group-writable `~/.devflow`, a read error, invalid JSON, a failed write and a lost lock. It applies with one warning that names `devflow agents --set track`, and keeps a paid-model warning, when the file itself breaks the row or byte limit (a mapping at the row limit, a save over the byte limit, an oversized file). A future fix should make genuine I/O failure (as distinct from "malformed file, skip it") throw. `migrations.json` is removed by `removeDevFlowInstallArtifacts`, so migrations re-run cleanly on reinstall.

## Anti-Patterns

- **KB-AP-1** `--reset --plugin` is rejected before reaching seed resolution.
- **KB-AP-3** Running the mapping earlier materialises GPT model lines after a failed preflight, breaking the dormancy invariant.
- **KB-AP-4** Including ambient unconditionally on the default branch makes the first install wrong and the correctly-seeded re-init look like the one that dropped it.
- **KB-AP-5, KB-AP-9** A full-file overwrite, or a "repair" of a file the strict parser rejects, destroys user-authored content; the merge keeps unmanaged keys and the strict parser stops the write.
- **KB-AP-7** The drain waits for `manifestWritten: true`.

## Gotchas

- **KB-AP-14** A new language plugin needs a rule with such a `paths:` line; `tests/core/project-languages.test.ts` checks that every language plugin can be detected.

- **KB-INV-8** The failure mode of `canonicalise-agent-keys-v1` and `-v2` (one shared body) is silent (see Migrations); `readAgentMapping`'s in-memory canonicalisation is the safety net.
- **KB-AP-6** `resolveSeedFeatures` takes saved manifest choices and a profile. Never read per-repo choices to seed machine switches.
- **Question and flag details:** see the wizard-flags knowledge base.

## Key Files

- `src/cli/commands/init.ts` — installer I/O, proxy preflight before model mapping, `convergeVariantAxes`, `buildHudOnlyManifest`, manifest writes and drains
- `src/core/project-languages.ts` — `detectLanguagePlugins`
- `src/cli/commands/install-report.ts` — `formatInitResult`, `formatNewSettingLine`, `formatInitDenyList`, `initFlowNoticeDue`
- `src/targets/claude-code/post-install.ts` — `resolveSecurityAction`, `readUserDenySettings`, `readManagedSettings`
- `src/cli/commands/init-seed.ts` — `INIT_SETTINGS`, `resolveInitSeed`, source and profile classification, new items, and plugin selection
- `src/core/manifest.ts` — `ManifestData`, `parseManifestFlags`, `readManifest` (self-heals; optional `onWarning`), `writeManifest`, `syncManifestFeature`, `resolvePluginList`
- `src/core/feature-config.ts` — `FeatureConfig`, `DEFAULT_CONFIG`, `readConfig`, `readConfigIfPresent`, `writeManagedConfig`, `mergeManagedConfig`, `ManagedConfig`, `RETIRED_CONFIG_KEYS`, `classifyConfigBytes`
- `src/core/migrations.ts` — `MIGRATIONS`, `AnyMigration`, `canonicaliseAgentKeys`, `runGlobalMigration`
- `src/cli/commands/proxy.ts` — `applyDisableToSettings`, `buildRealPreflightDeps`, `addProxyHooks`, `removeProxyHooks`, `applyProxyEnv`, `stripProxyEnv`
- `src/core/fs-atomic.ts` — `writeSettingsFileAtomic`, `writeFileAtomicExclusive`
- `src/core/feature-switch.ts` — the machine feature switch (owned by `curation-capture-system`)
- `tests/install-snapshot.test.ts`, `tests/init-location-invariance.test.ts`, `tests/init-proxy.test.ts`, `tests/guards/settings-atomic-write.test.ts` — the re-init, location, ordering and atomic-write pins

## Related

- `.devflow/features/installer-shadowing/KNOWLEDGE.md` — hub: install pipeline and the symbol split `resolvePluginList` uses
- `.devflow/features/installer-shadowing-wizard-flags/KNOWLEDGE.md` — wizard gates, prompt IO, flags pipeline and the managed-shape oracle seeding delegates to
- `.devflow/features/installer-shadowing-tracker-wiring/KNOWLEDGE.md` — the tracker group of the manifest and init's tracker convergence
- `.devflow/features/installer-shadowing-curation-variants/KNOWLEDGE.md` — the converge that runs straight after the file copy
- `.devflow/features/installer-shadowing-init-artifacts/KNOWLEDGE.md` — the `.gitignore` block init writes and the audit step init prints
- `.devflow/features/installer-shadowing-uninstall/KNOWLEDGE.md` — the inverse boundaries (artifacts vs user content)
- `.devflow/features/external-model-routing/KNOWLEDGE.md` — proxy lifecycle, preflight protocol, agent frontmatter rewriting
- `.devflow/features/curation-capture-system/KNOWLEDGE.md` — the machine feature-switch mechanism (`isMachineFeatureOn`, `readMachineFeature`, `writeMachineFeature`, `setMachineFeature` in `src/core/feature-switch.ts`, the shell-hook gate `queue_read_gates`, `D-FEATURES-ABSENT-ON` absent-key semantics), narrow-only repository switches and link rules; this KB covers how init seeds against, writes and drains around that switch
- `.devflow/features/test-harness/KNOWLEDGE.md` — install-snapshot capture and normalisation
