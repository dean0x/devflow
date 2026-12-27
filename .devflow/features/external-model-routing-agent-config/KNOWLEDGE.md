---
type: Feature Knowledge
feature: external-model-routing-agent-config
title: External Model Routing — Per-Agent Model Config, Agents TUI & Model Discovery
description: "Use when editing agent-models.json, locked agents saves, reapply, dormancy, the agents TUI picker, model catalog or provider pairs. Keywords: devflow agents, providerOfEntry, agents.memory."
tags: [architecture]
directories: [src/core/external-models.ts, src/core/routing-providers.ts, src/core/model-choices.ts, src/core/provider-fallback.ts, src/core/agent-models.ts, src/core/agent-state.ts, src/core/agent-frontmatter.ts, src/core/model-discovery.ts, src/core/cache.ts, src/cli/commands/agents.ts, src/cli/agents-view, src/cli/tui]
created: 2026-10-10
updated: 2026-12-27
---

# External Model Routing — Per-Agent Model Config, Agents TUI & Model Discovery

## Rules

- **KB-AP-1** Never store a `previousModel` in `agent-models.json`: shipped model and effort are read live (`loadShippedAgentDefaults`), and a cached copy drifts when agent files change.
- **KB-AP-2** Never inline the dormancy test: call `isDormantExternalModel`, which classifies by complement (not Claude means external) so a discovery failure cannot weaken it.
- **KB-AP-3** Never put agent-state classification in `external-models.ts`: that leaf module has one job (dormancy predicate and Claude alias set); the classifier lives in `agent-state.ts`.
- **KB-AP-4** Never call model discovery from `validateSetArgs`, `--list` or `--reset`, or inside `withAgentUpdate` (it holds the update lock). Check the grammar and read the cache: an external choice needs a cached catalog row. `--set` can fill an empty cache once, after a refusal (D-SET-FILLS-LIST). A Claude choice needs no catalog.
- **KB-AP-5** Never name a model at an `Agent` spawn or workflow `agent()` call: a spawn-level model outranks the frontmatter where `devflow agents` overrides land (`tests/guards/spawn-no-hardcoded-model.test.ts`).
- **KB-AP-6** Never call `process.exit()` inside a `finally`-guarded TUI scope: it skips cleanup and wedges the event loop; resolve the Promise instead.
- **KB-AP-7** Never read or write `tools:`, `disallowedTools:`, `omitClaudeMd:` or `skills:` from the rewriter: only `model:`, `provider:` and `effort:` are managed.
- **KB-AP-8** Never collapse blank lines when removing a `provider:` or `effort:` line (D-EFR-1): remove the line plus exactly one adjacent EOL, or multi-line YAML values are corrupted.
- **KB-AP-9** Never look up `LEGACY_AGENT_KEYS` with `in` or bracket access: use `Object.hasOwn` on its null-prototype map (`__proto__` pollution).
- **KB-AP-10** Keep user routing config out of discovery. Set `XDG_CONFIG_HOME` to the cache folder and leave the config path variable unset.
- **KB-AP-11** Never trust a mapping key as a path: the reapply skips any key that is not a direct child name (`path.basename`) or that resolves outside the install dir (`isContainedIn`).
- **KB-AP-12** Never let `getExternalModelsCached` or `discoverExternalModels` throw into callers; both degrade to `{ known: false }`.
- **KB-INV-1** `agent-models.json` holds deviations only; an absent mapping `effort` falls back to the shipped effort, `inherit` yields no `effort:` line and never falls back, `--effort default` deletes the key.
- **KB-INV-2** A new external model reaches installed front matter only while the proxy is on and the provider view and live relay permit it. A sign-in change alone leaves the installed line in place. The saved choice stays on disk. The effort of a valid row applies with the proxy on or off.
- **KB-INV-3** `reapplyAgentMapping` runs only after init preflight has resolved the final `proxyEnabled`; any path forcing the proxy off has already written `proxy.json enabled:false`.
- **KB-INV-4** `memory` is a settable worker entry (`WORKER_AGENTS`), not an agent: held to the worker domain by `validateWorkerValue`, reached only through `agentOnlyMapping`, never counted as an agent.
- **KB-INV-5** The memory-worker literals in `background-memory-update` stay equal to `WORKER_AGENTS`, `CLAUDE_MODEL_ALIASES`, `EFFORT_LEVELS` and `MODEL_NAME_RE` (`tests/agent-models-worker.test.ts`); change them together.
- **KB-INV-6** One vocabulary: `agent-state.ts` labels the STATE column and the EFFORT cell for both `--list` and the TUI; color is applied at the call site.
- **KB-INV-7** `persistedModelFor` and `persistedEffortFor` decide what the TUI saves and shows, so an untouched dormant row writes its GPT mapping back byte-identical.
- **KB-INV-8** The TUI reducer and renderer are pure; `terminal.ts` is a thin adapter over the shared `runTui` driver, and its event loop is bounded by `MAX_KEYPRESSES`.
- **KB-INV-9** `modelCacheDir()` gives the model cache path and the catalog command's work folder. Before a cache read, check that folder and its parent. Each envelope parse uses `parseRawEnvelope`.
- **KB-INV-10** The reapply degrades, never throws: bad entries, missing files, a lost lock and a registry gap become warnings and result buckets.
- **KB-INV-11** The only post-build edit to a `tools:` line is `stampAgentTools`, kept apart from `rewriteAgentFrontmatter` (KB-AP-7), and it edits whole-server entries (`mcp__<server>`) alone: a tool-level entry (`mcp__<server>__<tool>`) is never stamped, replaced or removed, so `devflow agents` and the proxy reapply a mapping without touching tool policy.

