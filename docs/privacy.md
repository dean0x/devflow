# What init sets up, your data and uninstall

## What init sets up

`devflow init` works on your computer, not only on one project. These are the defaults of a new install.

| Part | What it changes | To turn it off |
|---|---|---|
| Commands, agents, skills and rules | Folders in the Claude directory | `devflow uninstall` removes only files that Devflow installed. It names and keeps your own files in the folders it checks. |
| Scripts, settings and logs | `~/.devflow/` | `devflow uninstall` removes `~/.devflow/scripts` as a whole. If the relay for external models still runs, it keeps `~/.devflow/proxy.pid`. |
| Install backups | `~/.devflow/install-backups/` | Delete the backup run folders that you no longer need. A confirmed full wipe also removes them. |
| Saved choices | `~/.devflow/uninstall-copy/` | With a valid manifest, a full user uninstall saves it and any Claude Code settings file here. A confirmed wipe keeps no copy. Delete the folder if you do not need it. |
| Hooks and status line | Entries in `~/.claude/settings.json`. A status line of your own stays. | `devflow hud --disable` for the status line |
| Deny list | Off on a new install with Recommended. The start choice is user settings. An existing list stays in place unless you choose a change. Run `devflow security --enable` to add 170 entries to `permissions.deny`: 145 `Bash` operations and 25 `Read` patterns. See [Security](cli-reference.md#security-deny-list). | `devflow security --disable` |
| Safe-delete | An `rm` function that moves files to the trash. On a new install on macOS or Linux, Recommended adds it to your shell startup files if Devflow finds a supported trash command. Without a terminal and without `--recommended`, a new install does not add it. On Windows, you can install it only for your own PowerShell 7 terminal. | `devflow safe-delete --disable` |
| Claude Code flags | Settings such as the 1-hour prompt cache. See [Feature Flags](cli-reference.md#feature-flags). | `devflow flags --disable <name>` |

Ambient mode, curation, working memory (`devflow memory`), Unified long-term memory (`devflow archive`), compliance and the model proxy are off until you turn them on.

The shipped `Read` rules do not cover these files and folders:

- `*.env` with a name before the dot, and `.envrc`.
- `*.cer`, `*.crt`, `*.der`, `*.ppk`, `*_rsa` and `*_dsa`. The rules do cover `id_rsa` and `id_dsa`.
- Names that contain `secret`, `password` or `credential` by name alone. The rules do cover files in `secrets/` and `credentials/` folders.
- `.aws`, `.gcp` and `.azure` folders in a project.
- `.npmrc`, `.pypirc`, `.gem/credentials`, `pip.conf` and database files.

Add `Read` rules for the paths that you want to block. Claude Code does not read `.claudeignore`.

## Your data

On Windows, Devflow cannot check who owns its files. The files inherit access rights from their folder. This includes backups and queues. Devflow does not encrypt backups.

Everything Devflow generates lives under `.devflow/` — working memory, decisions and pitfalls, feature knowledge bases, naming conventions, docs and transient locks. On first use Devflow appends one block to your project's root `.gitignore`, unless Git ignores `.devflow/` already. It keeps per-developer runtime state on your machine and shares three things through git: the feature knowledge bases, the learned naming conventions and the team's settings in `.devflow/project.json`, which carry its [evidence policy](evidence.md):

```gitignore
# Devflow runtime data — local by default (memory, curation, docs, locks).
# Shared via git: feature knowledge bases under .devflow/features/ (index.md and
# every {slug}/KNOWLEDGE.md), .devflow/conventions.md (naming authority),
# .devflow/policy.json (retired; presence only) and .devflow/project.json (team settings).
# To stop sharing the first two, re-add `.devflow/features/` or
# `.devflow/conventions.md` to your own .gitignore.
.devflow/*
!.devflow/features/
.devflow/features/*
!.devflow/features/index.md
!.devflow/features/*/
.devflow/features/*/*
!.devflow/features/*/KNOWLEDGE.md
!.devflow/conventions.md
!.devflow/policy.json
!.devflow/project.json
.claudeignore
```

The `!.devflow/policy.json` line keeps a retired policy file shared while teammates on an older devflow still read it (see [Evidence policy](evidence.md)). When your block predates a line, the next hook run or `devflow init` inserts the missing line inside the block, where a fresh block holds it — never at the end of the file, so a re-ignore of your own further down still wins. The paired lines — `!.devflow/features/` then `.devflow/features/*` — are required: git never descends into an excluded directory to reach a re-included file. The final `.claudeignore` line is left out when your `.gitignore` already has its own `.claudeignore` or `!.claudeignore` entry.

To keep the knowledge bases or conventions local, add `.devflow/features/` or `.devflow/conventions.md` to your own `.gitignore`.

If Git ignores the folder `.devflow` already, Devflow changes no ignore file. This applies to each way: a line such as `.devflow/` in your `.gitignore`, `.git/info/exclude` or a global excludes file. Devflow then adds no `.claudeignore` line. Git also ignores the shared files: the knowledge bases, `conventions.md`, `policy.json` and `project.json`. To share one of them, use `git add -f`. Devflow cannot commit a new knowledge base there. If you remove the ignore line, the next session adds the block.

**Unified long-term memory.** Its store is outside `.devflow/`, in the `.git` folder of each project. Git does not add or share the store. Known secrets are removed; others can stay. Parts of the copies go to Claude to write the lessons. The copies stay until you delete them. Deletion of a clone deletes its store. Claude Code's own memory stays as you set it.

## Unified long-term memory

**Unified long-term memory, opt-in only.** It is off by default. On supported systems, init asks for consent when you choose each setting. Run `devflow archive --enable` to keep a private copy of your Claude Code sessions on this computer and learn from it. A yes sets up the current project if its settings permit it. Other Git projects set themselves up at their next session start. Later sessions start with the lessons, and ten commands search them for notes that fit the task.

Unified long-term memory needs macOS or Linux and Node.js 22.22 or later. It needs Claude Code 2.1.286 or later, with `claude` on PATH. It does not support Windows or folders without Git. The lessons need a signed-in Claude Code. With only an API key, the archive writes no lessons. See [Unified long-term memory](cli-reference.md#unified-long-term-memory).

**Version 4.0.0 removes working memory, curation and ambient mode.** The old working memory command is `devflow memory`. For Unified long-term memory, run `devflow archive --enable`. The archive never deletes your old decisions and pitfalls in `.devflow/curation/` or `.devflow/learning/`. With the archive on, the commands find them by search.

## Network

Claude Code sends your prompts to its model provider, as always. Devflow starts more agents, so it uses more of your quota. Devflow sends no telemetry to its author.

These parts use the network by default:

- The commands use `git` and `gh` with your repository host for pushes, pull requests, CI status, issues and releases.
- The status line reads the newest version of `devflow-kit` from npm once a day.
- On macOS and Linux, the status line runs tokenmeter, which can ask Codex for your limits. See [HUD](cli-reference.md#hud-status-line) for the way to stop this.
- The Skim agent runs `npx rskim` if `skim` is not installed. This can download the package.
- `/devflow:research` can use the web. `/devflow:bug-analysis` runs Semgrep and Snyk if you have them.

These parts use the network only after you turn them on: Jira and Linear, other model providers through `devflow proxy`, the Gemini and Kimi limits, and the model calls of Unified long-term memory (`devflow archive`), working memory (`devflow memory`) and curation. On Windows, the proxy, Gemini and Kimi limits, Unified long-term memory and working memory are off.

With compliance on, the review commands can post a comment on the pull request. In a public repository, it shows only counts by default. There, `/devflow:resolve` also keeps postponed security and compliance findings out of the GitHub backlog issue by default. See [PR-comment publication](commands.md#pr-comment-publication).

## Uninstall

```bash
npx devflow-kit uninstall
```

Uninstall leaves your own files in the Claude directory and names those it finds.
It saves and names Devflow files that differ from the package after it applies saved model choices to packaged agents.
This can include files that `init` built and you did not change.
A full uninstall also moves old Devflow skill folders with their contents.

The backup is not encrypted. Devflow keeps the original bytes and relative paths.
Find the files in `~/.devflow/install-backups/<UTC stamp>-<8 hex>/`.
File copies are in `copies/` inside that folder.
Delete the run folder to remove that backup.
If a copy fails, uninstall stops before it changes the install.
If you confirm a full wipe, uninstall deletes files in `~/.devflow/` with no copy, even files not listed in the prompt.

An interactive run asks before it removes the data of the current project.
The files that you share through Git always stay.
See [Uninstall](cli-reference.md#uninstall) for each option.
