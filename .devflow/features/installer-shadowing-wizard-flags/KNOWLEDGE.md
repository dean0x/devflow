---
type: Feature Knowledge
feature: installer-shadowing-wizard-flags
title: Wizard Steps, Flags CLI/TUI & Managed-shape Oracle
description: "Use when changing a wizard step, init --gate-level, the flags CLI/TUI, convergeFlagsIntoSettings, settingHoldsManagedShape or the code-mode flag. Keywords: wizard, flags, TUI, gate level, Code Mode, proxy."
tags: [component-patterns]
directories: [src/cli/commands/prompt-io.ts, src/cli/commands/compliance-prompts.ts, src/cli/commands/init-questions.ts, src/cli/commands/gate-level-prompts.ts, src/cli/commands/flags.ts, src/cli/flags-view, src/cli/tui, src/core/flags.ts, src/core/code-mode.ts, src/core/read-file-bytes.ts]
created: 2026-10-10
updated: 2027-01-02
---

# Wizard Steps, Flags CLI/TUI & Managed-shape Oracle

## Rules

- **KB-AP-1** Never re-derive the display vocabulary at a render site: route through `effectiveDisplay` / `formatFlagValue` (`D-EFFDV`). Literal `unset` appears only where the user typed it (`--set flag=unset`).
- **KB-AP-2** Do not make attribution a template write. Init asks no question about it. `suppress-attribution` is a value of the flags record, off by default, and `devflow flags` changes it.
- **KB-AP-3** Do not use terminal presence as the compliance gate. `askInitQuestions` calls the shared `askSetting` callback and honors the CLI override.
- **KB-AP-4** Never add `attribution` to `templates/settings.json` or `mergeDevflowSettingsTemplate`: the flags pipeline is its only writer, and a second one races it.
- **KB-AP-5** Never hand-roll the managed-shape comparison (`isDeepStrictEqual` against the guard) at a call site: delegate to `settingValueHoldsManagedShape` / `settingHoldsManagedShape`.
- **KB-AP-6** Never define `PromptOutcome` or `WizardPromptIO` locally in a wizard module: import them from `prompt-io.ts`.
- **KB-AP-7** `convergeFlagsIntoSettings` never skips its post-strip key-order restore (`D-KEY-ORDER`): without it a second init moves flag keys behind a key merged after them and re-init stops being a no-op.
- **KB-AP-8** Fold any stored flag values before `stripFlags`, while the settings still hold the evidence for ownership.
- **KB-AP-9** Never narrow `BooleanFlagDef` with a `target.type` check: `onPayload` stays a union. Use the exported `isEnvBooleanFlag(f)` where the string type matters.
- **KB-AP-10** Wizard step orchestrators never `throw` or `process.exit()`: they return `{kind:'resolved'...}` or `{kind:'cancelled'}` and callers own the cancel idiom.
- **KB-AP-11** `persistFlagConfig` never reports success with an absent manifest, and success is tracked in locals, never read back off the process-wide `process.exitCode`.
- **KB-AP-12** `--enable` / `--disable` are boolean-only: non-boolean flags use `--set`.
- **KB-AP-13** Do not expect `ENTER_ALT` sequences from the flags TUI: it runs inline (`screen: 'inline'`); only agents-view uses the default alt screen.
- **KB-AP-14** `GATE_LEVEL_TABLE` (gate-level-prompts.ts) is the table that the question shows, with one column for each level and footnotes. `GATE_LEVEL_EFFECT` (gates.ts) holds the detail of each effect and the commands that read the level. Change the table when a level checks something else. Change `GATE_LEVEL_EFFECT` alone when a command reads the level with no phase rule.
- **KB-AP-15** Never narrow or replace a carried raw gate level on the seed path. A stored `null` or malformed value is not an absent key.
- **KB-AP-16** init never writes the personal `gateLevel` in a repository's `.devflow/config.json`: it writes only the manifest `features.gateLevel`, and the personal key still wins where it exists.
- **KB-INV-1** `settingDeleteGuard` protects the custom value of a person. Init keeps a custom `attribution` value, records `suppress-attribution` as off and reports the key if the record claimed it or wanted it. The flags editor replaces a claimed value. `init --reset` replaces or removes a custom value, also when the flag is off, and reports the key. Each other delete needs a value that deep-equals the managed shape. Test-pinned.
- **KB-INV-2** `settingValueHoldsManagedShape` compares guarded flag payloads. The flag fold uses `adoptFlagValue` to read eligible current values before the strip.
- **KB-INV-3** The `attribution` settings key is owned exclusively by the flags pipeline (`applyFlags` / `stripFlags` via `convergeFlagsIntoSettings`); a registry-driven test asserts no setting-target key appears in the template.
- **KB-INV-4** `seedInitFlags` supplies prompt defaults without a write. The final flags fold rechecks the latest disk state before it changes settings.
- **KB-INV-5** `resolveAsk` selects all, new or no questions. `shouldAsk` checks availability, the CLI override and whether the setting is new.
- **KB-INV-6** `persistFlagConfig` evaluates the settings write and the manifest write independently; neither is skipped by the other's outcome.
- **KB-INV-7** `buildPayload` returns `structuredClone` for object payloads (`D-PAYLOAD-CLONE`): a `FLAG_REGISTRY` entry is never aliased into the caller's settings tree.
- **KB-INV-8** Flag `blurb` and `hint` length caps are enforced by registry-walk tests in `tests/flags.test.ts`, not by TypeScript types.
- **KB-INV-9** Init and the flags editor have different ownership rules. Init preserves a hand value and uses the folded record. The flags editor can replace a claimed value and can explicitly enable a guarded flag.
- **KB-INV-10** `settingDeleteGuard` has the type of `onPayload` (`SettingPayload`), so a scalar flag guards its scalar the same way an object flag guards its shape: `subagent-cache-5m` deletes `subagentPromptCacheTtl` only while it is still `"5m"`, so a user's own `"1h"` survives disable and uninstall.
- **KB-INV-11** Parse `--gate-level` before any write. An invalid level, `--hud-only --gate-level` or a missing value exits 1.
- **KB-INV-12** `askInitQuestions` calls `resolveGateLevelForInit` with the shared setting gate. It chooses the CLI level, the answer, a fresh Recommended level if no value exists, or the raw carried value. `applyCliToggles` does not set the gate level.
- **KB-INV-13** Both full init and `--hud-only` can carry a raw gate level from a rejected manifest. Reset discards it. Without a carried or explicit value, only fresh Recommended records `lean`; other promptless runs leave the key absent.
- **KB-AP-17** Use `formatQuestionBox` to wrap a question note. Clack pads each row to the widest row and does not wrap it.
- **KB-AP-18** Never decide "Code Mode / proxy / traffic is on" with a local check or word a Code Mode message inline: `src/core/code-mode.ts` owns the predicates and the fixed message constants, and tests pin the text.
- **KB-AP-19** A flags write that can turn `code-mode` on never runs before `checkCodeModeWrite`: every mutating branch (`--enable`, `--set`, `--unset`, the TUI save) preflights first, and the TUI save re-derives an unedited `code-mode` row from fresh settings.
- **KB-AP-20** A read-only flags or Code Mode read never heals or probes: use `readManifest(dir, {heal: false})` or the raw `readGateManifest`, and never contact the relay.
- **KB-AP-21** Raw readers of settings, manifest or proxy-state files use `readFileBytes(path, maxBytes)`, never a bare `fs.readFile`: it refuses special files and oversize input.
- **KB-INV-14** An env flag with `deleteOnlyOwnPayload` owns only its exact on payload (`holdsOwnEnvPayload`): any other present value at its key is the user's (`holdsUserEnvValue`), is never deleted, and reads as off. `code-mode` is the only such flag.
- **KB-INV-15** `convergeFlagsIntoSettings` reads guarded env payloads BEFORE the strip. `adoptFlagValue` adopts an unclaimed exact own payload. In the flags editor, a record `true` over a user env value folds to `false` unless the write lists the id in `explicitOn`, which only the off-to-on preflight (`turnsOnCodeMode`) fills. Init uses its rule for hand values and passes no `explicitOn`. Only `respectUserOwnedSettings` calls `foldOwnEnvPayloads`.
- **KB-INV-16** Code Mode and the Devflow proxy are refused together in both directions: flags CLI and TUI refuse off-to-on while the proxy is on (`CODE_MODE_ENABLE_REFUSAL`); `devflow proxy` enable refuses while Code Mode is on (`PROXY_ENABLE_REFUSAL`). A requested-on write with an unreadable `settings.json` is refused (`CODE_MODE_READ_FAILURE`); turning off is never blocked by a read failure.
- **KB-INV-17** Blockers (`codeModeBlockers`) show only while Code Mode is on and describe the FINAL state: `writeTimeWarnings` ignores the before-state. Init warns from the converged record and post-preflight proxy state (`initCodeModeWarnings`).
- **KB-INV-18** `readCodeModeSignals` reads local files only: an unreadable `proxy.json` counts as proxy on, an absent or corrupt manifest is ignored, a null `devflowDir` limits it to the settings `env`, and an unrelated manifest defect never erases a readable `flags` record or `proxy` switch (`codeModeManifestSignals`).