- **KB-AP-13** Use `parseQualifiedModel` in `routing-providers.ts` for all qualifiers. `session-start-context` has the only other copy of the grammar. `tests/shell-hooks.test.ts` checks the two copies against each other. Change both copies together.
- **KB-AP-14** Never hide a model or refuse a save because of price. Only a catalog-billed provider (Cursor) takes billing from its row; a missing or unknown value counts as paid-only. Do not read the hidden `--allow-paid` option.
- **KB-INV-12** `ROUTING_PROVIDERS` owns the provider policy. The schema 4 `modelLine` is the relay's exact model line, validated and never built from parts or from a family name. The provider value names the provider. Every qualifier in the table stays readable, also for a provider with activation `never` (Gemini), because saved data still holds it. A readable qualifier does not permit new use: `buildModelChoices` and `--set` refuse that provider.
- **KB-INV-13** New use needs `on` or `auto` mode, fresh proof (the `evidence` column; a program proof never means signed in), and a capable relay. Picker offers do not authorize promotion. A sign-in change alone leaves installed routes in place. `providerOfEntry` excludes mismatched and unproven pairs from promotion, fallbacks, and route counts. A mismatch uses the shipped default. An unproven pair leaves the file unchanged while the proxy is on, and a curation converge carries it unchanged.
- **KB-INV-14** `--set`, `--reset` and the TUI save run inside `withAgentUpdate`: lock first, then read the mapping, view and cache, then save and apply with `reapplyAgentMappingLocked` on the same inputs.
- **KB-AP-15** Never call `reapplyAgentMapping` or `revertExternalAgents` (they take the lock) from code that holds the lock. Use `reapplyAgentMappingLocked` with the handle.
- **KB-INV-15** The TUI save merges row deltas: only dirty fields of dirty rows change, and a row whose saved value moved since the editor opened is skipped whole and reported.
- **KB-AP-16** Never read the mapping, an agent file or a model cache entry without a size or count limit. These reads run under the lock, so a large or hostile input must fail fast.

