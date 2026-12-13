# Devflow Proxy

The Devflow proxy routes agent requests through a local relay.

## External Model Routing

External model routing is off by default. In the init wizard, only Advanced offers this feature. It is not a Recommended default. To turn it on from the command line, run `devflow proxy --enable`.

### Provider setup

1. If you want to use Codex, run `codex login`.
2. If you want to use Kimi, run `kimi login`.
3. If you want to use Gemini, sign in with `agy` on macOS. If Keychain asks for access, select **Allow**.
4. If you want to use Cursor, run `agent login`. If `agent` is missing, install the Cursor CLI first.

Sign in to the provider and turn on the proxy. In `auto` mode, you do not need a provider switch or a config edit.
On enable or refresh, Devflow adds missing blocks for Kimi, Gemini, and Cursor when a supported check confirms sign-in. Codex needs no block.
Gemini follows this rule too. Check Google's terms for your account before you use Gemini through Devflow.

New provider use needs a fresh, valid sign-in result and a relay at the pinned version or later. This applies to new picker choices, routes in agent files, fallback targets, and provider blocks. The picker and agent routes also need a live relay that Devflow can identify. If no relay runs, a check can add a block only if the saved start path matches the installed relay.

A signed-out, expired, unknown, unchecked, stale, or invalid result does not permit new use. This rule also applies in `on` mode. The setup hint gives the `--on` command only when the provider mode is `off`.

An automatic activation can send code to the provider if an agent already has a saved model for it.
A sign-in change does not remove a block or change an installed agent route or its enabled named fallback rule.

Use `devflow proxy --provider <id>` to see the mode and cached sign-in state. The IDs are `codex`, `kimi`, `gemini`, and `cursor`.

| Mode | Effect |
|---|---|
| `--on` | Save the on mode. A new route still needs a check that confirms sign-in. |
| `--off` | Keep the provider out of the picker. With routing on, restore shipped agent models for that provider and keep saved choices. |
| `--auto` | Clear the saved mode. Use sign-in results for future additions. Keep any existing block. |

When the proxy is on, `--off` removes the Kimi, Gemini, or Cursor provider block. It also retires Devflow rules that name the provider as a fallback target. If a supported relay uses that file, it stops new requests to that provider at the next accepted reload. Requests in progress keep their current config. If the relay is old, restart it to apply the removal.

Codex has no block to remove. Its `--off` changes Devflow agent choices and retires matching Devflow rules, but it does not remove the relay's Codex route. Devflow keeps saved agent choices and reports the number of rules it turned off, if any.

If an enabled user rule uses that provider, `--off` exits with code 1 before it changes the mode or config. Remove or disable that rule. Then run the command again. If enable finds a saved off mode and an enabled user rule that needs the block, it keeps the block and warns. It still retires matching Devflow rules.

The command cannot always confirm that the relay uses the new config. Enable applies a saved off mode before it starts the relay. A refresh does not remove a block that you add by hand after `--off`. The saved off mode still prevents a Devflow fallback to that provider.

Each route sends data to its vendor:

- For Codex, OpenAI receives the agent conversation and tool results.
- For Kimi, Moonshot AI receives the agent conversation and tool results.
- For Gemini, Google receives the agent conversation and tool results.
- For Cursor, Cursor receives the agent conversation and tool results.

### Cursor models and charges

Use `cursor:<model-id>` for a Cursor CLI model ID. Use `devflow agents --set` to save any valid Cursor ID, including IDs for paid models.
If a fresh catalog marks the exact Cursor model line as paid-only, `--set` shows a note. Missing billing counts as paid-only.
The picker uses the family rows that the relay marks as selectable. A saved model can stay on its row.
The pinned relay lists `composer` and `grok` as selectable Cursor families. It does not list `cursor:opus` as selectable.
Devflow adds Cursor as `"cursor": {}` under `providers`. With this empty block, the relay refuses paid-only models.
To use a paid model, set `allowPaidModels: true` and select a specific version or CLI ID. Devflow keeps your setting.

### State and checks

`manifest.features.proxy` records the feature choice. `~/.devflow/proxy.json` records relay state. A fresh `~/.devflow/proxy-routing.json` contains only the port. Devflow keeps supported settings and omits unknown or retired keys from its writes.

Devflow updates the machine routing config under a shared lock with one atomic write. A read or parse error leaves the existing file unchanged. Devflow does not write through a symbolic link or replace it. If a linked config needs a change, replace the link with a regular file.

