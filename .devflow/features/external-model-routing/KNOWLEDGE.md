---
type: Feature Knowledge
feature: external-model-routing
title: External Model Routing & Per-Agent Model Config
description: "Use when working on the proxy lifecycle (enable, disable, status, preflight), relay teardown or handover, proxy.json or routing config. Keywords: devflow proxy, relay, handover, dormancy, update lock."
tags: [architecture]
directories: [src/core/proxy-state.ts, src/core/code-mode.ts, src/core/read-file-bytes.ts, src/core/relay-identity.ts, src/core/doctor-json.ts, src/core/proxy-update-lock.ts, src/core/relay-upgrade.ts, src/core/private-folder.ts, src/cli/commands/proxy.ts]
created: 2026-07-24
updated: 2026-12-27
---

# External Model Routing & Per-Agent Model Config

## Rules

- **KB-AP-1** Never put the routing runtime's package name in docs, user-visible strings, CLI output or injected context. Use "external model routing" or "Devflow proxy". One exception: the GLM login command, once, in `docs/reference/proxy.md`.
- **KB-AP-2** Never compose the disable settings pass as `removeProxyHooks(s) || _stripProxyEnvFromObject(s, port)`: the short-circuit leaves `ANTHROPIC_BASE_URL` pointing at a disabled relay. Evaluate each operation into its own local, then combine.
- **KB-AP-3** Never treat JSON doctor success as listener identity. Prove identity separately after start or adoption, before the settings pass.
- **KB-AP-4** Never mock the routing-runtime subprocess without a paired CI-executed real-binary test, and never put that test in `tests/integration/**`, which `npm test` excludes.
- **KB-AP-5** Use `buildRoutingConfigJson` for full setup. Use `writeRoutingConfigHot` or `applyExplicitBlockChange` for provider updates. Do not add legacy or unknown keys.
- **KB-AP-6** Never gate the env strip on `isProxyEnabled()` or `readProxyState()`: both return defaults on ENOENT. Gate it on `proxyJsonExists()`, or a foreign gateway is clobbered.
- **KB-AP-7** Never skip preflight check ④ (`checkSettingsEnv`) on the adopted-relay path: a healthy relay on the port does not exempt a foreign `ANTHROPIC_BASE_URL`.
- **KB-AP-8** Never spawn `binPath` directly: npm does not guarantee executable bits, so always `node <binPath>`.
- **KB-AP-9** Never leave stub relays that tests spawn unreaped on the failure path: orphans stretched the full run from seconds to tens of minutes and caused spurious failures in unrelated files.
- **KB-AP-10** Never treat `proxy.json` ENOENT as an error: `readProxyState()` returns the default disabled state, and an error there is a false negative on fresh installs.
- **KB-AP-11** Never duplicate the `ANTHROPIC_BASE_URL` classifier, read `proxy.json` outside `readProxyState`, or put a path, errno or parser message in its error: `classifyProxyBaseUrl` and `readProxyEnvState` live in `proxy-state.ts` (`proxy.ts` re-exports the latter); `readProxyState` uses the bounded reader and fixed text.
- **KB-AP-12** Never let `--enable` reach `mkdir`, the lock setup, the spinner, the routing-config write, preflight or hook registration before the Code Mode check: the refusal precedes every side effect, drift repair included. The gate runs again under the lock.
- **KB-INV-1** `isProxyEnabled()` reads only `proxy.json` and is the sole dormancy authority; every path that forces the proxy off writes `proxy.json enabled:false` alongside manifest, hooks and env, or a later reapply writes GPT ids with no relay.
- **KB-INV-2** `reapplyAgentMapping` runs only after init preflight has resolved the final `proxyEnabled`.
- **KB-INV-3** Teardown always removes the hooks; it strips env only when `applyProxyTeardownToSettings` receives a managed port derived from an existing `proxy.json` (D-STRIP-1).
- **KB-INV-4** Verification failure kills only a relay this process spawned (`spawnedPid` defined): a relay from preflight or from the launcher may serve live sessions and gets no signal. The error then names the port to check before a retry, and never calls the relay adopted.
- **KB-INV-5** `terminateRelay` (disable) signals only after the TCP probe, the health-body identity and the lsof PID-port binding all agree; unavailable, ambiguous or late (past `LISTENER_PID_POLL_DEADLINE_MS`) lsof means no signal.
- **KB-INV-6** Every settings.json write is one atomic `writeSettingsFileAtomic`, and `installSettings` merges and never clobbers a file it cannot parse.
- **KB-INV-7** Hard CLI failures set `process.exitCode = 1` and return; never `process.exit()`, which skips pending `finally` cleanup.
- **KB-INV-8** Init never spawns the relay or runs doctor. A preflight failure warns and sets `proxyEnabled=false`, but does not stop init. The session hook starts the relay when needed.
- **KB-INV-9** `--port` has no commander default: omission means the remembered port in `proxy.json` wins.
- **KB-INV-11** `proxy --enable` refuses (exit 1, nothing written) while Code Mode is on, and also when the Code Mode signals cannot be read (settings unparseable or unreadable); disable and every turn-off path are never blocked by Code Mode.
- **KB-INV-12** `proxy --status` prints Code Mode blocker lines only while Code Mode is on, as warnings after the `ANTHROPIC_BASE_URL` line, from the shared predicates in `code-mode.ts`; it never prints settings values. It reads `settings.json` only through `readSettingsEnv` (bounded reader, never a bare `fs.readFile`): an unreadable or oversize file gives no env, so the URL shows as not set and no blocker line comes from that file.
- **KB-INV-13** `readProxyState` accepts an absent file as disabled. A present file must pass the read limits and contain a JSON object. Missing or invalid fields in an object use defaults. The Code Mode signal reader counts an `Err` from `readProxyState` as proxy-on.
- **KB-AP-13** Never let enable write a `settings.json` whose `env` or `hooks` value is not a plain object: arrays lose named properties on write. `hasEnableSettingsShape` guards both preflight check ④ and the settings pass, and a bad shape is the "malformed" refusal.
- **KB-INV-14** An enable that fails after `proxy.json` is written (relay down, verification failed, settings write failed) rolls back in full: `proxy.json` disabled, manifest synced to off, shipped agent models restored, the agent mapping kept. It never changes `settings.json`: rollback runs only before the one atomic settings write succeeds. The disabled `proxy.json` keeps the previously managed port when a managed `proxy.json` existed before the attempt (else the requested port), so disable can still match the URL in the unchanged settings. A failed rollback step does not stop the others; each failed step and its cause are appended to the original error. A benign reapply warning (a replaced link, a missing source) is not a failure: only the agent result's `failed` entries and a refused agent folder count.
- **KB-INV-15** `readRoutingProviders` owns the block-presence view. Only Codex needs no block. Gemini and Together have the activation `never`: their blocks never count, Devflow never adds one, and an existing block stays unchanged. `buildProviderView` keeps provision separate from authorization. `on` and `auto` need fresh proof (KB-INV-32) and relay capability for new use. A refresh can add a missing block but cannot remove or replace it.
- **KB-INV-16** `writeRoutingConfig` owns config writes for init and enable. Hold the machine update lock through the write. Keep the file on read or parse errors, and never write through a link or replace it.
- **KB-INV-17** Enable passes its accepted doctor result to `refreshLocked` as live evidence. Run a separate check only if there is a changed candidate. A poll deadline does not stop the child or clear its marker while it runs.
- **KB-AP-14** Never break a stale update lock by removing or renaming the lock folder: a second breaker can then create a new folder beside a live writer. Keep the folder in place and replace only the `holder` file, after publishing a claim for the dead token (KB-INV-18).
- **KB-INV-18** `withProxyUpdateLock` is the only way to hold the update lock, and its callback checks `stillHeld()` before each write. A stale break needs a dead holder pid and an exclusive claim file named for the dead token; the claim stays until release, and only its owner's death lets a successor take over. An unreadable, foreign-owned or unparseable lock is `unverified`, never broken. A machine folder that the user owns but that allows group or other writes gives `root-writable`; every creator makes that folder with mode 0700.
- **KB-INV-19** Full uninstall (user scope) runs under the update lock. A live check marker, or a lock that a live writer holds, defers the removal: the run leaves the files that writer reads or writes (`writerPaths` in `runFullPhaseForScope`, the agent folder, the settings), removes the other artifacts, and tells the user to run uninstall again. A settings error keeps `proxy.json` and the hooks, so a retry can still use the managed port.
- **KB-INV-20** A `reserved` doctor marker whose owner pid is dead is `unknown`, not `busy`: owner death does not prove the child stopped. Never clear a marker on age, owner death or confirmation alone; only a `running` marker with a dead child pid is cleared. The child pid handoff is one synchronous atomic rename, with no yield after spawn. Enable, uninstall, deny-list removal and manual refresh print the one `DOCTOR_UNKNOWN_MESSAGE`, which names `~/.devflow/.proxy-doctor.json`.

