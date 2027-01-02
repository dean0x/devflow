# Devflow Proxy

The Devflow proxy routes agent requests through a local relay.

## External Model Routing

External model routing is off by default and needs macOS or Linux. In a terminal, init asks about it when you say No to the recommended settings, when the setting is new for your install, or when you run `init --customize`. The recommended settings leave it off. To turn it on from the command line, run `devflow proxy --enable`.

### Provider setup

1. If you want to use Codex, run `codex login`.
2. If you want to use Kimi, run `kimi login`.
3. If you want to use Grok, install Grok Build, start `grok`, and sign in.
4. If you want to use Antigravity, sign in to the Antigravity CLI.
5. If you want to use Devin, run `devin auth login`.
6. If you want to use GLM, store your key. See [Grok, Antigravity, Devin and GLM](#grok-antigravity-devin-and-glm).

Sign in to the provider and turn on the proxy. In `auto` mode, you do not need a provider switch or a config edit.
On enable or refresh, Devflow adds each missing provider block when a supported check proves that you can use the provider. Codex needs no block.
The relay no longer has a Gemini route, so Devflow does not offer Gemini. See [Removed Gemini route](#removed-gemini-route).
The relay no longer has a Cursor route, so Devflow does not offer Composer or a Cursor model. See [Removed Cursor route](#removed-cursor-route).

New provider use needs a fresh, valid check result and a relay at the pinned version or later. If a relay runs, Devflow must verify its identity. If no relay runs, the saved start path must match the installed relay.

The picker can offer a model before Devflow adds its provider block. The save requests a refresh if it needs the block. Only enable or refresh adds a block in auto mode. A refresh checks sign-in again before it adds a block or creates a fallback target.

A signed-out, expired, unknown, unchecked, stale, or invalid result does not permit new use. This rule also applies in `on` mode. The setup hint gives the `--on` command only when the provider mode is `off`.

An automatic activation can send code to the provider if an agent already has a saved model for it.
A sign-in change does not remove a block or change an installed agent route or its enabled named fallback rule.

Use `devflow proxy --provider <id>` to see the mode and cached sign-in state. The IDs are `codex`, `kimi`, `grok`, `agy`, `devin`, and `zai`.

| Mode | Effect |
|---|---|
| `--on` | Save the on mode. A new route still needs a check that proves that you can use the provider. |
| `--off` | Keep the provider out of the picker. With routing on, restore shipped agent models for that provider and keep saved choices. |
| `--auto` | Clear the saved mode. Use check results for future additions. Keep any existing block. |

For `grok`, `agy`, `devin`, and `zai`, these commands change the routing config in more cases. See [Off, on, and auto](#off-on-and-auto).

When the proxy is on, `--off` removes the Kimi provider block. It also retires Devflow rules that name the provider as a fallback target. If a supported relay uses that file, it applies the removal at the next accepted reload. Requests in progress keep their current config. If the relay is old, restart it to apply the removal. If the relay refuses the config, `--off` says that the provider is still on and exits with code 1.

Without the block, the relay can still accept a direct request for Kimi while you are signed in. Such a request can come from your own agent or from an open session.

Codex has no block to remove. Its `--off` changes Devflow agent choices and retires matching Devflow rules, but it does not remove the relay's Codex route. Devflow keeps saved agent choices and reports the number of rules it turned off, if any.

If Devflow cannot prove the model provider of an agent, `--off` leaves the model in that agent file and names the agent. That agent can still use the provider. For each named agent, run `devflow agents --set <agent> --model default`. This clears the saved model. Then start a new session. If Devflow has no default for an agent, check the model in its agent file.

If an enabled user rule uses that provider, `--off` exits with code 1 before it changes the mode or config. Remove or disable that rule. Then run the command again. If enable finds a saved off mode and an enabled user rule that needs the block, it keeps the block and warns. It still retires matching Devflow rules.

The command cannot always confirm that the relay uses the new config. Enable applies a saved off mode before it starts the relay. A refresh does not remove a block that you add by hand after `--off`. The saved off mode still prevents a Devflow fallback to that provider.

Each route sends data to its vendor:

- For Codex, OpenAI receives the agent conversation, tool results, and pictures. This includes pictures from earlier turns.
- For Kimi, Moonshot AI receives the agent conversation, tool results, and pictures.
- For Grok, SpaceXSI receives the agent conversation and tool results. The route refuses pictures.
- For Antigravity, Google receives the agent conversation and tool results. The route refuses pictures.
- For Devin, Cognition receives the agent conversation and tool results. The route refuses pictures.
- For GLM, Z.ai receives the agent conversation, tool results, and pictures.

Each fallback provider that the relay tries receives the full request with its pictures.

To stop pictures to OpenAI for Devflow agents and fallbacks, run `devflow proxy --provider codex --off`. Then start a new session. This command also stops all other Codex use by these agents. It does not change your own agents and rules. No setting stops only the pictures.

<a id="antigravity-devin-and-glm"></a>

### Grok, Antigravity, Devin and GLM

These four providers are experimental. Devflow offers one only when its check gives this proof:

| Provider | ID | Proof | Sign-in or key |
|---|---|---|---|
| Grok | `grok` | The program is installed. | Start `grok` and sign in. |
| Antigravity | `agy` | The program is installed. | Sign in to the Antigravity CLI. |
| Devin | `devin` | The program is installed and signed in. | Run `devin auth login`. |
| GLM | `zai` | A key is in the macOS Keychain. | See [GLM key](#glm-key). |

Devflow does not check the Grok or Antigravity sign-in. The first request shows if it is missing.

Grok needs Grok Build 2.0.25 or later in major version 2. The route takes no pictures, documents or effort levels. Grok keeps its chats in `~/.grok/sessions`.

These providers give no session-start notice. Status and setup show one only if it has its proof, a routing block, or a saved mode, or if your command names it.

These providers have no automatic return to Claude after a sign-out. A sign-in fallback or a named fallback rule cannot start from their models, and cannot use them.

Devflow gives its relay only a few environment variables. It does not pass `XDG_DATA_HOME`. Thus Devflow can miss a Devin sign-in in a data folder that you moved with that variable.

#### GLM key

GLM needs your own key in the macOS Keychain, so Devflow offers GLM only on macOS. A key in an environment variable does not reach the Devflow relay.

To store a Z.ai Coding Plan key, run `npx subswitch@0.19.0 login zai` in a terminal. The plan terms do not name this kind of relay, so Z.ai can restrict your plan benefits or ban your account. The command shows this risk and asks you to accept it. It also writes a config file of its own, which Devflow does not read.

With routing on, Devflow finds the key when you start a new session. To check at once, run `devflow proxy --refresh-state`. A relay that runs keeps the key that it read. After you change the key, run `devflow proxy --disable`, then `devflow proxy --enable`.

#### Off, on, and auto

| Command | Grok, Antigravity and Devin | GLM |
|---|---|---|
| `--off` | Write `enabled: false` into the provider block, and add the block if necessary. Keep your other settings. | Remove the block with its settings. |
| `--on` or `--auto` | Remove `enabled: false`. Remove the block if it is then empty. | The same. |

These commands change `~/.devflow/proxy-routing.json` also while routing is off, if the file exists. If it does not exist, Devflow saves the mode. A refresh and `--off` never create the file. A relay that runs keeps its last config while the file does not exist. Enable and init write each saved off before the relay starts. If a write fails, routing does not start. If `--off` cannot write the file, it says that the provider is still on and exits with code 1.

After `--off`, the relay refuses new requests for that provider, also direct requests. A program that already runs can stay for a short time.

A running relay that refuses a changed config keeps its last one. An unknown key is one cause. If the relay refuses the config, or still reports Grok, Antigravity or Devin as on, `--off` says that the provider is still on and exits with code 1. It keeps the saved mode. Repair the file that it names, then run the command again. `devflow proxy --status` and `devflow proxy --provider <id>` also say when a running relay reports Grok, Antigravity or Devin as on against an off.

To turn Grok, Antigravity or Devin off, use `--off`. The removal of its block does not turn the route off.

An `enabled: false` that you write by hand stays in auto mode. `--on` or `--auto` removes it. If the config loses a saved off for Grok, Antigravity or Devin, a refresh writes it again. Until then, status says that the provider is still on in the relay. Status says the same if a GLM block stays after a saved off. A refresh does not remove that block, so run `--off` again.

`devflow init --reset` clears the saved modes, but it keeps a provider off that the routing config says is off. `devflow proxy --provider <id> --on` turns that provider on.

With no block, Grok, Antigravity and Devin are on in the relay. While you are signed in to their CLIs, the relay accepts a direct request for a `grok:`, `agy:` or `devin:` model. Such a request can come from your own agent or from an open session. Thus a program that you are signed in to can get the request text.

### Removed Gemini route

- Agents set to Gemini use their default model. The saved choice stays on disk, but Devflow does not use it.
- To choose another model, run `devflow agents`. Then start a new session.
- An agent with an old bare Gemini name, for example `carbon`, can keep that name in its file. Devflow resets it only if a cached model list proves its provider. If its requests fail, choose a new model by hand.
- The relay refuses each request for a Gemini model name.
- Remove each `gemini:` fallback from your own rules. The relay does not start with such an enabled rule. Devflow finds the rule before an update, and the old relay stays. Status warns about the rule.
- Devflow keeps an old `providers.gemini` block. The relay accepts the block, but it cannot turn on the route.

The HUD can still show Gemini quotas. They do not depend on the route.

### Removed Cursor route

- Agents set to Composer or a Cursor model use their default model. The saved choice stays on disk, but Devflow does not use it. `devflow agents --list` shows it as `(route removed)`.
- Devflow resets the installed agent files that name the old route before it updates the relay. If a reset fails, the old relay stays, `~/.devflow/logs/proxy.log` gives the reason, and `devflow proxy --enable` stops with a message.
- Run `devflow init` immediately after you update the package. Until then, a relay that starts after a computer restart can read an old Grok name as Grok Build. This can occur when Devflow cannot verify the Node.js path, for example with Node.js from Homebrew.
- Start a new session after the update. An open session can keep the old model name, and the new relay reads an old Grok name as Grok Build.
- Devflow resets only its own agents. If your own agent file says `model: grok`, its requests go to Grok Build. Change that file if you do not want this.
- To use Grok, install Grok Build, start `grok`, and sign in. Run `devflow agents` and choose a Grok model. Then start a new session.
- Devflow does not move a saved Cursor choice to Grok by itself, because the requests go to another company.
- The relay refuses Composer and each other Cursor model name. It sends a bare `grok` or a saved Cursor name for Grok to Grok Build.
- A saved off for Cursor does not turn Grok off. To turn Grok off, run `devflow proxy --provider grok --off`.
- Devflow keeps an old `providers.cursor` block. The relay accepts the block, but it has no effect.
- A Cursor model cannot be a fallback, and Grok cannot be one. Use Codex or Kimi. A refresh removes the Cursor entries that Devflow added to `authFallbacks`. It keeps your own entries.

### State and checks

`manifest.features.proxy` records the feature choice. `~/.devflow/proxy.json` records relay state. A fresh `~/.devflow/proxy-routing.json` contains only the port. Devflow keeps supported settings and omits unknown or retired keys from its writes.

Devflow updates the machine routing config under a shared lock with one atomic write. A read or parse error leaves the existing file unchanged. Devflow does not write through a symbolic link or replace it. If a linked config needs a change, replace the link with a regular file.

Enable and init do not start routing if Devflow cannot read the saved modes in `~/.devflow/proxy-providers.json`. `--enable` exits with code 1 and writes nothing. `devflow init` warns and leaves routing off. The message names the file and the cause. Repair the file: it must be your own regular file with mode 600 and valid JSON. Then run `devflow proxy --enable`. If you delete the file, you clear each saved off.

`--enable` checks the relay binary, port, and settings. It checks a live listener's health response before it adopts that listener. After it starts or adopts the relay, it checks the listener's identity again and requires a supported `doctor --json` result before it changes Claude Code settings. Provider sign-in states do not decide whether enable succeeds.

If relay start, the health check, or the settings update fails, Devflow sets `proxy.json` to disabled. It restores shipped agent models and keeps saved model assignments. It keeps the previously managed port and does not change `settings.json`. After a failed re-enable, run `devflow proxy --disable` to remove the previous routing settings.

If Devflow did not start the relay directly, the relay can stay up after a health check or settings update fails. Check the port from the failed attempt before you retry. If a rollback step fails, `--enable` reports the cause and still tries the other steps.

Devflow sets `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT` in `settings.json` on enable. It refuses a foreign gateway URL. If you handle protected health information, read [HIPAA and the Devflow relay](../cli-reference.md#compliance) first. On disable, Devflow removes its hooks even if `proxy.json` does not exist. It removes managed environment values only if `proxy.json` exists. It deletes the URL only if it points to the local relay on the managed port. Devflow restores shipped agent models and keeps saved model assignments. It tries to stop only a relay that it can verify as its own.

After a late handover, a relay can answer on the port with a PID that differs from the saved PID. In this case, `--disable` and `--status` show the port and, if available, the PID. They say that Devflow did not start the relay and leave it up.

`devflow init` runs preflight but does not start the relay or run doctor. If preflight fails, init turns routing off and continues. If preflight succeeds and routing is on, the [ensure-proxy hook](hooks.md#external-model-routing-ensure-proxy) starts the relay at session start if needed. Enable and init no longer need a Codex sign-in.

### Logs

There are two logs. `devflow proxy --status` shows the path of each one.

| Log | Path | Content |
|---|---|---|
| Proxy log | `~/.devflow/logs/proxy.log` | How Devflow runs the relay: checks, starts and updates, and errors of sign-in and model checks. It can also have some output of the relay program. |
| Relay log | `~/.cache/subswitch/relay/<port>/relay.log` | What the relay does: one line for each request with its model, route, status and time, and the starts, stops and errors of the relay. |

To see what happened to a request, read the relay log. This needs `logLevel` at `info`, the default, or at `debug`. At `warn` or `error`, the log has no request lines and no start lines. The relay keeps older lines in `relay.1.log` and higher numbers in the same folder.

### Routing config updates

A supported refresh can add provider blocks and update `authFallbacks`, `hints.notEnabled`, and Devflow keys in `modelRedirects`. It changes an existing provider block only to write back a saved off for Grok, Antigravity, or Devin. A block goes away only through `--off`, through enable or init with a saved off mode, or, for an empty Grok, Antigravity, Devin, or GLM block, through `--on` or `--auto`. Only the full setup in enable or init can write the routing port.

Devflow checks a proposed config before it replaces the live file. The check must still give proof for each new block and confirm sign-in for each fallback target. The standard setup hint says that Devflow adds a provider only if it supports it and a check passes. A refresh replaces the older Devflow hints. Devflow keeps your own hint. It replaces or removes an `authFallbacks` value only if it still matches the value Devflow recorded.

Enable and init keep user rules in `modelRedirects` and retire Devflow rules. The next supported refresh can enable valid rules. If a config check fails with a config error, enable can check one repair that changes only Devflow rules. A refresh with enabled Devflow rules can also try this repair. If the repair passes, agents use their Claude primary until a later refresh. Devflow does not change user rules to fix an error.

The relay checks the config when a request arrives, at most once per second. An idle relay checks on its next request.
An accepted reload applies to new requests. Requests in progress keep the config they received at the start.

| Keys that apply on reload | Effect |
|---|---|
| `modelRedirects`, `authFallbacks`, `hints.notEnabled` | Change model rules, sign-in fallbacks, and provider-off hints for Claude Code. |
| `providers.codex.aliases` | Change Codex aliases for Claude Code. |
| `providers.kimi` | Change provider settings. Set `enabled: false` in the block to turn the route off. Without the block, the relay still accepts direct requests, but not Kimi fallback rules. |
| `providers.together` | Change Together settings. A direct request needs this block. Remove it to turn off direct requests and Together entries in `authFallbacks`. A redirect rule that names a Together target still works. |
| `providers.grok.enabled`, `providers.agy.enabled`, `providers.devin.enabled` | Set `enabled: false` to turn the Grok, Antigravity, or Devin route off. |
| `providers.zai` | Add or remove the block to turn GLM on or off. |
| `limits.maxBufferedBodyBytes` | Change the request buffer limit for Claude Code. |

Restart the relay to apply changes to `port`, `logLevel`, `configVersion`, `accessProfiles`, `routes`, `anthropic`, or `limits.pingIntervalMs`.
Restart it for any `providers.codex` key other than `aliases`.
After the relay first starts Grok, Antigravity, or Devin, restart the relay to apply changes to other keys in that block.

### Agent model lines

The picker offers family names per provider. If a model has no family, the picker uses its ID. Only rows that the relay marks as selectable and routable appear. To pin a specific version, use a manual alias in the relay config. Devflow keeps a saved alias outside the catalog as-is and does not offer it as a choice.

When the proxy is on, the picker reads the current model list and sign-in state and checks the relay at open. This can update the catalog cache, but it does not change saved choices, sign-in state, or routing config.

The picker can offer no choice for the saved provider of a row. Then the row keeps its saved model line, and the model key does not change it. The model cell shows `(locked)`, and the line under the table gives the reason. If the live relay proves a version older than the pinned version, the reason is `<Provider> models are locked until the relay update.`. The relay update notice in the footer gives the next step. For a provider that Devflow does not offer, the reason is `<Provider> is not available. Use the provider key to select another provider.`. Otherwise the reason names the sign-in state of the provider. A model key press on a locked row shows the reason in yellow. The provider key still moves the row to another provider.

For a new external choice, the mapping and agent file hold `model: <modelLine>` and `provider: <id>`. Devflow validates the schema 4 `modelLine` and writes it verbatim. A missing or invalid line drops the row. Claude models have no `provider:` line. Claude Code sends the model line as-is and does not use the provider value for the request.

| Choice | Model line | Provider value |
|---|---|---|
| Grok / Grok | `grok` | `grok` |
| Grok / one version | `grok:grok-4.6` | `grok` |
| Claude / Opus | `opus` | None |
| Codex / Astra | `astra` | `codex` |

A shared bare name goes to its native provider. The relay gives each other provider a qualified line for that name. The same qualified form lets a provider use a Claude family without a change to the bare Claude name.

A qualified model line must agree with its provider value. A bare external pair needs the catalog of the current relay version. Its age does not matter. If that catalog is missing, Devflow asks the installed relay for it. If a pair disagrees, Devflow uses the shipped default. If neither the catalog nor your routing config has the name, Devflow also uses the shipped default. If there is no catalog, Devflow leaves the agent file unchanged while the proxy is on. An update also keeps the saved model in that file. `devflow init` and `devflow agents --list` name each agent that does not use its saved model yet, and the command that applies it. Devflow keeps either saved pair and does not use it for new routes, fallback rules, or route counts.

### Agent model fallback

Sign-out, expiry, or loss of a sign-in result alone does not replace an installed external model with the shipped Claude model. Devflow keeps the saved choice too. If the proxy or provider is off, Devflow uses the shipped model and keeps the saved choice. If the current session already loaded the files, start a new session after a change to use the new agent models.

Devflow can also write `authFallbacks` entries for recognized external models. Each entry names one Claude model for that external model.
Devflow selects the highest shipped default among agents with that saved model: Opus, then Sonnet, then Haiku.
If a Sonnet agent and an Opus agent share one external model, its entry names Opus. Each agent keeps its own shipped default.
Agent saves and resets do not update these entries. Run a supported refresh to update them.

If the sign-in is absent or has expired, the relay returns an error. The error names the provider and its sign-in command. The relay does not switch providers.
A final 401 from Codex or Kimi can switch to the Claude model in a matching `authFallbacks` entry. The relay does not switch on a Grok failure or a 403.

### Named fallback rules

A named rule starts with a Claude primary and can send the full request to Codex or Kimi. A new target needs `on` or `auto` mode, fresh sign-in evidence, and a capable relay. Kimi also needs its provider block. Devflow keeps an enabled rule and its existing agent routes on a sign-in change. The relay skips a signed-out target. Each fallback provider that the relay tries receives the full request with its pictures. If no fallback can answer, the agent gets the Claude error. The default trigger is `limit`.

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

`devflow proxy --status` checks the live listener. For each provider it shows the mode, provision, authorization, and cached sign-in state with its age. It leaves out Antigravity, Devin, and GLM while they have no proof, block, or saved mode. Provision means the block exists. Codex shows `provisioned not required`. `routing on` means the route is set up and the saved view authorizes new use. This is not proof that a request will succeed.
Run `devflow proxy --refresh-state` to request a fresh sign-in check while routing is on.

| Sign-in state | Meaning |
|---|---|
| Signed in | The sign-in is current or can renew. |
| Expired | The sign-in has expired and cannot renew. |
| Signed out | The provider has no sign-in. |
| Unknown | The relay could not determine the state. |
| Not checked | The relay skipped the provider under its check policy. |
| Installed, sign-in not checked | Devflow found the Antigravity program. |

GLM has a key, not a sign-in. Its states name the key, for example `key found` or `no key`.

Status marks results past the age limit as stale. If a check does not complete by the 30-second poll deadline, Devflow keeps the last result and reports a pending check. If there is no result, status also reports that sign-in status is unavailable. No new sign-in check starts while that check still runs.

The HUD shows a `Providers:` segment for providers that the snapshot marks as active. It marks a known sign-in problem in red. The full form also shows unknown (`?`) and unavailable states. A stale snapshot shows its age. On narrow terminals with a measured width, the segment shows only known problems and check status.

The HUD can show a separate [held-agents row](#held-external-agents) even without a provider snapshot.

### Restart after an upgrade

If the live relay supports handover, the background refresh hands the port to the new version. Devflow sends no stop signal. The old relay finishes open requests. An idle open connection can also send one more request to it. This can take up to 16 minutes. The old relay cuts a request that is still open 15 minutes after the handover.

When routing is on, Devflow can show these notices at session start, at enable, and when a save in `devflow agents` needs a refresh. Init shows the notices when a relay update is due.

- The picture notice says that Codex models and fallbacks send pictures to OpenAI. It can appear even if no refresh starts. It gives the command that stops this for Devflow agents and fallbacks.
- The Gemini notice says that Devflow no longer offers Gemini. It appears only if a saved choice names Gemini as its provider or model prefix. At session start, the provider check entry shows this notice.
- The Cursor notice says that Devflow no longer offers Cursor or Composer. It appears only if a saved agent choice, a saved provider mode (on or off), an `authFallbacks` entry, or a Cursor block that says off names the old route.

Devflow shows each notice one time. If Devflow cannot record that it showed a notice, it shows the notice again. When routing and the Codex route are on, `devflow proxy --status` always shows the picture disclosure. Status does not claim a notice.

If the installed relay refuses the routing config, the old relay stays. Session start and status then show `The relay update failed: the relay config is not valid.` Correct `~/.devflow/proxy-routing.json` before you restart the relay. The check includes the fallback rules and the provider addresses. After you correct the file, a later refresh does the update. This also applies to a relay below 0.15.0, which Devflow swaps when it is idle. Each refresh checks the file at most one time.

A relay below 0.15.0 has no handover, and a stop cuts the requests that are open. So Devflow swaps this relay by itself, but only when the relay is idle. The swap has two phases.

**Phase A: wait.** Session start starts the background refresh with a swap request. `devflow init` does the same, but only when a swap is due. The refresh records a `waiting` claim and holds no lock while it waits. Every 5 seconds it counts the established inbound connections of the relay PID with `lsof`. Three counts in a row with no connection mean that the relay is idle. A count that takes too long counts as busy. If the relay stops or another relay takes its place during the wait, Devflow gives the claim back and records nothing. The wait lasts at most 10 minutes. After that, Devflow records `busy`. It tries again at the first session start that is at least 1 hour later. A save in the agent picker never starts this wait.

**Phase B: swap.** The refresh takes the update lock and the spawn lock. It checks again that the relay is the one that it checked in phase A. It counts once more. Then it reserves the version pair and stops that relay only. Then it starts the installed relay on the same port. If the start fails, it tries once more. It checks the identity of the new relay and saves the new PID. If a new relay answers late, Devflow still saves its PID. The provider refresh that follows sees the new relay.

For about 1 to 2 seconds, new connections are refused. Claude Code retries a refused connection. A request that starts in the few milliseconds between the last count and the stop gets a reset. Claude Code retries a reset too.

Each version pair gets one attempt, except after a failed config check. If Devflow cannot check the config, it records `config-unchecked` and keeps the old relay. Session start and `devflow proxy --status` show `The relay update failed: Devflow cannot check the relay config.` The relay's refusal has a different message.

For the same version pair, a later refresh checks the config again. For a relay below 0.15.0, the retry starts a new idle wait only if the check passes. If the file changes during the wait or the check, Devflow records no result. It also gives back a cold swap claim if it has one. Any doubt before the stop leaves the old relay up. If `lsof` is missing or fails, Devflow does not swap and records `lsof-unavailable`. If the start fails after the stop, the relay hook starts the installed relay at the next session.

When no agents are held and the update waits, the picker and session start show `The relay update waits for an idle moment.` If the automatic update fails, they show `The relay update failed: <reason>. Run devflow proxy --status.`

`devflow proxy --status` does not show the held count. It shows the same wait text for a recorded wait. For a recorded failure, it shows the reason and the restart commands.

Devflow does not swap a relay without proof of identity or a relay below 0.14. It does not swap a relay with a different route config or a different saved binary path. These relays and a relay after a failed swap need a manual restart. Devflow clears a failed restart notice after it verifies that its own relay runs the installed version. The hook gives its own minimum-version notice only if it cannot verify the session-start entry.

#### Relay without a PID record

Devflow saves the PID of its relay in `~/.devflow/proxy.pid`. It updates or stops a relay only if this record and the live relay agree. A relay can run on after its record is gone, for example after an uninstall with version 3.34.0 or earlier.

If the record is absent, the background refresh, `devflow proxy --enable` and `devflow proxy --disable` try to restore it. They write the record only if all of these are true:

- `lsof` shows one process that listens on the relay port.
- The working folder of that process is `~/.devflow`. Devflow starts its relay in this folder.
- The health reply on the port has the PID of that process and is a reply of the relay.

After the background refresh restores the record, it does the usual update. Devflow never replaces a record that exists. `devflow proxy --status` only reads: it says that the record is missing.

If one of these points is not true, Devflow does not update or stop the relay. It can be a relay that you started by hand in another folder, or the relay of another home folder. Status, enable and disable then say that a relay answers on the port, and give the command that stops it.

A relay that you start by hand in the folder `~/.devflow` looks the same as a relay of Devflow. Devflow then updates and stops it as its own.

#### Held external agents

An old live relay does not route requests to external models. Devflow counts saved external model choices for agents whose provider mode is `on` or `auto`. The count includes choices for providers that need sign-in. It does not change agent models or routes.

If session start launches an automatic relay update, it omits the notice. An active update reservation also suppresses the notice. If the update must wait or cannot start, Devflow shows the applicable notice below.

| Case | Session start and `devflow agents` footer | Status line |
|---|---|---|
| The live relay holds agents, and the installed version meets the requirement | The held count, the versions, the warning and both commands. | The full row if it fits the measured width. Otherwise, the compact row. |
| The live relay holds agents, and the installed version is absent, invalid, or too old | `External agents held: 2 (relay 0.14.0; need 0.19.0 or newer).` | `2 held: 0.14.0; need 0.19.0 or newer.` at every width. |
| No agents are held | No held-agent text. The usual relay update notices still apply. | No held-agents row. |

If Devflow cannot confirm the live version, it shows `older relay` instead of the version. If the count is at least 999, Devflow shows `999 or more`.

Here is the full notice at session start. The footer puts the same text on separate rows. If the footer has too little space, it shows only the count line from the notice.

> External agents held: 2 (relay 0.14.0; need 0.19.0 or newer). This step affects all Claude Code sessions on this computer. Replies in progress stop. New requests fail until the second command succeeds. If devflow did not start the relay, stop it first. Restart external model routing: devflow proxy --disable, then devflow proxy --enable.

If Devflow has a reason for a failed swap, the notice and footer put `The relay update failed: <reason>.` before the held text.

- Full status-line row: `2 held: 0.14.0; need 0.19.0 or newer. All sessions: devflow proxy --disable, then devflow proxy --enable.`
- Compact status-line row: `2 held: see devflow agents.`

Devflow hides the row if the proxy is off or the record is more than six hours old. The row also requires a live process with a PID that matches `proxy.pid`. A change to the model choices can take until the next session start to appear in the row.

#### Manual restart

Before a manual restart, read the warning in the notice. It also applies if `devflow proxy --status` gives the restart commands. If Devflow did not start the relay, or cannot confirm that it did, stop the relay first. If the installed relay is absent, invalid, or too old, the notice gives no commands.

If the installed relay meets the version requirement, run the commands in this order:

1. Run `devflow proxy --disable`.
2. Run `devflow proxy --enable`.

Disable removes the held-agent record. After enable succeeds with a supported relay, the held-agent notice and row go away. Devflow restores eligible saved models for signed-in providers. For a bare model name with a saved provider, Devflow needs a fresh catalog for the live relay version.

After a move of Node.js, run `devflow proxy --enable` or `devflow init` once to restore the background check.

#### Before you use a local `ollama:` model

Devflow does not offer Ollama, but the relay has a route for it. The route is off until you add an `ollama` block under `providers` in `~/.devflow/proxy-routing.json`. The relay supports Ollama 0.40.23 to 0.40.26.

Relay 0.15.1 and earlier do not know `ollama:` names. They send such a request to Anthropic. The automatic update does not prove that the old relay is gone. Devflow can keep the old relay and show no message.

If you did not install the new Devflow version yet, do these steps:

1. Run `devflow proxy --disable`.
2. Install the new Devflow version.
3. Run `devflow init`.
4. Run `devflow proxy --enable`.

If the new Devflow version is already installed, always do these steps before the first use of an `ollama:` name:

1. Run `devflow proxy --disable`.
2. If the command reports a relay on the port, stop that relay.
3. Close all Claude Code sessions, or wait 16 minutes.
4. Run `devflow proxy --enable`.

Then add the `ollama` block. An older relay refuses a config with this block.

#### Go back to an older Devflow version

An older relay refuses a config block that it does not know, for example `providers.devin` or `providers.ollama`. An older Devflow cannot read a saved mode of `agy`, `devin`, or `zai`, and then it reads no saved mode at all. Agents set to a model of these three providers use their default model.

1. Run `devflow proxy --disable`.
2. For each of `agy`, `devin`, and `zai` that you set to on or off, run `devflow proxy --provider <id> --auto`.
3. Remove the blocks that the older version does not know from `~/.devflow/proxy-routing.json`. Remove the `agy`, `devin`, and `zai` blocks.
4. Install the older Devflow version.
5. Run `devflow proxy --enable`.

#### Changed Codex config file

The relay no longer serves Claude models to the Codex CLI. If your Codex config file has the relay's own address line for this port, the first start of the new relay can remove that line.

- The relay keeps a private copy next to the file. The name of the first copy ends in `-backup-1`. There are at most five copies.
- A copy holds all values of the old file. Keep it private.
- Restart Codex after the change.
- If you used another address before, set it again by hand. You can find it under `codexIngress` in your own relay config.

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
