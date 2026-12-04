# Devflow Proxy

The Devflow proxy routes agent requests through a local relay.

## External Model Routing

External model routing is off by default. In the init wizard, only Advanced offers this feature. It is not a Recommended default. To turn it on from the command line, run `devflow proxy --enable`.

### Provider setup

1. Sign in to Codex with `codex login`, even if you plan to use a different provider.
2. Sign in to each optional provider before you add its block:
   - Kimi: Run `kimi login`.
   - Gemini: Sign in with `agy` on macOS. The routing runtime reads this sign-in from Keychain. If Keychain asks for access, select **Allow**. Google terms do not permit third-party tools to use the Gemini subscription sign-in.
   - Cursor: Install the Cursor CLI. Run `agent login`.
3. Add `"kimi": {}`, `"gemini": {}`, or `"cursor": {}` under `providers` in `~/.devflow/proxy-routing.json`. Include only the providers you want to use. If the file does not exist, create it with a `providers` object.
4. Run `devflow proxy --disable`.
5. Run `devflow proxy --enable`.
6. Start a new Claude Code session.

`devflow agents` and `devflow proxy --status` name each optional provider that is off, with the sign-in command, the block to add, and the relay restart. A provider is off when `providers` has no object for it, or when the file is missing or is not valid JSON. When `devflow agents --set` saves a model of an off provider, its warning also gives the restart. The relay reads the routing config only when it starts. The `devflow agents` picker shows the provider after the bare external model name that a row selects, for example `k3 (Kimi)`, if the label fits in the column. A `cursor:` name carries its provider.

A provider block without a valid sign-in can make `--enable` fail. Each route sends data to its vendor:

- For Codex, OpenAI receives the agent conversation and tool results.
- For Kimi, Moonshot AI receives the agent conversation and tool results.
- For Gemini, Google receives the agent conversation and tool results.
- For Cursor, Cursor receives the agent conversation and tool results.

### Cursor models and charges

Use `cursor:<model-id>` for a Cursor CLI model ID. Run `devflow proxy --status` to see the cached free pool if the Cursor provider has a block. `devflow agents --set` treats IDs outside this pool as potentially paid. If the pool is unknown, it treats all Cursor IDs as potentially paid.

To save a potentially paid ID, pass `--allow-paid` to `devflow agents --set`. This flag applies only to that command. To let the relay use a paid ID, set `providers.cursor.allowPaidModels` to `true` in `~/.devflow/proxy-routing.json`. Devflow reads that key but does not set it for you. The routing runtime enforces its own pool and refuses IDs outside it unless this key is `true`.

### State and checks

`manifest.features.proxy` records the feature choice. `~/.devflow/proxy.json` records relay state. A fresh `~/.devflow/proxy-routing.json` contains only the port. Devflow keeps user values for `logLevel`, `anthropic`, `providers`, and `limits`, except for legacy keys.

The 0.12.0 routing runtime rejects unknown top-level keys and registered legacy keys. Devflow removes them before it writes the config. These legacy keys are `anthropic.streamIdleTimeoutMs` and the `limits` keys `connectTimeoutMs`, `maxConcurrentRequests`, `maxBodyBytes`, `maxUpstreamSockets`, `streamIdleTimeoutMs`, `requestTimeoutMs`, and `maxSseEventBytes`.

`--enable` checks the relay binary, Codex sign-in, port, and settings. It starts or adopts the relay, then runs the health check. The check also reads `.claude/agents` in the current directory. A project agent that requires a provider without valid credentials can make `--enable` fail. If the check fails, see `~/.devflow/logs/proxy.log`. Sign in to the provider, remove its block if you do not need it, or select a different model for the agent.

If relay start, the health check, or the settings update fails, Devflow sets `proxy.json` to disabled. It restores shipped agent models and keeps saved model assignments. It keeps the previously managed port and does not change `settings.json`. After a failed re-enable, run `devflow proxy --disable` to remove the previous routing settings.

If Devflow did not start the relay directly, the relay can stay up after a health check or settings update fails. Check the port from the failed attempt before you retry. If a rollback step fails, `--enable` reports the cause and still tries the other steps.

Devflow sets `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` in `settings.json` on enable. It refuses a foreign gateway URL. On disable, Devflow removes its hooks even if `proxy.json` does not exist. It removes managed environment values only if `proxy.json` exists. It deletes the URL only if it points to the local relay on the managed port. Devflow restores shipped agent models and keeps saved model assignments. It tries to stop the relay only if it can confirm its identity.

`devflow init` runs preflight but does not start the relay or run its health check. If preflight fails, init turns routing off and continues. If preflight succeeds and routing is on, the `ensure-proxy` hook starts the relay at session start. The hook checks for a replacement binary if the saved binary path does not work.

## Code Mode

Code Mode needs a direct Claude Code session. It does not start while the Devflow proxy is on.

- To turn Code Mode on, first run `devflow proxy --disable`.
- If Code Mode is on, `devflow proxy --enable` refuses the change. First run `devflow flags --disable code-mode`.
- `devflow proxy --status` warns about the proxy and `disable-nonessential-traffic` only while Code Mode is on.
- If both Code Mode and the proxy are on after proxy preflight, `devflow init` warns and keeps both on.

See [Feature Flags](../cli-reference.md#feature-flags) for the other Code Mode blockers.