## Overview

`init-questions.ts` coordinates the questions. Each step module owns its own text and typed answer. `init-seed.ts` owns profiles and seen settings. `prompt-io.ts` owns the shared gate and prompt interface. `flags.ts` owns the rules for flag choices and settings writes.

## Shared Prompt Interface (`prompt-io.ts`)

`WizardPromptIO` defines `note` and a boolean `select`. A step can add its own typed select or multiselect. `PromptOutcome<T>` distinguishes a value from cancel. The Clack adapters translate cancellation; init exits without a write after a cancelled question. `formatQuestionBox` wraps the text, optional cost and current setting to fit the box.

`resolveAsk` returns `all`, `new` or `none`. `shouldAsk` also requires a platform that can run the setting and the absence of an explicit override. The installer tracks seen settings in `knownSettings` and seen flags in their value record. A new active flag default needs a question; if init cannot ask, keep the flag untouched and name it.

## Compliance, Display and Gate Level

- `compliance-prompts.ts`: `runComplianceStep` asks for the switch, then the frameworks. Off keeps the framework list. `frameworkChoices` and `FRAMEWORK_SELECT_MESSAGE` are shared with the standalone compliance command. `formatComplianceSummary` owns the state label.
- `init-questions.ts`: `askDisplayQuestions` asks about the HUD and feature knowledge through the shared gate. `INIT_SETTINGS.attribution` has `question: false`. An exact managed payload on disk can supply the value when the record has no active one.
- `gate-level-prompts.ts`: `runGateLevelStep` uses `selectLevel` and shows the stored state. `classifyGateLevel` distinguishes default, valid, malformed and unreadable. The question shows `GATE_LEVEL_TABLE`, and the options are the bare level names. Keep the table and `GATE_LEVEL_EFFECT` aligned. `resolveGateLevelForInit` chooses the level; `formatGateLevelSummary` reports the saved outcome and flags an unreadable value. `devflow gates --set` is the machine command. Repository `gateLevel` remains separate.