- **KB-INV-16** Use a named fallback in frontmatter only if the enabled rule in the committed file and a verified listener agree.
- **KB-INV-17** Agent saves do not write routing config. If effective fallback inputs change with the proxy on, or a save loses a fallback health proof, or a changed model or provider needs an opt-in provider with no committed block, request one detached refresh after lock release, and claim it only after a launch.
- **KB-INV-18** An external choice is stored as two lines: `model:` holds the catalog row's exact `modelLine`, `provider:` its owner. The mapping, the frontmatter, the TUI save and `--set` all write the pair together; `rewriteAgentFrontmatter` rejects a lone or mismatched provider (`invalid-provider`).
- **KB-AP-17** Never persist a family name, a rebuilt qualifier or a catalog-guessed provider: `normalizeSetModel` and the TUI save only the row's `modelLine` and provider, and an untouched row keeps its original saved value (`saveAgentMapping` writes the raw row back).
- **KB-INV-19** Picker open is view-only: it may refresh the catalog cache, but sign-in evidence comes from `readDoctorView` (no marker, no log) through `forPicker`, run only when `peekDoctorMarker` is `free` (`busy` or `unknown` spawns nothing and uses the saved snapshot; the peek is not an exclusive admission, and a picker doctor past its deadline is not tracked), and nothing it reads writes state, routing config or the mapping.
- **KB-INV-20** The catalog index is provider-scoped: `bareLines` (exact bare lines) proves a bare pair only from a non-stale catalog whose `subswitchVersion` equals the live relay version; `families` (provider to local name) serves the picker and `--set --provider`.

## Overview

`~/.devflow/agent-models.json` records per-agent model and effort overrides, and those of the memory worker. `reapplyAgentMappingLocked` writes them into installed agent frontmatter under `~/.claude/agents/devflow/`. `devflow agents` (`--list`, `--set`, `--reset` and a TUI) edits them. `provider-fallback.ts` says which providers can serve a saved model. `model-discovery.ts` gets the external model catalog from the relay runtime. Every write path runs under the proxy update lock. The proxy lifecycle that decides dormancy is in `.devflow/features/external-model-routing/KNOWLEDGE.md`.

## Providers and Qualified Names

`ROUTING_PROVIDERS` (`routing-providers.ts`) is a closed table that owns the provider policy.

- **Grammar.** `parseQualifiedModel` accepts `gemini:` only to read saved models, because Devflow no longer offers Gemini. A provider with no qualifier in the table (Together) is unknown. An ID must pass `QUALIFIED_MODEL_ID_RE`, which keeps the name a plain YAML scalar. Agent rows accept bare and qualified names. Worker rows use bare names.
- **Pair check.** `checkModelLinePair` classifies a saved model and provider before any catalog lookup: `claude`, `legacy` (external bare line, no provider), `agreed`, `bare` (the stored provider needs catalog proof) or `mismatch`.
- **Billing is advisory** (KB-AP-14). `--set` prints the paid note only for a catalog read from a fresh cache, so a stale price never warns or blocks.
- **`--set` flow** (`normalizeSetModel`). A Claude name or `default` needs no catalog. For an external choice, a bare name must match the exact line of a routable row, and a qualified or provider-scoped name resolves against the picker rows of that provider. Save only the row's `modelLine` and provider, and `providerOfEntry` must then say `agreed`. A cold cache refuses. For a refused external model, with the proxy on and no cached list for the running relay, the command releases the lock, discovers once and tries once more.
- **Warnings** from `buildSetWarnings` cover only an `agreed` pair. No warning blocks a save.

### Provider view (`provider-fallback.ts`)

`readProviderView` never writes, never runs a sign-in check and never proposes a routing change. `buildProviderView` is its pure half.

