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

New provider use needs a fresh, valid sign-in result and a relay at the pinned version or later. If a relay runs, Devflow must verify its identity. If no relay runs, the saved start path must match the installed relay.

The picker can offer a model before Devflow adds its provider block. The save requests a refresh if it needs the block. Only enable or refresh adds a block in auto mode. A refresh checks sign-in again before it adds a block or creates a fallback target.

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

Models with `included`, `included-quota`, or `subscription` billing are on by default and have no mark. The picker marks only `paid-only` choices as paid. For Cursor, a missing `billing` value counts as `paid-only`.

`devflow agents --set` shows a note if a fresh catalog marks the exact Cursor model line as paid. Price does not hide a choice or prevent a save. The relay decides whether to accept the request.

Devflow adds Cursor as `"cursor": {}` under `providers`. With this empty block, the relay refuses paid-only models. To permit them, set `allowPaidModels: true` in that block. Devflow keeps your setting.

### Known limits

- The pinned relay (0.15.1) reports `included` for Cursor `composer` and `grok`. The picker shows no paid mark for these models.
- On 0.15.1, the relay does not mark Cursor `opus`, `sonnet`, `haiku`, `fable`, `astra`, `carbon`, or `neon` as picker choices. Devflow follows those flags, so the picker does not offer Cursor / Opus. That relay release refuses `cursor:opus`. It needs a specific version and `allowPaidModels: true`.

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

### Agent model lines

The picker offers family names per provider. If a model has no family, the picker uses its ID. Only rows that the relay marks as selectable and routable appear. To pin a specific version, use a manual alias in the relay config. Devflow keeps a saved alias outside the catalog as-is, without a paid mark, and does not offer it as a choice.

When the proxy is on, the picker reads the current model list and sign-in state and checks the relay at open. This can update the catalog cache, but it does not change saved choices, sign-in state, or routing config.

The picker can offer no choice for the saved provider of a row. Then the row keeps its saved model line, and the model key does not change it. The model cell shows `(locked)`, and the line under the table gives the reason. If the live relay proves a version older than the pinned version, the reason is `<Provider> models are locked until the relay update.`. The relay update notice in the footer gives the next step. Otherwise the reason names the sign-in state of the provider. A model key press on a locked row shows the reason in yellow. The provider key still moves the row to another provider.

For a new external choice, the mapping and agent file hold `model: <modelLine>` and `provider: <id>`. Devflow validates the schema 4 `modelLine` and writes it verbatim. A missing or invalid line drops the row. Claude models have no `provider:` line. Claude Code sends the model line as-is and does not use the provider value for the request.

| Choice | Model line | Provider value |
|---|---|---|
| Cursor / Grok | `grok` | `cursor` |
| Claude / Opus | `opus` | None |
| Cursor / Opus, if the relay marks the row as selectable | `cursor:opus` | `cursor` |
| Codex / Astra | `astra` | `codex` |
| Gemini / Carbon or Neon | `carbon` or `neon` | `gemini` |
| Cursor copy of Astra, Carbon, or Neon, if selectable | `cursor:astra`, `cursor:carbon`, or `cursor:neon` | `cursor` |