## Flags Pipeline and the Managed-shape Oracle (`src/core/flags.ts`)

- **Registry types:** `FLAG_REGISTRY` holds a `ClaudeCodeFlag` per flag (`auto-compact-window` is an opt-in number flag, unset by default); `FlagDefCommon` carries `blurb` and `hint`. `BooleanFlagDef = EnvBooleanFlagDef | SettingBooleanFlagDef` gives declaration-site guarantees only: the env variant constrains `onPayload: string` and `settingDeleteGuard?: never`; the setting variant allows a `SettingPayload` `onPayload` and a `settingDeleteGuard` of the same type, so a scalar can be guarded and the deep-equal oracle handles any JSON value. A nested `target.type` check does NOT narrow `onPayload` for consumers: `isEnvBooleanFlag(f)` is the narrowing predicate. `suppress-attribution` guards the object `{commit:'',pr:''}` at key `attribution`; `subagent-cache-5m` is the scalar one (key `subagentPromptCacheTtl`, `"5m"`, default ON, right after `prompt-caching-1h`, which it leaves untouched): subagents write 5-minute cache entries while the main session keeps the 1-hour TTL, and a Claude Code that predates the setting ignores the key. Every registry default must be safe to ship unseen, because a new install applies it with no question (a saved install asks about a new active default): `code-mode` is off and not recommended. The registry size is pinned by the `toHaveLength` assertion in `tests/flags.test.ts`.
- **Single equality oracle:** `settingValueHoldsManagedShape(flag, value)` is true iff the flag has a `settingDeleteGuard` and the value deep-equals it (`isDeepStrictEqual`); `settingHoldsManagedShape(settingsJson, flagId)` reads `settings.json` and delegates. Its mirror `settingHoldsUserValue` is true when a guarded setting flag's key is present (an explicit `null` counts) with a value that is not the managed shape, and false for malformed JSON, a non-object root, an unknown or unguarded flag or an absent key. `respectUserOwnedSettings(flags, manifestFlags, settingsSnapshot)` (pure) sets such a flag `false` when the manifest does not record it, so the converge pipeline neither writes nor deletes the user's value. `canDeleteSettingKey` (private) is shared by `applyFlags`' neutral branch and `stripFlags`; `adoptFlagValue` does its own check: it compares the disk value with the payload that the writer would put back.
- **`convergeFlagsIntoSettings(settingsJson, record, {viewModeExplicit?, ownedRecord?, explicitOn?, leaveUntouched?, mode?})`** is the fold-before-strip pipeline. `init.ts` and `persistFlagConfig` MUST call it instead of `stripFlags` + `applyFlags`. It runs `foldFlagsForWrite`, `stripFlags`, `applyFlags` and `orderKeysLike`, and returns `{settings, record, reportedKeys}`.
  - `mode`: absent is the flags editor, `'init'` keeps hand values, `'reset'` writes the record and reports each key with a different disk value.
  - `ownedRecord` decides what is claimed: absent is the record itself, `null` is nothing (a new install), else the flags of the manifest before the run.
  - `leaveUntouched`: new flags with no Yes. Their disk values are not claimed and not changed.
  - `explicitOn` and `viewModeExplicit` (editor only): the record wins for these ids.
  - **Adoption:** `adoptFlagValue` takes only a value that the writer can put back exactly, for an unclaimed id. Init adopts only if the record has no active value. The editor also adopts the disk value of `view-mode`, so an external `/focus` survives.
  - **Hand value in init:** a disk value that differs from the wanted payload and from the last saved payload stays. The record goes to neutral, and the key is reported if the flag was claimed or wanted.
  - **Hand value in the editor:** a claimed value is replaced. An unclaimed different value stays.
  - `seedInitFlags(settingsJson, record, ownedRecord, leaveUntouched?)` is the same fold in init mode. It returns the record and writes nothing.
  - `orderKeysLike` restores the key order from before the strip, at the top level and inside `env`. Without it a second init changes the file. Uninstall calls `stripFlags` directly with no record and keeps its full sweep.