- **Mode** (`decideMode`): a `never` provider stays `never`. Else a block that says off wins, then an unreadable override file gives `unknown`, then the stored mode, then `auto`.
- **Gate** (`decideOutputs`): mode `off` or `never`, or an inactive provider, gives `default`. An active provider gets `external` and `usable` only with `ok` sign-in evidence and a capable relay. Everything else gives `keep`, which leaves the installed model line in place.
- A provider is active when the proxy is on and it is `always` or has a committed block. `view.configured` describes provision, not authorization. A reader needs `relayCapable: true` in the state snapshot to authorize new use. The picker and locked saves also check the live listener. The picker authorizes new use only with a capable live relay and either a passed doctor check or a capable snapshot.
- `view.forPicker` lets fresh doctor evidence with a passed version check replace the snapshot. Its `offered` set adds providers that qualify for a new block now (`decideAdd`). `offered` gives picker choices only: never promotion, delivery or a routing write (KB-INV-13, KB-INV-19).

`--list` and the picker still show a saved model that is not a new choice, with a sign-in label when the provider lacks authorization.

## Mapping Engine

`providerOfEntry(catalog, entry, relayVersion)` (`model-discovery.ts`) classifies the saved model and provider together: `claude`, `agreed`, `legacy` (the provider comes from the catalog by name, or `null`), `mismatch` or `unproven`. A qualifier proves a routed pair. A stored provider on a bare line is proven only by the exact bare owner in a non-stale catalog whose `subswitchVersion` equals the live relay version (`provedBareOwner`). An unknown version or a display catalog from another relay proves nothing.

A mismatch applies the shipped model and effort and warns. An unproven pair leaves the agent file unchanged while the proxy is on and gets shipped defaults while it is off. Neither enters fallback rules or provider counts. A fallback edit on such a row is refused until a Claude model is set. `saveAgentMapping` refuses a new mismatched pair. An old one that it read stays as it was.

### Shipped defaults

The mapping holds **deviations only** (KB-AP-1, KB-INV-1). `loadShippedAgentDefaults` reads the shipped values live. `dist/agents/` comes before `src/assets/agents/`, so the compiled file of a generator host is the default for its agents. The merge is **first-wins on the whole `{ model, effort }` record**, so model and effort never come from different files. A file counts only when its model is a Claude name and it has no `provider:` line, so a shipped default is always a Claude default.

**Registry gap**: for registry agents that no directory supplies, it emits one warning that names `npm run build:mds`. It does not throw, because `--list` must still render. The warning discloses a silent failure: in a `build:cli`-only tree a generated agent has no file, the reapply reports it `unchanged`, and **disabling the proxy leaves a GPT-pinned agent unreverted**.

### Effort (D-SHIPPED-EFFORT)

For a valid row, a mapping level wins. A stored `inherit` yields no `effort:` line and does not fall back. An absent effort falls back to the shipped effort, so a reapply never strips an effort that an agent ships. `inherit` is effort-only. The shipped table is `tests/fixtures/agent-config.ts`. Change each row together with the frontmatter line that it describes.

### Workers (D-WORKER-AGENTS)

`memory` is a settable entry in the same `agents` map (`WORKER_AGENTS`), but it is not an agent and has no installed file. Its model is `default`, a Claude alias or a full `claude-` id. Its effort is `default` or a level. It takes no external model and no `inherit`. `validateWorkerValue` holds this domain for `--set` and `readAgentMapping`. Every agent-only path (reapply walk, init gate, external count, TUI orphan rows) goes through `agentOnlyMapping`, so a mapping with only `agents.memory` keeps the init reapply gate closed.

**The memory worker reads the entry at run time (D-MEMORY-WORKER-LEAN).** `background-memory-update` reads `~/.devflow/agent-models.json` in bash, outside `readAgentMapping`, and checks model and effort separately, so a bad value of one keeps the other. A field that it cannot use takes the shipped row. The bash copy re-spells the domain (KB-INV-5). The effort reaches the run only on the lean argv. See `.devflow/features/curation-capture-system-memory-worker/KNOWLEDGE.md` for the argv and the version probe.

### No spawn names a model

KB-AP-5 covers commands, agents, skills and reference modules. The Curate directive passes a model only when it resolves one from user configuration. The Setup directive names none. The memory worker is not an Agent spawn: its `claude -p` takes the resolved model from a variable, with no model literal.

