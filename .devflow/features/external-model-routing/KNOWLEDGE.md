---
type: Feature Knowledge
feature: external-model-routing
title: External Model Routing & Per-Agent Model Config
description: "Use when working on the proxy lifecycle (enable, disable, status, preflight), relay teardown or handover, proxy.json or routing config. Keywords: devflow proxy, relay, handover, dormancy, update lock."
tags: [architecture]
directories: [src/core/proxy-state.ts, src/core/code-mode.ts, src/core/read-file-bytes.ts, src/core/relay-identity.ts, src/core/doctor-json.ts, src/core/proxy-update-lock.ts, src/core/relay-upgrade.ts, src/core/private-folder.ts, src/core/provider-refresh.ts, src/core/proxy-providers-override.ts, src/cli/commands/proxy.ts, src/cli/commands/init.ts]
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
- **KB-AP-11** Never duplicate the `ANTHROPIC_BASE_URL` classifier (`proxy-state.ts`), read `proxy.json` outside `readProxyState`, or put a path, errno or parser message in its error.
- **KB-AP-12** Never let `--enable` cause any side effect (`mkdir`, lock, spinner, config write, preflight, hooks, drift repair) before the Code Mode check. The gate runs again under the lock.
- **KB-INV-1** `isProxyEnabled()` reads only `proxy.json` and is the sole dormancy authority; every path that forces the proxy off writes `proxy.json enabled:false` alongside manifest, hooks and env, or a later reapply writes GPT ids with no relay.
- **KB-INV-2** `reapplyAgentMapping` runs only after init preflight has resolved the final `proxyEnabled`.
- **KB-INV-3** Teardown always removes the hooks; it strips env only when `applyProxyTeardownToSettings` receives a managed port derived from an existing `proxy.json` (D-STRIP-1).
- **KB-INV-4** Verification failure kills only a relay this process spawned (`spawnedPid` defined): a relay from preflight or from the launcher may serve live sessions and gets no signal. The error then names the port to check before a retry, and never calls the relay adopted.
- **KB-INV-5** `terminateRelay` (disable) signals only after the TCP probe, the health-body identity and the lsof PID-port binding all agree; unavailable, ambiguous or late (past `LISTENER_PID_POLL_DEADLINE_MS`) lsof means no signal.
- **KB-INV-6** Every settings.json write is one atomic `writeSettingsFileAtomic`, and `installSettings` merges and never clobbers a file it cannot parse.
- **KB-INV-7** Hard CLI failures set `process.exitCode = 1` and return; never `process.exit()`, which skips pending `finally` cleanup.
- **KB-INV-8** Init never spawns the relay or runs doctor. A preflight failure warns and sets `proxyEnabled=false`, but does not stop init. The session hook starts the relay when needed.
- **KB-INV-9** `--port` has no commander default: omission means the remembered port in `proxy.json` wins.
- **KB-INV-11** `proxy --enable` refuses (exit 1, nothing written) while Code Mode is on or its signals cannot be read. Code Mode never blocks disable or a turn-off.
- **KB-INV-12** `proxy --status` warns of Code Mode blockers (shared predicates in `code-mode.ts`) only while Code Mode is on and never prints settings values. It reads `settings.json` only through the bounded `readSettingsEnv`: an unreadable or oversize file gives no env.
- **KB-INV-13** `readProxyState` takes an absent file as disabled. A present file must pass the read limits and hold a JSON object; bad fields use defaults. The Code Mode reader counts an `Err` as proxy-on.
- **KB-AP-13** Never let enable write a `settings.json` whose `env` or `hooks` value is not a plain object: an array loses named properties. `hasEnableSettingsShape` guards preflight and the settings pass.
- **KB-INV-14** An enable that fails after it writes `proxy.json` rolls back: `proxy.json` disabled, manifest off, shipped agent models back, mapping kept, `settings.json` untouched. It keeps the earlier managed port (else the requested one) so disable can match the URL. Each rollback step runs; failures join the original error. A benign reapply warning is no failure: only `failed` entries and a refused agent folder count.
- **KB-INV-15** `readRoutingProviders` owns the block-presence view. Only Codex needs no block. A block of a `never` provider (Gemini, Together) does not count; Devflow never adds or changes it. `buildProviderView` keeps provision separate from authorization. `on` and `auto` need fresh proof (KB-INV-32) and relay capability for new use. A refresh can add a block, never remove or replace one.
- **KB-INV-16** `writeRoutingConfig` owns config writes for init and enable. Hold the machine update lock through the write. Keep the file on read or parse errors, and never write through a link or replace it.
- **KB-INV-17** Enable passes its accepted doctor result to `refreshLocked` as live evidence. Run a separate check only if there is a changed candidate. A poll deadline does not stop the child or clear its marker while it runs.
- **KB-AP-14** Never break a stale update lock by removing or renaming the lock folder: a second breaker can then create a folder beside a live writer. Replace only the `holder` file, after a claim for the dead token (KB-INV-18).
- **KB-INV-18** Only `withProxyUpdateLock` holds the update lock; its callback checks `stillHeld()` before each write. A stale break needs a dead holder pid and an exclusive claim; the claim stays until release, and only the death of its owner lets a successor take over. An unreadable, foreign or unparseable lock is `unverified`, never broken. A group- or other-writable machine folder gives `root-writable`; creators use mode 0700.
- **KB-INV-19** User-scope full uninstall runs under the update lock. A live check marker or a live lock holder defers removal of what that writer reads or writes (`writerPaths`, the agent folder, settings), and the run says to uninstall again. A settings error keeps `proxy.json` and the hooks for a retry.
- **KB-INV-20** A `reserved` doctor marker with a dead owner is `unknown`, not `busy`: its child can still run. Never clear a marker on age, owner death or confirmation alone; only a `running` marker with a dead child pid is cleared. The child pid handoff is one synchronous atomic rename with no yield after spawn.
- **KB-INV-21** Full setup carries user `modelRedirects` keys in order and retires Devflow rules. The hot fence admits edits to `devflow-` keys only.
- **KB-INV-22** A config error gives no sign-in evidence. Allow one repair candidate and one check of that candidate. Change only Devflow rules. A refresh candidate rejected for config gets one retry with no rule changes; `ruleChangesSkipped` stays until a full rule refresh succeeds.
- **KB-INV-23** Both enable identity reads (post-spawn check and repair `recheck`) pass `ENABLE_IDENTITY_BUDGET_MS`, so the health nonce is compared and a same-version relay swap during repair is refused. The relay sets one nonce per process at serve start.
- **KB-INV-24** A failed handover record is cleared only under the update lock, and only after a live relay at the installed version is proven bound to the `proxy.pid` pid. A record that does not parse is retired only if the same owned file is still in place. The restart command runs with its cwd set to the Devflow folder.
- **KB-INV-25** The model cache folders go through `preparePrivateFolder`. It repairs a wider mode of an owned real folder to 0700 through a no-follow handle and checks again. It refuses a link, a non-directory or a folder of another user, and discovery logs one line.
- **KB-INV-26** When a relay answers but `proxy.pid` names a different pid, disable and status say that Devflow did not start it and leave it up: no signal, no pid adoption, old `proxy.pid` kept.
- **KB-INV-27** When an old relay is not swapped, external agents keep their installed models and session start, HUD and agents footer show the one `buildRelayHoldText` string; never build a second one. The HUD reads the 0600 hold record only through `readRelayHold`, which checks it, the `proxy.pid` match and pid liveness, and else shows nothing.
- **KB-INV-28** `relayRestartDecision` gives `cold` or `restart` only when the relay runs Devflow's own `proxy-routing.json` (`ownsRoutingConfig`); else `hint`, never a swap.
- **KB-INV-29** `offKey` says what `enabled: false` in a block means. `write` (Grok, Antigravity, Devin): the relay is on with no block, so off writes the key and keeps the block. `read` (GLM): off removes the block, and the key counts as off. On and auto remove the key, then an empty block. A block that says off wins over the saved mode (`withBlockOff`).
- **KB-INV-30** (D-PROVIDER-OFF-KEY) Apply each saved off before routing starts: enable and init call `applySavedOffKeys`, which fails closed on unreadable saved modes; that or a failed write keeps routing off. A refresh writes a lost `write` off back and logs one line on failure. A refresh and `--off` never create an absent routing config; only enable and init do. The provider command writes an existing config also with the proxy disabled. A failed off says "still on".
- **KB-INV-33** `--off` reports an off only as far as the running relay or a config check proves it (D-PROVIDER-OFF-PROOF). A running relay that refuses a config keeps its last one: say "still on", exit 1, keep the saved mode.
- **KB-INV-31** A `quiet` provider gets no notice and shows no setup or status line until it has a block, a saved mode or proof, or a command names it (`showsProviderLine`). Without these, output stays byte-identical.
- **KB-INV-32** The `evidence` column names the proof. `provenState` in `doctor-json.ts` folds the relay's `program` field into the state; only `found` counts. A program proves no sign-in: the state is `installed`, never a relay value, and no text says signed in.
- **KB-INV-34** (D-CURSOR-ROUTE-GONE) Reset the installed agent files that name the removed route before a relay that reads those names as Grok starts. `resetRemovedRoute` does it under the update lock: before `beforeRefresh` in the refresh, and in `runSessionStart` when no relay runs. Enable calls `resetCursorRouteFilesLocked`. A failed reset stops the update and enable. It cannot stop the relay start in `ensure-proxy`. Select by the installed file (`namesCursorRoute`), not by the saved choice, and never change `agent-models.json`. A linked folder blocks only if a file in it names the route.