- **KB-INV-21** Full setup carries user `modelRedirects` keys in order and retires Devflow rules. The hot fence admits edits to `devflow-` keys only.
- **KB-INV-22** A config error gives no sign-in evidence. Allow one repair candidate and one check of that candidate. Change only Devflow rules. A refresh candidate rejected for config gets one retry with no rule changes; `ruleChangesSkipped` stays until a full rule refresh succeeds.
- **KB-INV-23** Both enable identity reads (post-spawn check and repair `recheck`) pass `ENABLE_IDENTITY_BUDGET_MS`, so the health nonce is compared and a same-version relay swap during repair is refused. The relay sets one nonce per process at serve start.
- **KB-INV-24** A failed handover record is cleared only under the update lock, and only after a live relay at the installed version is proven bound to the `proxy.pid` pid. A record that does not parse is retired only if the same owned file is still in place. The restart command runs with its cwd set to the Devflow folder.
- **KB-INV-25** The model cache folders (`~/.devflow/cache` and its `models` folder) go through `preparePrivateFolder`. An owned folder that is not a link and has a wider mode is repaired to 0700 through an open no-follow handle, then checked again. A link, a non-directory or a folder of another user is refused, and discovery logs one line.
- **KB-INV-26** When `proxy.pid` names a pid that is not the listener (typically a dead one) but a relay still answers on the port, disable and status say so (pid, port, not started by Devflow) and leave it up: no signal, no pid adoption, and the old `proxy.pid` stays so status can show the mismatch.
- **KB-INV-27** When the live relay is older than the installed pin and a swap does not run, external agents keep their installed models and every surface (session start, HUD, agents footer) shows the one text from `buildRelayHoldText`; never build a second held-agents string. The HUD row reads the 0600 hold record only through `readRelayHold`, which checks the record, the saved `proxy.pid` match and pid liveness, and shows nothing otherwise.
- **KB-INV-28** The shared restart decision (`relayRestartDecision` in `relay-identity.ts`) returns `cold` or `restart` only when the relay runs devflow's own `proxy-routing.json` (`ownsRoutingConfig`, passed as `configOwned`); any other config path gives `hint`, never a swap.
- **KB-INV-29** The `offKey` column says what `enabled: false` in a block means. `write` (Antigravity, Devin): the relay keeps the provider on with no block, so off writes the key and keeps the block. `read` (GLM): off removes the block, and the key counts as off. On and auto remove the key, then an empty block. A block that says off wins over the saved mode (`withBlockOff`).
- **KB-INV-30** Write each saved off before routing starts: enable and init call `applySavedOffKeys`, and an unreadable `proxy-providers.json` or a failed write keeps routing off. A refresh writes a lost `write` off back before it reads its base. The provider command writes also with the proxy disabled if the config exists. A failed off says "still on".
- **KB-INV-31** A `quiet` provider gets no notice and shows no setup or status line until it has a block, a saved mode or proof, or a command names it (`showsProviderLine`). Without these, output stays byte-identical.
- **KB-INV-32** The `evidence` column names the proof. `provenState` in `doctor-json.ts` folds the relay's `program` field into the state; only `found` counts. A program proves no sign-in: the state is `installed`, never a relay value, and no text says signed in.

## Overview

The proxy routes Claude Code requests through a local relay. Each agent can use an external model or a Claude alias. Provider modes and evidence control agent choices. The committed config controls the optional routing blocks. `ROUTING_PROVIDERS` owns provider labels and policy. This knowledge base covers lifecycle, preflight, routing config, and settings. "Related" names the knowledge bases for the hook and agent configuration.

`manifest.features.proxy` (a manifest-group field like `ambient`, `hud` and `rules`, never in `config.json`) controls whether `devflow init` configures proxy hooks and env; `~/.devflow/proxy.json` controls whether the hook actually activates at runtime. Both must agree, and `devflow proxy --status` surfaces drift between them.

## System Context

Devflow pins the routing runtime exactly in `package.json`. `isOurRelayBody` checks the health response name for identity. The health version determines whether the relay is old. Keep the internal identity and config path variable out of public text.

## Proxy Lifecycle

### Authority files