### Reading and canonicalising the mapping

- **Raw rows survive a save.** `saveAgentMapping` writes each untouched row back with its raw value, including fields that the runtime does not use. A row that is not an object, and a worker row with a provider or qualified model, is kept and never applied.
- **Per-entry validation.** `readAgentMapping` drops an invalid model or effort, so one bad entry does not poison every reapply.
- **Envelope.** `readAgentMapping` and the `canonicalise-agent-keys` migrations share `parseAgentMappingEnvelope`. A non-object `agents` field reads as an empty mapping. Every other `warn` result is an error for `readAgentMapping`, so an oversize mapping stops `--set`.
- **Legacy keys** are renamed on every read (`canonicaliseAgentKeys`). On a key collision the new value wins. `__proto__` keys are dropped. See KB-AP-9.
- **Read limits (KB-AP-16).** `MAX_MAPPING_BYTES`, `MAX_MAPPING_ROWS` and `MAX_AGENT_FILE_BYTES`. The save applies the mapping limits before it writes, so devflow never writes a file that it cannot read back. The limits cover shipped and installed agent files. A file over its limit is refused, never partly read.

### Convergence

The reapply is idempotent. It walks every registry agent and mapped agent name and writes only when bytes differ.

- **Two entry points (KB-AP-15).** `reapplyAgentMappingLocked` fails at once when the handle is for another folder or `stillHeld()` is false. `reapplyAgentMapping` takes the update lock with a bounded wait, and a lock failure becomes a `failed` result.
- **Locked inputs.** A caller can pass the `mapping`, `view`, `catalog`, `shippedDefaults` and `relayVersion` that it used for its own decisions, so routing keys and agent files come from one read. A display-fallback catalog cannot prove a bare pair. The proxy state is read again under the lock. The provider refresh also passes `agentGate` and `linkPolicy: 'skip'`.
- **Gate for a saved external pair.** `providerOfEntry` runs before the gate. For an agreed or legacy pair, `external` writes the saved choice, `default` writes the shipped model and keeps the mapping, and `keep` preserves both route lines and still applies effort. Without an `agentGate`, `external` also needs a capable live relay, else it becomes `keep`.
- **Results.** `invalidMapping` points at `agent-models.json`, not at the agent file. `failed` covers an unreadable mapping or agent file, refused frontmatter, a write error and a lost lock. The agents command treats `failed` or `refusedFolders` as a failed apply. The proxy enable rollback reads `failed` to tell a real failure from a warning.
- **Links.** An install folder that is a link or not a folder is refused: nothing in it is read or written. A linked agent file is replaced by a real file through a rename, never a write through the link, and is named in `replacedLinks`. Under `linkPolicy: 'skip'` the read follows no link and checks the owner, and a link stays, with a warning. A write commits only while the lock is held and the folder is still a real folder.
- **Name guard (KB-AP-11).** Before any read or write, the name must equal its `path.basename` and pass `isContainedIn`.
- **Init gating.** `init.ts` skips the reapply when the mapping has no agent entries and the proxy is off. Disable and revert paths always run the full walk. KB-INV-3 sets the order: an earlier run leaves GPT ids in frontmatter when preflight fails.
- **`carryAgentOverrides`** (D-AGENT-OVERRIDE-CARRY) makes the curation-variant and tracker installs keep the installed `model:`, `provider:` and `effort:`, so a converge never opens a window with default models. It is an optimization, never the authority: a later reapply wins. A `mismatch` pair is not carried (shipped source, with a warning). An `unproven` pair keeps its lines. The installers read agent sources through the bounded `readFileBytes`, because this path parses untrusted `provider:` lines.