## Overview

The proxy routes Claude Code requests through a local relay. Each agent can use an external model or a Claude alias. Provider modes and evidence control agent choices. The committed config controls the optional routing blocks. `ROUTING_PROVIDERS` owns provider labels and policy. This knowledge base covers lifecycle, preflight, routing config, and settings. "Related" names the knowledge bases for the hook and agent configuration.

`manifest.features.proxy` (never in `config.json`) controls whether `devflow init` configures proxy hooks and env; `~/.devflow/proxy.json` controls whether the hook acts at runtime. Both must agree, and `devflow proxy --status` shows drift.

## System Context

Devflow pins the routing runtime exactly in `package.json`. `isOurRelayBody` checks the health response name for identity. The health version determines whether the relay is old. Keep the internal identity and config path variable out of public text.

## Proxy Lifecycle

### Authority files

| File | Role |
|------|------|
| `~/.devflow/proxy.json` | Runtime authority (KB-AP-10, KB-INV-13). |
| `~/.devflow/proxy-routing.json` | Machine routing config. |
| `~/.devflow/proxy-provider-state.json` | Sign-in snapshot and session notice. |
| `~/.devflow/proxy-providers.json` | Provider mode overrides. No entry means auto. |
| `~/.devflow/proxy-routing-owned.json` | Exact fallback values that Devflow wrote. |
| `~/.devflow/.proxy-update.lock/`, `.proxy-doctor.json` | Writer lock; marker that stops an overlapping check. |
| `manifest.features.proxy` | Init/uninstall authority; `--reset` seeds `false`. |
| `proxy.pid`, `logs/proxy.log`, `.proxy-spawn.lock` | See the hook knowledge base. |

