# What init sets up, your data and uninstall

## What init sets up

`devflow init` works on your computer, not only on one project. These are the defaults of a new install.

| Part | What it changes | To turn it off |
|---|---|---|
| Commands, agents, skills and rules | Folders with the name `devflow` in `~/.claude/` (or `$CLAUDE_CONFIG_DIR`), and skills with the prefix `devflow:` | `devflow uninstall` |
| Scripts, settings and logs | `~/.devflow/` | `devflow uninstall`. It keeps a copy of your choices and of your Claude Code settings file in `~/.devflow/uninstall-copy/`. Delete the folder if you do not want it. If the relay for external models still runs, it also keeps `~/.devflow/proxy.pid`. |
| Hooks and status line | Entries in `~/.claude/settings.json`. A status line of your own stays. | `devflow hud --disable` for the status line |
| Deny list | 170 entries in `permissions.deny`: 145 `Bash` operations and 25 `Read` patterns for files that can hold secrets. See [Security](cli-reference.md#security-deny-list). | `devflow security --disable` |
| Safe-delete | An `rm` function that moves files to the trash, in the startup file of your login shell and in the one that Claude Code reads (`~/.zshrc` or `~/.bashrc`). Init installs it if your computer has a trash command. | `devflow safe-delete --disable` |
| `.claudeignore` | A new file in each Git repository of your Claude Code history that has none. Init shows each path. | Delete the files that init listed |
| Claude Code flags | Settings such as the 1-hour prompt cache. See [Feature Flags](cli-reference.md#feature-flags). | `devflow flags --disable <name>` |

The session archive, compliance and the model proxy are off until you turn them on.

## Your data

Project data lives under `.devflow/` — feature knowledge bases, naming conventions, docs and transient locks. Decisions and pitfalls from version 3 can stay there too.
Version 3 memory files stay in `.devflow/memory/` of each project and can contain your prompts and replies.
Version 4 does not add to these files or send them to a model.
To remove the files, run `rm -r .devflow/memory` in the project folder.
If safe-delete is on, this command moves the folder to the trash.

On first use Devflow appends one block to your project's root `.gitignore`, unless Git ignores `.devflow/` already. It keeps per-developer runtime state on your machine and shares three things through git: the feature knowledge bases, the learned naming conventions and the team's settings in `.devflow/project.json`, which carry its [evidence policy](evidence.md):

```gitignore
# Devflow runtime data — local by default (curation, docs, locks).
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

**Session archive.** If you turn on the archive, it keeps its store outside `.devflow/`, in the `.git` folder of each project. Git does not add or share the store. Known secrets are removed; others can stay. Parts of the copies go to Claude to write the lessons. The copies stay until you delete them. Deletion of a clone deletes its store. Claude Code's own memory stays as you set it.

## Session archive

**Session archive, opt-in.** It is off by default. On supported systems, `devflow init` asks if you want the archive. `devflow init --recommended` asks nothing and keeps your saved choice. Run `devflow archive --enable` to keep a private copy of your Claude Code sessions on this computer and learn from it. A yes sets up the current project. Other Git projects set themselves up at their next session start. Later sessions start with the lessons, and ten commands search them for notes that fit the task. The archive needs macOS or Linux and Node.js 22.22 or later. It needs Claude Code 2.1.286 or later, with `claude` on PATH. It does not support Windows or folders without Git. The lessons need a signed-in Claude Code. With only an API key, the archive writes no new lessons. The search of old entries still works. See [Session Archive](cli-reference.md#session-archive).

**Version 4.0.0.** Version 3 memory files stay in `.devflow/memory/` of each project.
The note and any unprocessed turns can contain text from your conversations, such as prompts and replies.
Version 4 does not add to these files or send them to a model.
To remove the files, run `rm -r .devflow/memory` in the project folder.
To search lessons, turn on the session archive. The archive never deletes your old decisions and pitfalls in `.devflow/curation/` or `.devflow/learning/`. With the archive on, the commands find them by search.
Version 3 can also leave files with raw text of old sessions. See [Old entries and raw turns](cli-reference.md#old-entries-and-raw-turns).

## Network

Claude Code sends your prompts to its model provider, as always. Devflow starts more agents, so it uses more of your quota. Devflow sends no telemetry to its author.

These parts use the network by default:

- The commands use `git` and `gh` with your repository host for pushes, pull requests, CI status, issues and releases.
- The status line reads the newest version of `devflow-kit` from npm once a day.
- The status line runs tokenmeter, which can ask Codex for your limits. See [HUD](cli-reference.md#hud-status-line) for the way to stop this.
- The Skim agent runs `npx rskim` if `skim` is not installed. This can download the package.
- `/devflow:research` can use the web. `/devflow:bug-analysis` runs Semgrep and Snyk if you have them.

These parts use the network only after you turn them on: Jira and Linear, other model providers through `devflow proxy`, the Gemini and Kimi limits, and the model calls of the session archive.

With compliance on, the review commands can post a comment on the pull request. In a public repository, it shows only counts by default. There, `/devflow:resolve` also keeps postponed security and compliance findings out of the GitHub backlog issue by default. See [PR-comment publication](commands.md#pr-comment-publication).

## Uninstall

```bash
npx devflow-kit uninstall
```

A full interactive uninstall can offer to remove local data from the current Git project, which includes the version 3 memory files, decisions and pitfalls. It deletes them only after you say yes.
It keeps these folders if Git tracks files in them or if Devflow cannot check the Git state.
The `--keep-docs` option and non-interactive runs keep the project data.
The feature knowledge bases, naming conventions and shared settings stay in all cases.
See [Uninstall](cli-reference.md#uninstall) for each option.