**Named fallback gate (KB-INV-16).** `fallback-rules.ts` derives a shared name from the Claude ID, ordered targets and triggers. The mapping stores only the inputs. A supported refresh sets `namedSources` after the candidate commits and a bounded health poll confirms it. A locked save sets it from the committed rules and the current listener (`gateNamedSources`). The rule must be enabled, and the verified listener must report the same source and Claude ID. Else the reapply uses the Claude primary. Init derives no rules. A fallback resolves against routable rows, so it can name a row that the picker does not offer. A mismatched or unproven row yields no rule input. `proxy --status` uses verified health; `--list` uses files and caches only.

### Locked saves (`--set`, `--reset`, TUI save)

All three go through `withAgentUpdate` (KB-INV-14):

1. Create the devflow folder (mode 0700) and take the update lock. A failure exits 1 with no change. A busy TUI save offers one retry.
2. Only now read the mapping, the provider view, the relay proof and the cached catalog for that version. Nothing that was read before the lock decides.
3. Build the new mapping. `--set` validates without discovery. A `--set` name must be a registry agent, a worker or an existing mapping key. `--reset` needs `--yes` or a TTY confirm.
4. `saveAndReapply` writes the mapping only if it changed (temp file and rename, lock checked again), then reapplies with the same inputs.
5. After lock release, with the proxy on, it requests one detached `proxy --refresh-state` without `--if-stale` when: the effective primary, targets or triggers changed; or the reapply moved an agent off a named source that had no current health proof; or a changed pair needs an opt-in provider with no committed block. The child reads the latest data under its own lock. The refresh message prints only after a launch. A busy lock, a launch failure or a concurrent disable does not undo the save.

`--fallback default`, reset, and a TUI change to an external primary clear fallback and triggers. The refresh retires the old rule. A retired rule sends requests to the Claude primary only and counts toward `MAX_ROUTING_RULES`. Under slot pressure, reuse only a retired slot that no installed agent file names. `readInstalledFallbackSources` treats any uncertain read (a linked, oversize or unreadable agent file, or a bad install folder) as "every source is in use", so the rule removal is refused. The refresh logs one bounded, escaped line that names the file.

**Row-delta merge** (`mergeTuiRowsIntoMapping`, KB-INV-15). It compares the snapshot from editor open with the mapping read under the lock. An edited row whose entry differs in any field is a conflict: it keeps the current value and the command exits 1. Other rows still save. A model edit removes the old `provider` first, then writes the new pair together. With no change the function returns the current object, so no write happens.

## Dormancy

`isDormantExternalModel(model, proxyEnabled)` (`external-models.ts`, a leaf module with no project imports) is the single test for "external model while the proxy is off" (KB-AP-2). It classifies by complement: not Claude and not `default` means external, with no catalog. `classifyAgentState` adds the provider test. With the proxy off, a dormant entry gets its shipped model and the mapping stays. With the proxy on, a sign-in change of a provisioned provider gives `keep`, not `default`.

## Agent State (`agent-state.ts`)

A core leaf whose only runtime import is `external-models.ts`. It gives `--list` and the TUI one vocabulary (KB-INV-6): `AgentState`, the bare `AGENT_STATE_LABELS`, `classifyAgentState` and `formatEffortDisplay`.

- `worker` marks the memory worker row and bypasses classification.
- A `mismatch` or `unproven` pair is `saved-inactive`. So is an external model with the proxy off, or with a provider that is known and not in `view.usable`, so a signed-out provider shows this even with the proxy on.
- `--list` appends ` (proxy off)` to that label. The TUI column stays bare, because `COL_STATE` fits `saved-inactive` exactly.

## Frontmatter Rewrite Invariants (`agent-frontmatter.ts`)

`rewriteAgentFrontmatter` is pure with no I/O.

- It touches the **first frontmatter block only**, never a `model:`, `provider:` or `effort:` line in the body. It keeps the file's EOL style and everything after the block.
- It rejects an invalid model, a provider without a model, a mismatched pair and an unknown effort. Omit model and provider to keep both lines while effort applies.
- A model write owns the `provider:` line: it sits after `model:`, duplicates go, and no provider removes it. A duplicated `provider:` line reads as empty, so it never reads as agreed.
- It manages three keys only (KB-AP-7). Line removal follows D-EFR-1 (KB-AP-8).