**`proxyJsonExists()` is the evidence discriminator** (D-STRIP-1): `readProxyState()` cannot tell an absent file from a file at the default port. Init env strip, disable and uninstall ask `proxyJsonExists()` (KB-AP-6).

### Enable path (crash-safe)

Order in `runEnable` and `runEnableLocked`: Code Mode gate (KB-AP-12), update lock, gate again (settings can change in the wait), unreadable saved modes stop, `writeRoutingConfig`, saved offs (KB-INV-30), preflight, `proxy.json`, relay start or adoption, verification, one settings pass, manifest, `refreshLocked`.

- The gate reads local files only, never the relay. Its messages are constants in `code-mode.ts`; do not reword them inline.
- `runPostSpawnVerification` proves listener identity before it admits a `versionOk` JSON doctor result. Sign-in states do not decide success. On failure, signal only a relay that this run started (KB-INV-4, KB-INV-14).
- `applyEnableSettingsPass` refuses a foreign `ANTHROPIC_BASE_URL`, removes and adds hooks and env, then writes once. It sets each env condition independently (D-P4-1). A hook is Devflow's only when its command ends in `/scripts/hooks/run-hook ensure-proxy` (D-EXACT-HOOK-OWNER), so removal keeps others in a shared group.
- A discovery failure does not stop enable.

**Config repair (KB-INV-22).** On a config error, enable allows one repair and one retry: it retires valid Devflow rules and omits invalid ones. If the retry fails, it commits nothing. A refresh retry without rule changes runs only if the candidate carried them, the lock is held and the routing entry equals the base. Agents on rejected rules stay on Claude.