A shared bare name goes to its native provider. The relay gives the Cursor copy a qualified line. The same qualified form lets Cursor use a Claude family without a change to the bare Claude name. See [Known limits](#known-limits) for the choices on 0.15.1.

A qualified model line must agree with its provider value. A bare external pair needs a fresh catalog for the current relay version. If a pair disagrees, Devflow uses the shipped default. If the catalog cannot prove it, Devflow leaves the agent file unchanged while the proxy is on. Devflow keeps either saved pair and does not use it for new routes, fallback rules, or route counts.

### Agent model fallback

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

Use a provider prefix for the target in the file. The `--fallback` option of `devflow agents --set` accepts bare or qualified names. If a provider needs a block, add it before you use that provider in a user rule.

Do not use `devflow-` at the start of a user rule name. Devflow owns those keys and replaces user entries with that prefix. Full uninstall deletes `proxy-routing.json` and all its user rules. To keep them, save a copy first.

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

The HUD can show a separate [held-agents row](#held-external-agents) even without a provider snapshot.

### Restart after an upgrade

If the live relay supports handover, the background refresh hands the port to the new version. Open requests can finish on the old relay. Devflow sends no stop signal.

A relay below 0.15.0 has no handover, and a stop cuts the requests that are open. So Devflow swaps this relay by itself, but only when the relay is idle. The swap has two phases.

**Phase A: wait.** Session start starts the background refresh with a swap request. `devflow init` does the same, but only when a swap is due. The refresh records a `waiting` claim and holds no lock while it waits. Every 5 seconds it counts the established inbound connections of the relay PID with `lsof`. Three counts in a row with no connection mean that the relay is idle. A count that takes too long counts as busy. If the relay stops or another relay takes its place during the wait, Devflow gives the claim back and records nothing. The wait lasts at most 10 minutes. After that, Devflow records `busy`. It tries again at the first session start that is at least 1 hour later. A save in the agent picker never starts this wait.

**Phase B: swap.** The refresh takes the update lock and the spawn lock. It checks again that the relay is the one that it checked in phase A. It counts once more. Then it reserves the version pair and stops that relay only. Then it starts the installed relay on the same port. If the start fails, it tries once more. It checks the identity of the new relay and saves the new PID. If a new relay answers late, Devflow still saves its PID. The provider refresh that follows sees the new relay.

For about 1 to 2 seconds, new connections are refused. Claude Code retries a refused connection. A request that starts in the few milliseconds between the last count and the stop gets a reset. Claude Code retries a reset too.

Each version pair gets one attempt. Any doubt before the stop leaves the old relay running. If `lsof` is missing or fails, Devflow does not swap and records `lsof-unavailable`. If the start fails after the stop, the relay hook starts the installed relay at the next session.

When no agents are held and the update waits, the picker and session start show `The relay update waits for an idle moment.` If the automatic update fails, they show `The relay update failed: <reason>. Run devflow proxy --status.`

`devflow proxy --status` does not show the held count. It shows the same wait text for a recorded wait. For a recorded failure, it shows the reason and the restart commands.

Devflow does not swap a relay without proof of identity or a relay below 0.14. It does not swap a relay with a different route config or a different saved binary path. These relays and a relay after a failed swap need a manual restart. Devflow clears a failed restart notice after it verifies that its own relay runs the installed version. The hook gives its own minimum-version notice only if it cannot verify the session-start entry.

#### Held external agents

An old live relay does not route requests to external models. Devflow counts saved external model choices for agents whose provider mode is `on` or `auto`. The count includes choices for providers that need sign-in. It does not change agent models or routes.

If session start launches an automatic relay update, it omits the notice. An active update reservation also suppresses the notice. If the update must wait or cannot start, Devflow shows the applicable notice below.

| Case | Session start and `devflow agents` footer | Status line |
|---|---|---|
| The live relay holds agents, and the installed version meets the requirement | The held count, the versions, the warning and both commands. | The full row if it fits the measured width. Otherwise, the compact row. |
| The live relay holds agents, and the installed version is absent, invalid, or too old | `External agents held: 2 (relay 0.14.0; need 0.15.1 or newer).` | `2 held: 0.14.0; need 0.15.1 or newer.` at every width. |
| No agents are held | No held-agent text. The usual relay update notices still apply. | No held-agents row. |

If Devflow cannot confirm the live version, it shows `older relay` instead of the version. If the count is at least 999, Devflow shows `999 or more`.

Here is the full notice at session start. The footer puts the same text on separate rows. If the footer has too little space, it shows only the count line from the notice.

> External agents held: 2 (relay 0.14.0; need 0.15.1 or newer). This step affects all Claude Code sessions on this computer. Replies in progress stop. New requests fail until the second command succeeds. If devflow did not start the relay, stop it first. Restart external model routing: devflow proxy --disable, then devflow proxy --enable.

If Devflow has a reason for a failed swap, the notice and footer put `The relay update failed: <reason>.` before the held text.

- Full status-line row: `2 held: 0.14.0; need 0.15.1 or newer. All sessions: devflow proxy --disable, then devflow proxy --enable.`
- Compact status-line row: `2 held: see devflow agents.`

Devflow hides the row if the proxy is off or the record is more than six hours old. The row also requires a live process with a PID that matches `proxy.pid`. A change to the model choices can take until the next session start to appear in the row.

#### Manual restart

Before a manual restart, read the warning in the notice. It also applies if `devflow proxy --status` gives the restart commands. If Devflow did not start the relay, stop it first. If the installed relay is absent, invalid, or too old, the notice gives no commands.

If the installed relay meets the version requirement, run the commands in this order:

1. Run `devflow proxy --disable`.
2. Run `devflow proxy --enable`.

Disable removes the held-agent record. After enable succeeds with a supported relay, the held-agent notice and row go away. Devflow restores eligible saved models for signed-in providers. For a bare model name with a saved provider, Devflow needs a fresh catalog for the live relay version.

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
