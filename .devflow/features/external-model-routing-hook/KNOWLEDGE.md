---
type: Feature Knowledge
feature: external-model-routing-hook
title: External Model Routing — ensure-proxy Hook & Relay Spawn Environment
description: "Use when editing the ensure-proxy hook, relay spawn env, binPath re-resolution or scrubChildEnv. Keywords: ensure-proxy, SessionStart, env -i, proxy.pid."
tags: [component-patterns]
directories: [src/assets/scripts/hooks/ensure-proxy, src/core/proxy-log.ts, src/provider-session-start.ts]
created: 2026-10-10
updated: 2026-12-25
---

# External Model Routing — ensure-proxy Hook & Relay Spawn Environment

## Rules

- **KB-AP-1** Never add proxy-state I/O before the `UserPromptSubmit` exit in `ensure-proxy`: the event is detected from stdin and the hook exits 0 at once, so every prompt stays cheap (the `json_field_file` subprocess reads were most of the hook's wall time on jq-less hosts).
- **KB-AP-2** Never let `NODE_OPTIONS` into the relay environment: it permits arbitrary code execution through `--require`/`--import`. The allowlist is explicit.
- **KB-AP-3** Never change one relay env allowlist without the other: the hook's `_RELAY_ENV` and `scrubChildEnv()` in `proxy-log.ts` must stay in sync, or one spawn path silently breaks corporate-TLS users.
- **KB-AP-4** Never pass an empty `NODE_EXTRA_CA_CERTS`: an empty path causes TLS errors, so the hook appends it only when non-empty and `scrubChildEnv()` omits it when unset.
- **KB-AP-5** Never rotate `proxy.log` while a relay is running (model discovery included): a rename under the relay's open append fd orphans that fd. Rotation is pre-spawn only (`rotateProxyLogIfLarge`).
- **KB-AP-6** Never match the health body by substring. Parse `name` for identity and `version` for capability.
- **KB-AP-7** Never put the routing runtime's package name in a hook `additionalContext` message or any other user-visible string.
- **KB-AP-8** Never write a re-resolved `binPath` back to `proxy.json` from the hook: the healed path is session-local; the next `devflow proxy --enable` persists it.
- **KB-AP-9** Never spawn the relay `binPath` directly: npm does not guarantee executable bits, so the hook runs `node "$PROXY_BIN" serve`.
- **KB-AP-10** Never warn when `curl` is absent: the hook assumes the relay is ours and exits 0, because `devflow proxy --status` is the authoritative identity check and a spurious warning is worse.
- **KB-INV-1** The hook always exits 0 and holds no fd across exit; every failure branch is a log line and, where it helps the user, a `json_session_output` warning.
- **KB-INV-2** It is registered on both `SessionStart` and `UserPromptSubmit`, is not git-gated, and is never project-scoped: state lives at `$HOME/.devflow`.
- **KB-INV-3** The port is digit-validated, falling back to the default, before it reaches `/dev/tcp` or any string.
- **KB-INV-4** Keep bounds on the recorded path walk, the log size, and the legacy start's port wait.
- **KB-INV-5** The spawn lock (`.proxy-spawn.lock`) is held across spawn and wait, so concurrent sessions never double-spawn. It is the `mkdir` lock of `hooks/dir-lock`: source `get-mtime` before it, or an existing lock reads as stale at once.
- **KB-INV-6** `proxy.log` is mode 0600 in a 0700 directory; rotation temp files are created under `umask 077` so the replacement inode is born 0600.
- **KB-INV-7** On a cold start, check the selected relay version. If the check fails, retry with the relay from Devflow's own package. Warn only if neither passes.
- **KB-INV-8** Use only the recorded and verified entry paths for the background refresh. Never use `PATH` to recover a missing Node.js or Devflow entry.
- **KB-INV-9** Session start leaves a live relay up. If `prove_entry` passes, the entry gives the restart notice. Otherwise, the hook can give its minimum-version notice and keep the picture notice.
- **KB-INV-10** `showRoutingNotices` runs in the session entry, at enable, at init if an update is due, and after an agent save that needs a refresh. If the session entry does not run because `prove_entry` fails, the hook can show the picture notice itself. Devflow prints before it claims. A failed claim repeats the notice. A notice fault does not stop the relay or refresh and does not change the exit code. Status shows the disclosure when the Codex route is on and does not claim it.

## Overview

`src/assets/scripts/hooks/ensure-proxy` starts the relay on session start when `proxy.json` says external model routing is enabled, and warns the session (through `additionalContext`) when it cannot. The CLI's `devflow proxy --enable` is the other spawn site (`spawnRelayAndWaitForPort`); `devflow init` never spawns, so the first session's hook starts the relay after an init that enabled routing. Lifecycle, preflight and settings handling are in `.devflow/features/external-model-routing/KNOWLEDGE.md`.

The hook is registered on **both** `SessionStart` and `UserPromptSubmit` with a 15-second timeout, by `addProxyHooks` (command `run-hook ensure-proxy`). One bash script serves both events. It sources `hook-bootstrap` and `json-parse`, and exits 0 first thing when `DEVFLOW_BG_UPDATER=1`, to skip a version 3 worker session that can outlast an update. When `json-parse` fails to source it prints a named stderr diagnostic (`ensure-proxy: failed to source json-parse`) and exits 0; when `_JSON_AVAILABLE=false` it exits 0 before any later `json_field` use.

## Event Contract

The event is detected from the stdin JSON:

```bash
HOOK_EVENT="SessionStart"
case "$INPUT" in
  *'"prompt"'*) HOOK_EVENT="UserPromptSubmit" ;;
esac
```

The quoted `"prompt"` key cannot come from a session UUID or a cwd path, so the match does not misfire.

| Event | State | Behavior |
|-------|-------|----------|
| UserPromptSubmit | any | **immediate exit 0 before any proxy-state read**; silent (SessionStart handles all state) |
| SessionStart | no `proxy.json`, or `enabled` not true | exit 0 |
| SessionStart | port UP, relay identified | Leave the relay up. Use the entry's restart notice when it has one. If the entry proof fails, show the hook's minimum-version notice for an old or missing version. |
| SessionStart | port UP, identity wrong | Warn that the port is occupied by another application. |
| SessionStart | port UP, curl absent | Return without a health warning. `--status` checks the listener separately. |
| SessionStart | port DOWN, config missing or no supported runtime | Warn and return. |
| SessionStart | port DOWN, prerequisites pass | Acquire the spawn lock, start the relay, record the PID if available and check the port. |
| SessionStart | port DOWN, lock busy | Recheck the port. If it is still down, say that another session may be about to start the relay. |

The hook reads the machine `proxy.json` once through a fixed system reader when available. The fallback reads the relay fields but cannot authorize the refresh entry. Debug tracing of the cwd (`json_field "cwd"`) runs only under `DEVFLOW_HOOK_DEBUG=1`.

## Session-Start Entry

`recordTrustedEntries` in `proxy-state.ts` records canonical Node.js and Devflow CLI paths when enable or init verifies both. At use, the hook checks the state file, both recorded paths, and `provider-session-start.js` beside `dist/cli.js`. It logs a missing or unverified entry and does not search `PATH` for a substitute. This check is separate from relay startup.

The entry reads the enabled flag and shows the one-time routing notices (`src/core/routing-notices.ts`): pictures on the Codex route, and the removed Gemini route. The Gemini notice needs a saved row that names Gemini by provider or qualifier. Each notice has a fixed claim folder in `~/.devflow/.proxy-notice-seen/`, which the prune of old claims skips. The claim takes no lock, so two sessions that start together can both show a notice. The notices also appear if no refresh starts. A new text needs a new claim name.

Then the entry checks the live relay and installed version before it checks the snapshot and refresh guards. Its health probe has a total budget of two seconds. The restart notice does not start a refresh. If a refresh is due and no writer or doctor is active, the entry starts a detached refresh. A due relay update skips the refresh throttle. The refresh checks the snapshot again under the update lock and can update the routing config, agent files, and snapshot. The entry itself runs no doctor.

If the snapshot has a notice, `showNotice` checks that the proxy is still on and the notice is current under the update lock. It creates a directory for that occurrence in `~/.devflow/.proxy-notice-seen/` before it emits the text. An existing claim suppresses the notice. It checks at most 64 entries to prune old claims. The notice gives only the effect and the user action.

`ensure-proxy` puts notices in `systemMessage`, never in `additionalContext`. If `prove_entry` fails, the hook can show the picture notice and its minimum-version notice together. The hook and the entry use the same restart text: `Restart external model routing: devflow proxy --disable, then devflow proxy --enable.`

## Port and Identity

- **TCP probe**: a bash `/dev/tcp` connect in a subshell (Bash 3.2-safe; no `nc`). The port was digit-validated first (KB-INV-3).
- **Identity check**: if `curl` is available, read the health response with a short `--max-time`. Parse `name` for identity. If it does not match, warn. If it matches but the entry proof failed, parse `version` for the minimum-version notice.

## Cold Start Version Check

The hook checks the saved relay binary with `--version`. If that fails, it checks the relay from Devflow's own package with the recorded Node.js path. This retry requires the same path checks as the session-start entry. Both choices must meet the hook's minimum version. The retry is local to the hook and does not write `proxy.json` (KB-AP-8).

## Spawn and Environment

The hook holds the spawn lock across the version check and start. On macOS and Linux, it uses `serve --detach` and checks the port after the launcher returns. Other platforms use `nohup` and a bounded port wait. The hook writes `proxy.pid` if it has the PID. `devflow proxy --status` checks PID liveness before it shows a process line.

**`env -i` allowlist.** The session-start entry uses `_BASE_ENV`: `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, and `NODE_EXTRA_CA_CERTS` if non-empty. The relay adds its config path variable in `_RELAY_ENV`. Neither receives `NODE_OPTIONS` (KB-AP-2).

- `scrubChildEnv()` in `proxy-log.ts` returns the same base variables when present. On Windows it also allows `SystemRoot`, `APPDATA`, `USERPROFILE` and `ComSpec`.
- The relay and doctor add their config path variable. Model discovery adds `NO_COLOR` and a separate `XDG_CONFIG_HOME`. The runtime resolves `~` paths from `HOME`.
- A drift-guard test in `tests/proxy-log.test.ts` asserts the hook contains the conditional `NODE_EXTRA_CA_CERTS` append, so a one-sided change is caught (KB-AP-3, KB-AP-4).

## Log Handling

- The hook creates `~/.devflow/logs` at 0700 (best-effort `chmod` on a pre-existing wider directory) and `proxy.log` at 0600.
- **Size guard**: `_LOG_MAX_BYTES` triggers truncation to the last `_LOG_TAIL_BYTES`, named variables matching the `hook-log-init` guard pattern. `hook-log-init` itself cannot be shared because it requires a per-project cwd and path; the hook uses the machine-wide log. The file-existence check is required because a failed `wc -c <file` redirect is reported by bash itself, before `wc` starts, bypassing `2>/dev/null`. The tail goes to a temp file under `umask 077` and is moved over the log (KB-INV-6).
- `openProxyLog` (TypeScript) creates the parent at 0700 and the file at 0600 with a best-effort `chmod` for a pre-existing wider file, never failing the enable on a chmod error.
- `rotateProxyLogIfLarge` runs once, before the CLI spawns (KB-AP-5). Discovery writes to `proxy.log` while the relay is up and caps each message (`LOG_WRITE_CAP`).

## Tests

`tests/shell-hooks.test.ts` covers the cold-start version check and package retry, the old-relay notice, and the recorded path checks. `tests/provider-session-start.test.ts` covers the entry's snapshot and busy checks. `tests/routing-notices.test.ts` covers the notice claims and faults. Reap stub relays on test failure as well as success.

## Key Files

- `src/assets/scripts/hooks/ensure-proxy` — session hook, relay checks, recorded paths and environment allowlist
- `src/provider-session-start.ts` — short entry that starts an eligible refresh
- `src/core/routing-notices.ts` — one-time routing notices and their claims
- `src/core/proxy-log.ts` — `scrubChildEnv()`, `openProxyLog()`, `rotateProxyLogIfLarge()`
- `tests/shell-hooks.test.ts` — hook spawn-path test with a stub relay
- `tests/proxy-log.test.ts` — env allowlist drift guard

## Related

- `.devflow/features/external-model-routing/KNOWLEDGE.md` — the hub: enable/disable lifecycle, preflight, settings teardown and the hook registration helpers
- `.devflow/features/external-model-routing-agent-config/KNOWLEDGE.md` — model discovery, which spawns the runtime with `scrubChildEnv()` plus a redirected `XDG_CONFIG_HOME`
- `src/cli/commands/proxy.ts` — `spawnRelayAndWaitForPort`, `addProxyHooks`, `removeProxyHooks`