**Whole-server tool entries (`D-WHOLE-SERVER-ENTRY`)** have separate functions. Claude Code's allowlist has no pattern form for a connected tool server, so a server is granted by name (`mcp__<server>`). `stampAgentTools` replaces only the whole-server entries of the first block's inline `tools: [...]` line. It is idempotent, and it rejects (never repairs) another entry form, a file with no inline line and malformed frontmatter. `carryStampedTools` keeps the installed stamp on a variant switch. The stamp goes to the Track and Setup agents (see the tracker-feature KB). Rule: KB-INV-11.

## Agents TUI

`state.ts` is a pure reducer, `render.ts` a pure renderer and `terminal.ts` a thin adapter over the shared `runTui` driver in `src/cli/tui/terminal.ts` (KB-INV-8).

- `buildRow` keeps the saved line exactly. An untouched pair saves back unchanged.
- A worker row has no provider axis and no `inherit`.
- The driver owns alt-screen, raw mode, signals and cleanup. Its cleanup calls **`stdin.pause()`**: without it the resumed TTY handle keeps the event loop alive and the CLI hangs.
- `agents.ts` lazy-imports `terminal.ts`, so `--list`, `--set`, `--reset` and non-TTY calls never load the TTY machinery.
- Tests drive the TUI with fake streams through `TuiIO`.

**Model list source.** With the proxy on, the picker reads a live catalog (`bypassCache: true`), a view-only doctor check and a listener check in parallel. If the catalog read gives nothing, it uses the cache with `displayFallback`. If doctor fails, `forPicker` uses the last valid evidence. With the proxy off, it reads the cache and checks no listener. The picker axes use `view.offered`. A save can request a refresh, but only the refresh adds the new block and applies the route.

## Model Discovery and Cache

`discoverExternalModels` (async) runs the relay's `models` command on a cache miss. `getExternalModelsCached` (sync) starts no process. Both degrade to `{ known: false }` (KB-AP-12). `discoverClaudeModels` and `getClaudeModelsCached` use the same machinery for the Claude ids that validate a fallback. That reply has no version order, so the parser gives each family the ID with the highest version. A Claude discovery never falls back to another relay version's entry. The sync Claude reader without a version takes the newest entry.

**Catalog (`parseModelsJson`).** Schema 4, client `claude-code`. A row is kept only when its provider is catalog-admitted, its routed name is a qualifier of that provider for its family or resolved ID, and a bare line is a non-Claude name equal to `modelLine`. A Claude-named row survives only as a qualified family of a provider that allows it (Cursor). A row whose `modelLine` or picker name is claimed twice, or is another provider's resolved ID, is dropped. Zero rows is a parse failure. The index keeps `bareLines` apart from `families` (KB-INV-20). `buildModelChoices` never shows a retired, unroutable or `never`-provider row, in `picker` or `routable` scope.

**Flow.** Resolve the installed binary with `resolveProxyBin()`, not `proxy.json.binPath`. Prepare the private cache folders, then return a fresh hit. On a miss, run the command in that folder, check the folders again, then parse, write and prune. On failure, use a valid cached copy. Time and output size bound the command (`SPAWN_TIMEOUT_MS`, `SIGKILL_GRACE_MS`, `STDOUT_CAP`).

**D-EFR-6, discovery reads the relay's built-in registry.** The relay serves requests with an explicit config path. Discovery leaves the config path variable unset and points `XDG_CONFIG_HOME` at the model cache (KB-AP-10). This keeps user config and custom aliases out of the catalog.