`--enable` checks the relay binary, port, and settings. It checks a live listener's health response before it adopts that listener. After it starts or adopts the relay, it checks the listener's identity again and requires a supported `doctor --json` result before it changes Claude Code settings. Provider sign-in states do not decide whether enable succeeds.

If relay start, the health check, or the settings update fails, Devflow sets `proxy.json` to disabled. It restores shipped agent models and keeps saved model assignments. It keeps the previously managed port and does not change `settings.json`. After a failed re-enable, run `devflow proxy --disable` to remove the previous routing settings.

If Devflow did not start the relay directly, the relay can stay up after a health check or settings update fails. Check the port from the failed attempt before you retry. If a rollback step fails, `--enable` reports the cause and still tries the other steps.

Devflow sets `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` in `settings.json` on enable. It refuses a foreign gateway URL. On disable, Devflow removes its hooks even if `proxy.json` does not exist. It removes managed environment values only if `proxy.json` exists. It deletes the URL only if it points to the local relay on the managed port. Devflow restores shipped agent models and keeps saved model assignments. It tries to stop only a relay that it can verify as its own.

After a late handover, a relay can answer on the port with a PID that differs from the saved PID. In this case, `--disable` and `--status` show the port and, if available, the PID. They say that Devflow did not start the relay and leave it up.