**Known limit:** a rolled-back enable leaves `proxy.json`, so disable, init and uninstall still treat it as Devflow-managed (D-STRIP-1). The strip removes only the managed port's URL.

### Disable path

Disable reads the managed port first. A malformed `settings.json` exits 1 before any change. It then tears down settings, writes `proxy.json enabled:false` (keeps port and paths), syncs the manifest, restores shipped agent models and stops the relay (KB-INV-26, KB-INV-5). The stop needs three signals: TCP probe, relay health body, and the lsof listener pid equal to `proxy.pid` (D-EFR-5: a recycled pid can fool the first two). No stop outcome aborts disable. Open sessions keep `ANTHROPIC_BASE_URL` until restart; disable warns.

`devflow uninstall` only reports a running relay; it never signals. `--status` probes the relay also when disabled.

### Provider off proof

- A health reply gives a live state only for Grok, Antigravity and Devin (`liveRouteState`). Status and `--provider <id>` show a live "on" over a saved off, with advice (`withLiveRoutes`). The HUD, hooks and session start make no live check.
- `reportOff` says "still on" while such a route reads on, or while a relay that can run refuses the config. With the proxy disabled, `--off` asks the installed relay with a doctor check.
- A saved off of a `read` provider (GLM) whose block is still on shows as still on. A refresh does not remove the block; run `--off` again.
- Unreadable saved modes: the message names the file and the cause, and says to repair it. A delete clears each saved off.
- Init says in one line that routing is off and why. `init --reset` clears the saved modes but keeps an off that the routing config holds.

### Settings teardown

`applyProxyTeardownToSettings` is the one teardown decision for disable and uninstall (KB-INV-3, KB-AP-2). The env strip removes `ANTHROPIC_BASE_URL` only when it equals the managed port's URL, so a user's gateway on another port stays. It removes the window-enforcement variable always, because only Devflow sets it. Uninstall reads the managed port before it deletes `proxy.json`; an unreadable file gives no port. `--plugin` leaves proxy teardown to the full phase.

### Preflight

Only a refused TCP connect means that the port is free. A foreign or unreadable listener stops preflight. `checkSettingsEnv` also runs on adoption (KB-AP-7). Invalid settings JSON raises from `readProxyEnvState`, so callers parse first and report it. Init ignores a settings read error because it creates the file.

### Init and uninstall

With routing on, init holds the update lock. On a failure it warns, sets `proxyEnabled=false` and disables an enabled `proxy.json` (KB-INV-1, KB-INV-8).

`cleanupProviderState` runs under that lock. Disable removes only the snapshot; it keeps overrides, ownership record and notice claims. Reset also removes overrides and claims. Uninstall removes all four when doctor admission is clear; an active doctor keeps its marker. Init only warns about Code Mode; enable and the flags command own the refusals.

**Uninstall deferral** (KB-INV-19). A `busy` or `unknown` marker, a busy cleanup or lock, or a lost lock defers. A full wipe releases the lock for its prompt, takes it again, and runs only if the directory identity and user content are unchanged. It skips the lock folder, the marker and a moved lock folder that it cannot clear; the root goes with a non-recursive `rmdir`. Legacy local-scope uninstall takes no lock. Deny-list removal runs under the lock and writes only if the settings text equals the previewed text.

### Sign-in check and snapshot

A malformed or duplicate doctor row gives no sign-in evidence. `refreshLocked` stages changes only with a capable relay, or with no relay when the saved start path is the installed path. New agent routes need live relay proof. A sign-in change alone leaves installed routes in place. Status and the HUD do not run doctor.

A poll deadline leaves the doctor process and its marker (KB-INV-17); the last result stays and the check shows as pending. The user removes an `unknown` marker by hand when no check process remains (KB-INV-20); `DOCTOR_UNKNOWN_MESSAGE` names the file.

## Update lock

`src/core/proxy-update-lock.ts` owns `~/.devflow/.proxy-update.lock/`. A link or foreign owner of the machine folder gives `unverified`. The `root-writable` message names `chmod go-w ~/.devflow`.

Enable, disable and uninstall wait a bounded time; the provider refresh does not wait. Init and the agents saves wait longer (`proxyRefreshWaitOptions`) and then say to run again. The TUI save offers one retry and never drops edits silently.