| File | Role |
|------|------|
| `~/.devflow/proxy.json` | Runtime authority. `readProxyState()` uses `readFileBytes` with `MAX_PROXY_FILE_BYTES` (also the cap for the routing config). A file that fails the read limits or is not a JSON object returns fixed error text (KB-AP-11, KB-INV-13). An absent file returns a default disabled state (KB-AP-10). Fields: `enabled`, `port`, `binPath`, `configPath`, `resolvedAt`, `devflowVersion`. |
| `~/.devflow/proxy-routing.json` | Machine routing config. `writeRoutingConfig` runs before preflight on enable and init. |
| `~/.devflow/proxy-provider-state.json` | Sign-in snapshot for status and the HUD. It also holds the current session notice. |
| `~/.devflow/proxy-providers.json` | Provider mode overrides. No entry means auto. |
| `~/.devflow/proxy-routing-owned.json` | Exact fallback values that Devflow wrote. |
| `~/.devflow/.proxy-notice-seen/` | One claim per notice occurrence. |
| `~/.devflow/.proxy-update.lock/`, `~/.devflow/.proxy-doctor.json` | The lock serializes writers (a folder with a `holder` file; see "Update lock"). The marker stops an overlapping check even after a caller stops its poll. |
| `manifest.features.proxy` | Init/uninstall authority. `resolveSeedFeatures` seeds it from `manifest?.features.proxy ?? FEATURE_DEFAULTS.proxy`; `--reset` seeds `false`. |
| `proxy.pid`, `logs/proxy.log`, `.proxy-spawn.lock` | Relay pid record (best-effort), relay log, spawn lock. Handled in the hook knowledge base. |

**`isProxyEnabled()` is the sole dormancy authority** (KB-INV-1): it reads only `proxy.json`, never the manifest. On preflight failure `init.ts` converges `proxy.json` to `enabled:false` alongside manifest, hooks and env; all four must agree.

**`proxyJsonExists()` is the evidence discriminator** (D-STRIP-1): `readProxyState()` returns `Ok(defaultState)` on ENOENT and cannot tell "file absent" from "file present at `DEFAULT_PROXY_PORT`". Callers that gate on Devflow-managed evidence (init env strip, disable, uninstall cleanup) call `proxyJsonExists()` (KB-AP-6).

### Enable path (crash-safe)

1. `resolvePort(portOption, priorPort)`: the remembered port from `proxy.json` unless `--port` is given (KB-INV-9).
1b. **Code Mode gate** (KB-INV-11, KB-AP-12): `checkEnableCodeMode` runs twice. `runEnable` calls it first, before `runProxyUpdate` creates the machine directory and the lock, so a refusal writes nothing. `runEnableLocked` calls it again right after the port resolves, before the spinner, because settings can change while the command waits for the lock. `readCodeModeSignals(claudeDir, devflowDir)` reads local files only (settings env, `proxy.json`, the manifest, never the relay). A failed read or an unparseable `settings.json` prints `CODE_MODE_READ_FAILURE`; `isCodeModeOn(record, env)` true prints `PROXY_ENABLE_REFUSAL`. Both set exit 1 and return. The gate sits in `runEnable`, so it also stops drift repair (`proxy.json` on and manifest off, or the reverse) and a hand-set Code Mode with no or a corrupt manifest. The message constants live in `code-mode.ts`; never reword them inline. The flags side of the pair is in the wizard-flags knowledge base.
2. Acquire the machine update lock (`runProxyUpdate`: bounded wait, see "Update lock" below). Use `writeRoutingConfig` to update `proxy-routing.json`.
3. Run `runProxyPreflight`. Check the binary, the port or listener identity, and settings on both paths. No Codex sign-in is necessary.
4. Write enabled `proxy.json` with the resolved `binPath` and, if verified, the paths from `recordTrustedEntries`.
5. If preflight did not adopt the relay, call `spawnRelayAndWaitForPort`. It starts the relay with an allowlisted environment and checks the port. The hook knowledge base covers the other start path.
6. `runPostSpawnVerification` confirms the live listener's identity (read with the health budget, KB-INV-23) before it admits a `versionOk` result from JSON doctor. Sign-in states do not decide enable success. On failure, roll back and signal only the relay that this run started (KB-INV-4, KB-INV-14). If it can remain up, `reportEnableFailure` names the port to check before a retry.
7. `applyEnableSettingsPass()` (internal): reads settings through `readEnableSettings` (shape guard, KB-AP-13), refuses a foreign `ANTHROPIC_BASE_URL` (`checkProxyGateway`), then `removeProxyHooks`, `_stripProxyEnvFromObject(s, port)`, `addProxyHooks`, `_applyProxyEnvToObject` — **all four calls, then one atomic write** (`writeProxySettings`, shared with disable). `_applyProxyEnvToObject` sets `ANTHROPIC_BASE_URL` to `http://127.0.0.1:<port>` and `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`, each condition evaluated independently (D-P4-1). `addProxyHooks` registers `ensure-proxy` on `SessionStart` and `UserPromptSubmit` with a 15 s timeout, idempotently, and repairs a half-registered state. A hook is Devflow's only when its command ends in `/scripts/hooks/run-hook ensure-proxy` (D-EXACT-HOOK-OWNER); removal takes single hooks, so others in a shared group stay. A failed write rolls back (KB-INV-14).
8. Sync the manifest.
9. Call `refreshLocked` with the accepted result. It warms the external cache on plain enable. If the mapping has fallbacks, it requests the catalogs it needs instead. A discovery failure does not stop enable.

**Config repair (KB-INV-22).** On a cold start with Devflow keys, check before launch and reuse the result after listener verification. On adoption, check after listener verification. If the check returns a config error, allow one repair and one retry on its candidate. Retire valid Devflow rules and omit those with invalid shape or a known missing Claude ID. If the retry fails, commit nothing. If it commits, the enable pass reapplies the Claude primary and defers new rules to a later refresh. A normal refresh that meets a config error with changed Devflow rules retries once without them (below). Neither pass is sign-in evidence.

**Rule-skip retry (KB-INV-22).** `refreshLocked` retries only when the candidate carried rule changes, the failure was a candidate config error (not pending), the lock is still held and the routing entry still equals the base. The retry keeps provider block adds and sign-in fallbacks. Named agent sources count only where the committed rule equals the derived rule, so agents on rejected rules stay on Claude. A successful retry sets `ruleChangesSkipped` in the snapshot (valid only as `true`; a pending write keeps it); a later commit with known catalogs clears it. `readProviderView` gives `fallbackRuleWarning` only while the proxy is on, and `proxy --status` prints it as one warning line. It is separate from the pending-only `ruleRepairRejected` flag.

