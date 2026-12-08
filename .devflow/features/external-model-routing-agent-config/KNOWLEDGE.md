---
feature: external-model-routing-agent-config
name: External Model Routing — Per-Agent Model Config, Agents TUI & Model Discovery
description: "Use when working on agent-models.json, locked agents saves, reapply, dormancy, the agents TUI, provider view, model discovery or agents.memory. Keywords: devflow agents, reapplyAgentMappingLocked."
category: architecture
directories: [src/core/external-models.ts, src/core/routing-providers.ts, src/core/provider-fallback.ts, src/core/agent-models.ts, src/core/agent-state.ts, src/core/agent-frontmatter.ts, src/core/model-discovery.ts, src/core/cache.ts, src/cli/commands/agents.ts, src/cli/agents-view, src/cli/tui]
created: 2026-10-10
updated: 2026-12-06
---

# External Model Routing — Per-Agent Model Config, Agents TUI & Model Discovery

## Rules

- **KB-AP-1** Never store a `previousModel` in `agent-models.json`: shipped model and effort are read live (`loadShippedAgentDefaults`), and a cached copy drifts when agent files change.
- **KB-AP-2** Never inline the dormancy test: call `isDormantExternalModel`, which classifies by complement (not Claude means external) so a discovery failure cannot weaken it.
- **KB-AP-3** Never put agent-state classification in `external-models.ts`: that leaf module has one job (dormancy predicate and Claude alias set); the classifier lives in `agent-state.ts`.
- **KB-AP-4** Never call model discovery from `validateSetArgs`, `--set`, `--list` or `--reset`. Validate the name grammar and use cached names for bare model IDs. The user can save a model before enable.
- **KB-AP-5** Never name a model at an `Agent` spawn or workflow `agent()` call: a spawn-level model outranks the frontmatter where `devflow agents` overrides land (`tests/guards/spawn-no-hardcoded-model.test.ts`).
- **KB-AP-6** Never call `process.exit()` inside a `finally`-guarded TUI scope: it skips cleanup and wedges the event loop; resolve the Promise instead.
- **KB-AP-7** Never read or write `tools:`, `disallowedTools:`, `omitClaudeMd:` or `skills:` from the rewriter: only `model:` and `effort:` are managed.
- **KB-AP-8** Never collapse blank lines when removing an `effort:` line (D-EFR-1): remove the line plus exactly one adjacent EOL, or multi-line YAML values are corrupted.
- **KB-AP-9** Never look up `LEGACY_AGENT_KEYS` with `in` or bracket access: use `Object.hasOwn` on its null-prototype map (`__proto__` pollution).
- **KB-AP-10** Keep user routing config out of discovery. Set `XDG_CONFIG_HOME` to the cache folder and leave the config path variable unset.
- **KB-AP-11** Never trust a mapping key as a path: the reapply skips any key that is not a direct child name (`path.basename`) or that resolves outside the install dir (`isContainedIn`).
- **KB-AP-12** Never let `getExternalModelsCached` or `discoverExternalModels` throw into callers; both degrade to `{ known: false }`.
- **KB-INV-1** `agent-models.json` holds deviations only; an absent mapping `effort` falls back to the shipped effort, `inherit` yields no `effort:` line and never falls back, `--effort default` deletes the key.
- **KB-INV-2** An external-model mapping reaches installed frontmatter only while the proxy is on and the provider view says `restoreExternal` (fresh, valid sign-in). The mapping entry always survives on disk. Effort applies whatever the proxy state.
- **KB-INV-3** `reapplyAgentMapping` runs only after init preflight has resolved the final `proxyEnabled`; any path forcing the proxy off has already written `proxy.json enabled:false`.
- **KB-INV-4** `memory` is a settable worker entry (`WORKER_AGENTS`), not an agent: held to the worker domain by `validateWorkerValue`, reached only through `agentOnlyMapping`, never counted as an agent.
- **KB-INV-5** The memory-worker literals in `background-memory-update` stay equal to `WORKER_AGENTS`, `CLAUDE_MODEL_ALIASES`, `EFFORT_LEVELS` and `MODEL_NAME_RE` (`tests/agent-models-worker.test.ts`); change them together.
- **KB-INV-6** One vocabulary: `agent-state.ts` labels the STATE column and the EFFORT cell for both `--list` and the TUI; color is applied at the call site.
- **KB-INV-7** `persistedModelFor` and `persistedEffortFor` decide what the TUI saves and shows, so an untouched dormant row writes its GPT mapping back byte-identical.
- **KB-INV-8** The TUI reducer and renderer are pure; `terminal.ts` is a thin adapter over the shared `runTui` driver, and its event loop is bounded by `MAX_KEYPRESSES`.
- **KB-INV-9** The model cache path comes only from `modelCacheDir()`, entries are 0600 in a 0700 directory, and every envelope parse goes through `parseRawEnvelope`.
- **KB-INV-10** The reapply degrades, never throws: bad entries, missing files, a lost lock and a registry gap become warnings and result buckets.
- **KB-INV-11** The only post-build edit to a `tools:` line is `stampAgentTools`, kept apart from `rewriteAgentFrontmatter` (KB-AP-7), and it edits whole-server entries (`mcp__<server>`) alone: a tool-level entry (`mcp__<server>__<tool>`) is never stamped, replaced or removed, so `devflow agents` and the proxy reapply a mapping without touching tool policy.

- **KB-AP-13** Never split or test a `cursor:<id>` name outside `parseQualifiedModel` in `routing-providers.ts`: it is the one owner of the grammar. The curate hook's bash copy (`session-start-context`) is the only other spelling, and `tests/shell-hooks.test.ts` pins it to the TypeScript grammar; change both together.
- **KB-AP-14** Do not put provider rules outside `ROUTING_PROVIDERS`. Never refuse or gate a save on the Cursor base pool or on price: the pool only drives an info mark. The hidden `--allow-paid` option is accepted and ignored; never read it.
- **KB-INV-12** `ROUTING_PROVIDERS` owns the label, activation, catalog kind, qualifier, and pool policy. It admits Codex, Kimi, Gemini, and Cursor. Together stays in the table for parity. Bare IDs name Codex, Kimi, and Gemini models. Only Cursor takes a qualifier.
- **KB-INV-13** `readProviderView` is the one reader of provider state: the picker, `--list`, `--set` warnings and `proxy --status` use it. It never writes and never runs a check. The picker can keep a saved model outside the current choices. `--set` can warn and still save. Agent mappings accept a bare name or a valid `cursor:<id>`. Worker entries use bare Claude names.
- **KB-INV-14** `--set`, `--reset` and the TUI save run inside `withAgentUpdate`: lock first, then read the mapping, view and cache, then save and apply with `reapplyAgentMappingLocked` on the same inputs.
- **KB-AP-15** Never call `reapplyAgentMapping` or `revertExternalAgents` (they take the lock) from code that holds the lock. Use `reapplyAgentMappingLocked` with the handle.
- **KB-INV-15** The TUI save merges row deltas: only dirty fields of dirty rows change, and a row whose saved value moved since the editor opened is skipped whole and reported.
- **KB-AP-16** Never read the mapping, an agent file or a model cache entry without a size or count limit. These reads run under the lock, so a large or hostile input must fail fast.