**Stale break (KB-AP-14, KB-INV-18).** A hard link to `break-<dead token>` is an exclusive create, so one breaker wins. It reads the holder again before it renames over it. A live or unreadable claim means `busy`. Release runs only while `stillHeld()` is true. `peekProxyUpdateLock` is only a hint. The lock, marker and snapshot use `readOwnFileSync`, which rejects a link, a foreign owner, a wrong mode or an oversize file and fails closed without the needed open flags.

## Relay handover (`relay-upgrade.ts`)

A detached provider refresh may restart an older relay. `runRelayUpgradeLocked` holds the update lock and the spawn lock and checks again before it reserves. It restarts once and verifies the replacement. Any doubt gives `hint` or `failed`; nothing is signalled. The restart runs in the Devflow folder with `scrubChildEnv()` plus the config path.

**Config check.** Before a handover or cold swap, `validConfig` runs the installed relay's own loader, source check and `vetConfig`. It records `config-invalid` (refused) or `config-unchecked` (cannot check), and no result if the file changes meanwhile. A later refresh can check the same version pair again. The swap accepts only the checked file.

A `reserved` record older than `RELAY_UPGRADE_RESERVATION_AGE_MS` reads as `failed`; that sum covers the Node start, the relay wait and the deadline, so keep all three when the restart command changes.

**Retiring a record (KB-INV-24).** Removal needs `stillHeld()` and the same unchanged record file, without following links. Recovery needs the listener bound to the `proxy.pid` pid with the probe's version and nonce. Enable may retire a record; it never starts a handover.

**Held-agent notice (KB-INV-27, KB-INV-28).** `syncRelayHold` writes or clears `proxy-relay-hold.json` under the update lock without a wait, after it probes again and matches the pid to `proxy.pid`. A record older than `PROVIDER_STATE_MAX_AGE_MS` is not shown. A save failure never blocks a refresh or swap.

## Routing Config Contract (D-EFR-4)

`buildRoutingConfigJson(port, existingContent?)` builds `proxy-routing.json`. Devflow carries `port`, `logLevel`, `anthropic`, `providers`, `limits`, and `modelRedirects` (`ROUTING_CONFIG_ALLOWED_TOP_KEYS`). The relay schema also accepts `configVersion`, `accessProfiles`, `routes` and an old `codexIngress` block. Devflow omits them: it uses no explicit subscription routes, and the relay no longer serves the Codex CLI. The `anthropic` and `limits` blocks accept partial values. The relay rejects unknown top-level keys.

**Hot fence (KB-INV-15, KB-INV-21).** `writeRoutingConfigHot` can add empty provider blocks and change `authFallbacks`. It refuses a Gemini block. It keeps the user's old `cursor` block, which has no effect. It sets `hints.notEnabled` only if the hint is absent or equals an earlier Devflow hint (`OLD_NOT_ENABLED_HINTS`). When the hint text changes, add the old text to that list, or old installs keep it. It can add, retire, or delete only `devflow-` keys in `modelRedirects`. Compare the proposed rules with the locked file, not listener health. Keep user rule values and key order.

Full setup can write the port and can keep `authFallbacks` and `hints`. It keeps a non-object `modelRedirects` value as is. It retires valid Devflow rules and does not derive new rules.

**Provider off.** The explicit removal write (KB-INV-29) retires matching Devflow rules with `enabled: false`. Do not delete a valid rule that an installed agent file names. Codex off changes no other routing keys. An enabled user rule that uses the provider (read also through a link) blocks explicit off before the mode write. Enable with a saved off mode warns and keeps a block that such a rule needs, but still retires matching Devflow rules.

Block removal does not turn off direct requests for a provider that the relay keeps on with no block (Kimi, Grok, Antigravity, Devin). For Kimi, Devflow agents stop because their files change, not because the relay refuses them. If an agent has no provider proof, explicit off reads the live relay's catalog once (`unprovedOffAgents` in `provider-refresh.ts`). It uses that catalog only if its version equals the live relay version. Without proof it leaves the agent file unchanged and names the agent.