**Known limit:** disable, init and uninstall treat the existence of `proxy.json` as proof that Devflow wrote `ANTHROPIC_BASE_URL` (D-STRIP-1). A rolled-back enable leaves `proxy.json` with `enabled:false`, so those paths still treat it as Devflow-managed; the env strip still removes the URL only when it equals the managed port's URL.

Hard failures at any step set `process.exitCode = 1` and return (KB-INV-7). Enable warns when `binPath` came from the npx cache (`npxWarning`) and says the change applies to new sessions.

### Disable path

1. `proxyJsonExists()` and `readProxyState()` first, to get `managedPort` (falling back to `DEFAULT_PROXY_PORT`) before anything changes.
2. Settings: parse `settings.json` (a malformed file exits 1 before any change), run `applyProxyTeardownToSettings(parsed, proxyManaged ? managedPort : undefined)`, write atomically when changed.
3. Write `proxy.json enabled:false`, **keeping** `port`, `binPath` and `configPath` for the next enable.
4. Sync the manifest to `proxy: false`.
5. `revertExternalAgents()` rewrites installed agent files to shipped default models.
6. `reportRelayStop` first calls `unownedRelayNotice`: with a recorded pid that is not the pid of the listener (or the health pid) while the relay answers, it prints "A relay still answers on port N (pid P). Devflow did not start it. Devflow left it running." and returns before any signal (KB-INV-26). Otherwise `terminateRelay(pidPath, spawnLockPath, port)` (exported; `TerminateRelayDeps` injects the lsof lookup): reads `proxy.pid`, checks liveness (signal 0), and requires **three identity signals** before signalling: a TCP probe, a health body passing `isOurRelayBody`, and `realResolveListeningPid` (lsof, darwin and linux) equal to the pid-file pid (D-EFR-5: a recycled pid can fool the first two together). Absent or ambiguous lsof, or one with no result by `LISTENER_PID_POLL_DEADLINE_MS`, is `identity-unconfirmed` with no signal; past the bound the probe returns unconfirmed, and a relay stop needs a confirmed pid. Then SIGTERM, SIGKILL (each with a bounded poll), pid-file removal and a best-effort `rmdir` of the stale spawn lock. Each outcome (`killed`, `not-running`, `identity-unconfirmed`, `kill-failed`) prints a message; none aborts the disable (KB-INV-5).
7. Always warn that already-running Claude Code sessions captured `ANTHROPIC_BASE_URL` in their env and stay routed until restarted.

`devflow uninstall` only reports a still-running relay (PID and a manual `kill` hint); it never signals. `--status` always probes the relay, even when disabled, so it shows a disabled feature with a relay still listening. When `proxy.pid` names a pid that is not the listener but a relay answers, status prints the same unowned-relay warning in place of the process line and the disabled-relay hint (KB-INV-26). The socket lookup (`realResolveListeningPid`) supplies the pid it shows; the health pid only decides whether the record matches.

### Status Code Mode lines

`runStatus` reads the manifest with the raw `readGateManifest` and takes the flag record and manifest proxy switch from `codeModeManifestSignals` (an unrelated manifest defect does not erase a readable switch). After the `ANTHROPIC_BASE_URL` line it prints `codeModeBlockers(...)` as warnings, fed by `isCodeModeOn`, `isTrafficOn` and `isProxyOn`. The proxy signal there is `proxy.json` enabled or unreadable, the manifest switch, or a relay URL on any port (`ours` or `ours-other-port`, from `classifyProxyBaseUrl`). With Code Mode off, a proxy that is on prints nothing extra. Status reads `settings.json` through `readSettingsEnv`, the same bounded reader (`MAX_SETTINGS_BYTES` cap) that `readCodeModeSignals` uses: an absent file gives an empty env, and an unreadable, oversize, non-object or unparseable file leaves `env` undefined. The URL then shows as not set, and the blockers use the manifest record and the proxy signals. `tests/proxy-code-mode.test.ts` pins an oversize settings file: exit 0, no warnings and a not-set URL line.

### Settings teardown

`applyProxyTeardownToSettings(settings, managedPort | undefined)` is the single teardown decision point for disable and uninstall. With `managedPort === undefined` it returns `removeProxyHooks(settings)` only; otherwise it delegates to `applyDisableToSettings`. The caller derives `managedPort` from an existing `proxy.json` (evidence that Devflow wrote the vars); with no file, `undefined` skips the env strip so a foreign gateway survives (KB-INV-3).

**Uninstall** reads the managed port inside the full phase (`removeSettings` in `runFullPhaseForScope`) before any artifact removal, and only when `proxyJsonExists()`, because the full phase deletes `proxy.json` and a read afterwards would always yield `DEFAULT_PROXY_PORT`. It passes the port when the file is readable and `undefined` when not. The settings-only phase (`--plugin`) leaves proxy teardown to the full phase.

**`applyDisableToSettings(settings, managedPort)` — both-operations invariant (KB-AP-2).** `removeProxyHooks(s)` and `_stripProxyEnvFromObject(s, port)` both always evaluate and their results are OR-ed afterwards. `_stripProxyEnvFromObject` removes `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` unconditionally (Devflow is its only producer, so there is no foreign value to protect) and removes `ANTHROPIC_BASE_URL` only when it exactly equals `http://127.0.0.1:<managedPort>`, so a user's own localhost gateway on another port survives. That removal is safe only because the evidence gate (`proxyJsonExists()`, D-STRIP-1) is the outer guard. With `removeProxyHooks(s) || strip(s, port)`, present hooks short-circuit the strip and new sessions keep pointing at a disabled relay.

### Preflight

`runProxyPreflight(port, deps)` resolves the binary, checks the port with `verifyRelayIdentity`, then checks settings. A refused TCP connection means the port is free. An open port needs a health response with the expected identity. A foreign or unreadable listener stops preflight. `checkSettingsEnv` still runs on adoption (KB-AP-7).

`PreflightResult` carries `binPath`, `npxWarning` and `adopted`. `buildRealPreflightDeps` supplies the shared check for enable and init. Init uses `swallowSettingsReadError` because it creates `settings.json`. The live identity check uses a TCP probe and a bounded HTTP read.

### Init and uninstall

**Init never runs doctor or starts the relay** (KB-INV-8). When routing is on, init holds the update lock, recovers the saved port, and calls `writeRoutingConfig` and `runProxyPreflight`. On success, init writes enabled `proxy.json` with the resolved binary and verified entry paths, if available. On failure, it warns, sets `proxyEnabled=false` and marks a previously enabled `proxy.json` as disabled. Init warns about Code Mode from the final proxy state. Enable and the flags command own the Code Mode refusals.