- **Env own-payload guard:** `EnvBooleanFlagDef.deleteOnlyOwnPayload` marks a flag that deletes its env key only when the value is exactly `onPayload` (`canDeleteEnvKey`, the env twin of the settings oracle); the `code-mode` entry (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`, `onPayload` `'1'`) is the only user. It is the same prove-you-wrote-it rule as `settingDeleteGuard`, applied to a string env value.
- **Registry adoption of an on-disk key:** the day a settings key that already ships on disk becomes registry-managed, it must be adopted before the strip pass; the presence of `settingDeleteGuard` is the signal and `adoptFlagValue` the mechanism.
- **Ownership contract:** remove or replace only a value that devflow wrote. The exceptions are the flags editor for a claimed value and `init --reset`. Both are explicit acts of a person, and reset reports each key.

## Flags CLI (`src/cli/commands/flags.ts`)

- **`createFlagsCommand()`** is the root Commander for `devflow flags` (a fresh instance per call; `flagsCommand` is the singleton `src/cli.ts` imports). Options: `--list`, `--status`, `--enable <ids>`, `--disable <ids>`, `--set <assignment>` (repeatable), `--unset <ids>`; bare on a TTY launches the TUI, on non-TTY it prints the status table and exits 1. IDs resolve through `findFlag` (unknown IDs error).
- **`readSettingsSafe`** returns `{ok, content}` / `{ok:false, reason}` and never falls back to `{}` on malformed JSON (that would clobber the user's settings); a non-object root is rejected, ENOENT yields `{}`. `loadFlagContext` is the one shared load path for the mutating branches.
- **`persistFlagConfig(claudeDir, devflowDir, settingsContent, newRecord, manifest, {viewModeExplicit, before?, explicitOn?})`** runs `convergeFlagsIntoSettings`, writes `settings.json` (atomically) and `manifest.json` (`features.flags` = the FOLDED record, so adopted values persist) independently, then prints `writeTimeWarnings` for the final state. It returns a discriminated `PersistResult`: `{ok:true}`, `{ok:false, failed:['settings'|'manifest'...]}` or `{ok:false, reason:'no-manifest'}` (an absent manifest is a failure: "Flags saved." with an unrecorded selection is reverted by the next init). Callers print success only on `ok === true`. `applyTuiResult(...)` (exported) derives `viewModeExplicit` from whether the view-mode row changed and returns `'saved' | 'unchanged' | 'refused' | PersistResult` failure.
- **`handleBare` builds the TUI's starting rows** with `buildFlagRows(respectUserOwnedSettings(record, record, settingsContent))`: only flags the record does not yet record can flip, so an unrecorded `subagent-cache-5m` shows OFF when `settings.json` holds the user's own `"1h"` and a Save does not write `"5m"` over it. The settings snapshot is read in `handleBare`, so the reducer and renderer stay pure; `tests/flags-cli.test.ts` drives it with a mocked `runFlagsTui` that captures the rows.
- **Display vocabulary (one definition, every surface via `effectiveDisplay`):** `--enable` / `--disable` confirmations call `formatFlagValue` (`true` → `on`, `false` → `off`); `--set` confirmations do the same for active values and echo literal `unset` for a `null` input at the call site (the user typed that word); `formatStatusRows` (sanitised with `sanitizeCell`) renders not-adopted rows as `not adopted — default: <effective text> applies on next devflow init`; `--list` prints `upstream default: N` for number flags with `upstreamDefault`, else the `defaultValue` string or `none` (never `unset`).

## Code Mode Flag (`src/core/code-mode.ts`)

Code Mode (experimental) lets one step make several tool calls from code; it does not start while the Devflow proxy, `disable-nonessential-traffic`, a custom base URL and similar settings are active, and the flag registry (never the proxy) owns the env key.
- **Predicates:** `isCodeModeOn(record, env)`: an exact own payload in `env` is on, any other value at the key is off (the user's), else the record's `code-mode === true`. `isTrafficOn` is true for a record `true` or any `env` value other than `0` / `false`. `isProxyOn` is true for `proxy.json` enabled, the manifest `proxy` switch, or an `ANTHROPIC_BASE_URL` classified `ours` / `ours-other-port`.
- **Preflight (`checkCodeModeWrite` in `flags.ts`):** reads the signals before any write, computes `turnsOnCodeMode(before, requestedOn)`, and refuses (exit 1, nothing written) on proxy on or a read failure. `--set` takes the LAST assignment of `code-mode` as `requestedOn`; `--unset` and `--disable` pass false. After a successful persist the CLI reads the signals again for warnings; the success line for `code-mode` adds `CODE_MODE_NEW_SESSIONS_SUFFIX`.
- **Status:** `--status` and the non-TTY table add `codeModeBlockers` plus `codeModeStatusNotes` (a user env value: off because settings override; record off over an own payload: the next write removes the setting). `--list` reads with a null `devflowDir`; `devflow proxy` status reads the manifest through `readGateManifest` + `codeModeManifestSignals`.
- **TUI save (`applyTuiResult`):** a row is "edited" when `configuredValue !== originalValue`. An unedited `code-mode` row is recomputed with `respectUserOwnedSettings` over the fresh settings, so a settings edit made while the editor was open is not overwritten; a refused preflight returns `'refused'`.
- **Shared reader (`read-file-bytes.ts`):** `readFileBytes(path, maxBytes)` stats, opens with `O_NONBLOCK` (a pipe swapped in after the stat cannot block), re-stats the handle and reads at most size + 1 bytes. It returns the Buffer or `'absent'` / `'not-directory'` / `'unreadable'` (special file, oversize, grown while reading). The settings `env` reader, `readProxyState` and `readGateManifest` all use it; the settings reader treats invalid UTF-8 and a BOM as unreadable.
- **`heal: false`:** `readManifest(devflowDir, {heal: false})` normalizes in memory and skips the heal write; `loadFlagContext`, `handleStatus` and the non-TTY bare status use it, so a read cannot write the manifest.

## Flags TUI (`src/cli/flags-view/`, `src/cli/tui/`)

An interactive editor launched exclusively by `devflow flags` bare on a TTY (D40: init never opens it; it asks at most one Yes or No question for all new active flags). It runs in **inline mode**, rendering in place in the scroll buffer.
- **`flags-view/state.ts`** — the pure state machine: `buildFlagRows(record)` (each `FlagRow` embeds its registry `def`, `hint` and `blurb`, so there is no registry reach-back at render time; a row is edited when `configuredValue !== originalValue`), `collectFlagRecord(rows)` (the inverse, via `tuiToRecord`), `reduce(state, key) → {state, done, saved}`, `resizeViewport`, `BUFFER_MAX_LEN`; inline text edit serves enum and string flags. The TUI uses `null` as the "devflow default" stop and `tuiToRecord` maps it back to `neutralValueOf` (`recordToTui` / `tuiToRecord` live in `core/flags.ts`).
- **`flags-view/render.ts`** — frame renderer. Columns at the 80-col reference: PREFIX 2, LABEL 27, DIRTY 2, VALUE 16, BLURB 30 (dim trailing column, omitted when `blurbW === 0`); widths scale with terminal width (`Math.min(1, cols/80)`). `formatValue` delegates to `effectiveDisplay` for null/neutral values (` (default)` appended for number flags); `true` → green `on`, `false` → yellow `off`; a non-boolean active value is `bold` when it deviates from the devflow default.
- **`tui/cells.ts`** — shared ANSI-aware cell helpers: `sanitizeCell` (strips control characters; prevents terminal injection), `padToVisible`, `truncateVisible`.
- **`flags-view/terminal.ts`** — `runFlagsTui` passes `screen: 'inline'` to `runTui` (`D-INLINE`); the intent type is closed so a new `FlagsIntent` member is a compile error.
- **`tui/terminal.ts`** — the generic `runTui<S,A,C>` driver. `RunTuiSpec.screen?: 'alt' | 'inline'` defaults to `'alt'` (agents-view). Inline: the first frame writes lines directly, later frames use `cursorUp(prevLineCount - 1) + \r`, rewrite and `ERASE_BELOW`; on exit it erases the widget so the caller's clack flow continues. `INLINE_MARGIN` lines stay free below the widget (height clamped to `stdout.rows - INLINE_MARGIN`); `cursorUp(n)` returns an empty string for `n <= 0`, so callers need no guard.

## Anti-Patterns

- **KB-AP-1** The TUI and the CLI confirmations use `effectiveDisplay` or `formatFlagValue`.
- **KB-AP-4** The template merge runs BEFORE the flags pipeline, so a template-written value would be overwritten, or on the off path leave a stale block. A registry-driven test in `tests/post-install-merge.test.ts` enforces the omission.
- **KB-AP-7** Skipping the restore reintroduces the re-init non-idempotency (#388 AC-3).
- **KB-AP-14** The table and the effect list differ in shape, so TypeScript cannot flag drift. The `the init prompt and devflow gates describe the same levels` describe in `tests/gate-level-prompts.test.ts` pins `GATE_LEVEL_EFFECT` and `GATE_LEVEL_MEANINGS`. The same file checks the agent counts of the table. Full effects live in `GATE_LEVEL_EFFECT`, `devflow gates` and the docs.
- **KB-AP-15** `manifest?.features.gateLevel ?? DEFAULT` turns a stored `null` into `standard`, and init would write that over a value every reader folds to `full`, silently lowering the level. So `FeatureSeed.gateLevel` is raw, the promptless path is `cliLevel ?? stored` (the only `??`), and an absent key stays out of the manifest write. The same holds for a rejected manifest's level and the `refused` parameter of `buildHudOnlyManifest`.
- **KB-AP-16** The machine level and the personal level are different keys: the wizard text says "the machine default", and `tests/init-gate-level-e2e.test.ts` pins that init leaves a repository config without `gateLevel` alone and keeps an existing personal key.

## Gotchas

- **`--set flag=unset`** parses to `null` via `parseFlagValueInput`; the `handleSet` confirmation special-cases `null → 'unset'`, the only place `unset` reaches user-facing output.
- **KB-AP-13** A flags TUI test expecting `ENTER_ALT` fails for `runFlagsTui` but passes for agents-view tests; use `screen: 'alt'` when testing alt-screen behaviour.
- **Selective uninstall never strips flags** (`runCleanupPhase` only; uninstall KB), so flag state persists when plugins are removed.
- **KB-INV-11 `--hud-only` writes early:** it writes before the wizard, so the `--gate-level` parse sits above every write; an invalid value leaves an existing install byte-for-byte unchanged (`tests/init-gate-level-e2e.test.ts`).
- **KB-INV-15 silent fold-down:** a record `true` over a user env value (for example an own `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` of another string) is folded to `false` on a write that does not list the id in `explicitOn`, and is saved as `false`; only an off-to-on request overwrites the user's value. `tests/write-set-fence.test.ts` pins that a refused `--enable code-mode` writes nothing.

## Key Files

- `src/core/flags.ts` — `FLAG_REGISTRY`, the `BooleanFlagDef` family and `isEnvBooleanFlag`, the managed-shape oracle (`settingValueHoldsManagedShape`, `settingHoldsManagedShape`, `settingHoldsUserValue`, `respectUserOwnedSettings`), `holdsOwnEnvPayload` / `holdsUserEnvValue`, `buildPayload`, `convergeFlagsIntoSettings`, `seedInitFlags`, `foldFlagsForWrite`, `adoptFlagValue`, `orderKeysLike`, `applyFlags`, `stripFlags`, `FlagsRecord`, `effectiveDisplay`, `formatFlagValue`, `neutralValueOf`, `findFlag`, `recordToTui` / `tuiToRecord`
- `src/core/code-mode.ts` — `isCodeModeOn`, `isTrafficOn`, `isProxyOn`, `turnsOnCodeMode`, `codeModeRefusal`, `codeModeBlockers`, `writeTimeWarnings`, `codeModeStatusNotes`, `initCodeModeWarnings`, `readCodeModeSignals`, `codeModeManifestSignals`, the fixed message constants
- `src/core/read-file-bytes.ts` — `readFileBytes`, the bounded regular-file reader
- `src/cli/commands/flags.ts` — `createFlagsCommand`, `flagsCommand`, `applyTuiResult`, `PersistResult`; private `readSettingsSafe`, `loadFlagContext`, `checkCodeModeWrite`, `persistFlagConfig`, `formatStatusRows`, the `handle*` branches
- `src/cli/commands/proxy.ts` — the proxy enable refusal while Code Mode is on and the status read of the same signals; `src/cli/commands/init.ts` prints `initCodeModeWarnings` in the settings pass
- `src/cli/commands/prompt-io.ts` — `PromptOutcome`, `WizardPromptIO`, `formatQuestionBox`, `resolveAsk`, `shouldAsk`
- `src/cli/commands/init-questions.ts`, `compliance-prompts.ts` — question order, display choices and compliance details
- `src/cli/commands/gate-level-prompts.ts` — stored-level classification, question, precedence and result text
- `src/cli/flags-view/{state,render,terminal,index}.ts` and `src/cli/tui/{terminal,cells}.ts` — the TUI as above
- `tests/flags.test.ts` (registry walks, registry size, scalar-guard describes, own-payload fold), `tests/code-mode.test.ts` (predicates, signals reader, messages), `tests/flags-cli.test.ts` (bare TUI rows, refusals), `tests/write-set-fence.test.ts` (each CLI toggle's write allowlist, `code-mode` rows included), `tests/init-e2e-flags.test.ts` (subprocess init settings pass), `tests/post-install-merge.test.ts` (single ownership), `tests/flags-view-render.test.ts`, `tests/gate-level-prompts.test.ts` (gate table, stored-level origin, exact-text pins, prompt-length collector, `init.ts` wiring), `tests/prompt-io.test.ts` (shared gate table), `tests/init-gate-level-e2e.test.ts` (subprocess `--gate-level`, rejected and unreadable manifests, `--hud-only`), `tests/init-machine-switch.test.ts` (the carried raw level)

## Related

- `.devflow/features/installer-shadowing/KNOWLEDGE.md` — hub
- `.devflow/features/installer-shadowing-init-seed/KNOWLEDGE.md` — seeding that encodes view-mode and suppress-attribution into the record and calls these gates
- `.devflow/features/installer-shadowing-tracker-wiring/KNOWLEDGE.md` — tracker install and state
- `.devflow/features/installer-shadowing-uninstall/KNOWLEDGE.md` — `stripFlags` with shape-guarded deletion on full uninstall
- `.devflow/features/compliance-feature/KNOWLEDGE.md` — what the compliance step selects and installs
- `src/core/gate-level.ts` and `src/cli/commands/gates.ts` — the level set, parser, `MALFORMED_GATE_LEVEL_READS_AS`, `readGateManifest` and `GATE_LEVEL_EFFECT` the step reuses
- `docs/reference/init.md` — the user-facing gate level paragraph and `--gate-level`
- `.devflow/features/external-model-routing/KNOWLEDGE.md` — agents-view TUI (alt screen) and the proxy that Code Mode refuses beside
