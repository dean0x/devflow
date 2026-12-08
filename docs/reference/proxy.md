# Devflow Proxy

The Devflow proxy routes agent requests through a local relay.

## External Model Routing

External model routing is off by default. In the init wizard, only Advanced offers this feature. It is not a Recommended default. To turn it on from the command line, run `devflow proxy --enable`.

### Provider setup

1. If you want to use Codex, run `codex login`.
2. If you want to use Kimi, run `kimi login`.
3. If you want to use Gemini, sign in with `agy` on macOS. If Keychain asks for access, select **Allow**.
4. If you want to use Cursor, run `agent login`. If `agent` is missing, install the Cursor CLI first.

Codex needs no block. In `auto` mode, a supported routing check adds a block for Kimi, Gemini, or Cursor only with a known good sign-in.
If a check cannot verify a sign-in, it does not turn the provider on automatically.
`devflow proxy --status` can show `sign-in status unavailable`. The setup hint also shows this for an unchecked provider in `auto` mode without a block.

An automatic activation can send code to the provider if an agent already has a saved model for it.
Devflow keeps existing blocks when you sign out. It does not remove them during a refresh.

Use `devflow proxy --provider <id>` to see the mode and cached sign-in state. The IDs are `codex`, `kimi`, `gemini`, and `cursor`.

| Mode | Effect |
|---|---|
| `--on` | Save the on mode. With routing on, a supported check can add a block even if the provider is not signed in. |
| `--off` | Keep the provider out of the picker. With routing on, restore shipped agent models for that provider and keep saved choices. |
| `--auto` | Clear the saved mode. Use sign-in evidence for future additions. Keep any existing block. |

For Kimi, Gemini, and Cursor, `--off` also removes the provider block when the proxy is on.
If a supported relay uses that file, it stops new requests to that provider at the next accepted reload.
Requests in progress keep their current config. If the relay is old, restart it to apply the removal.
The command cannot always confirm that the relay uses that file. Enable applies a saved off mode before it starts the relay.
Refresh does not remove a block that you add by hand after `--off`.
Codex has no block to remove. Its `--off` changes Devflow agent choices, not the relay's Codex route.

Each route sends data to its vendor:

- For Codex, OpenAI receives the agent conversation and tool results.
- For Kimi, Moonshot AI receives the agent conversation and tool results.
- For Gemini, Google receives the agent conversation and tool results.
- For Cursor, Cursor receives the agent conversation and tool results.

### Cursor models and charges

Use `cursor:<model-id>` for a Cursor CLI model ID. Use `devflow agents --set` to save any valid Cursor ID, including IDs for paid models.
If the cache has a fresh base pool, `--set` marks a model outside that pool. The mark does not predict a charge.
The picker offers new Cursor choices only from the base pool in the catalog. A saved model can stay on its row.
An empty Cursor block (`"cursor": {}`) allows paid models.
Devflow does not set the relay's paid model policy.

### State and checks

`manifest.features.proxy` records the feature choice. `~/.devflow/proxy.json` records relay state. A fresh `~/.devflow/proxy-routing.json` contains only the port. Devflow keeps supported settings and omits unknown or retired keys from its writes.

Devflow updates the machine routing config under a shared lock with one atomic write. A read or parse error leaves the existing file unchanged. Devflow does not write through a symbolic link or replace it. If a linked config needs a change, replace the link with a regular file.

`--enable` checks the relay binary, port, and settings. It checks a live listener's health response before it adopts that listener. After it starts or adopts the relay, it checks the listener's identity again and requires a supported `doctor --json` result before it changes Claude Code settings. Provider sign-in states do not decide whether enable succeeds.

If relay start, the health check, or the settings update fails, Devflow sets `proxy.json` to disabled. It restores shipped agent models and keeps saved model assignments. It keeps the previously managed port and does not change `settings.json`. After a failed re-enable, run `devflow proxy --disable` to remove the previous routing settings.

If Devflow did not start the relay directly, the relay can stay up after a health check or settings update fails. Check the port from the failed attempt before you retry. If a rollback step fails, `--enable` reports the cause and still tries the other steps.

Devflow sets `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` in `settings.json` on enable. It refuses a foreign gateway URL. On disable, Devflow removes its hooks even if `proxy.json` does not exist. It removes managed environment values only if `proxy.json` exists. It deletes the URL only if it points to the local relay on the managed port. Devflow restores shipped agent models and keeps saved model assignments. It tries to stop the relay only if it can confirm its identity.