`cleanupProviderState` runs under the same lock for disable, reset, and uninstall. Disable removes the snapshot and keeps the overrides, ownership record, and notice claims. Reset also removes the overrides and notice claims. Uninstall removes all four when doctor admission is clear. An active doctor keeps its marker.

**Uninstall deferral** (KB-INV-19). The user-scope full phase creates the machine directory if it is absent, then takes the lock with a bounded wait. A `busy` or `unknown` doctor marker, a `busy` cleanup result, a busy lock or a lock lost mid-run each call `deferRemoval`, which removes only artifacts outside `writerPaths` and prints the run-again notice. Uninstall lists the candidate prefix (exact name, regular files) and a deferred run keeps those files. Inside the lock the order is: provider state cleanup, routing settings removal (`stillHeld` checked before the write), then artifact removal. A full wipe releases the lock for its prompt and takes it again; the wipe runs only if the directory identity and the user-content list are unchanged. It skips the lock folder, the marker and any moved lock folder that `canRemoveMovedProxyLock` cannot clear; the root goes with a non-recursive `rmdir`. Legacy local-scope uninstall takes no lock. The user deny-list removal also runs under the lock and writes only if the settings text still matches the previewed text.

In init, `reapplyAgentMapping` is skipped only when the mapping has no agent entries and the proxy is off (see the agent-config knowledge base).

### Exported seams in proxy.ts

| Export | Purpose |
|--------|---------|
| `buildRealPreflightDeps(opts)`, `BuildRealPreflightDepsOptions` | Production `ProxyPreflightDeps`, shared by `runEnable` and `init.ts` |
| `runProxyPreflight`, `ProxyPreflightDeps`, `PreflightResult` | The preflight contract |
| `spawnRelayAndWaitForPort`, `SpawnAndWaitDeps`, `SpawnRelayResult` | Spawn plus bounded port wait; `spawnedPid?` absent on the adopted path |
| `runPostSpawnVerification`, `PostSpawnDoctorDeps` | Listener identity and JSON doctor before the settings pass |
| `terminateRelay`, `TerminateRelayDeps` | Identity-confirmed relay stop used by disable (D-EFR-5) |
| `resolvePort(portOption, priorPort)` | Port resolution with remembered-port fallback |
| `verifyRelayIdentity`, `isOurRelayBody` (`relay-identity.ts`) | Live TCP and health proof; classify the version separately from identity |
| `applyProxyEnv`, `stripProxyEnv` | Pure settings-JSON-string transforms, no mutation |
| `applyDisableToSettings`, `applyProxyTeardownToSettings` | Both-operations invariant; unified teardown (D-STRIP-1) |
| `addProxyHooks`, `removeProxyHooks`, `hasProxyHooks` | Hook mutation helpers |
| `readProxyEnvState` | Re-exported from `proxy-state.ts` (where it and `classifyProxyBaseUrl` are defined, so `code-mode.ts` can use them without importing the CLI); one of `ours`, `ours-other-port`, `foreign`, `absent`. Invalid settings JSON still raises, so callers parse first and report malformed settings themselves, as check ④ does |
| `formatExternalModelsLine(catalog, logPath, enabled)` | Exact `modelLine` values from `buildModelChoices` for authorized providers, or `unavailable` with the log path for an unknown catalog. `runStatus` passes `view.usable`. |
| `realHttpGet(url, timeoutMs)` (`relay-identity.ts`) | Bounded HTTP GET |

### Sign-in check and snapshot

`runDoctorJson` reads a bounded result. It checks the envelope separately from its provider rows. A malformed or duplicate row gives no sign-in evidence. `refreshLocked` stages changes only with a capable relay or an absent relay whose saved start path matches the installed path. Before commit, it checks the candidate for each new block and fallback target. New agent routes need live relay proof.

The refresh publishes the snapshot after it checks the final route state. `relayCapable: true` and fresh proof permit authorization in the saved view. A sign-in change alone leaves installed routes in place. Status and the HUD do not run doctor. Status checks the live listener separately.

`providerSetupLine` owns the common hint. Only mode `off` points to `--on`, and a saved off that the config lacks (`relayOn`) says so instead. With proof and no block, it points to the next check. Otherwise it gives the sign-in command or `step`, or says that the status is unavailable.

If doctor does not finish by the poll deadline, the process continues and its marker remains. Refresh keeps the last result, if any, and marks the check as pending. The provider view marks results past the age limit as stale. No new check starts while the marker shows an active process. `peekDoctorMarker` gives `free`, `busy` or `unknown` (a `reserved` marker with a dead owner). An `unknown` marker stays in place (KB-INV-20); the user removes the file by hand once no check process remains.

The HUD segment renders only the validated snapshot (see the HUD knowledge base). The SessionStart refresh entry and its trusted Node.js and CLI paths are in the hook knowledge base.

## Update lock

`src/core/proxy-update-lock.ts` owns the machine lock `~/.devflow/.proxy-update.lock/`. The folder holds a private `holder` file with `<pid> <token>`. `withProxyUpdateLock(devflowDir, options, work)` returns a result and never throws. Its errors are `busy`, `unverified`, `root-writable`, `lock-io` and `work-failed`. `proxyUpdateLockMessage` gives the fixed text for each error. The `root-writable` text names `chmod go-w ~/.devflow`. A link or foreign owner of the machine folder gives `unverified`.

Enable, disable and uninstall use `wait: 'bounded'`. This mode polls for `PROXY_LOCK_WAIT_MS` at `PROXY_LOCK_POLL_MS`. The provider refresh uses `wait: 'none'`. Init, `devflow agents --set`, `--reset` and the TUI save use `wait: 'extended'` through `proxyRefreshWaitOptions`. They wait on a busy lock for one check poll deadline plus the normal wait, and print one wait line. If the lock stays busy, init states that it installed files and tells the user to run init again; an agents command prints the busy text and exits 1. The TUI save offers one retry with the edited rows and never drops edits silently: a refusal or a second busy result says that the edits were not saved. Each work callback receives a handle whose `stillHeld()` checks the folder identity, the machine folder owner and the holder bytes.

**Stale break (KB-AP-14, KB-INV-18).** `inspect` classifies the folder as `absent`, `empty` (no holder, older than `PROXY_LOCK_EMPTY_AGE_MS`), `dead` (holder pid gone), `busy` or `unverified`. A break writes a new holder as a temp file in the same folder, hard-links it to `break-<dead token>` (an exclusive create, so one breaker wins), re-reads the holder to confirm it is unchanged and still dead, then renames the temp file over `holder`. The claim stays until release. `vacantClaim` follows claims whose owners are dead, up to `MAX_CLAIM_DEPTH`; a live or unreadable claim means `busy`. A folder over `MAX_LOCK_ENTRIES` is `unverified`. Release runs only while `stillHeld()` is true.

