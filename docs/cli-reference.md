# CLI Reference

## Installation

```bash
npx devflow-kit init
```

On a first install in a terminal, init asks for commands, languages, and whether to use the recommended settings. Yes skips the individual settings. No opens each applicable setting. On a later run, init asks only about new settings.

Use `--recommended` for a setup with no questions. Without a terminal, init also asks nothing. Use `--customize` in a terminal to answer all applicable settings questions. A repeat install starts from the saved choices. Use `--reset` for factory defaults. See [Devflow Init](reference/init.md).

### Init Options

See [Windows](#windows) for options that do not work on that system.

| Option | Description |
|--------|-------------|
| `--plugin <names>` | Comma-separated plugin names (e.g., `implement,code-review`) |
| `--ambient` / `--no-ambient` | Turn ambient mode on or off (default for new installs: off). With it on, init installs the ambient plugin and registers its hooks. |
| `--memory` / `--no-memory` | Turn working memory on or off (default for new installs: off) |
| `--curation` / `--no-curation` | Turn curation on or off (default for new installs: off). With it off, init installs the curation-off prompts and omits Curate and `devflow:apply-decisions`. |
| `--archive` | Turn on [Unified long-term memory](#unified-long-term-memory) for this computer without a prompt. Set up the current project if its settings permit it. |
| `--no-archive` | Turn off Unified long-term memory without a prompt. Keep the stores. |
| `--knowledge` / `--no-knowledge` | Turn feature knowledge on or off. On a new install, it starts off. Recommended turns it on where available. |
| `--rules` / `--no-rules` | Enable/disable rules (default: on) |
| `--hud` / `--no-hud` | Enable/disable HUD status line (default: on) |
| `--proxy` / `--no-proxy` | Turn external model routing on or off. It is off by default. See [provider setup](reference/proxy.md#provider-setup). |
| `--behavior` / `--no-behavior` | Turn the behavior rule on or off. It is off by default. With it on, agents reply in ASD-STE100 Simplified Technical English. Init keeps the saved choice and does not ask. |
| `--compliance <list>` / `--no-compliance` | Enable compliance with framework IDs such as `gdpr,hipaa`, or turn it off and keep the saved frameworks. It is off by default. These flags skip the compliance questions. |
| `--tracker <id>` | Set the default issue tracker to `github`, `jira` or `linear` without a question. It starts on `github`. A repository can choose its own tracker in `.devflow/project.json`. |
| `--gate-level <full\|standard\|lean>` | Set the machine gate level without a question. Recommended sets `lean` on a new install. In other runs, `standard` applies if there is no saved choice. A personal `gateLevel` in `.devflow/config.json` still takes priority in its repository. Init refuses a missing or invalid level and the use of this flag with `--hud-only`. |
| `--hud-only` | Install only the HUD (no plugins, hooks, or extras). With `--reset` or `--gate-level`, init exits 1 before anything is written |
| `--recommended` | Ask no questions. Keep saved settings and plugins. On a new install, select Plan, Implement, Code Review, Resolve and the language plugins that fit the project. Use the [Recommended values](reference/init.md#defaults-for-a-new-install). |
| `--customize` | Ask about commands, languages and all applicable settings. Needs an interactive terminal. |
| `--reset` | Start from new install choices. Pass a feature flag to set a different value. Init refuses `--reset` with `--plugin` or `--hud-only`. |
| `--security <user\|managed\|none>` | Set the deny list location. The start choice is `user`. On Windows, `managed` uses user settings instead. Recommended leaves the deny list off on a new install unless a list is already present. An existing list stays in place unless you choose a change. |
| `--verbose` | Show the details of a repeat install. Warnings and next steps appear without this flag. |

### Install location

Devflow installs machine-wide, into the Claude Code directory and `~/.devflow`:

- The Claude Code directory is `$CLAUDE_CONFIG_DIR` when it names an absolute local path. Otherwise, Devflow uses `~/.claude`. See [Windows](#windows) for profile requirements.
- `~/.devflow` is always the machine root. `DEVFLOW_DIR` is ignored.
- There is no project-local install. `init --scope local` exits 1 and shows `devflow uninstall --scope local`. This removes an old project-local install, not your machine-wide install. It saves copies under `~/.devflow/install-backups/`.

### Files that devflow did not ship

Do not keep your own files in Devflow install folders.
Use shadows in `~/.devflow/skills/<name>/` and `~/.devflow/rules/` to change installed skills and rules.
Keep your commands and agents in the top-level `commands/` and `agents/` folders of the Claude directory.
Do not use the `devflow/` subfolders.

**Copies of files with Devflow names.** With an install record, `init` replaces changed Devflow files without a copy.
There is no install record if `~/.devflow/manifest.json` is absent or names no plugins.
For this check, a manifest that `init` rejects still counts as a record.

With no install record, `init` first copies each regular file with a Devflow name and content that the current package does not contain.
It puts the copies in `~/.devflow/install-backups/<UTC stamp>-<8 hex>/copies/`.
`init` shows the original path and the path of each copy.
A copy can be an unedited file from an earlier release.
Devflow does not encrypt the copies. You can delete them.

If a copy fails or `init` cannot read the package, it stops before it changes the install.
It keeps any copies it already made.
`init` stops at a file above 8 MiB during this check or if the total for copies would exceed 64 MiB.
It names the file that exceeds the limit.
If the shared `skills` folder is a link, `init` skips the files below it.
If `init` cannot inspect the manifest or the shared `skills` folder, it shows the path and error code.
It stops before it changes the install.
`init` checks the files of a valid skill shadow only if it plans to copy that shadow.
If a file fails this check, `init` names the file and stops before it changes the install.
Full and partial installs stop if a shadow uses a file on the Devflow install or removal list.
A selected shadow that exceeds the copy depth or entry limit also stops `init` before it changes the install.
If `init` cannot read the compliance skill's shadow, it names the file and continues the install.

**Moves of files with other names.** `init` and the `curation`, `compliance` and `rules` toggles move these files out of Devflow install folders and name them:

- The file moves to `~/.devflow/install-backups/<UTC stamp>-<8 hex>/`, at its relative path. The output names the old path and the new path.
- Devflow creates a backup folder only for a copy or a move. Two `init` runs on a clean home make none.
- A file that cannot move stays where it is. The output names it, and the command still finishes.
- A file that you put back into a devflow folder moves again on the next `init`. To restore a file, copy it from the backup folder to one of its stable homes.
- The backup is not encrypted. It stays until you delete it or confirm a full wipe. The full-wipe prompt lists it.
- Relative links in a moved folder can break.
- Concurrent devflow runs are not supported.
- A bare legacy skill folder, such as `skills/python` (a name from releases before v2), moves whole and is named only when its `SKILL.md` is a copy that a release of devflow installed. A skill of your own with such a name stays where it is. A folder that devflow cannot judge (no `SKILL.md`, or a link) also stays, and the output names it.
- The output names each retired devflow file that an install removes.

### Your hooks stay yours

`init`, the `ambient`, `memory` and `proxy` toggles, and `uninstall` add and remove only the hooks devflow wrote in `settings.json`. A hook is devflow's only when its command ends in `/scripts/hooks/run-hook <name>`, or in a form an older release wrote (such as `/scripts/hooks/session-start-memory.sh`). A hook of yours whose command merely mentions a devflow hook's name (`capture-turn`, `memory-worker`, `ensure-proxy`, ...) is never touched, and removing a devflow hook leaves the other hooks in its matcher group in place, in order.

### Your Explore and Plan agents stay yours

devflow ships an `Explore` agent and a `Plan` agent. Each replaces Claude Code's built-in agent of the same name in every session, plan mode included. Claude Code matches agents by exact name, so a lowercase `explore` or `plan` is a different agent. If an agent file under your agents directory already defines `Explore` or `Plan`, `init` skips devflow's copy of that agent and warns. `uninstall` removes devflow's copies, and the built-ins apply again. Your own agent files stay as they are. devflow's Plan agent defaults to Opus at high effort; `devflow agents --set plan --model <model>` and `--effort <level>` change that. devflow's Plan reads with Read and Bash only, so it has no web tools. The Plan agent comes with the plan plugin. A project's own `.claude/agents` `Explore` or `Plan` agent wins in that project, and `init` does not check it.

## Windows

Devflow works on Windows from the test version 3.40.0-beta.2, with [Git for Windows](https://git-scm.com/downloads/win). Claude Code runs the Devflow hooks and the status line in its Git Bash. `npx devflow-kit@beta init` and `npx devflow-kit@beta uninstall` work in PowerShell, in the Command Prompt and in Git Bash.

Windows does not allow `:` in a folder name. Thus each skill is in `~/.claude/skills/devflow.<name>/`, not in `devflow:<name>`. All names that you type stay the same, for example `/devflow:plan`. If you shadow a skill, you can keep `name: <name>` in its `SKILL.md`: init writes the full name.

These parts do not work on Windows, or work only in part. The init wizard omits the options it cannot use. An explicit flag such as `init --memory` reports the limit.

| Part | On Windows |
|---|---|
| [External model routing](#external-model-routing-devflow-proxy) | Not available. `devflow proxy --enable` prints this limit and changes nothing. |
| [Unified long-term memory](#unified-long-term-memory) | Not available. `devflow archive --enable` prints this limit and changes nothing. |
| [Safe-delete](#safe-delete) | Only in your own PowerShell 7 terminal, not in Windows PowerShell 5.1 and not in Claude Code sessions. `init` does not offer it. To turn it on for your terminal, run `devflow safe-delete --enable`. |
| [Working memory](#working-memory) | Not available. `devflow memory --enable` prints this limit and changes nothing. |
| [Feature knowledge](#feature-knowledge) | Devflow does not write or update knowledge bases. Agents can read the bases that your team commits. `devflow knowledge list` points to `.devflow/features/index.md`. |
| Managed [deny list](#security-deny-list) | Not available. If you request managed settings in `init`, it puts the deny list in user settings instead. |
| Temporary [report copies](commands.md#report-saves) | Agent hooks do not save copies. The workflow command saves the report itself, with the same format checks and result. |
| Codex, Gemini and Kimi limits in the [HUD](#hud-status-line) | Not shown. |

`init` needs Git Bash. It stops before its first write in these cases:

- **Git Bash is missing.** Install Git for Windows or set `CLAUDE_CODE_GIT_BASH_PATH` to its `bash.exe`.
- **The home paths differ.** Set `HOME` and `USERPROFILE` to the same existing Windows folder. Make sure Git Bash uses that folder too.
- **The home folder path has an apostrophe.** Use a Windows profile with no apostrophe in its path. Set `HOME` to that profile folder.

Keep the Claude Code configuration folder in your Windows user profile. On all systems, Devflow accepts a `settings.json` file with one UTF-8 byte-order mark and keeps the mark when it updates the file.

On a full install, `init` sets `env.TMPDIR` in `settings.json` to the resolved Windows temporary folder in Git Bash form, such as `/c/Users/Name/AppData/Local/Temp`. It does not set this value if:

- `env` exists but is not an object.
- You already set `TMPDIR` in settings or in the environment. Init can replace the Git Bash default or reuse its own previous value.
- The temporary folder does not resolve to an existing path with a drive letter.

Uninstall removes only the `TMPDIR` value that `init` saved. If you change it, uninstall keeps your value.

This value has a limit for Git that starts outside Git Bash, for example from an MCP server or the PowerShell tool. There, Git stops with an error when it makes a signed commit or shows a diff of a file with a text converter, such as `.rtf`. You lose no data. In Git Bash, the same commands work.

To use these commands outside Git Bash too, set your own temporary folder:

1. Make a folder that is not in the Windows temporary folder, for example `C:\Users\Name\claude-tmp`.
2. In `~/.claude/settings.json`, change only the value of `TMPDIR` in `env`. Use the drive letter and `/`, and keep the other lines:

   ```json
   "TMPDIR": "C:/Users/Name/claude-tmp"
   ```

3. Start Claude Code again.

`init` and `uninstall` keep your value. Do not delete the folder while the value is set: without it, commands that make temporary files fail. Devflow does not empty the folder.

`init` leaves waiting memory prompts in place and reports what it finds. To remove the prompts, run `devflow memory --clear` or pass `--no-memory` to `init`. Without a terminal, `devflow memory --clear` clears all projects it finds.

A project must be on a drive with a letter. The workflow commands refuse a network path such as `\\server\share`.

If the path of a project has a space or a letter with an accent, curation pauses there. This is the same on macOS and Linux.

In 3.39.1 and some earlier versions, `init` stopped on Windows with an `ENOENT` error and `uninstall` refused to run. Run `npx devflow-kit@beta init` to repair that install, or `npx devflow-kit@beta uninstall` to remove it. Until 3.40.0 is released, put `@beta` in each `npx devflow-kit` command on Windows.

## Plugin Management

| Command | Result |
|---|---|
| `npx devflow-kit init --plugin=implement` | Install specific plugin |
| `npx devflow-kit init --plugin=implement,code-review` | Install multiple |

### Available Plugins

| Plugin | Type | Description |
|--------|------|-------------|
| `devflow-plan` | Core | Unified design planning with gap analysis |
| `devflow-implement` | Core | Complete task implementation lifecycle |
| `devflow-code-review` | Core | Comprehensive code review |
| `devflow-resolve` | Core | Review issue resolution |
| `devflow-debug` | Core | Competing hypothesis debugging |
| `devflow-explore` | Core | Codebase exploration with knowledge base creation |
| `devflow-research` | Core | Multi-type research with trust-aware synthesis |
| `devflow-release` | Core | Adaptive release with learned configuration |
| `devflow-self-review` | Core | Polish + Harden |
| `devflow-bug-analysis` | Core | Proactive bug finding with static and semantic analysis |
| `devflow-ambient` | Core | Ambient mode (orchestrator charter + per-prompt reminder) |
| `devflow-core-skills` | Core | Auto-activating quality skills |
| `devflow-typescript` | Language | TypeScript patterns |
| `devflow-react` | Language | React patterns |
| `devflow-accessibility` | Language | Web accessibility patterns |
| `devflow-ui-design` | Language | UI design patterns |
| `devflow-go` | Language | Go patterns |
| `devflow-python` | Language | Python patterns |
| `devflow-java` | Language | Java patterns |
| `devflow-rust` | Language | Rust patterns |

## Ambient Mode

Version 4.0.0 removes this feature. See [Unified long-term memory](#unified-long-term-memory).

Ambient mode is off on new installs. Run `devflow init --ambient` to install the ambient plugin and turn the mode on.

| Command | Result |
|---|---|
| `npx devflow-kit init --ambient` | Install the ambient plugin and turn on ambient mode |
| `npx devflow-kit ambient --enable` | Register ambient hooks for an existing install |
| `npx devflow-kit ambient --disable` | Remove Devflow's ambient hooks |
| `npx devflow-kit ambient --status` | Show current status, also for a partial install |

`devflow ambient --enable` registers the hooks under `~/.devflow` and replaces Devflow ambient hooks that point to another directory. It does not install the plugin. If the manifest lacks `devflow-ambient`, the toggle warns you to run init. Run `devflow init --ambient` to install the agents and the charter. A hook belongs to Devflow only if its command ends in `/scripts/hooks/run-hook <name>`. The toggle keeps your hooks, even if they share a matcher group or their commands mention `preamble`.

## Curation

Version 4.0.0 removes this feature. See [Unified long-term memory](#unified-long-term-memory).

Curation is off on new installs. `devflow curation --enable` or `devflow init --curation` installs the Curate agent for the selected plugins that use it. Devflow then applies any saved Curate model choice again. `devflow curation --disable` removes Devflow's Curate agent but keeps any Curate agent you own elsewhere.

| Command | Result |
|---|---|
| `npx devflow-kit curation --enable` | Install the curation-on prompts, Curate, and the apply-decisions skill |
| `npx devflow-kit curation --disable` | Install the curation-off prompts, remove Curate and the skill, and drain the current project's queue |
| `npx devflow-kit curation --status` | Show status and entry counts |
| `npx devflow-kit curation --list` | List entries, inactive entries with their notes, and observations |
| `npx devflow-kit curation --show <id>` | Print one entry (ADR-NNN or PF-NNN) or observation as JSON |
| `npx devflow-kit curation --restore <id>` | Make an inactive entry active again |
| `npx devflow-kit curation --configure` | Interactive config (model, debug, scope) |
| `npx devflow-kit curation --clear` | Drop the observations no entry uses; drain the queue |
| `npx devflow-kit curation --reset` | Remove all curation state files |

Devflow 3.8 renamed this command from `devflow learning`, and renamed the init flags `--learning` and `--no-learning` to `--curation` and `--no-curation`. The old names are not aliases. They fail with the unknown command or option error and exit 1. The data folder is now `.devflow/curation/`, and the tuning file is `curation.json`. The first `devflow init` or Claude Code session in a project moves the old `.devflow/learning/` folder. See the 3.8.0 upgrade notes in the changelog.

`curation --status` counts the active entries by type, the inactive ones by status, the active entries still in the v1 format and the observations, and warns when it skipped malformed lines. When a move left a backup folder, it prints one `Backup: <path>: N pending rows in the backup` line for each folder. Delete a backup only when its line shows 0 pending rows. A backup made on re-upgrade can hold the only copy of entries that 3.7 wrote. Check them before you delete it. `--status`, `--list` and `--show` write nothing. `--restore` brings back an entry that was retired, superseded, encoded or deprecated, and maintenance reviews it again. `--clear` keeps every observation an entry uses and drops the rest, then drains the curation queue; when the ledger has a malformed line it writes nothing, leaves the queue in place and exits 1. When git tracks any entry under `.devflow/learning/`, `.devflow/curation/` or a backup folder, or does not answer, the drain deletes no queue file and prints `The curation queue was not drained.` and the pause notice that is described below. `--reset` removes `.devflow/curation/`; when there is none it prints `No curation data to reset.`, creates nothing and exits 0. `--restore`, `--clear` and `--reset` wait at most 5 seconds for the curation lock, and when it stays busy they change nothing and exit 1.

A project that still has the old `.devflow/learning/` folder is not read by `--status`, `--list` and `--show`. They print `Curation: run devflow init, or open Claude Code in this project after it`, or `Curation: move refused, see the hook log` when the move was refused or failed. The hook log names the cause.

The move skips a project, and changes nothing in it, when git tracks any entry under `.devflow/learning/`, `.devflow/curation/` or a backup folder (`.devflow/learning.backup-*`), or tracks an entry named `.devflow` itself. It also skips a project when a `.git` entry stands and git does not answer. In both cases devflow prints one fixed notice that holds nothing from the repository. When git tracks files, the notice says to run `git ls-files .devflow`, and then `git rm --cached <file>` for the files that git lists. Run these commands in the checkout that holds the folders. When git does not answer, the notice says that the move runs again at the next session start or the next init, and that you should check that git runs in the project if the notice stays. When the new ledger file is absent, the HUD prints one short line for a skip. `devflow init` with curation off prints the notice once: when its `Ledger move skipped for <root>` line holds the notice, the drain of the queue adds only `The curation queue was not drained.` `--status`, `--list` and `--show` print the whole notice. They print it also when `.devflow/curation/` exists, and then they read that folder as usual: `--status` prints the notice before the counts, `--list` prints it before the listing, and `--show` prints it on stderr. The pause check, described below, comes first. While git still tracks files in a curation data folder, or does not answer, `--status`, `--list` and `--show` print the pause notice and not this one: `--status` shows no counts, `--list` and `--show` exit 1, and, where the new ledger file exists, the HUD shows no counts and no skip line. These commands show the move notice only after git answers that nothing is tracked and before the move runs again at the next session start.

`--restore`, `--clear`, `--reset` and `--configure` (project scope) ask the pause check first, and then move the folder. If another run holds the move lock, they print `Another run is moving this project's curation data.`, change nothing and exit 1. If a Curate run holds the queue claim, which holds the move for up to 15 minutes, they print `A Curate run holds this project's curation queue, and the move waits for it.`, change nothing and exit 1. If the move is refused or fails, they print the reason, change nothing and exit 1. If the move is skipped, they print `Ledger move skipped for <root>` and the notice, change nothing and exit 1. While git tracks files in a data folder, or does not answer, the pause check refuses before the move runs, so they print the pause notice and not this line. They print `Ledger move skipped` only when git's answer changes between the two checks. They also refuse, with a line that tells them to run `devflow init` first, when the installed scripts come from another version than the CLI.

`--enable` and `--disable` write the machine switch under both manifest keys, `features.curation` and `features.learning`, so a 3.7 install reads the same value. They try the move of the current project once and wait for no lock. If the move is skipped, they print the notice as a warning, and the exit code does not change. Under version skew they write both keys and move nothing. Only `--disable` drains the queue. The drain deletes the queue files of the current project in each ledger folder that exists and in the backups. When git tracks any entry under `.devflow/learning/`, `.devflow/curation/` or a backup folder, or does not answer, the drain deletes no queue file. It prints `The curation queue was not drained.` and the pause notice, which is described below, and the switch stays recorded. When the move has just printed its own notice for the same reason, the drain prints only `The curation queue was not drained.`, so the cause is told once.

When git tracks a file in a curation data folder at the ledger root (the curation folder, the old ledger folder or a backup folder), or a `.git` entry stands and git does not answer, curation is paused for the project, and these commands read and write nothing there. `--status` prints the machine state line, then the fixed pause notice, and exits 0. `--list`, `--show`, `--restore`, `--reset`, `--clear` and `--configure` (project scope) print the notice as an error, change nothing and exit 1. They ask before they read a ledger file, take a lock or ask you to confirm. `--enable` and `--disable` are not refused: `--disable` records the switch and deletes no queue file. The notice holds nothing from the repository. When git tracks files, it says to run `git ls-files .devflow`, then `git rm --cached <file>` for the files that git lists, in the main checkout, and to delete them if you did not make them. When git did not answer, it says that the check runs again at the next session start, and that you should check that git runs in the project if the notice stays. The pause ends when the files are untracked: the next command or session start asks git again.

## Unified long-term memory

Unified long-term memory keeps a private copy of your Claude Code sessions on this computer and learns from it. It is off by default. Choose each setting in `npx devflow-kit init` and say Yes, or run `npx devflow-kit archive --enable`. Devflow sets up the current project if its settings permit it. Other Git projects set themselves up at their next session start. Later sessions start with the lessons, and [ten commands search them](commands.md#notes-from-past-sessions).

| Command | Result |
|---|---|
| `npx devflow-kit archive --enable` | Turn it on for each Git project that you open |
| `npx devflow-kit archive --enable --project` | Turn it on for the current project only |
| `npx devflow-kit archive --disable` | Turn it off in every project and keep the stores |
| `npx devflow-kit archive --disable --project` | Turn it off for the current project and keep its store |
| `npx devflow-kit archive --status` | Show each project, and the health of the current one |
| `npx devflow-kit archive --purge --project` | Turn off the current project and delete its store, after a typed yes |
| `npx devflow-kit archive notes <words>` | Search the lessons and the old decisions and pitfalls |

Devflow passes each other command to the archive, for example `devflow archive recall search <word>` or `devflow archive forget <session id>`. Run `devflow archive curation status` to see the state of the lessons.

**Requirements.** The archive needs macOS or Linux, Node.js 22.22 or later, and a Git project. It needs Claude Code 2.1.286 or later, with `claude` on PATH. It does not support Windows, folders without Git, submodules, separate Git folders or bare repositories. The lessons need a signed-in Claude Code. With only an API key, the archive writes no lessons.

**Consent.** The file `~/.devflow/archive/consent.json` holds your choice for the machine and for each project. If the consent file exists, `--disable --project` sets a project to `no`. A later `--enable` for the machine does not change that. To turn the project on again, run `--enable --project`. If there is no consent file, `--disable --project` saves no choice. If you turn the archive on later, run `--disable --project` again to keep this project off. A repository can keep the archive off with `"curation": false` under `features` in its committed `.devflow/project.json`. No repository file can turn the archive on.

**What it stores.** The store is `.git/archive-store/` in the main checkout, and all linked worktrees share it. Git does not add or share it. The archive removes known secrets before it writes a file. Redaction cannot find each secret. Parts of the copies go to Claude to write the lessons. The copies stay with no time limit until you delete them. If you turn it back on, it can learn from the saved copies. Deletion of a clone deletes its store. A second clone is a new project with its own store. Claude Code's own memory stays as you set it, so a session can load notes from both.

**Session cost.** One MCP server process starts per session. Archive hooks add time when they run. At session start, the archive can load up to 4,400 characters of lesson context and a short recall guide.

**Limits.** The calls that write the lessons use your Claude Code account. For each project, the archive makes at most one call in 30 minutes and ten calls in 24 hours. The daily limit is 150,000 input and output tokens for each project and UTC day. Before a call, the archive adds an estimate of that call to the tokens of the day. If the sum is more than the limit, the call waits for the next UTC day. The archive loses no session text. The check uses an estimate, so a larger call can go over the limit. Run `devflow archive --status` to see the calls, the tokens and any wait for a daily limit.

**Old decisions and pitfalls.** The archive never deletes the old decisions and pitfalls in `.devflow/curation/` or `.devflow/learning/`. With the archive on, `notes` finds the entries in force, with their old numbers. Setup turns off [curation](#curation) if the project has a `.devflow` folder. If the folder does not exist, `devflow archive --enable` leaves curation on. After Devflow creates the folder, run `devflow archive --enable` again. If the personal config sets curation to `true`, both run. If you delete the old folder, its entries are gone.

**Version 4.0.0.** Version 4.0.0 removes working memory, curation and ambient mode. The old working memory command is `devflow memory`. For Unified long-term memory, run `devflow archive --enable`. Keep the old folder to keep its entries.

**Way back.** `devflow archive --disable` stops storage and removes the project hooks. It keeps each store and prints its path and size. If the optional package is unavailable, `devflow init --reset` in a terminal turns the archive off unless you pass an archive flag. Devflow lists an older `.archive/` store only if it has an archive project record. The archive restores the old curation setting from the store. If you deleted the store by hand, remove `features.curation` from `.devflow/config.json` yourself. If the config file changed after setup, the output names the file and the key that you must restore.

Before `--purge --project` asks for a typed yes, it shows the path and size of the shared store. If an active store and an older `.archive/` store both exist, the purge keeps the older store.

To go back to an older version, first run `devflow archive --disable`. Then install that version and run `devflow init`. If you did not run `--disable` first, delete `~/.devflow/archive/consent.json`. That stops all archive work.

**Limits.**

- If setup succeeds where you say Yes, the archive stores the next session in that project. In each other project, the first session sets it up. The archive stores the next session, not the first. It does not store forked sessions.
- After a team commits `"curation": false`, an open session goes on until the next session start.
- A symbolic link at `~/.devflow` or in the archive folder keeps the archive off. The command names the link.
- Devflow sets up the archive in a linked worktree only if its project lists it. If you moved a worktree by hand, run `git worktree repair <new path>` in the main checkout. `git worktree move` needs no repair.
- If setup fails and no notice exists, the next session start can record a code but shows no archive notice. While the code stays, later starts show one line with the code. Run `devflow archive --status` to see the cause and the next step.
- `ARCHIVE_NEEDS_UPDATE`: Devflow leaves a stand-alone archive as it is. If Devflow cannot check the store, it also leaves the store as it is. Devflow checks the records of both stores. It checks up to 100,000 entries in the session folders of the active store.
- `ARCHIVE_OTHER_SESSIONS`: The store holds sessions of other agents. Devflow keeps the store and leaves the archive off for this project. If the selected bundle can use the store and its session IDs, Devflow shows a `forget` command. To turn the archive on here, use `forget` for each of those sessions. Then run `npx devflow-kit archive --enable --project`.
- `ARCHIVE_CLEANUP_PENDING`: The archive is off for this project. Devflow could not remove its hooks. At the next session start, Devflow tries again if the same Devflow store is available.
- To repair damaged archive files, see [Installation Paths](reference/file-organization.md#installation-paths).

A full uninstall turns it off and keeps each store. See [Uninstall](#uninstall).

## Working Memory

Version 4.0.0 removes working memory (`devflow memory`). Use `devflow archive --enable` for [Unified long-term memory](#unified-long-term-memory).

Working memory does not run on Windows. You can still clear old queues. See [Windows](#windows).

Working memory is off by default on new installs. A standard re-init keeps your choice.
`devflow init --reset` restores the off default.
The note has a limit of 8 KB (8,192 bytes). Use one worktree for each parallel session.
See [Working Memory](working-memory.md) for the note format and restore rules.

| Command | Result |
|---|---|
| `npx devflow-kit memory --enable` | Enable working memory in every project (a repository can opt out) |
| `npx devflow-kit memory --disable` | Disable working memory in every project; drains the queue of the current project |
| `npx devflow-kit memory --status` | Show the state |
| `npx devflow-kit memory --clear` | Clean up queue files from the current project or from all projects |

The memory folder of a checkout (`.devflow/memory/`) is paused while git tracks a file in it, or while a `.git` entry stands and git does not answer. `memory --status` asks at the git root of the current directory. For a paused folder it prints the state, then the fixed memory notice, and exits 0. `memory --clear`, `memory --disable` and `devflow init --no-memory` skip the queue drain of a paused project, leave its queue files in place and print the notice. `memory --clear` prints it as a warning for each paused project. The other two print `The memory queue was not drained.` and the notice. The notice says what is paused and why. When git tracks files, it says to run `git ls-files .devflow`, then `git rm --cached <file>`, in this checkout, and to delete the files if you did not make them. When git did not answer, it says that the check runs again at the next session start. The memory hooks and the memory worker read and write nothing in a paused folder (see `docs/reference/hooks.md`).

## Feature Knowledge

| Command | Result |
|---|---|
| `npx devflow-kit knowledge list` | List knowledge bases. On Windows, show the path of the index instead. |
| `npx devflow-kit knowledge --enable` | Enable feature knowledge |
| `npx devflow-kit knowledge --disable` | Disable feature knowledge |
| `npx devflow-kit knowledge --status` | Show current status |

`/devflow:plan`, `/devflow:implement`, `/devflow:code-review`, `/devflow:resolve`, `/devflow:self-review` and `/devflow:bug-analysis` end with one line: `Feature knowledge: used a, b; covers changed files but not used: c`. If a name in the second part should have been used, improve the description of that knowledge base.

On macOS or Linux, run `knowledge list` from the checkout root. It is a bounded devflow reader, not a general Open Knowledge Format (OKF) consumer. It reads legacy and OKF knowledge bases under the bundle root `.devflow/features/`. One bundle can contain both formats. The OKF index uses `* [{areas}]({slug}/KNOWLEDGE.md) - {description}` for each entry. The command uses each knowledge file's frontmatter as the source for its description, even if the index is absent.

One `Skipped` warning gives counts by reason. It says the list is incomplete if an input exceeds a read limit. `devflow init` installs `~/.devflow/scripts/knowledge-okf.cjs`. The Knowledge agent uses this helper to check and convert the bundle before a write.

`memory --status`, `curation --status` and `knowledge --status` report the machine-wide switch. A repository can only narrow it: when the switch is on but the current directory's repository turns the feature off — under `features` in the committed `.devflow/project.json`, or in your personal `.devflow/config.json` — the output adds `Effective here: disabled (<file>)`, naming that file. When nothing narrows it, the line is absent and the output is unchanged. `knowledge --status` also prints `Effective here: disabled (<file> is unreadable)` when a repository file exists but is not a JSON object: commands then switch knowledge write-back off, while memory and curation capture carry on as the machine switch says. `--enable` turns a feature on in every project, and says so, but a repository can still opt out this way.

If `~/.devflow/manifest.json` is damaged or Devflow cannot read it, the hooks save nothing for working memory and curation. `memory --status` and `curation --status` then say `disabled`. `knowledge --status` still says `enabled`, because no hook reads that switch. All three name the file and tell you to run `devflow init`. The exit code stays 0.

When the current checkout's `.devflow/config.json` is tracked by git, `memory`, `curation`, `knowledge`, `tracker --status` and `gates --status` also warn that devflow ignores it — the file holds personal settings, and a committed copy would let a branch set them for whoever checks it out — and say how to fix it: untrack the tracked entry with `git rm --cached`, then check or delete the file, because untracking leaves the committed bytes on disk as your personal file. The warning never prints the entry names.

## Behavior

The behavior rule is opt-in and off by default. It asks agents to write replies in ASD-STE100 Simplified Technical English: short sentences, one idea each, common words, active voice, simple tenses. Code, commands and quoted text keep their own form.

| Command | Result |
|---|---|
| `npx devflow-kit behavior --enable` | Turn it on (installs the rule) |
| `npx devflow-kit behavior --disable` | Turn it off (removes the rule) |
| `npx devflow-kit behavior --status` | Show whether it is on and whether the file is installed |

The rule is feature-owned (not plugin-scoped), like the compliance rule, and installs only while rules are enabled (`devflow rules --enable`). `--enable` and `--disable` write the machine switch `features.behavior` and update the installed file at once. `devflow init --behavior` / `--no-behavior` set the same switch: a plain re-init keeps it and `--reset` returns it to off. A shadow at `~/.devflow/rules/behavior.md` replaces the shipped text.

## TDD

The TDD switch is on by default. With it on, the installed Code agent is told to write one failing test first for each acceptance-criterion behaviour and preloads the `devflow:test-driven-development` skill. Its report has one `Red run:` line for each such test: the test name and the failure that the agent saw, or `no failing run` with the reason. `/devflow:implement` shows these lines. They are the word of the agent: no script checks them. With it off, the installed Code agent has none of the test-first text, the installed Triage agent no longer says that the Code agent works test-first, and the skill is not installed.

| Command | Result |
|---|---|
| `npx devflow-kit tdd --enable` | Install the Code agent with the test-first text and the TDD skill |
| `npx devflow-kit tdd --disable` | Install the Code agent without them, and remove the TDD skill |
| `npx devflow-kit tdd --status` | Show the switch and whether the installed files match it |

The switch changes only the installed files: no command or agent spawn reads it at run time. Both states keep the other test rules: one test for each acceptance-criterion behaviour, an edge-case test only for a named case, tests for trust boundaries, data loss, security and fail-closed paths, and the regression test for a bug fix. `--enable` and `--disable` write the machine switch `features.tdd` (absent means on) and converge the installed files at once, with the same converge as `devflow curation` and `devflow compliance`. A plain re-init keeps the switch, and `devflow init --reset` turns it back on. It is a machine setting only; a repository can not set it. With no install manifest, the command records nothing, says that Devflow is not installed, and exits 1. If the converge is skipped (an unreadable manifest, a version skew or an unknown running version) or does not finish, the command keeps the switch, says so, and exits 1; run `devflow init` to apply it.

## Design

The UI design check is off by default. It adds an alignment check to `/devflow:implement` and Evaluate. It does not render screens or compare screenshots.

```bash
npx devflow-kit design --enable
npx devflow-kit design --disable
npx devflow-kit design --status
```

`--enable` and `--disable` set `features.design` on this machine and update the installed prompts. A repository cannot set this switch. A plain re-init keeps the switch. `devflow init --reset` sets it off. Init has no design flag or wizard step.

`--status` shows the switch state and the last verified prompt variant. If the status shows `mismatch` or `unknown`, run `devflow init`. If the prompt update fails, the command keeps the new switch value and exits 1. Run `devflow init` to apply that value.

See [UI design files for `/devflow:implement`](commands.md#ui-design-files) for the input formats and limits.

## Compliance

Manage this machine's compliance frameworks: the always-on compliance rule, the frameworks stamped into the compliance skill, and whether the workflow commands carry steps that post to GitHub or a tracker.

| Command | Result |
|---|---|
| `npx devflow-kit compliance --status` | Show frameworks, skill/rule state, posting state and the repo's evidence policy |
| `npx devflow-kit compliance --enable` | Enable compliance on this machine (installs the stamped rule, the posting steps and the posting references) |
| `npx devflow-kit compliance --disable` | Disable it (removes the rule and every posting step and reference; frameworks remembered) |
| `npx devflow-kit compliance --set gdpr,hipaa` | Set active frameworks (comma-separated IDs) |
| `npx devflow-kit compliance --set ""` | Zero frameworks: generic controls only (stays enabled) |

Available frameworks: `gdpr`, `hipaa`, `pci-dss`, `soc2`, `iso-27001`, `sox`

**HIPAA and the Devflow relay.** Anthropic's HIPAA configuration for Claude Code does not apply to a session with a custom `ANTHROPIC_BASE_URL`, and the [Devflow relay](reference/proxy.md) sets one ([Anthropic: HIPAA setup](https://code.claude.com/docs/en/hipaa-setup)).

The compliance skill and compliance rule are feature-owned (not plugin-scoped); compliance is off by default. **Every install carries the skill and all six framework references**, whatever this machine selects, because a repository can declare its own frameworks. The machine switch owns three things: the **rule** — installed and stamped with your frameworks when compliance is on, absent when it is off — the **stamp** on the skill's SKILL.md (your frameworks, or a neutral stamp when off), and the **posting steps** of the workflow commands (below). SKILL.md and the rule are **dynamically composed** at install time from per-framework fragments. `--status` shows `[shadowed]` when a skill shadow is present; `[shadowed, composition skipped — per-framework sections absent]` when the shadow has no composition tokens (C1 passthrough), and names any framework id in the manifest that the registry does not know.

**Posting steps.** With compliance off, the default, `devflow init` installs the compliance-off build of the `/devflow:implement`, `/devflow:resolve`, `/devflow:code-review`, `/devflow:bug-analysis`, `/devflow:plan` and `/devflow:release` commands and of the Git, Track and Triage agents. That build has no step that posts test-plan evidence, review or resolution summaries, backlog entries, review-thread replies, plan artifacts or release back-links to GitHub or a tracker. Results stay in local files under `.devflow/docs/`, and each command names the path and marks it `(local; not posted)`. Where the repository requires evidence, each command also prints `TRACEABILITY: DEGRADED (compliance off on this machine; the repository requires evidence)` once, because it posts nothing. The install also leaves out the references that hold a posting step: the files of the posting operations in the `devflow:git` skill, the publication-gate document, the GitHub posting recipes (`github-posting.md`) and the `/devflow:implement` reference for the evidence questions. The evidence publish script, `verify-evidence.cjs publish`, refuses to post with compliance off. It reads only `~/.devflow/manifest.json`, prints `TRACEABILITY: DEGRADED (compliance off)` (or `TRACEABILITY: DEGRADED (compliance state unreadable)` when it cannot read that file) and exits 2 with no gh call. Only the machine switch picks this build: a repository `compliance` key keeps the review lens on, locally, and never restores a posting step.

- **Init.** On a machine with an earlier install, init prints one notice when it changes to the compliance-off build. It also does this if the earlier install has no record of its build. On a first install, the notice needs `--verbose`. It prints no notice if the record already shows compliance off.
- **Changing the switch.** `--enable`, `--disable`, `--set` (a frameworks-only `--set` too) and the interactive enable each converge the installed commands, agents and `devflow:git` references at once, so the result equals a fresh install with the same switches, apart from stamps. With compliance off, `--disable` removes the omitted references. With compliance on, `--enable` puts each one back with the same bytes. The summary line counts the references it wrote (`N reference file(s) written`) and removed (`N reference file(s) removed`). `devflow curation` and `devflow init` use the same converge. If `--disable` cannot show that no installed file still posts, it records the switch as off, lists the files that still post (a command, an agent or a reference), and exits 1. The hint then says to run `devflow init`, and to delete by hand a file that init cannot remove. If `--disable` cannot remove the compliance rule, it names the rule file, prints no success line and exits 1. The command writes the switch under the install manifest lock, so a change that another devflow run wrote in between stays. If it cannot take the lock, it writes nothing and exits 1. On a version skew or with no manifest, it exits 1 and says that posting steps remain installed until `devflow init`. An enable whose converge is skipped warns and exits 0, and the installed commands stay as they were until `devflow init`.
- **`--status`.** It adds the line `Posting: installed | not installed | mismatch (run devflow init) | unknown (run devflow init)`. The line reads the install record that init and the converge write after a clean converge. A record that is absent or unreadable shows `unknown`, and only a clean converge writes it again.

**The review lens is per repository.** `/devflow:code-review` and `/devflow:plan` run the compliance review from the local settings line's `COMPLIANCE` field: this machine's frameworks plus the ids in the repository's `.devflow/project.json` `compliance` list — `generic` controls only when either declares compliance with no ids, and no lens at all when neither declares it. The reviewing agent loads `references/{id}.md` for those ids and no others, so a repository declaring `hipaa` gets a HIPAA review on a machine with compliance off, and that machine's rule is never installed or changed by it. When the lens is on, `/devflow:implement`, `/devflow:resolve` and `/devflow:debug` add one line to each Code agent's prompt that tells it to load the compliance skill and those references, and `/devflow:code-review` and `/devflow:plan` add one to the compliance-focus spawn. With the lens off no prompt carries anything about compliance.

**Evidence policy.** Enabled compliance — at any framework count, zero included — makes `required` the floor of the evidence policy on this machine: a repository with no committed evidence setting (`evidence` in `.devflow/project.json`) resolves `required`, and a committed `standard` is raised to it. A repository is held to the same floor when its `.devflow/project.json` — on the default branch, its tracking branch or the working tree, never HEAD alone — carries a `compliance` key, whatever its value. `--status` also shows the policy resolved for the current directory's repository, as `Evidence policy: <required|standard> (source: <file|worktree|default|invalid|error>)` plus any warnings (`remote-unavailable`, `invalid-file`, `raised-by-compliance`, `pr-changes-policy`). When the repository declares `compliance`, `--status` adds, under `Frameworks:`, the lines the review lens is folded from: `Repository: <ids> (.devflow/project.json)` for this checkout's file (`Repository: generic controls only (.devflow/project.json is unreadable)` when it cannot be read), `Default branch: <ids> (its .devflow/project.json)` for the default branch's copy as your clone's tracking branch holds it — each only when that copy declares `compliance` — and `Effective here: <ids> (this machine + the default branch + this checkout)` — the union the review actually loads. An empty or malformed list reads `generic controls only`. While a retired `.devflow/policy.json` is in the working tree it adds a `Migration:` hint: the file is never read, and where `project.json` has no `evidence` its presence alone holds the repository at `required` (`invalid-file`), so the hint prints the `project.json` line for each value — `{"version":1,"evidence":"standard"}` or `{"version":1,"evidence":"required"}` — and says to keep `policy.json` until every teammate runs devflow 3.0 or later. `--enable` and `--set` print the keys to add to `.devflow/project.json` on the default branch — `{"version":1,"evidence":"required","compliance":[…]}` with this machine's frameworks — merged into the file when the repository already has one, never replacing it, so the policy applies to everyone working in the repository. The CLI never writes that file: the team owns it.

## Issue Tracker

Select which issue tracker devflow's traceability speaks to. `github` is the default and needs no configuration.

| Command | Result |
|---|---|
| `npx devflow-kit tracker --status` | Show the effective provider, conventions and attempts left. Change nothing. |
| `npx devflow-kit tracker --set jira` | Set the machine's default provider |
| `npx devflow-kit tracker --set github` | Back to the default (there is no --no-tracker) |
| `npx devflow-kit tracker --servers atlassian,linear` | Tracker servers that Track and Setup can use |
| `npx devflow-kit tracker --servers default` | Back to the default list |
| `npx devflow-kit tracker` | No flag: print usage and the valid provider IDs |

Valid provider IDs: `github`, `jira`, `linear`. The ID is matched **exactly** — `JIRA`, `jira ` and `jira-cloud` are rejected with an error rather than repaired, so a typo never silently selects a tracker you did not name. `--status` wins over `--set` and `--servers`; `--set` and `--servers` may be combined.

The machine default is stored in `~/.devflow/manifest.json` under `features.tracker.provider`. A malformed value in that file is self-healed to `github` silently on read.

**A repository can select its own tracker** in its committed `.devflow/project.json`, for example `{"tracker":{"provider":"jira","site":"https://acme.atlassian.net","key":"ACME"}}`. Devflow applies it on each teammate's machine. The order is the repository's `project.json`, the machine default, then `github`. The `tracker` key in your personal `.devflow/config.json` can only select `github` or the same provider. Devflow ignores a `config.json` that git tracks. Track takes these values from the local `resolve-settings.cjs` line. If a personal override names a different provider, Track reports `TRACEABILITY: DEGRADED (tracker configuration mismatch (repository override))` and makes no tracker call. To fix the mismatch, correct or remove that key.

**Every install carries every provider.** The `devflow:git` skill includes the common tracker contract. It also includes the conventions and tool-call contracts for Jira and Linear. With compliance off, devflow omits the posting references and the publication-gate document. Devflow installs Setup unless you own an agent named Setup. `devflow tracker --set <id>` therefore installs nothing: it writes the manifest, re-arms the attempt counters and writes the `~/.devflow/.tracker.enabled` sentinel (the provider's name; removed for `github`), in that order.

`devflow tracker --status` prints the machine provider; an `Effective:` line when the current directory's repository selects one — `Effective:   jira (project)`; whether the effective provider's conventions file has been learned, and its path — `none` on GitHub, which learns no conventions; and a `Mechanics:` line — `installed (N file(s))`, `MISSING — run devflow init`, or `unreadable (<errno>)`. The three are different facts with different remedies: nothing installed is fixed by an install, a permissions problem is not.

**Tracker servers.** The installer adds one `mcp__<name>` entry per tracker server to the `tools:` line of Track and Setup. The default list is `atlassian`, `jira`, `claude_ai_Atlassian`, `linear`, `linear-server`, `claude_ai_Linear` (a claude.ai connector is `claude_ai_<Name>`); `github` is left out. `--servers` stores the list in `features.tracker.servers` and re-stamps the installed agents at once; `default` removes the key. Names match `^[A-Za-z0-9_-]{1,64}$`, may not contain `__`, and are capped at 32. A server under a name not on the list is unreachable and reports `TRACEABILITY: DEGRADED (no tracker tool for {capability})`. If two listed servers offer the same capability, devflow calls neither. Run `devflow tracker --servers <one name>` to select one. `--status` prints a `Servers:` line. `devflow init --reset` restores the default list.

### When the wizard asks

`devflow init` asks for a provider only when the question can be answered interactively:

| Invocation | Asks? |
|---|---|
| `--customize` in a terminal | Yes |
| First install in a terminal, with No to the recommended settings | Yes |
| First install in a terminal, with Yes to the recommended settings | No. The provider starts on `github`. |
| Plain repeat install in a terminal | Only if the setting is new |
| `--plugin`, `--recommended`, or no terminal | No |
| Any run with `--tracker <id>` | No. The flag sets the provider. |

`--reset` starts the provider on `github`.

### Learned conventions

For Jira and Linear, devflow can start Setup at session start if the conventions file is absent. If you own an agent named Setup, devflow does not start it. Devflow's Setup writes `~/.devflow/tracker/{provider}.md` with values such as project key, required fields, workflow transitions and reference format. It uses `# UNRESOLVED:` for an unresolved value. Setup writes the file **once or not at all**, mode `0600`, and it is never overwritten: to re-learn, delete it. Each provider has its own file, learned from the **first repository that uses that provider**; a second Jira repository with a different project key reads the first one's file, and the key and site in its own `project.json` take precedence over it.

The conventions files are **per-developer, not team-shared.** They live in your home directory, not the repository, so every teammate gets their own — and they are treated as **your content** on `devflow uninstall`: an artifacts-only sweep keeps them. If `provider:` does not match, devflow reports `TRACEABILITY: DEGRADED (tracker configuration mismatch (conventions file))` and makes no tracker call. If the file is damaged, devflow reports `TRACEABILITY: DEGRADED (tracker configuration unreadable)` and makes no tracker call. If the file is absent, devflow uses neutral defaults.

Upgrading moves an existing `~/.devflow/tracker.md` to `~/.devflow/tracker/{provider}.md`, by the provider its frontmatter names, once; a file whose frontmatter names no provider stays where it is, with a warning. Existing `tracker.md.{previous}.bak` files are left alone as your content.

### The inference attempt cap

Background inference is capped at **5** attempts per provider, counted in `~/.devflow/.tracker.{provider}.attempts`, so a permanently unreachable tracker cannot respawn a background agent at every session start forever — and one broken provider cannot use up another's attempts. `devflow init` and `devflow tracker --set <provider>` reset all counters. `devflow tracker --status` shows attempts left for the effective provider without a reset:

| Command | Re-arms? |
|---|---|
| `devflow init` (any run, any path) | Yes |
| `devflow tracker --set <id>` | Yes |
| `devflow tracker --status` | No |
| `devflow tracker --servers <names>` | No |

If no attempts remain, run `devflow tracker --set <provider>` as shown in the status note. This command also sets the machine default. You can use the current machine default to reset all counters without a provider change.

### Release trace on Jira and Linear

`/devflow:implement` puts the same issue link in the pull request and one commit. A closing link marks a finished issue as shipped. `Refs` traces partial work without marking the issue as shipped. For the key `GH`, finished work also gets `Refs`, because GitHub reads `GH-142` as its own issue 142. The release does not mark that issue as shipped.

On GitHub, under [Allow squash merging](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-squashing-for-pull-requests), choose **Pull request title and description** or **Pull request title and commit details**. The **Pull request title** choice loses the issue link unless the title has the link. With [merge commits](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-merging-for-pull-requests), the release always finds the issue in the branch commits. Choose **Pull request title and description** there too. With another choice, the release lists the merge commit as untraced.

If you [connect Linear to GitHub](https://linear.app/docs/github), the closing link lets a merge move the issue to the team's merge status. The default is **Done**. The team can change it.

### Known Unknowns — Linear

Two facts behind Linear traceability are **inherited rather than measured**, and devflow states them instead of presenting a guess as a measurement.

- **The comment-body cap is borrowed.** Devflow truncates a Linear comment at 32,767 characters — the cap it uses for Jira. Linear publishes no cap that devflow has measured. Borrowed too generously, a long post is rejected at the tracker and degrades with a reason; borrowed too strictly, a body that would have fit is truncated with a pointer to the local artifact. Either way nothing is lost silently.
- **A duplicate back-link is possible.** On a stock Linear workspace devflow cannot ask the tracker which account it is, so it cannot tell its own comments from anyone else's — the lowest rung of its dedup ladder, rank 4. It therefore **posts with a warning** rather than staying silent: every run emits `TRACEABILITY: DEGRADED (dedup unavailable — duplicate possible)`, and each comment carries a first-line marker plus the devflow project URL so a later run can recognise it. A missing release back-link is worse than a second one you were told about.

Both are tracked in [issue #343](https://github.com/dean0x/devflow/issues/343), which names the two files the borrowed values live in so a measurement lands in one change.

## Gate Level

The gate level is one of three words that say how much checking a command applies. A command reads it from the one local settings line, as `GATE_LEVEL=<full|standard|lean>`, never from a file.

| Level | Meaning |
|---|---|
| `full` | The most checking. Any value that is not one of the three levels also reads as `full`. |
| `standard` | The default when no level is set. |
| `lean` | The least checking. |

What each command does at each level:

| Command | `full` | `standard` | `lean` |
|---|---|---|---|
| `/devflow:code-review` | Every focus that fits the diff | No TypeScript focus. On code, Dependencies only when a manifest changed | On code: Security, Testing and Reliability. Compliance stays on every diff while its lens is on |
| `/devflow:plan` | All agents and the Synthesize steps | One Explore round, two gap agents, one Plan agent and the design review | Same as `standard` |
| `/devflow:implement` | Polish, Harden, and up to two Fix rounds after Evaluate | No Polish. One Evaluate pass and at most one Fix round | Same as `standard`, plus the lint pack. No Harden on a docs-only diff |
| `/devflow:resolve` | Polish. Fixes each real fault and drops what is no real fault | No Polish. Fixes the more severe findings. Defers or drops the lower ones | Same as `standard` |

The quality gate level box summarizes these checks:

| Check | `full` | `standard` | `lean` |
|---|---|---|---|
| Review agents for code changes | 8 to 19 | 8 to 18 | 3 |
| Review agents for docs only | 3 | 3 | 3 |
| Polish (cleans up the code) | yes | no | no |
| Tests and lint | yes | yes | yes (1) |
| security | yes (2) | yes (2) | yes (2) |
| critical and high | yes | yes | yes |
| medium | yes | some (3) | some (3) |
| low | yes | no | no |
| older than your change (4) | yes | no | no |

With compliance on: one more review agent at each level. The last five rows describe which real findings get a fix.

1. `lean`: `/devflow:implement` also runs the project `lint-pack` script, if any.
2. If the command does not fix a security finding, it asks you to decide.
3. Fix cases include wrong results, hidden errors, useless tests and text. The report lists deferred findings.
4. Security findings always count, including those older than the change.

The other commands ignore the level. At depth `small`, `/devflow:plan` does the same at every level. Harden grades neither naming nor consistency. `/devflow:code-review` has a Consistency focus at `full` and `standard`, and at `lean` only when docs changed and no code did. Polish also improves both: in `/devflow:implement` and `/devflow:resolve` at `full`, and in `/devflow:self-review` at every level.

**What reads it.** `/devflow:code-review` picks its focuses by level. `full` runs every focus. `standard` drops TypeScript, and drops Dependencies on a code diff that changes no dependency manifest (a lockfile alone does not count). `lean` runs Security, Testing and Reliability on a code diff. While the compliance lens is on, every level and every diff also runs Compliance. A docs-only, tests-only or lockfile-only diff runs a smaller set of its own, and Security runs at every level. At depth `normal`, `/devflow:plan` runs its full shape at `full`, and at `standard` and `lean` it runs one Explore round, two gap-analysis agents (security on its own), one Plan agent and the design review, with no Synthesize step. At depth `small`, `/devflow:plan` runs at every level no Explore agent, the security gap agent alone, one Plan agent and the design review. Gate 0 proposes the depth for each run, and you confirm it. A raise signal never gets `small`. Security, the design review and Gates 0, 1 and 2 run at every level and depth, and the Compliance agent runs on its own trigger. `/devflow:implement` runs the lint pack at `lean`: its Phase 6 Validate runs the project's `lint-pack` script, if it has one. `/devflow:implement` and `/devflow:resolve` also read a level reference at `standard` and `lean`, and name the level in their report. `/devflow:resolve` names it in `resolution-summary.md` too. At `standard` and `lean`, both skip Polish: `/devflow:implement` in Phase 3 and `/devflow:resolve` in Phase 6. `/devflow:resolve` applies this in each worktree that is at that level. At `full`, `/devflow:resolve` fixes each real fault in a touched file, at each severity and age, and lists a finding that is no real fault under `No Effect`. A critical or high finding, and a medium text or style finding, is never dropped as no real fault. `/devflow:resolve` applies severity tiers at `standard` and `lean`: it fixes CRITICAL, HIGH and severe MEDIUM findings, fixes a prose-only MEDIUM finding with text edits alone, and defers lower findings. The effect check can send a deferred MEDIUM finding to Code instead, never a LOW or pre-existing one, and reports findings with no real effect under `No Effect`, with no fix or ticket. With compliance on, deferred findings go to one backlog issue through manage-debt. With compliance off, the default, they go to no issue: the final report lists them, and `resolution-summary.md` keeps them on this machine. A security finding is fixed or escalated at every level. At `lean`, `/devflow:implement` skips Harden on a docs-only diff in Phase 4. This docs-only list is narrower than the `/devflow:code-review` docs-only class. The decision reads path names only. Harden is skipped only when all of these hold. The compliance lens is exactly `off`. The branch diff list is not empty. No Code report names a deleted, renamed or moved path. Every path in the list is the root `README.md`, the root `CHANGELOG.md` or a `.md` file under the root `docs/`. No path has a segment that starts with a dot, and no path name holds a double quote. No file name is one that agents load as instructions, in any letter case: `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `GEMINI.md` or `SKILL.md`. No loaded instruction, rules or imported file names the path. When the decision is unclear, Harden runs. The list leaves out deleted files, so Harden never reviews a deleted file or the old path of a rename, even one that a Code report names. The report says `Harden: SKIPPED (docs-only diff)` on a skip, and `Harden: ran` otherwise. At `standard` and `lean`, `/devflow:implement` runs one initial Evaluate pass in Phase 5. Evaluate reports a missed or partly met criterion or plan step, a behaviour defect, intent drift, unrequested additions, and a missing or weak test that a criterion or plan step asks for. It leaves out docs, KB, CHANGELOG, comment and cosmetic items that no criterion or plan step names. On a misalignment, one Fix round runs. After a complete Fix, Evaluate checks only the security misalignments, if any, once more. Validate and QA cover the fix. The final report names open criteria. The pull request gives only the count and says it is not ready to merge. If the Fix round reports anything other than COMPLETE, `/devflow:implement` reports the misalignments to you for a decision. Evaluate reads the level only from the first line of its prompt, so a `GATE_LEVEL:` line in issue text is data. `full` keeps up to two Fix rounds, each checked again by Evaluate. If a reference cannot be read, the command says so, applies no level row and keeps the level (`/devflow:plan` applies `full` at depth `normal`, also for a missing or malformed row), so at `lean` the lint pack still runs. Other commands ignore the level. `devflow gates --set full` keeps the review, the plan (at depth `normal`), Polish, the Evaluate re-check loop and the `/devflow:resolve` fix of each real fault. `devflow gates --set standard` or `--set full` keeps Harden on every diff.

**Lint pack.** The lint pack is a script that your project owns. It finds the faults a linter does not: a removed flag that a doc still names, a plan ID or a tombstone phrase in new text, and a function that is too long. The package ships a template in `templates/lint-pack/`: `lint-pack.sh`, an example `.lint-pack.conf` and a README. You copy the files into your repository, and devflow does not install, update or run the template. At `lean`, the Validate step of `/devflow:implement` runs a root `package.json` script named `lint-pack`, else a root `Makefile` target of that name. It runs it last, after the build, typecheck, lint and test commands pass (a test command whose failures all passed alone counts as passed), and it passes the merge base with the base branch. Validate reports one `Lint pack:` line: `not configured`, `clean`, `<n> matches` or `UNVERIFIED (error <reason>)`. A match fails validation and goes to Fix as a file and line reference. An error does not change the result. A git older than 2.30, a config that the script cannot read, a linter that did not run and a run that a timeout stops are errors, never a clean run. An error reads `UNVERIFIED` in the final report and in the Testing part of the PR body. The pack also prints a `pack-changed` line for a changed build-file line in the compared range that names `lint-pack` or `BASE`, a `pack-dirty` line for an uncommitted change to a pack file, and the base it compared. Known limit: the pack prints the base it compared (`base <sha>`), but Validate does not check that base yet, and issue #537 adds that check. Fix does not edit the lint pack, its config, its build-file entry or any `.gitattributes` to clear a match. Fix does not silence the linter to clear a match, with a disable comment or a linter-config change. It reports the match under Blockers. The re-validation that you ask `/devflow:implement` for runs the pack. At `lean`, the re-validation after QA fixes also runs the pack over the branch, and its `Lint pack:` line, or `UNVERIFIED` when it prints none, replaces the one from the first validation. `/devflow:resolve`, `/devflow:self-review` and `/devflow:release` do not run it. When the settings line is not accepted, the level reads `full` and the pack does not run. A level reference that `/devflow:implement` cannot read does not stop the pack. To clear a match that you judge false, add an allow glob to `.lint-pack.conf` or a disable comment, commit it, and ask `/devflow:implement` to re-validate. The template README describes the steps.

| Command | Result |
|---|---|
| `npx devflow-kit gates --status` | The level in effect here, which layer decided it, and the machine default |
| `npx devflow-kit gates --set lean` | Set the machine default: full, standard or lean |
| `npx devflow-kit init --gate-level lean` | Set it during init, with no prompt |
| `npx devflow-kit gates` | No flag: print usage and the valid levels |

**Precedence.** The level in effect comes from the first of these that holds a value:

1. A top-level `gateLevel` key in your personal `.devflow/config.json`.
2. The machine default, `features.gateLevel` in `~/.devflow/manifest.json`.
3. `standard`.

**Raise or lower.** The memory, curation and knowledge switches are narrow-only: a repository file can turn them off but never on. The gate level is not a switch. Your personal `gateLevel` may raise the level above the machine default as well as lower it. The committed `.devflow/project.json` has no `gateLevel`: a key of that name there is ignored, and there is no team floor, so a repository that declares compliance can still run a lower personal level.

**Set it at init.** The quality gate level box shows the checks at each level and the current setting. `Which level?` starts on `standard` for a first install. On a re-init it starts on the saved level, so Enter keeps it. If the saved value is malformed or `null`, Enter writes `full`, the level that already applies. Init uses the shared question gate:

| Invocation | Asks? |
|---|---|
| `--customize` in a terminal | Yes |
| First install in a terminal, with No to the recommended settings | Yes |
| First install in a terminal, with Yes to the recommended settings | No — records `lean` unless a HUD-only record already has a level |
| Plain re-init in a terminal | Only if the setting is new |
| `--plugin` | No |
| `--recommended` flag | No — records `lean` on a new install; keeps any saved choice |
| No terminal and no mode flag | No — keeps the saved level; records none if no level was set |
| `--gate-level <full\|standard\|lean>` | No — the flag sets the level; init refuses this flag with `--hud-only` |

The box above “Use the recommended settings?” names the gate level before you answer. A `--gate-level` flag takes priority over a level from a HUD-only record or the recommended level. If init keeps an invalid value from a HUD-only record, the box omits the level.

Init writes the same field as `gates --set`: `features.gateLevel`. The first full install shows the level in its result. Over saved settings, the gate level line appears only if the recorded value changes, the stored value is invalid, or you use `--verbose`. Warnings still appear without `--verbose`. When the level that applies changes, init adds the prior level, as in `Gate level: lean (was standard)`. It does not add a prior level if that level stays the same or init cannot read it. If init cannot save the manifest, it warns that the gate level did not change. An invalid stored value shows as `invalid (manifest.json; reads as full)`, as in `devflow gates`.

Init never writes the personal key in `config.json`, so a personal level still wins in its repository. `--gate-level` matches the exact value, like `--set`. `Lean` and an empty value exit with code 1 before init writes anything. The error names the valid levels. A missing value also exits with code 1 and gives an `argument missing` error that names the valid levels.

**A manifest that devflow rejects or cannot read.** A manifest is rejected when it is valid JSON with a `features` object that devflow rejects: a required field is missing or mistyped. If a rejected manifest holds a gate level, a promptless init (`--recommended`, or a run with no TTY) and `--hud-only` keep that value as it is stored, a malformed value or `null` included. The summary then warns that init kept the level while it replaced the manifest. When the prompt runs, your answer is the level. The prompt starts on the stored level and says where it comes from, and accepting a malformed or `null` value writes `full`, as for any manifest. A level that you set with `--gate-level` or at the prompt is a choice, even when it equals the stored one, so the warning does not print. A manifest is unreadable to init when init can find no level to keep in it. It is corrupt or not JSON, it is not a JSON object with a `features` object, it is not a regular file, it stores a level that nests too deep to write back as JSON, or it is over 1 MiB and also one that devflow rejects. Init cannot know the level in it. The prompt shows `Current setting: unknown` and starts on `standard`. A promptless run writes no level, and the summary warns that the stored level could not be read, that `standard` (the machine default) applies, and that `devflow gates --set <level>` sets it again. `devflow init --reset` forgets the stored level. If the run records no new level, `standard` applies. Over a rejected manifest, `--reset` still names the level it replaced: a manifest that stored `full` gives `Gate level: standard (default) (was full)` and no kept-level warning. Over an unreadable manifest, the summary has no level to name and no warning.

**Who writes what.** `gates --set` writes the machine default and nothing else: it changes only `features.gateLevel` and `updatedAt` in the manifest, never `project.json` or `config.json`, and it installs nothing and re-arms nothing. A repeat prints `Gate level: <level> (unchanged)` and writes nothing. No command writes the personal key. Set it by hand in the repository's `.devflow/config.json`, which is personal, so keep it out of git:

```json
{"gateLevel":"lean"}
```

The machine default sits in `~/.devflow/manifest.json` as `features.gateLevel`; `gates --set` and `init` write it, and a hand edit has the same effect:

```json
{"features":{"gateLevel":"lean"}}
```

The level is matched **exactly**. `--set` rejects `Lean`, `lean ` with a trailing space and an empty value with exit 1, and names the valid levels. A bare `--set` also exits 1, with Commander's `argument missing` error for `--set <full|standard|lean>`, which names the levels too. It exits 1, with nothing written, when there is no manifest (run `devflow init`), when the manifest is corrupt (a message names the path and says nothing changed) and when the directory cannot be written.

**Invalid values.** A `gateLevel` that is not exactly `full`, `standard` or `lean` is malformed, and this includes `Lean`, a trailing space, an empty string, `null`, a number and a duplicated key. A malformed level reads as `full` and is never repaired:

- A malformed personal value does not fall through to the machine default. Only the level becomes `full`; every other setting reads as if the key were absent.
- A malformed machine value reads as `full` and stays in the manifest as written. Unrelated commands keep it, and so does a promptless init. An init prompt that you accept writes `full` in its place.
- A personal `config.json` or a `project.json` that cannot be read, or a git check that fails, fails the whole settings line closed, and the level is `full`.
- A corrupt manifest and one over 1 MiB read as no machine default, so the level is `standard`. A manifest that is valid JSON with a `features` object but lacks a field devflow requires keeps its stored level.

**A tracked `config.json`.** A `config.json` that git tracks is ignored as if it were absent, so its `gateLevel` does not apply, and `gates --status` warns with the fix (see the memory, curation and knowledge section above).

**`--status`.** It resolves the settings once, writes nothing, and exits 0. Beside a valid `--set` it still only shows the status. Beside an invalid `--set` it prints the error and exits 1, as `tracker` and `compliance` do:

```text
Effective: lean (personal)
Machine:   full
```

The output is titled `Gate Level Status`. The `Effective:` line is the level in effect and the layer that decided it (`default`, `machine` or `personal`). `, invalid` follows the layer when it holds a malformed value, and the warning names `config.json` and says that `full` is in effect; the bad value is never printed. A fail-closed result prints `Effective: full (fail-closed: <reason>)`, or `reason unknown`, with no layer. The `Machine:` line is the machine default: a level, `none` when the manifest records no level or cannot be read, or `invalid (manifest.json; reads as full)`. If the settings resolver cannot load, the first line reads `Effective: level unknown`.

`--status` words its manifest warning one way for a manifest that devflow rejects and another way for one that `devflow gates` cannot read. If the manifest is valid JSON with a `features` object that devflow rejects, the warning says that `devflow init` will replace the file and keep a gate level stored in it, unless you choose another level or use `--reset`. If `devflow gates` cannot read the manifest (it is corrupt, has no `features` object, or is over 1 MiB), the warning says that `devflow init` will replace the file, and that init keeps a gate level stored in it only if init can read the file. If init reports that it could not read the level, set it again with `devflow gates --set <level>`. The two readers differ for a valid manifest over 1 MiB: `devflow gates` cannot read it, and init can read it and keeps its level. What init does in each case is in "Set it at init" above. `devflow init --hud-only` follows the same rules: it keeps the level it can read, and otherwise records no level, warns, and leaves the level to `devflow gates --set <level>`. A plain `devflow init` over a manifest that devflow reads keeps the level.

**Reset, update and uninstall.** `devflow init --reset` forgets the saved machine level. If you choose Recommended, it records `lean`. If you choose each setting, the question starts on `standard`. If the run records no new level, `standard` applies. A personal key in `config.json` survives the reset. `--reset --gate-level <full|standard|lean>` sets the new machine level. A `devflow init --recommended`, a non-interactive `devflow init`, `devflow init --hud-only` and every command that writes the manifest keep the stored value as it is. A manifest that cannot be read holds no value that devflow can keep (see "Set it at init"). An interactive re-init keeps a valid level when you accept the prompt as shown. Over a malformed or `null` value, accepting the prompt writes `full`. A full `devflow uninstall` removes the manifest, and the machine default with it, but the next `devflow init` takes it from the [saved choices](#uninstall); `devflow uninstall --plugin` keeps it. Your personal key lives in the repository's `.devflow/config.json`, which uninstall removes only if you accept the offer to remove that repository's `.devflow/`.

**After an update, run `devflow init`.** The settings line gained the `GATE_LEVEL` field, and the installed command prompts must carry the matching pattern. `devflow init --hud-only` and a plugin-only update refresh the resolver script but not those prompts, so until a full `devflow init` every installed command that reads the settings line falls back to its fail-closed value. `devflow init --hud-only` prints one line when the installed prompts come from a different devflow version than the running CLI.

## Rules

| Command | Result |
|---|---|
| `npx devflow-kit rules --enable` | Install rules from manifest plugins |
| `npx devflow-kit rules --disable` | Remove all installed rules |
| `npx devflow-kit rules --status` | Show installed rules with source plugin |
| `npx devflow-kit rules --list` | Show all available rules with install status and shadow state |
| `npx devflow-kit rules list` | List all rules with install status and shadow state |

A rule is a short text that Claude reads with your prompts. Five core rules load in each project: `security`, `engineering`, `quality`, `reliability` and `context-economy`. The rules of the optional plugins load only for matching files:

| Rule | Files |
|---|---|
| `typescript` | `.ts`, `.tsx` |
| `react` | `.tsx`, `.jsx` |
| `accessibility`, `ui-design` | `.tsx`, `.jsx`, `.css`, `.scss` |
| `go`, `java`, `python`, `rust` | `.go`, `.java`, `.py`, `.rs` |

Rules install from your selected plugins only. The `compliance` and `behavior` rules install when you turn on those features.

## HUD (Status Line)

| Command | Result |
|---|---|
| `npx devflow-kit hud --status` | Show current HUD config |
| `npx devflow-kit hud --enable` | Enable HUD |
| `npx devflow-kit hud --disable` | Disable HUD |
| `npx devflow-kit hud --detail` | Show tool/agent descriptions |
| `npx devflow-kit hud --no-detail` | Hide tool/agent descriptions |
| `npx devflow-kit hud --forecast` | Show the Claude week forecast |
| `npx devflow-kit hud --no-forecast` | Hide the Claude week forecast |

`--status` reports the forecast choice. It applies no changes, even with other flags. You can combine a detail flag and a forecast flag with `--enable` or `--disable`.

**Claude week forecast.** The forecast is off by default. Devflow saves your choice in the `forecast` field of `~/.devflow/hud.json`. `devflow init` keeps your choice. When the HUD and forecast are on, the `weekForecast` component shows estimated quota use at reset in dim text after `7d`. If the rounded estimate exceeds 999%, the HUD shows `>999%`. If the quota will run out by reset, the HUD also shows how long it will last. At 100% used, the HUD omits the countdown.

The HUD uses the same formula as the tokenmeter forecast, but it needs no tokenmeter data. The forecast starts no process and reads no extra file. The HUD uses `rate_limits.seven_day` from the current Claude Code session's JSON on stdin. It treats the value as current at each update.

The forecast needs a quota value from 0% to 100% and a future reset time in epoch seconds. The reset must be no more than eight days away. If `rate_limits` is absent or the week data is absent or invalid, the HUD omits only the forecast. The HUD also omits it for about the first five hours of the quota week.

On macOS and Linux, the HUD shows the weekly Codex quota next to the Claude quota. It also shows the 5-hour Codex quota if your plan has one. When the HUD cache expires, devflow runs `tokenmeter hud` from the path that `devflow init` saves. The cache usually lasts 30 seconds. For readings at least 60 seconds old but less than 10 minutes old, the cache lasts at most 5 seconds.

The command returns the latest saved data. It does not wait for Codex. A refresh is due at 60 seconds. tokenmeter checks recent Codex session logs in the background. It uses the newest data from the logs or the app server.

By default, tokenmeter can start `codex app-server` at most about once per minute per data folder. Codex can then use its stored sign-in to request the limits and the account token usage from OpenAI over HTTP.

To stop the app server and the account usage request, and keep the log source, run:

```bash
npx @dean0x/tokenmeter@0.9.0 config app_server off
```

A window past its reset time shows `reset`. A reading at least 10 minutes old shows its age, for example `· data 10m old`. If tokenmeter cannot find Codex on `PATH`, log data at least 10 minutes old does not show. If neither source has data, the HUD omits the Codex segment. The Claude quota stays visible when available.

**Gemini and Kimi quotas.** These quotas do not show on Windows. The HUD uses the same `tokenmeter hud` result for these quotas and for Codex. Each provider with a valid reading gets its own row after the capacity line. The order is Gemini, then Kimi. The `Providers:` segment shows routing sign-in state, not quotas.

The full row shows a bar, used percent, and reset countdown for each quota window. The labels `5h`, `7d`, and `1mo` mean five hours, one week, and one calendar month. The HUD uses the highest used percent across pools that have not reset for each window. On a tie, it uses the primary pool first, then the provider's pool order. The primary pools are `gemini` for Gemini and `main` for Kimi.

The HUD shows red `limited` if any eligible pool has not reset and reports a limit or 100% use. Below 100 measured columns, each row shows only the window with the highest used percent, with no countdown. On a tie, it shows the longer window. If the HUD cannot measure the width, it shows the full form.

The HUD hides the row when all windows have reset or the last valid reading is at least 10 minutes old. After a failed refresh, the HUD can hide the row until a later refresh succeeds.

Gemini and Kimi limit checks are off by default. Turn on only the checks you want:

```bash
npx @dean0x/tokenmeter@0.9.0 config gemini_limits on
npx @dean0x/tokenmeter@0.9.0 config kimi_limits on
```

When a check is on, tokenmeter uses the stored sign-in to ask that service for limits over the network. It does this at most about once every five minutes per service. A HUD cache miss can start this refresh. Devflow never writes the tokenmeter config.

To stop a check, run its `off` command:

```bash
npx @dean0x/tokenmeter@0.9.0 config gemini_limits off
npx @dean0x/tokenmeter@0.9.0 config kimi_limits off
```

After an upgrade, run `devflow init` again to install the HUD and save the tool path. If the npx cache clears and the saved path is lost, run `devflow init` again.

When the curation ledger (`.devflow/curation/decisions-ledger.jsonl`) exists and git tracks a file in a curation data folder, or does not answer, the HUD shows no curation counts and no skip line.

On Windows, a quoted `statusLine` command can point to the Devflow script in this install or a previous home folder. For a previous home, the absolute path must end in `/.devflow/scripts/hud.sh` or `/.devflow/scripts/statusline.sh` and contain only one `.devflow` folder. The command must have no arguments. Older commands still match by those endings.
`init`, `init --no-hud`, `hud --disable` and `uninstall` leave other status lines in place. `hud --enable` asks before it replaces your status line.

## Security (Deny List)

| Command | Result |
|---|---|
| `npx devflow-kit security --status` | Show deny list state + entry counts + location |
| `npx devflow-kit security --enable` | Install deny list (user settings, default) |
| `npx devflow-kit security --enable --managed` | Install into system managed settings. On Windows, omit `--managed` to use user settings. |
| `npx devflow-kit security --disable` | Remove the deny list from all locations |

The deny list holds 170 entries: 145 blocked `Bash` operations and 25 `Read` patterns. Claude Code refuses matching calls. The start choice is user settings. Recommended leaves the list off on a new install. An existing list stays in place unless you choose a change. See [Privacy](privacy.md#what-init-sets-up) for the limits of the shipped `Read` rules.

## Safe-Delete

| Command | Result |
|---|---|
| `npx devflow-kit safe-delete --status` | Show the install state for your terminal and, on macOS and Linux, for Claude Code sessions |
| `npx devflow-kit safe-delete --enable` | Install the `rm` function for your terminal and, on macOS and Linux, for Claude Code sessions |
| `npx devflow-kit safe-delete --disable` | Remove the safe-delete shell function from every startup file that has it |

Claude Code [runs its commands in zsh or bash](https://code.claude.com/docs/en/tools-reference#what-persists-between-commands), also when your login shell is a different one. It reads `~/.zshrc` or `~/.bashrc`. Devflow thus writes the function to the file of your login shell and to the file that Claude Code reads. If your login shell is zsh or bash, this is one file. If you set `CLAUDE_CODE_SHELL` in your shell, Devflow uses that shell. It does not read this variable from the Claude Code settings.

In `~/.zshrc` and `~/.bashrc`, the function is at the start of the file. Some of these files stop at their first lines when the shell is not interactive, and Claude Code uses a shell that is not interactive. The function thus also applies to `rm` lines in the file itself, and to other shells that read the file. For example, bash reads `~/.bashrc` for `ssh <host> '<command>'`.

On Windows, safe-delete works only in your own PowerShell 7 terminal, not in Windows PowerShell 5.1 and not in Claude Code sessions. The PowerShell tool of Claude Code loads no profile on any system, so it does not get the function.

## Skill Shadowing

Use a shadow to change a Devflow skill. `init` uses your shadow if it selects that skill and the shadow is valid.
Workflows that ship as skill folders do not use shadows.

| Command | Result |
|---|---|
| `npx devflow-kit skills shadow software-design` | Create override (copies current as reference) |
| `vim ~/.devflow/skills/software-design/SKILL.md` | Edit your override |
| `npx devflow-kit skills list` | List all skills: shadow state and which plugin provides each |
| `npx devflow-kit skills unshadow software-design` | Remove exactly one shadow |

`skills unshadow` matches the shadow name exactly after it removes one optional `devflow:` prefix.
If the name matches neither a shadow nor a known skill, `skills unshadow` exits 1 and changes nothing.
For a known skill with no shadow, it exits 0 and changes nothing.
The search stops when it finds the shadow. If the search exceeds 10,000 entries, it reports an error.
After you remove a shadow, run `npx devflow-kit init` to restore Devflow's version.

A shadow is seeded from the installed copy when there is one, else from the shipped source. The `compliance` skill is the exception: it is always seeded from the shipped source, because its installed copy is already stamped with this machine's frameworks — a shadow seeded from that would freeze the stamp, and a later `devflow compliance --set` could never change it.

## Rule Shadowing

Override any Devflow rule with your own version. Shadowed rules survive `devflow init` — your version is installed instead of Devflow's.

| Command | Result |
|---|---|
| `npx devflow-kit rules shadow security` | Create rule override (seeds from installed or source) |
| `vim ~/.devflow/rules/security.md` | Edit your override |
| `npx devflow-kit rules list` | List all rules with install status and shadow state |
| `npx devflow-kit rules unshadow security` | Remove override |

The `compliance` skill and rule are dynamically composed at install time from per-framework fragment files. The skill template uses five tokens:

| Token | Resolved to |
|-------|------------|
| `${DEVFLOW_COMPLIANCE_SCOPE}` | Framework clause (`under GDPR, SOC 2`, or `under active compliance frameworks` at zero) appended to the opening body sentence |
| `${DEVFLOW_COMPLIANCE_ACTIVE}` | Active Frameworks section body: this machine's frameworks (a neutral stamp when compliance is off), then the rule that the ids a run is given — never the files present — decide which references load |
| `${DEVFLOW_COMPLIANCE_MAPPING}` | Full Framework Mapping table (header + one row per selected framework) |
| `${DEVFLOW_COMPLIANCE_CHECKLIST}` | Per-framework checklist items appended to the Checklist section |
| `${DEVFLOW_COMPLIANCE_REFERENCES}` | Per-framework `references/{id}.md` rows in the Extended References table |

The rule template uses one token: `${DEVFLOW_COMPLIANCE_RULE_BULLETS}` (per-framework `Apply ...` bullets). The active-framework clause `${DEVFLOW_COMPLIANCE_FRAMEWORKS}` is a separate placeholder handled by `stampComplianceRule`.

If you shadow `compliance`, the shadow's own tokens are replaced at install time; removing the placeholders makes `devflow compliance --set` a no-op for those lines (you own them entirely). Similarly, shadowing the compliance skill without the `${DEVFLOW_COMPLIANCE_...}` tokens bypasses per-framework composition — `devflow compliance --status` will show `[shadowed, composition skipped]`.

**Caveat**: a rule shadow seeded by copying the *installed* rule (rather than the source template) carries the already-composed content (tokens already replaced). Composition still runs against it — blank-line hygiene fires — but `--set` has no effect on the framework bullets or labels because those tokens are no longer present in the shadow.

## Feature Flags

| Command | Result |
|---|---|
| `npx devflow-kit flags` | Interactive TUI (TTY only); non-TTY prints status table + exits 1 |
| `npx devflow-kit flags --status` | Show current flag states (non-destructive) |
| `npx devflow-kit flags --list` | List all flags with kind, target, and default |
| `npx devflow-kit flags --enable <ids>` | Enable boolean flag(s), comma-separated |
| `npx devflow-kit flags --disable <ids>` | Disable boolean flag(s), comma-separated |
| `npx devflow-kit flags --set <id=value>` | Set a flag value (repeatable); use 'unset' as value to clear |
| `npx devflow-kit flags --unset <ids>` | Reset flag(s) to neutral, comma-separated |

`--enable` and `--disable` accept boolean flags only. Non-boolean flags (enum, number, string) use `--set id=value`. Passing a non-boolean id to `--enable`/`--disable` prints an error and redirects to `--set`.

All 33 flags by kind and Devflow default:

| Flag ID | Kind | Target | Devflow Default |
|---------|------|--------|-----------------|
| `tui` | boolean | setting `tui` | `true` (fullscreen) |
| `tool-search` | boolean | env `ENABLE_TOOL_SEARCH` | `true` |
| `lsp` | boolean | env `ENABLE_LSP_TOOL` | `true` |
| `prompt-caching-1h` | boolean | env `ENABLE_PROMPT_CACHING_1H` | `true` |
| `subagent-cache-5m` | boolean | setting `subagentPromptCacheTtl` | `true`⁵ |
| `show-turn-duration` | boolean | setting `showTurnDuration` | `true` |
| `clear-context-on-plan` | boolean | setting `showClearContextOnPlanAccept` | `true` |
| `disable-bundled-skills` | boolean | setting `disableBundledSkills` | `false` |
| `pin-sonnet-4-6` | boolean | env `ANTHROPIC_DEFAULT_SONNET_MODEL` | `false`¹ |
| `max-concurrent-subagents` | number | env `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | `40` (upstream: 20) |
| `brief` | boolean | env `CLAUDE_CODE_BRIEF` | `false` |
| `thinking-summaries` | boolean | setting `showThinkingSummaries` | `false` |
| `subprocess-env-scrub` | boolean | env `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` | `false` |
| `disable-nonessential-traffic` | boolean | env `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `false` (Code Mode does not start if this flag is on) |
| `forked-subagents` | boolean | env `CLAUDE_CODE_FORK_SUBAGENT` | `false` |
| `disable-adaptive-thinking` | boolean | env `CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING` | `false` |
| `always-thinking` | boolean | setting `alwaysThinkingEnabled` | `false` |
| `disable-git-instructions` | boolean | env `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS` | `false` |
| `disable-compact` | boolean | env `DISABLE_COMPACT` | `false` |
| `disable-1m-context` | boolean | env `CLAUDE_CODE_DISABLE_1M_CONTEXT` | `false` |
| `disable-autoupdater` | boolean | env `DISABLE_AUTOUPDATER` | `false` |
| `agent-teams` | boolean | env `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` | `false` |
| `code-mode` | boolean | env `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` | `false`⁶ |
| `enable-todo-tools` | boolean | env `CLAUDE_CODE_ENABLE_TODO_TOOLS` | `false` |
| `suppress-attribution` | boolean | setting `attribution` | `false` ²|
| `subagent-spawn-depth` | number | env `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` | unset (upstream: 3) |
| `workflow-size-guideline` | enum | setting `workflowSizeGuideline` | unset (`small\|medium\|large\|unrestricted`) |
| `default-model` | string | env `ANTHROPIC_DEFAULT_MODEL` | unset |
| `goal-checkin-minutes` | number | env `CLAUDE_CODE_GOAL_CHECKIN_MINUTES` | unset (upstream: 30 min) |
| `bash-max-timeout-ms` | number | env `BASH_MAX_TIMEOUT_MS` | unset (upstream: 600000 ms)³ |
| `auto-compact-window` | number | env `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | unset⁴ |
| `spellcheck` | string | setting `spellcheck` | unset |
| `view-mode` | enum | setting `viewMode` | `default` (key omitted when default) |

¹ Boolean flags targeting an env var write the flag's configured string value when enabled (e.g., `claude-sonnet-4-6` for `pin-sonnet-4-6`), not `1` or `true`. The env var is deleted when the flag is disabled or unset.

² `suppress-attribution` writes the object `{"commit":"","pr":""}` to the `attribution` key in `settings.json` when enabled — not `true`. Disabling or uninstalling removes the `attribution` key only when its current value exactly matches that shape; a custom attribution object is preserved. Enabling always replaces any existing `attribution` value, including a custom one.

³ `bash-max-timeout-ms` raises the ceiling on a foreground Bash command's `timeout` (600000 ms upstream; accepted range 600000–7200000). Agents run builds and tests in the foreground under an explicit timeout. A run that passes it is waited for and read, so the flag is optional: raising it, for example with `devflow flags --set bash-max-timeout-ms=900000`, lets a long run end inside one call, and splitting a long run is also optional. Unsetting the flag deletes `BASH_MAX_TIMEOUT_MS`.

A direct Validate caller can put one `TEST_COMMAND: <executable> [literal arguments]` line in its first message header, before any data. Validate runs it as written in place of the usual test command. Do not use shell operators or wrappers. For long runs, see `bash-max-timeout-ms` above.

⁴ `auto-compact-window` is opt-in: devflow writes `CLAUDE_CODE_AUTO_COMPACT_WINDOW` only when you set it (accepted range 100000–1000000), `devflow init` never does, and unsetting the flag deletes the key. It is not recommended yet: a smaller window compacts sooner, and the resume directive that follows a compaction has not been checked against a forced mid-`/devflow:implement` compaction. devflow does not write or manage the percent-based auto-compact override.

⁵ `subagent-cache-5m` writes `"5m"`, so subagents write 5-minute prompt-cache entries while the main session keeps the 1-hour TTL of `prompt-caching-1h`. Disabling or uninstalling deletes the key only when it holds `"5m"`. When the key already holds another value (say `"1h"`), `devflow init` and the flags TUI record the flag off and keep your value; `init --reset` writes `"5m"`.

⁶ `code-mode` is experimental and off by default. This change applies to new sessions only. Code Mode does not work with `claude -p`. Deny rules, ask rules, and `PreToolUse` hooks still apply to each tool call.

- **Blockers.** Code Mode does not start with the Devflow proxy or `disable-nonessential-traffic` on. A custom `ANTHROPIC_BASE_URL`, `apiKeyHelper`, `ANTHROPIC_AUTH_TOKEN`, or OpenTelemetry export also blocks Code Mode. Code Mode with `agent-teams` needs Claude Code v2.1.326 or later.
- **User settings only.** Claude Code reads the enable value only from `env` in user settings. A `0` in the shell or in any settings file takes priority. A project setting cannot turn Code Mode on. Devflow checks only local state and the user settings `env`, not shell exports or project settings.
- **Values Devflow keeps.** Devflow writes `"1"` to enable Code Mode. If the key has a different value, Devflow keeps your value and records `code-mode` off on the next flag write. An explicit request to turn `code-mode` on can replace that value. Devflow removes the key only if it holds `"1"`.
- **Refusals and warnings.** Devflow refuses to turn `code-mode` on while the Devflow proxy is on. Run `devflow proxy --disable` first. Devflow warns about the proxy and `disable-nonessential-traffic` only while Code Mode is on. Devflow does not check the other blockers. If both Code Mode and the proxy are on after proxy preflight, `devflow init` warns and keeps both on.

## External Model Routing (Devflow Proxy)

Route Devflow agent requests through a local relay. The relay does not run on Windows. The proxy is off by default. Provider modes default to `auto`.
See [provider setup](reference/proxy.md#provider-setup) for relay requirements, sign-in steps, and data recipients.

```bash
npx devflow-kit proxy --enable
npx devflow-kit proxy --disable
npx devflow-kit proxy --status
npx devflow-kit proxy --refresh-state
npx devflow-kit proxy --provider grok
npx devflow-kit proxy --provider grok --off
npx devflow-kit proxy --enable --port <n>
```

| Option | Description |
|--------|-------------|
| `--enable` | Turn routing on. Devflow starts or adopts a supported relay and checks its identity. No Codex sign-in is necessary. If Code Mode is on, first run `devflow flags --disable code-mode`. |
| `--disable` | Turn routing off. Devflow restores shipped models and keeps saved model choices and provider modes. It tries to stop only a relay that it can verify as its own. |
| `--status` | Show the feature state, port, live listener check, `ANTHROPIC_BASE_URL` state, and the paths of the proxy log and the relay log. Show mode, provision, authorization, and cached sign-in state for each provider. Grok, Antigravity, Devin, and GLM show only when you have them or set them. When the Codex route is on, state that it sends pictures to OpenAI. Count only authorized external mappings and fallback rows. Devflow warns about the proxy or `disable-nonessential-traffic` only while Code Mode is on. |
| `--refresh-state` | Request a fresh provider sign-in check while routing is on. Use this option on its own. A supported check can update the config, agent files, and cached status. |
| `--provider <id>` | Show the mode and cached sign-in state for `codex`, `kimi`, `grok`, `agy`, `devin`, or `zai`. |
| `--provider <id> --on\|--off\|--auto` | Save on or off mode, or clear the override for auto mode. Choose only one mode. If routing is off, the change takes effect when you enable the proxy. For `grok`, `agy`, `devin`, and `zai`, the command also changes an existing routing config at once. See [Off, on, and auto](reference/proxy.md#off-on-and-auto). `--off` names each agent that it cannot reset. See [Provider setup](reference/proxy.md#provider-setup) for the next step. |
| `--port <n>` | Set the relay port for `--enable`. Without this option, Devflow uses the saved port or defaults to 4141. |

After a late handover, a relay can still answer on the port even if Devflow did not start it. `--disable` and `--status` report that fact, the port, and the PID if available. They leave the relay up.

In `auto` mode, sign in and turn on the proxy. Devflow adds missing provider blocks after a check proves that you can use the provider. The `--on` mode also requires this proof for new use. For Grok and Antigravity, the proof is the installed program, and Devflow does not check the sign-in. For GLM, the proof is a key. See [Grok, Antigravity, Devin and GLM](reference/proxy.md#grok-antigravity-devin-and-glm). Devflow suggests `--on` only when the provider mode is `off`.

After a change to agent files, start a new Claude Code session. The `ensure-proxy` hook can start a supported relay and request a background check at session start. It takes no action on `UserPromptSubmit`. If Devflow asks for a restart after an upgrade, run `devflow proxy --disable`. Then run `devflow proxy --enable`. See [Restart after an upgrade](reference/proxy.md#restart-after-an-upgrade) for automatic handover and the manual restart on version 0.14. Devflow saves routing state in `~/.devflow/proxy.json` and model choices in `~/.devflow/agent-models.json`.

## Per-Agent Model Configuration (devflow agents)

Configure which AI model each Devflow agent uses. Changes persist across reinstalls — Devflow reapplies your mapping after every `devflow init`.

| Command | Result |
|---|---|
| `npx devflow-kit agents` | Open interactive TUI (requires TTY) |
| `npx devflow-kit agents --list` | List all agents with current model assignment |
| `npx devflow-kit agents --set <agent> --model <model>` | Select a Claude model or an exact catalog name |
| `npx devflow-kit agents --set review --provider codex --model sol` | Select the Codex sol family |
| `npx devflow-kit agents --set <agent> --effort <level>` | Assign an effort level to one agent (low, medium, high, xhigh, max) |
| `npx devflow-kit agents --set <agent> --effort inherit` | Drop the agent's effort line so it follows your session |
| `npx devflow-kit agents --set <agent> --effort default` | Clear effort override (restores the shipped effort, if any) |
| `npx devflow-kit agents --set <agent> --model default` | Clear model override (restores shipped default) |
| `npx devflow-kit agents --set memory --model <claude-model> --effort <level>` | Set the memory worker |
| `npx devflow-kit agents --reset` | Clear all agent customisations (prompts for confirmation) |
| `npx devflow-kit agents --reset --yes` | Skip confirmation prompt |

**TUI keybindings:**

| Key | Action |
|-----|--------|
| `↑` / `↓` or `k` / `j` | Navigate agents |
| `Tab` | Move between provider, model, and effort fields |
| `←` / `→` or `Space` | Cycle value of active field (← backward, →/Space forward) |
| `d` | Reset active field to default |
| `Enter` | Confirm and save all changes |
| `Escape` / `q` | Quit without saving |

**Code runs as three agents.** `code` (the `implement` and `issue-fix` modes), `fix` (repairs after a failed validation, alignment, QA or CI check) and `refactor` (mechanical edits) are separate entries in the list and the TUI. Each ships on Sonnet at high effort. An override set on `code` does not reach `fix` or `refactor`; set each one you want to change.

**Old slugs.** `--set <old slug>` still works after an agent rename. It prints an info line (`Agent '<old slug>' has been renamed to '<new slug>' — using canonical name.`), writes the new slug and leaves no old key in `~/.devflow/agent-models.json`. An old key that is already in that file is mapped to its new slug when the file is read. If the old key and the new key both exist, the new key wins. The CHANGELOG lists each old slug and its new slug.

**Effort.** `default` restores the shipped effort, if any. A level from `low` to `max` replaces the shipped effort. `inherit` removes the agent's `effort:` line so the agent uses the session effort. For a catalog choice, the picker shows `default`, the levels that the row supports, then `inherit`. The CLI can save a level outside that list and warns if the catalog says the model does not accept it.

External effort has an effect only if Claude Code sends it. Claude Code 2.1.346 sent `low` and `high` for external models in a local check. The Grok route has no effort levels. That check did not verify how the relay or provider uses the value. See [Platform assumptions](reference/platform-assumptions.md#external-model-routing).

**The memory entry.** `--list` shows `memory` after the agents with state `worker`. Devflow does not write an agent file for this worker or include it in agent counts. Its defaults are `claude-sonnet-5-5` and `high` effort.

Use Claude aliases or full `claude-` IDs for `memory`. Use an effort level, not `inherit`. Use `--set memory --model default` to clear the model override. Use `--set memory --effort default` to clear the effort override. Use `--reset` to clear all customisations.

The worker reads `agents.memory` at run time. If a field has an invalid value, the worker uses the shipped default for that field. With Claude Code 2.1.286 or later, the worker sets both model and effort. With an older CLI, it sets only the model.

**Picker.** When the proxy is on, the picker reads the current relay model list and sign-in state at open. It offers family names per provider and uses the model ID if there is no family. It does not offer user aliases or version pins. The model hint shows the exact line that Devflow saves. See [Agent model lines](reference/proxy.md#agent-model-lines) for shared names.

**`--set` model inputs.** Devflow checks the input once and saves the catalog's exact model line with its provider. This command uses the cached model list. If the cache has no list for the relay that runs, the command reads the list and checks the input again. It can save a valid choice when a provider is signed out. A sign-in or setup hint does not confirm activation.

| Input with `--set` | Result |
|---|---|
| No `--model` or `--provider` | Keep the saved model and provider as-is. Use `--effort`, `--fallback`, or `--triggers` to edit another field. |
| `--provider` without `--model` | Refuse the input. `--provider` is valid only with `--set` and `--model`. |
| `--provider claude --model opus` | Save `opus` with no provider value. A Claude name or valid `claude-*` ID works without a cache. Refuse an external name with `--provider claude`. |
| `--provider codex --model astra` or `--model codex:astra` | Look up `astra` among the selectable Codex names. Save the catalog line `astra` and the provider `codex`. |
| `--provider kimi --model codex:astra` | Refuse the input because the provider and qualifier disagree. |
| `--model default` with any `--provider` | Refuse the input. Omit `--provider` to restore the shipped model. |
| A repeated or unknown provider, `gemini`, `together`, or a non-Claude provider on `memory` | Refuse the input. |
| `--model opus` | Save the bare Claude name with no provider value. |
| `--model grok` | Use the exact bare catalog line. `grok` belongs to Grok, so Devflow saves the provider `grok`. |
| `--provider cursor`, `--model composer` or `--model cursor:grok` | Refuse the input. The Cursor route is gone. See [Removed Cursor route](reference/proxy.md#removed-cursor-route). |
| `--model carbon` or `--model gemini:carbon` | Refuse the input. The name belongs to Gemini, which Devflow does not offer. See [Removed Gemini route](reference/proxy.md#removed-gemini-route). |
| A name with no match | Refuse the input. |
| An external name with no model list, while no relay runs | Refuse the input. Run `devflow proxy --enable`. Then run the command again. |

**Saved routes.** If the proxy or provider is off, Devflow keeps external assignments in `~/.devflow/agent-models.json`. Agents use their shipped models. A sign-in change alone leaves both the saved choice and the installed route in place. The picker keeps saved choices outside the model cycle. The `--list` output shows the saved provider and model in separate columns. It shows the sign-in state for each verified external pair. If the model is not a catalog choice, the list shows the saved model line. The picker shows a sign-in label for a known provider without authorization.

### Named agent fallbacks

Use `--set <agent>` with at least one of `--model`, `--effort`, `--fallback`, or `--triggers`.

```bash
npx devflow-kit agents --set review --model sonnet --fallback sol --triggers limit,overload
npx devflow-kit agents --set review --triggers default
npx devflow-kit agents --set review --fallback default
```

| Option | Effect |
|---|---|
| `--fallback <models>` | Set one to three distinct bare or routed model names in order, with commas between them. Only Codex and Kimi can be fallback targets. Each fallback provider that the relay tries receives the full request with its pictures. The primary must be a Claude alias or catalog ID, not `inherit`. If you omit `--model`, Devflow uses the saved model or the shipped default. |
| `--triggers <triggers>` | Use with a saved or new fallback. Include `limit`. Add `overload` or `server_error`, or both, with commas between them. Do not repeat a trigger. Use `default` to clear the override and use `limit` only. |
| `--fallback default` | Clear both the fallback and its triggers. Do not pass `--triggers` in the same command. `--reset` clears all agent choices, which include fallbacks. |

The memory worker and the TUI have no fallback controls. If you select an external model in the TUI, the save clears that agent's fallback and triggers. On the CLI, clear the fallback in the same command if you set an external model.

A successful `--set` with `--fallback` prints these facts:

- The fallback provider receives the full request.
- Overload and server_error make a fallback more frequent.
- A clear stops the fallback for new sessions.

Saves use cached model catalogs. If a catalog is absent, Devflow can save a valid name with a warning. The refresh checks the name later. A new fallback target needs fresh sign-in evidence and a capable relay. A sign-in change alone does not remove an enabled rule or its installed uses. When the proxy is on and a save changes a rule's inputs, Devflow requests one background refresh. This does not confirm activation.

`devflow agents --list` shows eligible saved fallbacks, their targets, trigger overrides, and rule states. It checks listener identity when the proxy is on. It does not start model discovery or run a sign-in check.

| State | Meaning |
|---|---|
| `saved` | The choice is saved, but no match in the routing file is confirmed. The catalogs can be unavailable. |
| `configured` | A matching rule is enabled in the file. This does not prove that the listener uses it. |
| `retired` | A matching rule in the file sends requests only to Claude. |
| `dropped: <reason>` | Devflow cannot use the saved choice for a rule. The list gives the cause. |
| `proxy off` | Devflow keeps the choice and uses the Claude primary without the named rule. |

See [named fallback rules](reference/proxy.md#named-fallback-rules) for `proxy --status` states and rules you can add by hand.

## Uninstall

```bash
npx devflow-kit uninstall
```

| Option | Description |
|--------|-------------|
| `--scope <user\|local>` | Select the machine-wide install (`user`) or the legacy install in the current repository (`local`). The local scope leaves your machine-wide install in place. It saves copies under your home directory. If there is no eligible repository, the local scope exits 1. By default, devflow detects both scopes. |
| `--plugin <names>` | Remove the named plugins. Keep shared files that plugins in the manifest still need. |
| `--keep-docs` | Keep project data. Do not ask to wipe the machine data. |
| `--yes` | Permit a full uninstall without a terminal. In a terminal it changes nothing. Devflow asks only about the parts that you can keep, for example project data, the deny list and safe-delete. It does not ask before it removes the install. |
| `--dry-run` | Show what uninstall will remove, save or keep. A line with `(if confirmed)` names a part that uninstall asks about. Change nothing. If a settings check fails or archive cleanup cannot start, exit 1 without a removal list. |
| `--verbose` | Show detailed output |

**No terminal.** Without a terminal, a full uninstall needs `--yes`. If the flag is not there, uninstall changes nothing, names the flag and exits 1. `--plugin` and `--dry-run` do not need it.

**Saved choices.** Before a full uninstall of the machine-wide install changes anything, it copies `manifest.json` and your Claude Code `settings.json` to `~/.devflow/uninstall-copy/`. Only your user can read the copies. If a file cannot be read or copied, uninstall removes nothing and exits 1. If there is no manifest, or devflow rejects it, uninstall makes no copy, and an older copy stays. When `devflow init` finds no manifest, it starts from the saved manifest and says so: the plugins, the features, the flags, the tracker and the gate level. A value of your own in `settings.json` wins over a saved flag. `devflow init --reset` ignores the copy. `devflow init --hud-only` does not use it, and writes a new manifest: run a plain `devflow init` first. Devflow does not put the saved `settings.json` back by itself. It is there for you to compare or copy. The copy does not hold the agent models and the routes of the model proxy. The next full uninstall replaces the copy. If you confirm the removal of the whole `~/.devflow` folder, no copy stays.

**Proxy relay.** Uninstall does not stop a relay that runs. The relay runs until you stop it. If `~/.devflow/proxy.pid` names a live process, uninstall says so and names the PID. While the process is alive, uninstall keeps this file, also if you remove the whole folder. So a new install can update or stop that relay. If the port shows that the process is not the relay, uninstall removes the file.

**Files and copies.** In the Claude directory, uninstall removes only files that Devflow installed. It names your own files or folders that it finds and leaves them in place. A prefix alone does not make a skill folder part of the install.

Before it removes a file, uninstall saves a copy if the package lacks those bytes. It also accepts an agent that matches the package with your saved model choices. The copy has the original bytes and relative path in `~/.devflow/install-backups/<UTC stamp>-<8 hex>/copies/`. Uninstall names the file and the backup folder. Some copies are files that `init` built and you did not edit. If a copy fails, uninstall names the file and stops before it changes either install.

A full uninstall removes `~/.devflow/scripts` as a whole in the user scope. Do not keep your own files there.
It moves old skill folders to the backup run folder with all their contents. A bare legacy skill folder, such as `skills/python`, moves only when its `SKILL.md` is a copy that a release of devflow installed. A skill of your own with such a name stays where it is. If Devflow cannot tell who made the folder, it names the folder and keeps it.

The backup is not encrypted. To delete a backup, delete its run folder in `~/.devflow/install-backups/`. To delete all backups, delete `~/.devflow/install-backups/`. A confirmed full wipe includes files in `~/.devflow/` that the prompt does not list. It keeps new copies of edits from a separate legacy local install.

Uninstall names links whose targets are missing before removal starts. It leaves those links in place. If it cannot remove an installed file or folder in the Claude directory, it names it and exits 1. Fix the problem and retry with the same scope. If it cannot remove `~/.devflow/scripts`, it shows a warning, finishes the rest and can exit 0. Delete that folder by hand.

**Unified long-term memory.** A full uninstall turns it off before it removes the project hooks. It keeps each store by default. Deletion of a clone deletes its store. Before an interactive run asks if you want to delete the stores, it shows their paths and sizes. All worktrees of each clone share its stores. A non-interactive run and `--keep-docs` do not ask and delete no store. If a project folder does not exist, uninstall shows how to remove its hooks and MCP entry if it comes back. If an archive setup is in progress, wait for it to finish, then run uninstall again. If project cleanup fails, uninstall keeps the archive files and scripts and exits 1. If it cannot restore the selected bundle from the same package version, it shows the steps for manual cleanup. If a full uninstall stops by force, wait one minute and run it again. If Devflow finds only an install record, run the `npx devflow-kit uninstall --scope` command that it shows. If uninstall still does not complete, run `devflow init` and then `devflow uninstall`.

**Project data.** A full uninstall run interactively inside a git repository offers to remove that repository's `.devflow/` at the git root, wherever in the repository you run it. Before asking, it lists what it would remove and what it keeps: `features/`, `conventions.md`, `policy.json` and `project.json` are shared through git and are always kept, so an uncommitted edit to one of them survives. Outside a git repository, or in a repository rooted at your home directory (whose `.devflow/` is the machine-wide install), the step is skipped. If the repository's `.devflow` is a symbolic link, the step is skipped too and says so: devflow does not follow the link, so neither the link nor what it points to is touched, and `--dry-run` reports the same. `--keep-docs`, a non-interactive run, and answering no all leave `.devflow/` as it was. A data area that git tracks files in, or that git did not answer for, is kept whatever you answer: the curation area is the curation folder, the old ledger folder and the backup folders, and the memory area is `memory/`. The list names them on a `Keep (git tracks them, or git did not answer):` line, `--dry-run` marks each one `kept`, and the final `Kept:` line names them. The line and the marks are absent when nothing is kept for this reason. When nothing else would be removed, devflow prints no list and no `Kept:` line, and the `preserved` line names the kept entries instead.