**Cache layout**
- `modelCacheDir` (`cache.ts`) is the one model cache path. Uninstall removes the whole `cache/` parent through `hudCacheDir`.
- **Key**: the prefix and the runtime version. The version must pass `RUNTIME_VERSION_RE` before it becomes a path part (path traversal).
- **Folder proof**: discovery checks `cache/` and `cache/models/` through `preparePrivateFolder` before each catalog read and write. Each must be a real folder of the current user with mode 0700. The check repairs the mode of an owned non-link folder through a no-follow handle. Only discovery creates a missing folder. A link, a non-directory or another user's folder is refused. See external-model-routing KB-INV-25. Entries are written with mode 0600.
- **Bounded scan (KB-AP-16).** The cached read runs under the update lock. A scan reads at most `MAX_CACHE_SCAN_ENTRIES` entries, and one more gives no result. It reads each file with `readOwnFileSync` and a size cap: a link, a non-regular file, another owner's file or an oversize file is skipped, so a hostile entry cannot supply the catalog.
- **Newest entry** is by the envelope timestamp, not file mtime, which is easy to spoof. An entry that the catalog parser rejects is skipped. `parseRawEnvelope` is the one envelope parser.
- **Prune** keeps `CACHE_PRUNE_KEEP` entries per prefix, so one catalog never evicts another.
- **Log hygiene**: runtime strings reach the log only through `appendDiscoveryLog`, which replaces control characters and caps each message.

**Who reads what.** `--list`, `--set` and `proxy --status` read the cache for the proved listener version. Of these, only `--set` can start discovery (D-SET-FILLS-LIST). See [Known limits](../../../docs/reference/proxy.md#known-limits) for the flags and billing fields of the pinned release.

## Anti-Patterns

- **KB-AP-4**: discovery calls in the validation path break the spy tests in `tests/agents-command.test.ts`. `validateSetArgs` gets its catalog from the locked read.
- **KB-AP-6**: TUI cleanup runs through the Promise `resolve()` path. An exit ends the process before the driver restores the terminal.

## Gotchas

- **Dormant TUI rows (KB-INV-7).** With the proxy off, `buildRow` shows `default` and keeps the GPT name in `dormantModel`, which `persistedModelFor` returns for an untouched row.
- **`best`.** The runtime passes this alias through to Anthropic, but Claude Code's support for it in a subagent model is unconfirmed, so `CLAUDE_MODEL_ALIASES` omits it. A saved `best` counts as external and stays dormant while the proxy is off. If that changes, keep the worker literals equal to the constant (KB-INV-5).

## Key Files

In `src/core/`:
- `external-models.ts` (leaf), `routing-providers.ts`, `model-choices.ts` (the one view of catalog rows)
- `agent-models.ts` (mapping, defaults, reapply), `agent-state.ts`, `agent-frontmatter.ts`
- `model-discovery.ts`, `cache.ts`
- `provider-fallback.ts`, `fallback-rules.ts`, `doctor-json.ts` (`readDoctorView`: picker evidence)
- `proxy-state.ts` (`readRoutingProviders`), `proxy-update-lock.ts`
- `read-own-file.ts`, `read-file-bytes.ts` (bounded reads)

Elsewhere:
- `src/cli/commands/agents.ts`, `src/cli/agents-view/`, `src/cli/tui/`
- `src/assets/scripts/hooks/background-memory-update`: the runtime reader of `agents.memory`
- `tests/fixtures/agent-config.ts`: the shipped agent table

## Related

- `.devflow/features/external-model-routing/KNOWLEDGE.md`: hub for the proxy lifecycle, update lock, provider refresh, dormancy authority (`isProxyEnabled`), init order and settings teardown
- `src/assets/scripts/hooks/session-start-context`: the second copy of the qualifier grammar (KB-AP-13)
- `.devflow/features/external-model-routing-hook/KNOWLEDGE.md`: the relay spawn environment that discovery's `scrubChildEnv()` shares
- `.devflow/features/curation-capture-system-memory-worker/KNOWLEDGE.md`: the memory worker side of `agents.memory`, and model precedence for Curate
- `.devflow/features/installer-shadowing/KNOWLEDGE.md`: `resolveSeedFeatures` and uninstall cleanup
- `src/core/` holds state I/O and pure logic. `src/cli/` holds orchestration.