`devflow init` runs preflight but does not start the relay or run doctor. If preflight fails, init turns routing off and continues. If preflight succeeds and routing is on, the [ensure-proxy hook](hooks.md#external-model-routing-ensure-proxy) starts the relay at session start if needed. Enable and init no longer need a Codex sign-in.

### Routing config updates

A supported refresh can add Kimi, Gemini, or Cursor blocks and update `authFallbacks`, `hints.notEnabled`, and Devflow keys in `modelRedirects`. It does not change existing provider blocks. Only `--off` or enable with a saved off mode can remove a block. Only the full setup in enable or init can write the routing port.

Devflow checks a proposed config before it replaces the live file. The check must still confirm sign-in for each new block and fallback target. The standard setup hint says that the provider turns on after a check confirms sign-in. Devflow keeps your own hint. It replaces or removes an `authFallbacks` value only if it still matches the value Devflow recorded.

Enable and init keep user rules in `modelRedirects` and retire Devflow rules. The next supported refresh can enable valid rules. If a config check fails with a config error, enable can check one repair that changes only Devflow rules. A refresh with enabled Devflow rules can also try this repair. If the repair passes, agents use their Claude primary until a later refresh. Devflow does not change user rules to fix an error.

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

A saved external pair has a `model` and a `provider`. Devflow writes the same model line and provider to the agent file. Claude models have no provider line.
A qualified model line, such as `cursor:opus`, must name the same provider as the `provider` value.
A bare external pair, such as `grok` with `cursor`, needs a fresh catalog for the current relay version.
If a pair disagrees, Devflow uses the shipped default. If Devflow cannot prove ownership, it leaves the agent file unchanged while the proxy is on.
In both cases Devflow keeps the saved pair and does not use it to make fallback rules.

Sign-out, expiry, or loss of a sign-in result alone does not replace an installed external model with the shipped Claude model. Devflow keeps the saved choice too. If the proxy or provider is off, Devflow uses the shipped model and keeps the saved choice. If the current session already loaded the files, start a new session after a change to use the new agent models.

Devflow can also write `authFallbacks` entries for recognized external models. Each entry names one Claude model for that external model.
Devflow selects the highest shipped default among agents with that saved model: Opus, then Sonnet, then Haiku.
If a Sonnet agent and an Opus agent share one external model, its entry names Opus. Each agent keeps its own shipped default.
Agent saves and resets do not update these entries. Run a supported refresh to update them.

If the sign-in is absent or has expired, the relay returns an error. The error names the provider and its sign-in command. The relay does not switch providers.
A final 401 from Codex, Kimi, or Gemini can switch to the Claude model in a matching `authFallbacks` entry. The relay does not switch on a Cursor failure or a 403.

### Named fallback rules

A named rule starts with a Claude primary and can send the full request to Codex or Kimi. A new target needs `on` or `auto` mode, fresh sign-in evidence, and a capable relay. Kimi also needs its provider block. Devflow keeps an enabled rule and its existing agent routes on a sign-in change. The relay skips a signed-out target. If no fallback can answer, the agent gets the Claude error. The default trigger is `limit`.

After a clear, reset, or change to the rule inputs, the refresh retires the old rule with `enabled: false`. The old name then sends requests only to Claude. This lets sessions that still use that name continue. A retired rule uses one of the 16 slots that Devflow and user rules share. To free a slot, Devflow can delete a retired rule that no installed agent file names.

`devflow proxy --status` counts agents with saved fallbacks, enabled Devflow rules, and valid user rules only if all their targets are authorized. It can still report errors in the routing file. It does not run a routing check.

| Devflow fallback rules | Meaning |
|---|---|
| `live` | A verified listener reports the same enabled Devflow rule names and Claude model IDs as the routing file. |
| `awaiting reload` | A verified listener reports a different set of enabled Devflow rules or Claude model IDs. |
| `not confirmed` | Devflow cannot confirm a supported listener or compare its rule state with the file. |

#### Add a user rule by hand

Devflow has no CLI option to set a main-session rule. To add a fallback for the `sonnet` session model, add this `sonnet` entry to `modelRedirects` in `~/.devflow/proxy-routing.json`. Keep your other config entries.

```json
{
  "modelRedirects": {
    "sonnet": {
      "primary": "anthropic",
      "fallbacks": [{ "target": "codex:sol" }],
      "triggers": ["limit"]
    }
  }
}
```

The target in the file needs a provider prefix. In contrast, `devflow agents --set` takes bare fallback names. For a user rule, the provider block must exist if the provider needs one. Do not use `devflow-` at the start of a user rule name. Devflow owns those keys and replaces user entries with that prefix. Full uninstall deletes `proxy-routing.json` and all its user rules. Save a copy first if you want to keep them.

### Provider sign-in status

`devflow proxy --status` checks the live listener. For each provider it shows the mode, provision, authorization, and cached sign-in state with its age. Provision means the block exists. Codex shows `provisioned not required`. `routing on` means the route is set up and the saved view authorizes new use. This is not proof that a request will succeed.
Run `devflow proxy --refresh-state` to request a fresh sign-in check while routing is on.

| Sign-in state | Meaning |
|---|---|
| Signed in | The sign-in is current or can renew. |
| Expired | The sign-in has expired and cannot renew. |
| Signed out | The provider has no sign-in. |
| Unknown | The relay could not determine the state. |
| Not checked | The relay skipped the provider under its check policy. |

Status marks results past the age limit as stale. If a check does not complete by the 30-second poll deadline, Devflow keeps the last result and reports a pending check. If there is no result, status also reports that sign-in status is unavailable. No new sign-in check starts while that check still runs.

The HUD shows a `Providers:` segment for providers that the snapshot marks as active. It marks a known sign-in problem in red. The full form also shows unknown (`?`) and unavailable states. A stale snapshot shows its age. On narrow terminals with a measured width, the segment shows only known problems and check status.

### Restart after an upgrade

If the live relay supports handover, the background refresh hands the port to the new version. Open requests can finish on the old relay. Devflow sends no stop signal.

A relay at 0.14 needs one manual restart after the upgrade. If Devflow cannot start or verify a handover, session start or the picker gives one restart notice. Devflow clears a failed restart notice after it verifies that its own relay runs the installed version. The hook gives its own minimum-version notice only if it cannot verify the session-start entry.

1. Run `devflow proxy --disable`.
2. Run `devflow proxy --enable`.

After a move of Node.js, run `devflow proxy --enable` or `devflow init` once to restore the background check.

### Model catalog cache

The external catalog uses schema 4. Devflow keeps the relay's model line and ignores user alias fields.

Catalog commands run from Devflow's private cache folder, `~/.devflow/cache/models`. Before a catalog cache read, Devflow checks that folder and its parent. It refuses symbolic links, other file types, and folders that another user owns.
For a folder you own that is not a link, Devflow corrects a wider mode to `0700` and checks the folder again. If a check fails, Devflow skips the cache. If discovery finds the error, it writes one line to the proxy log.

## Code Mode

Code Mode needs a direct Claude Code session. It does not start while the Devflow proxy is on.

- To turn Code Mode on, first run `devflow proxy --disable`.
- If Code Mode is on, `devflow proxy --enable` refuses the change. First run `devflow flags --disable code-mode`.
- `devflow proxy --status` warns about the proxy and `disable-nonessential-traffic` only while Code Mode is on.
- If both Code Mode and the proxy are on after proxy preflight, `devflow init` warns and keeps both on.

See [Feature Flags](../cli-reference.md#feature-flags) for the other Code Mode blockers.