`devflow init` runs preflight but does not start the relay or run doctor. If preflight fails, init turns routing off and continues. If preflight succeeds and routing is on, the [ensure-proxy hook](hooks.md#external-model-routing-ensure-proxy) starts the relay at session start if needed. Enable and init no longer need a Codex sign-in.

### Routing config updates

A supported refresh can add Kimi, Gemini, or Cursor blocks and update `authFallbacks` and `hints.notEnabled`. It does not change existing provider blocks.
Only an `--off` action or enable with a saved off mode removes a Kimi, Gemini, or Cursor block.
The refresh does not write settings that need a relay restart.
Only the full setup in enable or init can write the routing port. The provider commands do not restart the relay.

Devflow checks a proposed config before it replaces the live file. It adds the setup hint only if the file has none.
Devflow replaces or removes a fallback value only if it still matches the value Devflow recorded. It keeps user changes and entries it does not own.

The relay checks the config when a request arrives, at most once per second. An idle relay checks on its next request.
An accepted reload applies to new requests. Requests in progress keep the config they received at the start.

| Keys that apply on reload | Effect |
|---|---|
| `modelRedirects`, `authFallbacks`, `hints.notEnabled` | Change model rules, sign-in fallbacks, and provider-off hints for Claude Code. |
| `providers.codex.aliases` | Change Codex aliases for Claude Code. |
| `providers.kimi`, `providers.gemini` | Change provider settings. Add a block to turn its route on or remove it to turn its route off. |
| `providers.together` | Change Together settings. Remove the block to restore defaults, not to turn off the route. |
| Presence of `providers.cursor`; `providers.cursor.allowPaidModels`, `providers.cursor.maxRunOutputTokens` | Turn the Cursor route on or off. Change its paid model policy or output token limit. |
| `limits.maxBufferedBodyBytes` | Change the request buffer limit for Claude Code. The Codex ingress keeps its start value. |

Restart the relay to apply changes to `port`, `logLevel`, `configVersion`, `accessProfiles`, `routes`, `anthropic`, `codexIngress`, or `limits.pingIntervalMs`.
Restart it for any `providers.codex` key other than `aliases`.
After the relay first starts Cursor, restart the relay to apply changes to other keys in that block.

### Agent model fallback

A supported check can restore the shipped Claude model in an agent file if the agent's provider is signed out or cannot renew its sign-in.
Devflow keeps the saved external choice. A later check can restore that choice when the provider is active and signed in.
If the current session already loaded the files, start a new session to use the new agent models.

Devflow can also write `authFallbacks` entries for recognized external models. Each entry names one Claude model for that external model.
Devflow selects the highest shipped default among agents with that saved model: Opus, then Sonnet, then Haiku.
If a Sonnet agent and an Opus agent share one external model, its entry names Opus. Each agent keeps its own shipped default.
Agent saves and resets do not update these entries. Run a supported refresh to update them.

With a supported relay, a request falls back to the Claude model in its `authFallbacks` entry if the provider has no sign-in.
The same rule applies if the sign-in has expired and cannot renew, or if the provider rejects it on the last attempt (401).
If the model has no fallback entry, the relay returns the error.
A 403 does not indicate a sign-in failure. The relay returns the same error and does not fall back.

### Provider sign-in status

`devflow proxy --status` checks the live listener and shows provider modes and cached sign-in states. The provider view uses both the config and the saved mode.
Run `devflow proxy --refresh-state` to request a fresh check while routing is on.

| Sign-in state | Meaning |
|---|---|
| Signed in | The sign-in is current or can renew. |
| Expired | The sign-in has expired and cannot renew. |
| Signed out | The provider has no sign-in. |
| Unknown | The relay could not determine the state. |
| Not checked | The relay skipped the provider under its check policy. |

Status marks old results as stale. If a check does not complete by the 30-second poll deadline, Devflow keeps the last result and marks it stale. If there is no result, status reports a pending check and unavailable sign-in status. No new check starts while that check still runs. Devflow never kills or wraps a command with a fixed timeout. A poll deadline that Devflow owns is not a command timeout.

The HUD shows a `Providers:` segment for providers that the snapshot marks as active. It marks a known sign-in problem in red. The full form also shows unknown (`?`) and unavailable states. A stale snapshot shows its age. On narrow terminals with a measured width, the segment shows only known problems and check status.

After an upgrade or a move of Node.js, run `devflow proxy --enable` or `devflow init` once to restore the background check. If the session asks you to restart external model routing, run `devflow proxy --disable`, then `devflow proxy --enable`.

## Code Mode

Code Mode needs a direct Claude Code session. It does not start while the Devflow proxy is on.

- To turn Code Mode on, first run `devflow proxy --disable`.
- If Code Mode is on, `devflow proxy --enable` refuses the change. First run `devflow flags --disable code-mode`.
- `devflow proxy --status` warns about the proxy and `disable-nonessential-traffic` only while Code Mode is on.
- If both Code Mode and the proxy are on after proxy preflight, `devflow init` warns and keeps both on.

See [Feature Flags](../cli-reference.md#feature-flags) for the other Code Mode blockers.