- **KB-INV-16** Use a named fallback in frontmatter only if the enabled rule in the committed file and a verified listener agree.
- **KB-INV-17** Agent saves do not write routing config. If effective fallback inputs change with the proxy on, or a save loses a fallback health proof, request one detached refresh after lock release, and claim it only after a launch.

## Overview

`~/.devflow/agent-models.json` records per-agent model and effort overrides (and the memory worker's). `reapplyAgentMappingLocked` materializes them into installed agent frontmatter under `~/.claude/agents/devflow/`; `devflow agents` (`--list`, `--set`, `--reset` and an interactive TUI) edits them; `provider-fallback.ts` says which providers can serve a saved model; `model-discovery.ts` supplies the live external model catalog from the relay runtime. Every write path runs under the proxy update lock. The proxy lifecycle that decides dormancy is in `.devflow/features/external-model-routing/KNOWLEDGE.md`.

## Providers and Qualified Names

`src/core/routing-providers.ts` holds `ROUTING_PROVIDERS`, a closed table that mirrors the runtime's provider ids (except Anthropic passthrough). Each row has a user `label`, an `activation` (`always` for Codex, `block` for Kimi, Gemini and Cursor, `never` for Together), a `catalog` kind (`rows` for providers whose models come as catalog rows, `pool` for Cursor, `none`), an optional `qualifier` and a `paid` policy (`subscription`, `pool`, `unclassified`). Add a provider by adding a row, not by branching elsewhere (KB-AP-14).

- **Grammar.** `parseQualifiedModel(name)` returns the provider and id, or an error kind: `unqualified` (no colon, a bare name), `unknown-provider` (also for a `never` row), `invalid-id` (fails `CURSOR_MODEL_ID_RE`, which keeps the whole name a plain YAML scalar) and `bare-only` (a real provider that takes no qualifier, with a scalar-safe id for the hint). Only `cursor:` is a qualifier. `isValidAgentModelName` is bare-or-qualified; `rewriteAgentFrontmatter` and `readAgentMapping` use it for agents, while workers keep `isValidModelName`.
- **Cursor pool mark (no paid refusal).** No code path refuses a model for price or pool. `--set` saves any valid `cursor:<id>`. After a good save of an agent (never a worker) it prints `Outside the cached Cursor base pool.` only when the catalog is known, its `source` is `cache` (fresh), `cursorPool` is not null and `isPaidModelName` says the id is outside the pool. A cold, stale, unreadable or pool-less cache gives no mark. The mark never touches the routing config. The hidden `--allow-paid` option is only declared with `hideHelp()`: no code reads it, so a run with it gives the same output, mapping and agent file (`tests/agents-set-e2e.test.ts`).
- **`--set` flow** (`validateAgentSetModel`): check the name grammar. For a bare name with a warm catalog, check `default`, the Claude aliases, and the selectable names. Accept any valid `cursor:<id>`. `--set`, `--list`, and `--reset` do not start discovery.
- **Warnings after a save.** `buildSetWarnings(model, catalog, view)` runs for an external model of an agent. With the proxy off it says the model is inactive (or not yet verified, on a cold catalog). `providerOfName` finds the provider; if none, or if it is `usable` or `never`, it stops. Else it prints the first applicable text: `providerSetupLine` (off, or turns on after sign-in), no routing block, unreadable settings, sign-in required (proxy off, opt-in provider), or expired or signed out. No warning blocks the save. Worker entries get none.

### Provider view (`provider-fallback.ts`)

`readProviderView(devflowDir)` reads the proxy state, the committed routing blocks, the provider override file and the provider state file, then calls the pure `buildProviderView` with a `reader` context. It never writes, never runs a sign-in check and never proposes a routing change. Its `phase` is `disabled` (proxy off) or `ready`; `pending` exists only for the refresh context. Each provider row holds:

- **mode** (`decideMode`): `never` for Together; `unknown` when the override file is unreadable; the stored mode when present; else `auto`. A routing block does not change the mode.
- **active**: the proxy is on and the provider is `always` or has a committed block.
- **evidence**: from the provider state file. A missing, invalid or stale file gives `nodata`. A fresh row gives `ok`, `problem` (signed out, or expired and not renewable), `unknown` or `not_checked`.
- **outputs** (`decideOutputs`): `usable` (the picker may offer it), `gate` (what a reapply does with a saved model: `external`, `default`, `keep` or `n/a`) and `restoreExternal`. Mode `off` or an inactive provider gives gate `default`. `ok` gives usable, `external` and `restoreExternal`. `problem` gives not usable and `default`. `unknown`, `not_checked` and `nodata` stay usable with gate `keep` (`n/a` for `nodata`). An active provider with unreadable settings is not usable and keeps.

`restoreExternal` is true only for fresh, valid signed-in evidence. A stale or unknown state can leave a provider usable in the picker, but it never restores a model into frontmatter. `view.usable` is the set of usable ids; `view.configured` is the set with a committed block. The same file holds `buildAuthFallbacks` and the notice builders for the proxy refresh (hub KB).

## Mapping Engine

### Shipped defaults

The mapping is **deviations-only**: an agent on its shipped defaults is omitted. There is no `previousModel` (KB-AP-1). `loadShippedAgentDefaults(dirs = agentSourceDirs(), opts?)` reads shipped defaults live. `agentSourceDirs()` names `compiledAgentsDir()` (`dist/agents/`) first and `agentsDir()` (`src/assets/agents/`) second, so a generator host's compiled artifact is the default for the agents it produces. The directories are read concurrently (`readDirDefaults` under `Promise.all`) and merged **first-wins on the whole `{ model, effort? }` record**, so an agent's effort never comes from a different file than its model. A shipped `effort:` outside `EFFORT_LEVELS` is dropped with a warning naming the agent, only for the file that won the merge. A missing directory yields an empty map.

**Registry gap**: after the merge it compares the resolved names with `getAllAgentNames()` and emits ONE aggregate `onWarning` naming every registry agent no directory supplied, pointing at `npm run build:mds` (the installer throws on the same invariant). It does not throw, because `devflow agents --list` must still render. The warning discloses a real silent failure: in a `build:cli`-only tree `dist/agents/` is absent and a generated agent has no `.md` source, so `resolveEffective` returns `model === undefined`, `reapplyAgentMapping` buckets the agent `unchanged`, and **disabling the proxy leaves a GPT-pinned agent unreverted**. `devflow agents` passes `p.log.warn` as the channel and `reapplyAgentMapping` routes it into `ReapplyResult.warnings`.

### Effort (D-SHIPPED-EFFORT)

A mapping effort level wins; a mapping `inherit` is a stored value that yields no `effort:` line and does not fall back; an absent effort falls back to the shipped effort, so a reapply never strips an effort an agent ships. `inherit` is effort-only (`--model inherit` is a separate matter). Curate and Tracker ship no `effort:` line; every other agent ships one (Git ships a medium effort). An unconfigured agent runs at its shipped effort and its EFFORT cell reads `default (<effort>)`; one that ships none follows the session and reads plain `default`; `inherit` is the only stored value that makes an effort-shipping agent follow the session. The shipped table is `tests/fixtures/agent-config.ts` (Tracker has its own row, a deliberate constant pinned equal to the hook's `TRACKER_MODEL` literal and to `loadShippedAgentDefaults()['tracker'].model`; the exempt-agent map is gone), and each row moves with the frontmatter line it describes. Evaluate ships sonnet. Explore is devflow's override of the Claude Code built-in of that name, sonnet at high effort with Read and Bash only. Because `Explore` is a registry agent, `devflow agents` can override it like any other; its install is skipped when a non-devflow agent already defines that exact name (installer-shadowing KB).

### Workers (D-WORKER-AGENTS)

`memory` is a settable entry in the same `agents` map (`WORKER_AGENTS`, shipping `claude-sonnet-5-5` at `high`) although it is not an agent and has no installed file. The worker domain is `default`, a Claude alias or a full `claude-` id for the model, and `default` or a level for the effort: no external model, no `inherit`. One function (`validateWorkerValue`) holds it for both `devflow agents --set` and `readAgentMapping`. Every agent-only path (the reapply walk, the init reapply gate, `countExternalMappedAgents`, the TUI orphan rows) goes through `agentOnlyMapping`; `hasAgentMappingEntries` counts agent entries only, so a mapping holding just `agents.memory` keeps the init reapply gate closed. `devflow agents` lists the entry after the agents with state `worker` and leaves it out of the agent counts.

**The memory worker reads the entry at run time (D-MEMORY-WORKER-LEAN).** `background-memory-update` reads `agents.memory.model` and `agents.memory.effort` from `~/.devflow/agent-models.json` in bash, outside `readAgentMapping`, and checks each field against the same domain on its own, so a bad model keeps a good effort and the reverse. A field it cannot use takes the `WORKER_AGENTS.memory` row. The bash copy re-spells the domain (shipped defaults, alias list, effort levels, the `claude-` prefix, the `MODEL_NAME_RE` charset and length cap), so `tests/agent-models-worker.test.ts` holds each hook literal equal to its TypeScript source (KB-INV-5). The effort reaches the run only on the lean argv that a bounded CLI-version probe selects; an older or unreadable CLI runs the model alone. The argv, the probe and the staged-file precondition are in `.devflow/features/curation-capture-system-memory-worker/KNOWLEDGE.md`.

### No spawn names a model

Claude Code ranks a model passed at an Agent spawn above the agent's frontmatter, and the frontmatter is where this mapping is materialized, so a spawn that pins a tier (`model="haiku"` on a Validate spawn) silently defeats a user's `devflow agents` override. No `Agent(subagent_type=…)` spawn or workflow `agent()` call in commands, agents, skills or reference modules carries a model (`tests/guards/spawn-no-hardcoded-model.test.ts`). Hook directives sit outside the guard by design: the Curation directive passes a model only when it resolved the value from user configuration, and the Tracker directive's tier is a constant pinned equal to the Tracker agent's frontmatter. The memory worker is not an Agent spawn: its `claude -p` names the model it resolved from `agents.memory` by variable, with no model literal in either argv.

### Reading and canonicalising the mapping

- **`readAgentMapping`** routes through `parseAgentMappingEnvelope`, so it and the `canonicalise-agent-keys-v1` and `-v2` migrations share BOM and whitespace tolerance and JSON-error handling. It validates per entry: a model failing `isValidAgentModelName` (a worker entry: `isValidModelName`) is dropped with a warning (a bad entry must not poison an agent on every reapply), an effort that is not a level (or `inherit`, for agents only) is dropped with a warning, and worker keys are held to `validateWorkerValue`. When the envelope warns "non-object agents field" (for example `agents: []`) it returns `Ok({ version: 1, agents: {} })` for backward compatibility; the migration treats the same case as a tolerated warn. It applies `canonicaliseAgentKeys` inline on every read, covering every call site.
- **`parseAgentMappingEnvelope(filePath)`** (exported discriminated parser) returns `{ kind: 'skip' }` (file absent, empty or BOM-only, or `agents` absent: caller no-ops), `{ kind: 'warn', message }` (I/O error, a file over its size limit or not a regular file, invalid JSON, non-object structure, too many rows: caller records the message) or `{ kind: 'ok', envelope, rawAgents }`. The read goes through `readFileBytes(path, MAX_MAPPING_BYTES)`; the row count is held to `MAX_MAPPING_ROWS`. `readAgentMapping` turns every `warn` except the non-object `agents` case into an error, so an oversize mapping makes `--set` stop with "Failed to read agent mapping".
- **Read limits (KB-AP-16).** `agent-models.ts` holds `MAX_MAPPING_BYTES`, `MAX_MAPPING_ROWS` and `MAX_AGENT_FILE_BYTES` (one agent file). `saveAgentMapping` applies the mapping limits before it writes, so devflow never writes a file that it cannot read back (`tests/agent-models.test.ts`). `readFileBytes` checks the size before and after the open and reads one extra byte to detect growth: a file over its limit is `unreadable`, never partly read.
- **`LEGACY_AGENT_KEYS`** is a `Readonly<Record<string, string>>` built via `Object.assign(Object.create(null))`, always accessed with `Object.hasOwn` (KB-AP-9).
- **`canonicaliseAgentKeys<T>`** is generic over the entry value type and returns `{ agents, didMutate, renamed, dropped, guardDropped }`: `renamed` (legacy keys renamed), `dropped` (legacy key dropped on canonical-key collision, new value wins), `guardDropped` (old or new key was `__proto__`). Callers persist iff `didMutate`; a second call on a migrated map mutates nothing.
- **`readInstalledAgentNames(installDir)`** returns an empty `Set<string>` on **any** readdir failure (bare `catch {}`: ENOENT, EPERM, ENOTDIR and every other error), so a bad path cannot stop the TUI or `--list`.
- **Types**: `EFFORT_LEVELS` (agent-frontmatter.ts, re-exported by agent-models.ts) and `CLAUDE_MODEL_ALIASES` (external-models.ts) are `as const`, so `EffortLevel` and `ClaudeModelAlias` are literal unions. They flow through `EffectiveConfig.effort` and `ShippedAgentDefault.effort`; the stored forms (`AgentMapping.effort`, `AgentRow.configuredEffort`/`originalEffort`) are `StoredEffort` (a level or `inherit`).

### Convergence

The reapply is idempotent: it walks every registry agent plus any mapped name, computes `resolveEffective`, and rewrites installed frontmatter only when bytes differ.

- **Two entry points (KB-AP-15).** `reapplyAgentMappingLocked(handle, opts)` does the work. It fails at once when the handle is for another folder or `stillHeld()` is false. `reapplyAgentMapping(opts)` takes the update lock (bounded wait) and calls the locked form; a lock failure becomes a `failed` result. `revertExternalAgents` calls it with the proxy off. A caller that holds the lock (agents command, proxy, init, uninstall, provider refresh) calls the locked form.
- **Locked inputs.** A caller can pass the `mapping`, `view`, `catalog` and `shippedDefaults` it used for its own decisions, so routing keys and agent files come from one read. The proxy state is read again under the lock. The provider refresh also passes `agentGate`, `linkPolicy: 'skip'` and `onDefault`.
- **Gate per saved external model.** Proxy off gives `default`. Else an `agentGate` result, if given. Else the view row of `providerOfName(catalog, model)`; no provider (for example a bare name on a cold catalog) gives `keep`; `restoreExternal` gives `external`, else `default`. `external` writes the saved model. `default` writes the shipped model (the mapping entry stays on disk). `keep` and `n/a` pass no model to the rewrite, so the installed `model:` line stays and effort still applies. Claude models and `default` skip the gate.
- **Parallel and deterministic**: the walk runs under `Promise.all`; each task returns its local warnings with its bucket, and the outer loop aggregates in name-list insertion order. Warnings reach `opts.onWarning` immediately and are also collected into `ReapplyResult.warnings`. It accepts an injectable `agentSourceDirs` and passes its warning channel to `loadShippedAgentDefaults`; `revertExternalAgents` forwards both.
- **Buckets**: `updated` (`updatedModel`: the model line changed, not effort alone), `unchanged`, `skippedMissing` (also name skips), `invalidMapping` (a model name in `agent-models.json` failed validation; the warning names that file), and `failed` (an unreadable mapping, an unreadable or oversize agent file, frontmatter the rewriter refuses, a write error or a lost lock; each is also a warning, and the proxy enable rollback reads `failed` to tell a real failure from a benign warning). The agents command treats a non-empty `failed` or `refusedFolders` as a failed apply.
- **Links.** An install folder that is a link or not a folder is refused: nothing in it is read or written, and it is named in `refusedFolders`. An agent file that is a link is replaced by a real file through a rename (never a write through the link) and named in `replacedLinks`. Under `linkPolicy: 'skip'` the file is read with `readOwnFileSync` (no link follow, owner check) and a link stays as it is, with a warning. A write commits only while the lock is held and the folder is still a real folder.
- **Name guard and read limit (KB-AP-11, KB-AP-16)**: before any read or write, the agent name must equal its `path.basename` and pass `isContainedIn` (`src/core/paths.ts`). A key such as `../../etc/passwd` or `subfolder/example` is skipped with a warning (`tests/agent-models.test.ts`). An agent file over `MAX_AGENT_FILE_BYTES` is a `failed` entry, never a partial read.
- **Init gating**: `init.ts` skips the reapply when the mapping has no agent entries (`hasAgentMappingEntries`) and the proxy is off, since every agent already has shipped defaults from the file copy and the walk would write nothing. Disable and revert paths always run the full walk. It must run **after** preflight resolves the final `proxyEnabled` (KB-INV-3): running earlier would leave GPT ids in frontmatter when preflight fails.
- **`carryAgentOverrides(source, installed)`** (D-AGENT-OVERRIDE-CARRY, used by the curation-variant converge in `curation-install.ts`): the installed text for an agent is the variant source wearing the installed copy's `model:` and `effort:`, so a converge never opens a window with default models and a no-op converge writes nothing. It is an optimization, never the authority: `reapplyAgentMapping` reads `agent-models.json` afterwards and wins on disagreement. It returns the source unchanged when either side lacks well-formed frontmatter, the installed model is empty or fails the charset, or its effort is not an `EFFORT_LEVELS` member.

**Named fallback gate (KB-INV-16).** `fallback-rules.ts` derives a shared name from the Claude ID, ordered targets, and triggers. The mapping stores the inputs only. A supported refresh can set `namedSources` after the candidate commits and a bounded health poll confirms it. The committed rule must be enabled. The verified listener must report the same enabled source and Claude ID. Otherwise, reapply uses the Claude primary. Init does not derive rules. The next refresh can derive them. `--list` uses the file and caches only. `proxy --status` uses verified health for live state. While a refresh skipped rejected fallback rules, `--list` and the picker show one plain warning (`view.fallbackRuleWarning`).

### Locked saves (`--set`, `--reset`, TUI save)

All three go through `withAgentUpdate(devflowDir, edit)` in `agents.ts`:

1. Create the devflow folder (mode 0700), then take the update lock with the shared refresh wait (`proxyRefreshWaitOptions`). A failure prints the lock message and exits 1 with no change. A busy TUI save offers one retry with the same rows, else says the edits were not saved.
2. Only now read the mapping, the provider view and the cached catalog. Nothing read before the lock is used for the decision.
3. `edit` builds the new mapping: `--set` runs `validateSetArgs` (no discovery) and `applySetMapping`; `--reset` uses an empty mapping, after `--yes` or a TTY confirm (a non-TTY run without `--yes` fails); the TUI uses `mergeTuiRowsIntoMapping`.
4. `saveAndReapply` writes the mapping with `saveAgentMapping(..., handle)` only if it is a new object (sibling temp file and rename; the lock is checked again before the commit). Then `reapplyAgentMappingLocked` runs on the same `mapping`, `view` and `catalog`. A `failed` or `refusedFolders` result gives `Devflow could not apply the saved mapping.` and exit 1.
5. After a good `--set`, the warnings and the pool mark print.
6. After lock release, request one detached `proxy --refresh-state` without `--if-stale` if the proxy is on and either the effective primary, targets, or triggers changed, or the reapply rewrote an agent whose installed fallback source had no current health proof (it went back to its Claude primary). Use `launchProviderRefresh` from `provider-session-start.ts` with the verified CLI path. The child reads the latest mapping and proxy state under its own lock. The message `Saved. Devflow requested a background refresh.` prints only after a launch; with no trusted CLI path the save succeeds and claims no refresh. A busy lock, launch failure, or concurrent disable does not undo the save. The session-start refresh can apply it later.

`--fallback default`, reset, and a TUI change to an external primary clear the fallback and triggers. The refresh retires the old rule. A retired rule sends requests to the Claude primary only. Retired rules count toward `MAX_ROUTING_RULES`. Under slot pressure, reuse only a retired slot that no installed agent file names. `readInstalledFallbackSources` treats any uncertain read as "every source is in use": one linked, oversize or unreadable agent file, or a bad install folder, so a rule removal is refused. The refresh then logs one bounded, escaped line that names the file.

A `--set` name must be a registry agent, a worker or an existing mapping key (a legacy name is renamed first).

**Row-delta merge (`mergeTuiRowsIntoMapping(rows, snapshot, current)`, KB-INV-15).** `snapshot` is the mapping the editor opened with; `current` is the mapping read under the lock. A row with a dirty model or effort whose snapshot entry differs from the current entry (model or effort) is a conflict: it is skipped whole and keeps its current value. Otherwise only the dirty fields change on the current entry (`default` deletes the key; values come from `persistedModelFor` and `persistedEffortFor`) and an empty entry is removed. With no change the function returns `current` itself, so no write happens. A conflict prints `<name> changed since the editor opened. Kept the current value.`; other rows still save; the command then reports `Devflow skipped conflicting rows.` and exits 1.

## Dormancy

`isDormantExternalModel(model, proxyEnabled)` in `src/core/external-models.ts` (a leaf module, no project imports) is the single dormancy predicate for "external model while the proxy is off". `resolveEffective()`, `buildRow()` (agents-view/state.ts), the reapply's saved-model test, `countExternalMappedAgents` and the `--set` warning use it. `classifyAgentState` adds the provider test on top (see Agent State):

```typescript
// True when the model is external (not Claude, not 'default') AND the proxy is off.
// Classification by COMPLEMENT: not Claude means external, independent of discovery.
export function isDormantExternalModel(model: string | undefined, proxyEnabled: boolean): boolean {
  if (model === undefined || proxyEnabled) return false;
  return model !== 'default' && !isClaudeModelName(model);
}
```

Because the gate is `isClaudeModelName`, a discovery failure that returns an empty external set cannot degrade the safety property. With the proxy off, `resolveEffective()` returns the shipped default for a dormant entry while the mapping entry stays on disk. The reapply calls it with `proxyEnabled` set to "the gate is `external`", so a signed-out provider also gets the shipped default. Effort is orthogonal and always applies (KB-INV-2). Every non-Claude name is external, so a saved `cursor:<id>` or a Kimi or Gemini id is dormant while the proxy is off, the same as a Codex id.

Gotcha: the runtime passes the alias `best` through to Anthropic, but Claude Code's support for it in a subagent model is unconfirmed, so `CLAUDE_MODEL_ALIASES` does not list it. A saved `best` is therefore treated as external and stays dormant while the proxy is off. Keep the worker literals equal to the constant if that ever changes (KB-INV-5).

## Agent State (`agent-state.ts`)

A core leaf module (no CLI or adapter imports, imports only `external-models.ts`) gives `devflow agents --list` and the TUI one vocabulary:

- **`AgentState`**: `'active' | 'saved-inactive' | 'not-installed' | 'unknown' | 'worker'`. `classifyAgentState` returns only the first four; `'worker'` marks a background worker's row (no installed file) and bypasses classification.
- **`AGENT_STATE_LABELS`**: `Readonly<Record<AgentState, string>>` of bare display text with no color, shared by the TUI STATE column and `formatListOutput` so they cannot drift.
- **`classifyAgentState(opts)`**: pure, evaluated in order: `!inRegistry` is `unknown` (orphan rows from `agent-models.json`), `!installed` is `not-installed`; an external model (`isDormantExternalModel(configured, false)`) with the proxy off, or with the optional `providerUsable(configured)` returning exactly `false`, is `saved-inactive`; otherwise `active`. `--list` and the TUI build `providerUsable` from the provider view: a model is usable when its provider is unknown or in `view.usable`, so a signed-out provider shows `saved-inactive` even with the proxy on.
- **`formatEffortDisplay(configured, shippedEffort)`** is the one text of an EFFORT cell: a configured level or `inherit` as is; unconfigured shows `default (<shipped effort>)` when the source carries an effort (the MODEL cell's convention) and plain `default` otherwise.
- `--list` appends ` (proxy off)` to the `saved-inactive` label while the proxy is off (not for a provider-only cause); the TUI column stays bare (`COL_STATE` fits `saved-inactive` exactly).

## Frontmatter Rewrite Invariants (`agent-frontmatter.ts`)

`rewriteAgentFrontmatter()` is pure with zero I/O:

- **First-block-scoped**: `FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/` matches only the first block; a `model:` or `effort:` line in the body is never touched.
- **CRLF-safe**: EOL style is detected from the opening delimiter and threaded through every replacement. Everything after the closing `---` is appended unchanged.
- **`RewriteResult.changed`** is a byte comparison (`newContent !== content`), not a semantic one.
- **Grammar gate**: the model name must pass `isValidAgentModelName` (`MODEL_NAME_RE`, or a `cursor:<id>` that `parseQualifiedModel` accepts) before the file is touched; an invalid name is the `invalid-model` error, which the reapply reports as an `invalidMapping`. An effort that is neither a level nor null is the `invalid-effort` error. The `model` option is optional: omit it and the model line stays as it is (the `keep` gate), while effort still applies.
- **Only `model:` and `effort:`** are rewritten (KB-AP-7); an agent holds an allowlist or a denylist, never both, and those ship from its source file.

The tool-line half lives beside it, as separate pure functions (`D-WHOLE-SERVER-ENTRY`): `isWholeServerTool`, `stampAgentTools(content, extraTools)`, `readStampedTools` and `carryStampedTools(source, installed)`. Claude Code's allowlist has no pattern form for a connected tool server, so a server is granted by name (`mcp__<server>`, 1-64 characters from `[A-Za-z0-9_-]`, no `__`, which is what separates a server from its tool). `stampAgentTools` replaces the whole-server entries of the first block's inline `tools: [...]` line and touches no other byte; it is idempotent, and it rejects (never repairs) a non-whole-server entry (`invalid-tool`), a file with no inline `tools:` line (`no-tools-line`; a block list is not edited) and malformed frontmatter. `carryStampedTools` is the converge half, as `carryAgentOverrides` is for `model:` and `effort:`: a variant switch carries the installed copy's stamp so a repeat run compares equal. The callers (Git and Tracker only) are in the tracker-feature KB.
- **D-EFR-1, surgical effort removal** (`effort: null`): removes the matched line plus exactly one adjacent EOL, with no global `\n{2,}` collapse. If effort is the last line it swallows the preceding EOL; mid-body it swallows the trailing one; first and only line, it clears the front-matter body to `''`.

## Agents TUI

A pure-reducer, pure-renderer, thin-shell split:

- **`state.ts`**: `reduce(state, key) → { state, intent }` with no I/O. `buildRow()` calls `isDormantExternalModel()`; `rowState(row, view)` delegates to `classifyAgentState()` with the view's `proxyEnabled` and `providerUsable`. `buildModelCycle(catalog, usable)` builds the model cycle once: `default`, the Claude aliases, then, for each provider in table order that is in `view.usable`, its picker names (catalog rows) or its `cursor:<id>` base-pool ids (Cursor, only when the pool is known). `buildModelProviderLabels` maps each bare external picker name to its provider label from the same choices (a qualified name carries its own provider, so it gets no label). `cycleNext` and `cyclePrev` take the off-cycle pin as a final stop on that row, with no per-row array copy. The effort cycle `EFFORT_CYCLE` is `default → low → medium → high → xhigh → max → inherit → default`. A worker row (`row.worker`) cycles only `WORKER_MODEL_CYCLE` (default plus Claude aliases) and `WORKER_EFFORT_CYCLE` (default plus levels); its off-cycle pin is judged against the worker cycle and the renderer does not mark it off-cycle against the catalog. `persistedModelFor` and `persistedEffortFor` are consumed by both `rowState` and `mergeTuiRowsIntoMapping` (KB-INV-7). All types and dirty helpers are exported.
- **`render.ts`**: `renderFrame(state, dims) → string[]`. Exports `FIXED_ROWS` and `computeViewportHeight(termRows, hintRows)` for `terminal.ts`, the single source for viewport constants; each provider hint line (`providerHint`, from `providerSetupLines`) takes one row from the viewport and prints dim under the footer. The model cell adds the provider label after a bare external name when it fits. The row budget is 80 characters: a two-character prefix plus `COL_AGENT`, `COL_MODEL`, `COL_EFFORT` and `COL_STATE`. `COL_STATE` is sized so `saved-inactive` renders unclipped at 80 columns; `COL_EFFORT` holds `‹ default (medium) ● ›`, the longest unconfigured cell inside the cursor wrapper with the dirty marker, so the shipped effort and the unsaved mark are never clipped on the cursor row. Agent names must fit `COL_AGENT`.
- **`terminal.ts`**: a thin adapter over the generic `runTui<S,A,C>` driver in `src/cli/tui/terminal.ts` (`RunTuiSpec`: `signalAction`, `continueIntent`, `screen?: 'alt'|'inline'`). The agents view passes `signalAction: 'cancel'`, `continueIntent: 'none'` and an `onResize` that updates `viewportHeight`, using the default alt screen; the flags view passes `signalAction: 'abort'` with the `'inline'` screen. The driver owns alt-screen, raw mode, SIGINT/SIGTERM, SIGWINCH and cleanup.

**`TuiIO` seam**: `runAgentsTui(initialState, io?)` takes optional fake `stdin`/`stdout`; tests pass `PassThrough` streams to drive the TUI without a TTY. **`MAX_KEYPRESSES`** (exported, pinned by `agents-terminal.test.ts`) is the hard bound on the event loop and resolves `action: 'cancel'` on exhaustion. The driver calls `stdin.resume()` at startup and **`stdin.pause()` in cleanup**: without the pause the resumed TTY handle keeps the event loop alive and the CLI hangs. `agents.ts` lazy-imports `terminal.ts` (`import('../agents-view/terminal.js')`) so `--list`, `--set`, `--reset` and non-TTY calls never load readline/tty machinery.

**Model list source**: the catalog comes from `selectCatalog(view, cacheDir)` and the live path (the TUI counts any phase other than `disabled` as proxy on). Proxy-on, `discoverExternalModels` runs async, and a spinner appears only if it exceeds `DISCOVERY_SPINNER_DELAY_MS`; proxy-off, `selectCatalog` serves `getExternalModelsCached` (cache-only, the same source as `--set`), so dormant GPT mappings keep their picker names. `buildTuiState()` calls `buildModelCycle(catalog, view.usable)` once for the picker cycle and `buildPickerNameMap(catalog)` to normalize stored canonical ids to picker names in `buildRow()`. The catalog is a local: **not stored on `AgentsViewState`**. Only the derived `modelCycle` is carried, prebuilt once and read by the pure reducer on every keypress, never reallocated. Off-cycle pins (stored bare models absent from the current picker cycle) stay reachable as the row's last stop and render with an `(unavailable)` annotation; a valid `cursor:<id>` name is never marked unavailable, because the pool can be unknown or the provider block absent. `buildTuiState` also stores `providerUsable`, `modelProviders` and `providerHint` from the shared provider view.

## Model Discovery and Cache

`src/core/model-discovery.ts` gives live catalog access through the relay runtime:

| Function | Mode | Cost |
|----------|------|------|
| `discoverExternalModels(cacheDir, logPath, deps?)` | async | runs the runtime's `models --json` (`DISCOVERY_ARGV`) from `os.tmpdir()`; writes a versioned entry `external-models-v1-<version>.json` |
| `getExternalModelsCached(cacheDir)` | sync | zero spawns; newest entry regardless of TTL; `{ known: false }` on miss, on a bad or oversize directory scan, or on a parse failure; `source` is `'cache'` within TTL, `'stale-cache'` past it |

**Catalog shape (`parseModelsJson`, pure).** The `models --json` payload is schema version 1 with kind `models`; each row carries a `provider`. A row is kept only when its provider is in `ROUTING_PROVIDERS` with catalog kind `rows` and the payload does not mark the provider passthrough, the row is routable and not retired, and its id passes `MODEL_NAME_RE`. Aliases are claimed once, in registry order across all providers: an alias is dropped when it is invalid, equals any canonical id, is a Claude alias or is already claimed. No surviving row is a parse error. The Cursor pool is read separately from the payload's `cursor` object: `cursorPool` is the valid base-pool ids when the object's `qualifier` equals the table's Cursor qualifier, else `null` (policy unknown). Each `ExternalModel` has `id`, `provider` and `aliases`.

**Flow of `discoverExternalModels`** (never throws; catch-all returns `{ known: false }`): resolve the bin live with `resolveProxyBin()` (never `proxy.json.binPath`), return a fresh cache hit, start the stale-entry lookup concurrently with the spawn (awaited only on failure, so the failure path costs no extra latency), run the live spawn, then parse, write and prune. The spawn is bounded by `SPAWN_TIMEOUT_MS`, SIGTERM then SIGKILL after `SIGKILL_GRACE_MS`, stdout capped at `STDOUT_CAP`, zero retries (the stale cache is the retry). The entry TTL is `CACHE_TTL_MS`; a runtime version change is what really invalidates the cache, because the model registry ships inside the runtime package.

**D-EFR-6, discovery reads the relay's built-in registry.** The relay serves requests with an explicit config path. Discovery leaves the config path variable unset and points `XDG_CONFIG_HOME` at the model cache. This keeps user config and custom aliases out of discovery. The cache key depends on the relay version.

**Cache layout**
- `modelCacheDir(devflowDir)` in `src/core/cache.ts` is the single path for the model cache (`<devflowDir>/cache/models`); the write site and the removal site both route through it. `hudCacheDir(devflowDir)` is the `cache/` parent the HUD also uses. Uninstall removes that whole `cache/` directory via `hudCacheDir`, with `modelCacheDir` beneath it.
- **Key**: `external-models-v1-<runtimeVersion>`. `resolveProxyBin()` validates the version against `RUNTIME_VERSION_RE` (in `proxy-state.ts`) before it becomes a path component (path-traversal prevention); on failure the version is absent and callers treat the cache as unavailable.
- **Permissions**: the directory is created 0700, each entry hardened to 0600 after the atomic write (both in `cache.ts`).
- **`parseRawEnvelope`** (exported from `cache.ts`) is the one envelope parser, used by `readCacheEntry` (which adds the expiry check) and by the stale-fallback and prune sorters. It rejects non-finite `ttl`. There is no `ignoreExpiry` parameter: callers wanting stale data use the stale branch of the shared `discoverModels`, which scans entries with `newestEntry`.
- **Bounded cache scan (KB-AP-16).** `getExternalModelsCached` runs under the update lock, so it reads at most `MAX_CACHE_SCAN_ENTRIES` directory entries; one more gives `{ known: false }`. It takes only plain files named `external-models-v1-*.json` and reads each with `readOwnFileSync` and a size cap: a link at the last path part (never followed), a non-regular file, a file of another owner or an oversize file is skipped, so a hostile entry cannot supply the catalog or the Cursor pool. Pinned by the "linked entry" and "excess entries" cases in `tests/agents-set-e2e.test.ts`.
- **Stale fallback**: when a live spawn fails, the stale branch of `discoverModels` calls `newestEntry`, which picks the newest parseable entry by embedded envelope timestamp, not file mtime (mtime is trivially spoofable). An entry the catalog parser rejects is skipped. The catalog `source` is `'stale-cache'`.
- **Prune**: after each successful live write `pruneOldEntries(cacheDir, prefix)` keeps `CACHE_PRUNE_KEEP` entries per catalog (by prefix, so one catalog never evicts another) by embedded timestamp and reaps orphaned `.json.tmp.*` files from a crashed write. Non-fatal.
- **Log hygiene**: runtime-derived strings (model ids, parse errors) reach the log only through the exported `appendDiscoveryLog`, which replaces control characters (`/[\x00-\x1f\x7f]/g`) with a space before it adds the line separator, and caps each message (`LOG_WRITE_CAP`).
- **Test seams**: `Result<T,E>`, `ParsedCatalog`, `SPAWN_TIMEOUT_MS` and `SIGKILL_GRACE_MS` are exported; tests derive timing bounds from the constants rather than mirroring literals.
- **`ExternalModelCatalog`** is a discriminated union: `{ known: true; models; aliasToId; selectableNames; cursorPool; source } | { known: false }` (the known arm is `ParsedCatalog` plus `source`).

**Who reads what.** The relay's `models --json` supplies model names and the Cursor base pool; the picker offers family aliases, or the id when a row has no alias. The TUI calls `discoverExternalModels` when the proxy is on and the cache when it is off. `--set`, `--list` and the locked reads use `getExternalModelsCached`. On a cache miss `--set` accepts valid bare names, so a user can save before enable. Plain enable requests an external catalog warm-up in the provider refresh. If a fallback is saved, the refresh uses both catalogs for the checked relay version. If either cache is cold or for another version, the refresh requests that catalog at most once per pass. The Claude catalog comes from `models --json --client codex`. Init and agent saves use caches for fallback validation. The TUI can still discover external models when it opens. `--list` and `--reset` do not start discovery in their own process.

## Anti-Patterns

- **KB-AP-3** — Classifier logic in `external-models.ts` would give it a second reason to change and break its leaf-module contract.
- **KB-AP-4** — Importing or calling `discoverExternalModels`/`getExternalModelsCached` in the validation path breaks the module-boundary spy tests in `tests/agents-command.test.ts` and the configure-first-then-enable flow.
- **KB-AP-6** — The TUI's cleanup is wired through Promise `resolve()`; an exit in `finally` terminates before the generic driver restores the terminal.

## Gotchas

- **KB-INV-7** — Dormant TUI rows: with the proxy off and a saved GPT model, `buildRow()` sets `configuredModel='default'` and keeps the GPT name in `dormantModel`. `persistedModelFor(row)` returns `dormantModel` for an untouched dormant row, so `mergeTuiRowsIntoMapping` preserves the mapping entry on save even though the row shows `default`.

## Key Files

- `src/core/external-models.ts` — `CLAUDE_MODEL_ALIASES`, `ClaudeModelAlias`, `isClaudeModelName()`, `isDormantExternalModel()` (leaf module)
- `src/core/routing-providers.ts` — `ROUTING_PROVIDERS`, `parseQualifiedModel()`, `CURSOR_MODEL_ID_RE`, `isPaidModelName()` (pool mark only), `providerSetupLine(s)`
- `src/core/proxy-state.ts` — `readRoutingProviders()` (the provider opt-in reader; the lifecycle parts are in the hub)
- `src/core/agent-state.ts` — `AgentState`, `AGENT_STATE_LABELS`, `classifyAgentState()`, `formatEffortDisplay()`
- `src/core/agent-frontmatter.ts` — `rewriteAgentFrontmatter()`, `readFrontmatterModel()`, `readFrontmatterEffort()`, `isValidModelName()` / `isValidAgentModelName()` / `MODEL_NAME_RE`, `stampAgentTools()` / `readStampedTools()` / `carryStampedTools()` / `isWholeServerTool()`
- `src/core/agent-models.ts` — `StoredEffort` / `EFFORT_INHERIT`, `WORKER_AGENTS` / `isWorkerAgent()` / `validateWorkerValue()`, `agentOnlyMapping()`, `hasAgentMappingEntries()`, `LEGACY_AGENT_KEYS`, `canonicaliseAgentKeys()`, `parseAgentMappingEnvelope()`, `readAgentMapping()`, `saveAgentMapping()`, `resolveEffective()`, `loadShippedAgentDefaults()`, `carryAgentOverrides()`, `reapplyAgentMappingLocked()`, `reapplyAgentMapping()`, `revertExternalAgents()`, `countExternalMappedAgents()`; read-limit constants
- `src/assets/scripts/hooks/background-memory-update` — the only runtime reader of `agents.memory`: validates each field, falls back to the `WORKER_AGENTS.memory` row, passes effort on the lean argv only
- `src/core/model-discovery.ts` — `discoverExternalModels()`, `getExternalModelsCached()`, `parseModelsJson()`, exported test constants
- `src/core/cache.ts` — `modelCacheDir()`, `hudCacheDir()`, `parseRawEnvelope()`, `readCache()`, `writeCache()`
- `src/cli/commands/agents.ts` — `agentsCommand`, `validateSetArgs`, `buildSetWarnings`, `applySetMapping`, `withAgentUpdate`, `saveAndReapply`, `buildListRows`, `buildWorkerListRows`, `selectCatalog`, `buildTuiState`, `mergeTuiRowsIntoMapping`
- `src/core/provider-fallback.ts` — `readProviderView()`, `buildProviderView()`, `decideMode()`, `decideOutputs()` (`usable`, `gate`, `restoreExternal`)
- `src/core/proxy-update-lock.ts` — `withProxyUpdateLock()`, `ProxyUpdateLock` handle (`stillHeld()`), `proxyUpdateLockMessage()`
- `src/core/read-own-file.ts`, `src/core/read-file-bytes.ts` — bounded reads: `readOwnFileSync` (no link follow, owner check) and `readFileBytes`
- `src/cli/agents-view/state.ts` — reducer, `buildRow()`, `buildModelCycle()`, `buildModelProviderLabels()`, `buildPickerNameMap()`, `isDirtyModel()`, `isDirtyEffort()`, `persistedModelFor()`, `persistedEffortFor()`, `rowState()`, `unsavedCount()`
- `src/cli/agents-view/render.ts` — frame renderer, column constants, `FIXED_ROWS`, `computeViewportHeight(termRows, hintRows)`
- `src/cli/agents-view/terminal.ts` — `runAgentsTui()`, re-exports `TuiIO` and `MAX_KEYPRESSES`
- `src/cli/tui/terminal.ts` — generic `runTui` driver, `normalizeKey`, `TuiIO`, `MAX_KEYPRESSES`, `RenderDims`, `INLINE_MARGIN`; `src/cli/tui/cells.ts` — shared cell helpers
- `tests/fixtures/agent-config.ts` — the shipped agent configuration table

## Related

- `.devflow/features/external-model-routing/KNOWLEDGE.md` — hub: proxy lifecycle, the update lock, the provider refresh that uses the locked reapply, `isProxyEnabled()` as the dormancy authority, init ordering (preflight before reapply), settings teardown
- `src/assets/scripts/hooks/session-start-context` — the curate-model layer-2 check that accepts a `cursor:<id>` mapping value (KB-AP-13)
- `.devflow/features/external-model-routing-hook/KNOWLEDGE.md` — the relay spawn environment that discovery's `scrubChildEnv()` shares
- `.devflow/features/curation-capture-system-memory-worker/KNOWLEDGE.md` — the memory worker's side of `agents.memory`: the version probe, the lean and legacy `claude -p` argv, the staged-file precondition, and the Curation directive's model precedence over the `devflow agents` Curate mapping
- `.devflow/features/installer-shadowing/KNOWLEDGE.md` — `resolveSeedFeatures` and uninstall artifact cleanup
- `src/core/` and `src/cli/` — state I/O and pure logic in core, CLI orchestration in cli; `agent-state.ts` is a core leaf so the classifier keeps one responsibility