`peekProxyUpdateLock` is an admission hint (`free` or `busy`); the caller must still acquire. `.proxy-update.lock.stale-*` folders come from an earlier break method; `canRemoveMovedProxyLock` clears one only when empty or dead. `tests/proxy-update-lock.test.ts` pins the break, the claim chain and the busy cases. The lock, the doctor marker and the snapshot read their files through `readOwnFileSync` (`src/core/read-own-file.ts`), which rejects a link, a file of another owner, a wrong mode or an oversize file, and fails closed on a platform without the needed open flags.

## Relay handover (`relay-upgrade.ts`)

When the running relay is older than the installed one, the detached provider refresh may restart it. `runRelayUpgradeLocked` runs under the update lock, then `withProxySpawnLock`, and rechecks `proxy.json`, the installed binary and the record before it reserves anything. `restartOwnedRelay` reserves once, runs `node <binPath> restart --port <port> --by devflow`, parses its one JSON line, verifies the replacement read-only, and writes the new `proxy.pid`. Any doubt gives `hint` (manual restart) or `failed`; nothing is signalled.

**Config check before a handover or a cold swap.** `validConfig` loads the installed relay's own loader and its source check. Then it calls the relay's own start check, `vetConfig`, with the relay's silent logger. This check resolves redirect rules and checks provider hosts. If the relay has no such check, the loader result counts. The relay checks Claude aliases again after `vetConfig` and exports no function for that check. The loader uses the same alias rule.

If the relay refuses the config, Devflow records `config-invalid`. If the check cannot run or Devflow cannot read the file, it records `config-unchecked`. Session start and status show distinct text for each reason. Devflow does not record a check result if the file changes during the check.

`retryConfigReason` lets a later refresh check the same version pair again on either path. For the cold swap, session start asks for a swap on either config reason. `waitForIdleRelay` checks the config before it claims the wait and keeps the checked file in the claim. The swap accepts only that file, so each refresh checks at most one time.