Devflow changes or removes an `authFallbacks` entry only when the live value matches its ownership record. A user-owned value wins over a generated value. A changed candidate needs a supported check before it replaces the live file. Record ownership only after commit. Staged candidates carry the writer pid; `routingCandidatePid` is the one exact-name matcher. Under the lock, with a `free` doctor marker, a refresh removes only those whose owner is dead.

Only an absent file starts with the port alone. A read or parse error leaves the file unchanged. A link can satisfy a no-change request but cannot receive a write. For a change, `writeRoutingConfig` checks the lock and file again before it renames the temporary file. `ROUTING_CONFIG_REJECTED_SUBKEYS` lists the legacy keys that Devflow removes from an accepted config. Only keys that an earlier pinned Devflow could write belong there.

**Relay upgrade checks.** Compare the full legacy key table with `ROUTING_CONFIG_REJECTED_SUBKEYS` at each pin change. Check `RESERVED_SOURCE_RE` and the `ROUTING_PROVIDERS` columns `fallback`, `authFallback` and `offKey` against the new relay; it refuses the whole config for a wrong sign-in fallback source. Set the new version in the GLM login command of `docs/reference/proxy.md`. Check both model catalogs: `models --json --schema-version 4`, and the Claude list from `models --json --schema-version 3 --client claude-code`. Run `tests/fallback-rules-relay.test.ts` to check the mirrored contracts and rule resolution.

**`anthropic.connectTimeoutMs`** bounds only the DNS and TCP connect, never a connected request. Devflow injects no value and keeps a user's value.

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

- **KB-AP-8** — `resolveProxyBin()` resolves the relay from Devflow's dependencies, not the user's project.
- **KB-INV-25** — The repair exists so that a widened cache folder gets fixed instead of a silent unknown catalog. The check compares device and inode before and after.
- **KB-INV-26** — Adoption of the listener's pid would let a later disable signal a relay that Devflow never started.
- **KB-AP-9** — Reap stub relays with `afterEach`/`onTestFinished`, SIGTERM then SIGKILL, and confirm death with `process.kill(pid, 0)`. Orphans once caused spurious failures in unrelated memory and capture-hook tests.
- **KB-AP-11** — `readProxyState` errors have fixed text that tests pin, so callers can print them. A caller that wants defaults must not treat `Err` as absent. A hand-damaged `proxy.json` shows as proxy-on in the Code Mode checks.
- **KB-AP-14, KB-INV-18** — `stillHeld()` compares the folder identity, so a replaced folder would break a live writer's handle without a sign.
- **KB-INV-19** — A deferred or failed outcome in any scope exits 1 and runs no cleanup phase.

## Key Files

- `src/core/proxy-state.ts` — state, routing config writes, saved offs, base URL classifier
- `src/core/routing-providers.ts` — provider table and hint lines
- `src/core/provider-refresh.ts`, `src/core/proxy-providers-override.ts` — refresh, saved modes
- `src/core/code-mode.ts` — Code Mode predicates and messages
- `src/core/relay-identity.ts`, `src/core/relay-upgrade.ts` — relay identity, live route state, handover
- `src/core/doctor-json.ts`, `src/core/proxy-update-lock.ts` — check marker, lock
- `src/cli/commands/proxy.ts`, `init.ts`, `uninstall.ts` — command flows
- `src/targets/claude-code/post-install.ts` — settings merge

## Related

- `.devflow/features/external-model-routing-hook/KNOWLEDGE.md` — the hook that starts the relay on SessionStart, the relay `env -i` allowlist and `scrubChildEnv()` it must stay in sync with
- `.devflow/features/external-model-routing-agent-config/KNOWLEDGE.md` — mapping engine, dormancy, agent state, TUI, discovery and cache; the proxy off-switch rules above feed its dormancy semantics
- `.devflow/features/installer-shadowing-wizard-flags/KNOWLEDGE.md` — the Code Mode flag, its predicates and the flags-side refusal that pairs with the proxy enable refusal
- `.devflow/features/installer-shadowing/KNOWLEDGE.md` — `resolveSeedFeatures`, manifest-group feature seeding and uninstall artifact cleanup patterns that the proxy extends
- `.devflow/features/curation-capture-system-memory-worker/KNOWLEDGE.md` — the memory worker's side of `agents.memory`
- `src/core/` and `src/cli/` — all state I/O and pure logic in core, CLI orchestration in cli; the proxy feature is the canonical multi-module example of the split
