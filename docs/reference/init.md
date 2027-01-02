# Devflow Init

`devflow init` installs Devflow for this computer, not only for one project.

## Setup questions

In a terminal, a new install asks for commands, languages and “Use the recommended settings?” in that order. The default selection is `/devflow:plan`, `/devflow:implement`, `/devflow:code-review` and `/devflow:resolve`, plus the language plugins that fit the files in the project. Yes skips the settings questions. No asks about each available setting. Cancel at any question stops init before it writes changes.

A repeat install uses your saved choices and asks only about new commands and settings. If there are none, it asks nothing. Use `devflow init --customize` in a terminal to choose commands and languages again and answer all applicable settings questions. An explicit feature flag replaces its question.

With `--recommended` or without a terminal, init asks no questions. On a repeat install, it keeps the saved choices. It lists new commands and settings that need a choice and gives the commands to change them. Use `--plugin` to select plugins without the setup questions. A request to change system settings can need separate confirmation.

## Defaults for a new install

| Setting | Start value | Recommended |
|---|---|---|
| Status line and rules | On | On |
| Feature knowledge | Off | On where available |
| Gate level | `standard` | `lean` |
| Safe-delete | Yes in the question; off if init cannot ask | On if a supported trash command is available |
| Deny list | User settings | Off unless a list is already present |
| Issue tracker | GitHub | GitHub |
| External models and compliance | Off | Off |

On Windows, workflows can read feature knowledge but do not update it. See [Windows](../cli-reference.md#windows) for the requirements of init and the options that it omits there.

Without a terminal and without `--recommended`, a new install uses the start values. Recommended sets the gate level to `lean` unless a HUD-only record already has a level. The box above the recommended settings question names the level, if valid. Use `--gate-level <full|standard|lean>` to set the level without a question. This flag takes priority over the recommended and saved values. If you choose each setting, the gate question starts on the saved level or on `standard` if none is set. If no level is set, `standard` applies.

Ambient mode, curation, working memory (`devflow memory`), the behavior rule and AI label suppression are off on a new install. Init keeps saved values for these settings and does not ask about them. On Windows, working memory stays off. Test-driven development is on by default and the design check is off.

**Unified long-term memory wizard step.** Unified long-term memory is opt-in only. Init asks for consent when you choose each available setting or when the setting is new. Use `--archive` to turn it on without a prompt, or run `devflow archive --enable` later. Use `--no-archive` to turn it off and keep the stores. It needs macOS or Linux, Node.js 22.22 or later and the optional archive package. It needs Claude Code 2.1.286 or later, with `claude` on PATH. See [Unified long-term memory](../cli-reference.md#unified-long-term-memory).

**Safe-delete.** If you say Yes, init adds an `rm` function to the startup files for your login shell and Claude Code. The function moves files to the trash. On a repeat install without a safe-delete question, init updates existing copies only. Init lists the files it changes. For files in your home folder, it uses `~/` in the path. If it cannot read or change a file, it names the file and continues. It leaves files larger than 16 MiB unchanged. Run `npx devflow-kit safe-delete --disable` to remove the function. Restart open shells to apply the change.

**Deny list.** An existing list stays in place, also with `--recommended`. Use `--security <user|managed|none>` to choose a location or remove the list. On Windows, `managed` uses user settings instead. If init cannot read a file it needs for the list, it leaves the saved choice alone. With no explicit flag, it also leaves the list alone. Init does not create or change `.claudeignore`. Claude Code does not read it. See [Privacy](../privacy.md#what-init-sets-up) for the limits of the shipped `Read` rules.

## Saved choices

Init uses `knownSettings` in the install record to tell which settings you have seen. It records the version at which each setting became available. An absent, invalid or older entry makes the setting new. For a record without `knownSettings`, init uses the saved Devflow version. A new choice that a repeat install does not ask for stays pending. Init keeps Claude Code flag values set by hand unless you use `--reset`.

If the install record is absent or is for the HUD only, init can reuse the choices saved by uninstall. It treats those choices as saved settings, not as installed files. If init cannot apply the saved Claude Code flags, it keeps them for the next run. Unified long-term memory uses a separate consent file. If there is no copy from uninstall, a HUD-only record uses the new install flow. Init keeps its saved HUD and gate level choices where applicable.

If init cannot use the install record, it warns and does not offer Recommended. In a terminal it asks the applicable questions. If it cannot ask, it uses the start values when it has no saved value. It keeps a stored gate level that it can read unless you replace it. An invalid stored gate level applies as `full`. See [Gate level](../cli-reference.md#gate-level).

Use `--reset` to start again from the defaults. It ignores the saved Devflow choices and the copy from uninstall. It cannot be used with `--plugin` or `--hud-only`. A reset does not remove an existing deny list unless you choose to remove it. A reset with Recommended turns Unified long-term memory off. With no terminal, `--reset` alone keeps saved archive consent.

## Install results

A new install shows the commands, languages and settings that it installed, with the gate level. A repeat install shows the version and how to change the settings with `devflow init --customize`. When all settings stay the same, it says `Settings unchanged`. If init asks about a new setting and the other settings stay the same, it says `Other settings unchanged`. On a repeat install, init shows the gate level if its recorded value changes or the stored value is invalid. Use `--verbose` for routine install details, such as the count of applied migrations. Warnings and next steps appear without it.

If init cannot read your Claude Code user settings file, or the file is not valid JSON, init stops with exit code 1 before it changes anything. It names the file and the next step. If the file is empty, is larger than 1 MB or does not hold a JSON object, init leaves it alone and reports what it skips, for example changes to hooks and the status line. An explicit `--no-proxy` still turns off routing. Init still installs files that do not need that setting file.

`--hud-only` installs the status line without workflow plugins. Over a prior install, it keeps the saved choices other than the HUD. It records the scripts version separately when it differs from the plugin version. It cannot be used with `--gate-level`. If it cannot read or parse the user settings file, it stops with exit code 1 before it changes anything.

Init checks `@path` imports in your Claude Code and project `CLAUDE.md` files. It reports an import over 10,000 bytes or a chain over 40,000 bytes.

Full init checks each project it finds for curation data that it can move. It names the moves and any projects where a move failed or could not start. Run init again to finish an incomplete move. Init also removes the old `learning-lock` and `lib/learning-store.cjs` hooks. See [Architecture](architecture.md) for the curation data move.

## One install location

Claude Code files go to `$CLAUDE_CONFIG_DIR` if it is an absolute path, or to `~/.claude`. Devflow stores its machine state in `~/.devflow`. Init does not support a project-local install.