**Record** (`proxy-relay-upgrade.json`, `exact-0600`, small cap). States are `reserved`, `done` and `failed`, tied to the pair (running version, installed version). A `failed` record can also hold a reason. A `reserved` record older than `RELAY_UPGRADE_RESERVATION_AGE_MS` reads as `failed`. That age is `RESTART_START_MARGIN_MS` (cold Node start plus the relay's two identify checks) plus the documented 35 s relay wait plus `RELAY_UPGRADE_DEADLINE_MS`; keep all three in the sum when the restart command changes. `tests/relay-upgrade.test.ts`, `tests/relay-upgrade-admission.test.ts` and `tests/relay-upgrade-real.test.ts` (real binary) pin the flow.

**Retiring a failed or bad record (KB-INV-24).** Two paths remove it, both through `removeRecord` with a `stillHeld` guard that also requires the record file to be unchanged (`readGuardedRecord`, `sameRoutingEntry`; a mode or size rejection compares the entry's own identity without following links):
- A verified recovery: the live relay already runs the installed version (`attemptFor` says `failed`) and `retireRecoveredRecord` proves, with `proveOwnedRelay` in `listener-only` mode, that the listener is bound to the pid in `proxy.pid` with the same version, pid and nonce as the probe. Enable does the same with `retireRelayUpgradeAfterEnableLocked`, matching the pid it spawned. It can retire a record but never starts a handover.
- A record that does not parse: removed only if the same owned file is still there.

The restart command's cwd is the Devflow folder (`realRunRestart`), its env is `scrubChildEnv()` plus the config path, and its stdout is capped and drained.

**Held-agent notice (KB-INV-27, KB-INV-28).** Session start probes the live relay, counts held agents (`readHeldCount`) and prints one notice. `syncRelayHold` then writes or clears `proxy-relay-hold.json` (`relay-hold-file.ts`: exact-0600, small cap, fixed keys, pid, running version, count, commands flag) under the update lock with `wait: 'none'`. It re-probes under the lock and requires the probe pid to match `proxy.pid`. It writes only for `hint` or `wait`, or after a swap that was not dispatched, and clears otherwise. An unchanged record is renewed only after half of `PROVIDER_STATE_MAX_AGE_MS`; a record older than that max age is never shown. Session start takes the lock only when a hold is wanted or `hasRelayHoldForSavedPid` finds an old record whose pid matches the saved `proxy.pid` (a record for another pid cannot be cleared by this relay, so it is skipped). A hold-save failure logs one line and never blocks a refresh or swap. `PINNED_RELAY_VERSION` lives in `relay-facts.ts`. The record is a provider-state sibling: the refresh cleanup and full uninstall remove it.

## Routing Config Contract (D-EFR-4)

`buildRoutingConfigJson(port, existingContent?)` builds `proxy-routing.json`. Devflow carries `port`, `logLevel`, `anthropic`, `providers`, `limits`, and `modelRedirects` (`ROUTING_CONFIG_ALLOWED_TOP_KEYS`). The relay schema also accepts `configVersion`, `accessProfiles`, `routes` and an old `codexIngress` block. Devflow omits them: it uses no explicit subscription routes, and the relay no longer serves the Codex CLI. The `anthropic` and `limits` blocks accept partial values. The relay rejects unknown top-level keys.

**Hot fence (KB-INV-15, KB-INV-21).** `writeRoutingConfigHot` can add empty provider blocks and change `authFallbacks`. It refuses a Gemini block. Devflow sets no `allowPaidModels` value and keeps the user's `cursor` block. It sets `hints.notEnabled` only if the hint is absent or equals an earlier Devflow hint (`OLD_NOT_ENABLED_HINTS`). When the hint text changes, add the old text to that list, or old installs keep it. It can add, retire, or delete only `devflow-` keys in `modelRedirects`. Compare the proposed rules with the locked file, not listener health. Keep user rule values and key order.

Full setup can write the port and can keep `authFallbacks` and `hints`. It keeps a non-object `modelRedirects` value as is. It retires valid Devflow rules and does not derive new rules.

**Provider off.** The explicit removal write (KB-INV-29) retires matching Devflow rules with `enabled: false`. Do not delete a valid rule that an installed agent file names. Codex off changes no other routing keys. An enabled user rule that uses the provider blocks explicit off before the mode write. Enable with a saved off mode warns and keeps a block that an enabled user rule needs. It still retires matching Devflow rules.

Block removal does not turn off direct requests for a provider that the relay keeps on with no block (Kimi, Grok, Antigravity, Devin). For Kimi and Grok, Devflow agents stop because their files change, not because the relay refuses them. If an agent has no provider proof, explicit off reads the live relay's catalog once (`unprovedOffAgents` in `provider-refresh.ts`). It uses that catalog only if its version equals the live relay version. Without proof it leaves the agent file unchanged and names the agent.

Devflow changes or removes an `authFallbacks` entry only when the live value matches its ownership record. A user-owned value wins over a generated value. A changed candidate needs a supported check before it replaces the live file. Record ownership only after commit. Staged candidates are `ROUTING_CANDIDATE_PREFIX` files that carry the writer pid. `routingCandidatePid` is the one exact-name matcher, shared by refresh and uninstall. With a `free` doctor marker, `refreshLocked` calls `pruneAbandonedRoutingCandidates` under the lock: it removes files whose owner is dead, scans a bounded number of entries (`MAX_CANDIDATE_SCAN_ENTRIES`) and ignores a scan error.

Only an absent file starts with the port alone. A read or parse error leaves the file unchanged. A link can satisfy a no-change request but cannot receive a write. For a change, `writeRoutingConfig` checks the lock and file again before it renames the temporary file. See `ROUTING_CONFIG_REJECTED_SUBKEYS` for legacy keys removed from an accepted config:

- `anthropic.streamIdleTimeoutMs` (the relay no longer bounds the stream-idle phase on a connected client)
- `limits.connectTimeoutMs` (moved to `anthropic.connectTimeoutMs`; stripping loses nothing)
- `limits.maxConcurrentRequests` (admission gate removed)
- `limits.maxBodyBytes` (renamed `limits.maxBufferedBodyBytes`)
- `limits.maxUpstreamSockets` (moved to `anthropic.maxUpstreamSockets`)
- `limits.streamIdleTimeoutMs`, `limits.requestTimeoutMs`, `limits.maxSseEventBytes` (moved under `providers.codex.*`)

Only keys reachable in a config written by a previously pinned devflow belong on the list.

**Relay upgrade checks.** Compare the full legacy key table with `ROUTING_CONFIG_REJECTED_SUBKEYS` at each pin change. Check `RESERVED_SOURCE_RE` and the `ROUTING_PROVIDERS` columns `fallback`, `authFallback` and `offKey` against the new relay; it refuses the whole config for a wrong sign-in fallback source. Set the new version in the GLM login command of `docs/reference/proxy.md`. Check both model catalogs: `models --json --schema-version 4`, and the Claude list from `models --json --schema-version 3 --client claude-code`. Run `tests/fallback-rules-relay.test.ts` to check the mirrored contracts and rule resolution.

**`anthropic.connectTimeoutMs`** bounds only the DNS and TCP connect: armed on the socket, disarmed on the `'connect'` event. It never bounds the headers or stream phase, so it cannot cap a long request that has already connected. The relay's own default applies when the user set none, `buildRoutingConfigJson` injects no value, and a user-set value is preserved as is.

**Body handling**: bodies over the buffering window are streamed to Anthropic rather than rejected (route labels `anthropic:streamed` and `anthropic:streamed:unsniffed`, log field `bodyMode`). Only translated (Codex) routes still return 413 `request_too_large`.

## Settings Merge (D-SETTINGS-1)

`installSettings` in `src/targets/claude-code/post-install.ts` **merges** the Devflow template into an existing `settings.json`:

- **Fresh file**: write the template (through `writeSettingsFileAtomic`).
- **Existing file**: `mergeDevflowSettingsTemplate(existingParsed, templateParsed)` adds Devflow hook entries absent from the file (idempotent by exact command string) and sets `statusLine` only when the user has none. `attribution` is not touched: the flags pipeline owns it exclusively, and a second writer would race it. When nothing changed, no write happens.
- **Parse failure**: warn and skip; the file stays byte-identical, a broken `settings.json` is never clobbered.
- **Foreign hook shapes**: a `hooks` value or per-event value that is not the expected object or array is left untouched rather than overwritten or thrown on. Every shape check sits at the mutation sink; `mergeDevflowSettingsTemplate` is exported for unit testing.

There is no override-confirm prompt: the merge is purely additive (Devflow entries only), declining could not protect keys the merge never touches, and the prompt rendered on top of init's spinner.

## Atomic Settings Writes

`writeFileAtomicExclusive` (`src/core/fs-atomic.ts`) writes a PID-scoped sibling `.tmp.<pid>` with `O_EXCL` (a pre-existing or planted temp path is unlinked and retried once), copies the existing target's permission bits onto it (mask `0o777`, best-effort and non-fatal on ENOENT or any error), then `rename`s over the target. An optional `createMode` creates the temp owner-only from the start. A `settings.json` that the user hardened to `0600` is therefore not widened to the umask default on enable or disable. `writeSettingsFileAtomic` (D-SETTINGS-ATOMIC) is the one entry for every Claude settings write and follows a symbolic-link `settings.json` to its resolved file, so a dotfiles-managed link keeps pointing where the user pointed it.

## Anti-Patterns

- **KB-AP-3** — The port can change owners between preflight and the settings pass. The second identity check covers both the start and adoption paths. JSON doctor answers a separate question about the runtime and its providers. The nonce (KB-INV-23) also catches a same-version swap.
- **KB-AP-4** — `tests/integration/**` is excluded from `npm test` by `vitest.config.ts`, and CI runs only `npm run build && npm test`, so a real-binary test placed there never executes in CI (D-EFR-3). Place real-binary tests in `tests/`.

## Gotchas

- **KB-AP-8** — `resolveProxyBin()` uses `createRequire(import.meta.url)` to resolve the relay from Devflow's dependencies, not the user's project.
- **KB-INV-25** — `preparePrivateFolder(folder, { create, repair })` in `src/core/private-folder.ts` is the one check. Default is check only (wrong mode is refused); `ensurePrivateFolder` only creates. Repair opens the folder with `O_NOFOLLOW | O_DIRECTORY`, compares device and inode with the first look, `fchmod`s the handle to 0700, then looks again and refuses on any change. `prepareModelCacheFolder` in `model-discovery.ts` passes `repair: true` for both folders, so a user who widened a cache folder gets it fixed rather than a silent `{ known: false }`; `tests/private-folder.test.ts` and `tests/model-discovery.test.ts` pin it. The agent-config knowledge base covers the cache itself.
- **KB-INV-26** — Status and disable ask `unownedRelayNotice`, which needs a healthy identity and uses the socket lookup for the pid. Adopting the listener's pid into `proxy.pid` would let a later disable signal a relay Devflow never started. `tests/proxy-unowned-relay.test.ts` pins it.
- **KB-AP-9** — Reap stub relays with `afterEach`/`onTestFinished`, SIGTERM then SIGKILL, and confirm death with `process.kill(pid, 0)`. Orphans once caused spurious failures in unrelated memory and capture-hook tests.
- **KB-AP-11** — `readProxyState` returns `Err` with fixed text (`Cannot read the Devflow proxy state file.` or `Cannot parse the Devflow proxy state file.`), so callers can print it without leaking a path or errno. `tests/proxy-state.test.ts` pins the fixed texts with literals: the parse text for invalid JSON, and the read text for a directory at `proxy.json`, an oversize file and a file at the Devflow directory path. Change a text only with that test. A caller that needs "unreadable means on" (the Code Mode reader) checks `!proxy.ok`; one that wants defaults must not treat `Err` as absent. A hand-damaged `proxy.json` is an `Err`, so it shows as proxy-on in the Code Mode checks.
- **KB-AP-14, KB-INV-18** — `stillHeld()` compares the folder identity, so replacing the folder would break a live writer's handle without telling it. The claim file makes the break exclusive while the folder stays put.
- **KB-INV-19** — A `deferred` or `failed` outcome in any scope marks the uninstall incomplete: exit code 1, an outro that says so, and no cleanup phase. `tests/uninstall-logic.test.ts` pins the live-writer cases.
- **KB-AP-12** — `tests/proxy-code-mode.test.ts` pins refusal before writes or the spinner, drift repair, hand-set enable with an absent or corrupt manifest, and signal-reader failure. `tests/write-set-fence.test.ts` has a `proxy --enable` row (`proxy.json` disabled, the manifest flag record with `code-mode` true) expecting exit 1 and no writes; the successful `--enable` stays exempt because the relay it starts writes outside the fence.
- Non-fatal everywhere: artifact removal in uninstall and disable, `writeFileAtomicExclusive`'s chmod, and the hook's binPath re-resolution never abort their command.

## Key Files

- `src/core/proxy-state.ts` — `ProxyState` schema and read/write, `isProxyEnabled()`, `proxyJsonExists()`, `classifyProxyBaseUrl()`, `readProxyEnvState()`, `resolveProxyBin()` and `RUNTIME_VERSION_RE`, `buildRoutingConfigJson()`, `ROUTING_CONFIG_REJECTED_SUBKEYS`, `readRoutingProviders()`
- `src/core/routing-providers.ts` — `ROUTING_PROVIDERS` table, `parseQualifiedModel`, `isPaidModelName` (see the agent-config knowledge base)
- `src/core/code-mode.ts` — the Code Mode predicates, `readSettingsEnv` (bounded settings env reader), signal reader, blockers and fixed message constants that `runEnable` and `runStatus` call
- `src/core/read-file-bytes.ts` — `readFileBytes`, the bounded regular-file reader behind `readProxyState` and `readSettingsEnv`; any failure, a failed close included, gives `unreadable` (the conservative result)
- `src/core/relay-identity.ts` — shared TCP and health check, `relayRestartDecision`, `ownsRoutingConfig`
- `src/core/relay-hold-file.ts`, `src/core/relay-facts.ts` — hold record read, write and clear; pinned version and `proxy.pid` parsing
- `src/provider-session-start.ts` — session notice and `syncRelayHold`; `src/hud/render.ts` and `src/cli/agents-view/render.ts` render the same `buildRelayHoldText`
- `src/core/doctor-json.ts` — JSON doctor contract, admission and process marker
- `src/core/proxy-update-lock.ts` — `withProxyUpdateLock`, claim-based stale break, `peekProxyUpdateLock`, `canRemoveMovedProxyLock`
- `src/core/relay-upgrade.ts` — relay handover: record, reservation, restart, recovery and retirement
- `src/core/private-folder.ts` — `preparePrivateFolder` (create or repair options), `ensurePrivateFolder`
- `src/core/read-own-file.ts` — owner, mode and size checked reader for lock, marker and snapshot files
- `src/core/provider-refresh.ts`, `src/core/provider-state-file.ts`, `src/core/provider-sign-in.ts` — snapshot writer, reader, cleanup and sign-in state values
- `src/hud/components/providers.ts` — HUD segment that renders the snapshot
- `src/core/fs-atomic.ts` — `writeFileAtomicExclusive()` (mode-preserving), `writeSettingsFileAtomic()` (symlink-following)
- `src/cli/commands/proxy.ts` — `proxyCommand`, `runEnable`, `runDisable`, `runStatus` and the seams in the table above
- `src/targets/claude-code/post-install.ts` — `installSettings()`, `mergeDevflowSettingsTemplate()`
- `src/cli/commands/init.ts` — the proxy preflight block, `proxyJsonExists()`-gated env strip, `reapplyAgentMapping` after preflight, convergence writing `proxy.json enabled:false`
- `src/cli/commands/uninstall.ts` — `runFullPhaseForScope` (lock, deferral, wipe), `removeScopeSettings`, `applyProxyTeardownToSettings`, proxy artifact paths, the still-running-relay notice
- `src/core/proxy-log.ts`, `src/assets/scripts/hooks/ensure-proxy` — see the hook knowledge base
- `src/core/agent-models.ts`, `src/core/model-discovery.ts`, `src/cli/commands/agents.ts` — see the agent-config knowledge base

## Related

- `.devflow/features/external-model-routing-hook/KNOWLEDGE.md` — the hook that starts the relay on SessionStart, the relay `env -i` allowlist and `scrubChildEnv()` it must stay in sync with
- `.devflow/features/external-model-routing-agent-config/KNOWLEDGE.md` — mapping engine, dormancy, agent state, TUI, discovery and cache; the proxy off-switch rules above feed its dormancy semantics
- `.devflow/features/installer-shadowing-wizard-flags/KNOWLEDGE.md` — the Code Mode flag, its predicates and the flags-side refusal that pairs with the proxy enable refusal
- `.devflow/features/installer-shadowing/KNOWLEDGE.md` — `resolveSeedFeatures`, manifest-group feature seeding and uninstall artifact cleanup patterns that the proxy extends
- `.devflow/features/curation-capture-system-memory-worker/KNOWLEDGE.md` — the memory worker's side of `agents.memory`
- `src/core/` and `src/cli/` — all state I/O and pure logic in core, CLI orchestration in cli; the proxy feature is the canonical multi-module example of the split
