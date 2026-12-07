# Devflow Proxy

The Devflow proxy routes agent requests through a local relay.

## External Model Routing

External model routing is off by default. In the init wizard, only Advanced offers this feature. It is not a Recommended default. To turn it on from the command line, run `devflow proxy --enable`.

### Provider setup

1. Sign in to each provider you want to use:
   - Codex: Run `codex login`.
   - Kimi: Run `kimi login`.
   - Gemini: Sign in with `agy` on macOS. The relay uses this sign-in from Keychain. If Keychain asks for access, select **Allow**. Google terms do not permit third-party tools to use the Gemini subscription sign-in.
   - Cursor: Install the Cursor CLI. Run `agent login`.
2. Add `"kimi": {}`, `"gemini": {}`, or `"cursor": {}` under `providers` in `~/.devflow/proxy-routing.json`. Include only the optional providers you want to use. If the file does not exist, create it with a `providers` object.
3. If the relay already runs, run `devflow proxy --disable`.
4. Run `devflow proxy --enable`.
5. Start a new Claude Code session.

`devflow agents` and `devflow proxy --status` name each optional provider that is off. The hints give the sign-in command, the block to add, and the relay restart. A provider is off when `providers` has no object for it, or when the file is absent or invalid. The `devflow agents` picker shows the provider after the bare model name if the label fits, for example `k3 (Kimi)`. A `cursor:` name carries its provider.

Each route sends data to its vendor:

- For Codex, OpenAI receives the agent conversation and tool results.
- For Kimi, Moonshot AI receives the agent conversation and tool results.
- For Gemini, Google receives the agent conversation and tool results.
- For Cursor, Cursor receives the agent conversation and tool results.

### Cursor models and charges

Use `cursor:<model-id>` for a Cursor CLI model ID. Run `devflow proxy --status` to see the cached free pool if the Cursor provider has a block. `devflow agents --set` treats IDs outside this pool as potentially paid. If the pool is unknown, it treats all Cursor IDs as potentially paid.

To save a potentially paid ID, pass `--allow-paid` to `devflow agents --set`. This flag applies only to that command. The relay default for `providers.cursor.allowPaidModels` is `true`. An empty Cursor block (`"cursor": {}`) allows paid models. If you set `providers.cursor.allowPaidModels` to `false`, the relay refuses models outside its base pool. Devflow keeps your value and sets no paid policy in the config.

### State and checks

`manifest.features.proxy` records the feature choice. `~/.devflow/proxy.json` records relay state. A fresh `~/.devflow/proxy-routing.json` contains only the port. Devflow keeps supported settings and omits unknown or retired keys from its writes.

Devflow updates the machine routing config under a shared lock with one atomic write. A read or parse error leaves the existing file unchanged. Devflow does not write through a symbolic link or replace it. If a linked config needs a change, replace the link with a regular file.

`--enable` checks the relay binary, port, and settings. It checks a live listener's health response before it adopts that listener. After it starts or adopts the relay, it checks the listener's identity again and requires a supported `doctor --json` result before it changes Claude Code settings. Provider sign-in states do not decide whether enable succeeds.

If relay start, the health check, or the settings update fails, Devflow sets `proxy.json` to disabled. It restores shipped agent models and keeps saved model assignments. It keeps the previously managed port and does not change `settings.json`. After a failed re-enable, run `devflow proxy --disable` to remove the previous routing settings.

If Devflow did not start the relay directly, the relay can stay up after a health check or settings update fails. Check the port from the failed attempt before you retry. If a rollback step fails, `--enable` reports the cause and still tries the other steps.

Devflow sets `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` in `settings.json` on enable. It refuses a foreign gateway URL. On disable, Devflow removes its hooks even if `proxy.json` does not exist. It removes managed environment values only if `proxy.json` exists. It deletes the URL only if it points to the local relay on the managed port. Devflow restores shipped agent models and keeps saved model assignments. It tries to stop the relay only if it can confirm its identity.

`devflow init` runs preflight but does not start the relay or run doctor. If preflight fails, init turns routing off and continues. If preflight succeeds and routing is on, the [ensure-proxy hook](hooks.md#external-model-routing-ensure-proxy) starts the relay at session start if needed. Enable and init no longer need a Codex sign-in.

### Provider sign-in status

`devflow proxy --status` checks the live listener and shows cached sign-in states. Routing on or off comes from the config, not the sign-in state. Run `devflow proxy --refresh-state` to request a fresh sign-in check while routing is on.

| Sign-in state | Meaning |
|---|---|
| Signed in | The sign-in is current or can renew. |
| Expired | The sign-in has expired and cannot renew. |
| Signed out | The provider has no sign-in. |
| Unknown | The relay could not determine the state. |
| Not checked | The relay skipped the provider under its check policy. |

Status marks old results as stale. If a check does not complete by the poll deadline, Devflow keeps the last result and marks it stale. If there is no result, status reports a pending check and unavailable sign-in status. No new check starts while that check still runs. Devflow never kills or wraps a command with a fixed timeout. A poll deadline that Devflow owns is not a command timeout.

The HUD shows a `Providers:` segment for providers that the snapshot marks as active. It marks a known sign-in problem in red. The full form also shows unknown (`?`) and unavailable states. A stale snapshot shows its age. On narrow terminals with a measured width, the segment shows only known problems and check status.

After an upgrade or a move of Node.js, run `devflow proxy --enable` or `devflow init` once to restore the background check. If the session asks you to restart external model routing, run `devflow proxy --disable`, then `devflow proxy --enable`.

## Code Mode

Code Mode needs a direct Claude Code session. It does not start while the Devflow proxy is on.

- To turn Code Mode on, first run `devflow proxy --disable`.
- If Code Mode is on, `devflow proxy --enable` refuses the change. First run `devflow flags --disable code-mode`.
- `devflow proxy --status` warns about the proxy and `disable-nonessential-traffic` only while Code Mode is on.
- If both Code Mode and the proxy are on after proxy preflight, `devflow init` warns and keeps both on.

See [Feature Flags](../cli-reference.md#feature-flags) for the other Code Mode blockers.
