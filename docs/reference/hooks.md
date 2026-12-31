# Hooks and Background Tasks

Devflow hooks provide session-start context, external model routing and debug traces. Hook scripts live in `src/assets/scripts/hooks/`.

**Two roots.** Every hook reads machine-wide state — the manifest and its switches, tracker files, the proxy state, logs — from `$HOME/.devflow`, and nothing relocates it: `DEVFLOW_DIR` is ignored (D-ONE-HOME). Per-project data lives under the repo's own `.devflow`, which the hooks hold in `PROJECT_DEVFLOW_DIR` (the proxy hook names the machine root `MACHINE_DEVFLOW_DIR`).

**Legacy project-local installs (D-LEGACY-LOCAL-NOTICE).** `devflow init --scope local` is retired, but a repository may still hold its `<root>/.claude/settings.json`, whose devflow hooks then run beside the machine-wide ones. `session-start-context` Section 4 recognises one by the exact ownership shape (a command ending in `/scripts/hooks/run-hook <name>` for a hook devflow registers, or a v1 `.sh` hook) and emits one line asking the model to tell the user, once, to run `devflow uninstall --scope local`. It never fires for the machine-wide Claude Code directory, and a `settings.json` with no devflow hook costs a builtin read and no subprocess.

**Compaction resume directive (D-COMPACT-RESUME-DIRECTIVE).** After a compaction nothing tells the model to re-read the devflow command it was running. On a SessionStart whose `source` is `compact`, `session-start-context` Section 5 appends one fixed line of at most 250 ASCII characters (249 today; a `compact-directive-max-chars` ceiling pins it) to `additionalContext`: if a devflow command was running, read `commands/devflow/<name>.md` in `$CLAUDE_CONFIG_DIR` when it is absolute, else `~/.claude`, list the headings, read from the current phase, take the command's input (`COMMAND_INPUT` or `ARGUMENTS`) from the summary and resume after the last finished phase, else ignore. The gate is a positive `compact` case, taken in every project; the string is single-quoted and interpolates nothing; the model, not the hook, decides whether a command was running. `source` is read with the working directory in one subprocess. With neither jq nor node the hook returns before Section 5, so no directive is emitted there. Sections 3 and 4 still gate on `startup` and `clear` only.

**CLAUDE.md import audit (D-CLAUDE-MD-IMPORT-AUDIT, D-AUDIT-STAMP, D-SYSTEMMESSAGE-ENVELOPE).** A CLAUDE.md `@path` import loads its file into every thread at launch. Section 6 audits the Claude directory's `CLAUDE.md` and, in a git project that is not HOME, the project's `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md`, and names an import over 10,000 bytes or a root whose import chain totals over 40,000 bytes once, in a top-level `systemMessage` that never enters the model's context (`json_session_output "$CONTEXT" "$SYSTEM_MESSAGE"`; a message with no context is `systemMessage` alone, and the one-argument envelope is unchanged). The grammar, bounds (four hops, 64 paths per root, 64 KiB scanned per file, 1 MiB read per run), display gate and stamp format live once, in `claude-md-audit.cjs`, which only reads; the hook runs it, and `devflow init` runs it through `src/core/claude-md-audit.ts`. The stamp `~/.devflow/.claude-md-audit` records the root set, every examined path with an existence flag, and the finding keys already shown. An unchanged start compares the root set and each path (`-e`, `-nt` the stamp) with shell builtins: no fork and no node process. A changed start runs the script once; a machine with no CLAUDE.md anywhere records its stamp with builtins. A finding is recorded only after the output was emitted, a failure shows nothing and records the roots with an error marker (a changed root set retries), and the stamp is written only under an existing `~/.devflow`, through an owner-only temp file renamed into place, never through a link. Two gaps are accepted: a file whose mtime is moved back before the stamp is missed until its next forward change, and a write landing during an audit can be missed the same way. Sections 5 and 6 add no exit path. Uninstall removes the stamp.

**Optional session archive.** On a start, resume or clear, Section 8 checks for the machine consent file. Without that file, the archive gate starts no process and shows no notice. It skips Claude Code sessions that the archive starts. It also skips version 3 background workers. These workers set `DEVFLOW_BG_UPDATER` and can still run during the update. The hooks can drop this check in a later release. The detached helper checks consent and the committed policy before it sets up the main checkout. A committed `features.curation: false` or `features.learning: false` prevents setup and removes the module hooks. A project can have consent when the machine switch is off. Devflow shows the last valid setup or curator code as a user notice at the next start. A later successful check clears the code. A busy setup changes no code.

## Project Roots, Worktrees and Detached HEAD

**Git projects only (D-HOOKS-GIT-ONLY).** No hook creates `.devflow/` or touches `.gitignore` outside a git repository, or in a repository rooted at HOME (a dotfiles repo, whose `.devflow` is the machine root). `session-start-context` checks this before its `.gitignore` carve-out and its feature-knowledge rule. The check is `df_is_project_root` in `git-marker`: a `.git` entry at the root itself plus a comparison of physical paths (`cd -P`), because git reports a toplevel with symlinks resolved while `$HOME` keeps the spelling it was given (macOS `/var` → `/private/var`, a symlinked home). It costs no subprocess. The `.git` entry must sit AT the root — a directory, or the file a linked worktree or submodule carries — never merely above it (D-HOOKS-TOPLEVEL-ONLY): when `git rev-parse` fails inside a checkout (dubious ownership, `GIT_CEILING_DIRECTORIES`), `df_resolve_roots` falls back to the raw cwd, which may be a subdirectory, and the gate then refuses it rather than scaffold `.devflow/` there.

**An ignored folder stays as it is (D-GITIGNORE-IGNORED-ALREADY).** If Git ignores the folder `.devflow` already, `ensure-root-gitignore` and `devflow init` write no `.gitignore`, no exclude file and no marker. The way does not matter: a `.gitignore` line, `.git/info/exclude` or a global excludes file. Both writers ask `git check-ignore -q --no-index .devflow`. Exit 0 means that Git ignores the folder. Each other result keeps the usual behaviour. The path has no last slash, because `.devflow/` matches the `.devflow/*` line of the block. `--no-index` keeps the answer the same when Git tracks a file in the folder. The folder exists at the time of the call, because a `.devflow/` line matches no absent folder. A project with the block and the marker takes the fast path and runs no `git` process. An ignored project gets no marker, so each session start asks Git again. After you remove the ignore line, the next run installs the block.

**No writes, and no reads into the session, through a symbolic link under `.devflow/` (D-HOOKS-NO-SYMLINK).** A repository can commit a symbolic link anywhere in its own `.devflow/`, and a shell read or write follows one. So the hooks write under `.devflow/`, and read a file there into the session, only where no link sits between the project's root and that file. Otherwise a link could bring a file from elsewhere on the machine into the session with no one choosing to read it. A refused write is skipped and a refused read is treated as an absent file; either is logged once under `~/.devflow/logs/{cwd-slug}/`, and the hook carries on. The check, `df_no_symlink_below` in `git-marker`, uses builtin tests only and never looks at the root or a folder above it, so a project reached through a linked parent such as macOS `/tmp` works as usual. Someone who links `.devflow` gets no `.gitignore` block and no feature-knowledge rule there. The root `.gitignore` is the one file a hook writes outside `.devflow`: when it is a link, `ensure-root-gitignore` follows it one hop at a time, at most 40, and writes the file it leads to only when that file lies inside the project and outside any `.git` folder in it, the project's own or a nested repository's (no part of its path below the project root may be named `.git`, in any letter case); any other link is left untouched and the skip is logged once (D-GITIGNORE-LINK-INSIDE). `devflow init` applies the same rule, and the CLI's own writes and deletes under `.devflow` refuse a linked `.devflow` or folder the same way; so does `devflow uninstall` when it removes a legacy project-local install, deleting and rewriting nothing through a link in the project's `.devflow` or `.claude` and naming each link it skips (D-CLI-NO-SYMLINK).

**Roots come from git, not cwd.** `resolve-project-root`'s `df_resolve_roots` makes one `git rev-parse --path-format=absolute --show-toplevel --git-common-dir` call and accepts exactly two absolute lines; anything else (a git older than 2.31 echoes the flag back) falls back to the toplevel alone. It sets these paths:

| Root | Holds | Value |
|------|-------|-------|
| `DF_ROOT` | The `.gitignore` carve-out, feature knowledge bases | This checkout's toplevel |
| `DF_GIT_COMMON_DIR` | Session archive project key and notice file | The common `<main checkout>/.git` directory; empty for other layouts |

The knowledge load and the knowledge write-back use the checkout's toplevel, because knowledge bases are committed per branch. Personal settings stay per worktree.

**Detached HEAD (D-DETACHED-HEAD).** A commit checked out without a branch:

| Surface | Behaviour |
|---------|-----------|
| Knowledge commit | Skipped, because the commit would be unreachable once HEAD moves. The Knowledge agent reports `KB_COMMIT: skipped (detached HEAD) — uncommitted: <paths>` and the workflow names those paths to the user |
| Worktree discovery | Detached worktrees stay excluded from `/code-review` and `/resolve` auto-discovery (`devflow:worktree-support`) |

## External Model Routing (ensure-proxy)

`ensure-proxy` uses the saved proxy state at `SessionStart`. It exits on `UserPromptSubmit` before it reads that state. If routing is off, it takes no action. If the port is open and `curl` is available, the hook checks the listener's health response.

The hook uses the recorded Node.js and Devflow paths to run `provider-session-start.js`. If it cannot verify the paths, it skips the entry and logs the result. It does not use `PATH` for this entry.

After the routing notices, the entry checks the live relay against the installed version. Then it checks the saved notice, snapshot age, and active updates. If a refresh is due, the entry starts a separate process and does not wait for the check. The refresh can update the machine config, installed agent files, and sign-in snapshot.

A notice reports a provider activation, a saved model that becomes active, or a return to the default model when you turn a provider off. A sign-in change alone leaves the installed route in place. The entry claims the notice under the update lock in `~/.devflow/.proxy-notice-seen/`. Only one session shows each of these notices. The hook sends it as `systemMessage`, not as agent context.

The entry shows routing notices before it checks the live relay. One says that the Codex route sends pictures to OpenAI. The other says that Devflow no longer offers Gemini, and it appears only if a saved choice names Gemini. The hook can also show the picture notice without a provider check. It keeps the picture and restart notices if both apply.

The hook sends these notices as `systemMessage`. Devflow prints each notice before it claims it, without the update lock. If the claim fails, the notice appears again. Two sessions that start together can both show it. The notices can appear if no refresh starts. Version 3 background workers do not claim them.

If the live relay supports handover, a version change can start the background check before a sign-in check is due. The entry does not wait for handover. It gives one restart notice if the relay needs a manual restart. Devflow clears a failed restart notice after it verifies that its own relay runs the installed version. The hook gives its own minimum-version notice only if it cannot verify the entry. See [Restart after an upgrade](proxy.md#restart-after-an-upgrade) for the manual steps.

A cold start requires a supported relay. If the selected binary fails its version check, the hook checks the relay from Devflow's own package. If neither passes, the hook reports that the relay did not start.

## Tracker Setup

Section 3 of `session-start-context` can start Setup during `startup` or `clear` for Jira or Linear.
If the provider has a conventions file, the hook does not start Setup.
Before the hook spends an attempt, it checks for `agents/devflow/setup.md` in the Claude Code configuration directory.
The hook uses an absolute `$CLAUDE_CONFIG_DIR` if set, or `~/.claude` otherwise.
If another project or user agent has the name `Setup`, the hook does not start Setup or spend an attempt.
The directive names no model. Setup uses the model and effort in its installed frontmatter.

## Temporary report copies

`/code-review`, `/bug-analysis` and `/research` prepare a private session folder when they create a run folder. Review, Debug, Research and Synthesize have agent hooks that can copy the original report text. An agent that you start directly can also leave a copy if the session folder exists.

The hook reads `SubagentHandback` text from `PostToolUse`, or the last message from `SubagentStop` outside auto mode. It accepts at most 16 MiB of hook JSON. The first copy needs a report start line. A later different reply from the same agent cancels the copy.

Copies are at `~/.devflow/report-copies/<session ID>/<agent ID>.md`. Each ID has 1 to 64 ASCII letters, digits, underscores or hyphens. The script creates the two copy folders with mode `0700` and the files with mode `0600`. Only your user account has access under these modes. The command calls `plan-files.cjs collect <run-dir> [--head <commit>] <name>=<value> ...` to read the copies. It gives one pair per reply. A bad pair name fails only its own pair. A duplicate name fails in each pair that uses it.

`collect` tries to remove the source after it saves a report or its cut file. If it refuses a report, it saves readable source bytes as `{name}.md.cut` in the run folder. The `plan-files: KEPT` line gives that path. If it cannot save the cut file, it leaves the source and gives its path if safe. If that path is a private copy, `KEPT` warns that a new run deletes it. A refused pair without `@written` leaves a staging file in place and names it. A refused pair name keeps the copy but gives no path. A new run in the same session clears its copies and refreshes its folder age. Cleanup checks other private session folders more than 24 hours old. It removes only copy entries of that age and removes the folder only if empty. Cleanup checks at most 1,000 entries per run folder claim and can leave files behind. Uninstall removes the copy folder, even if you keep your documents.

## Feature Knowledge at Session Start

`session-start-context` gives the main session the feature-knowledge rule on startup, resume, clear and compact. It uses the checkout root. The hook requires a regular `.devflow/features/index.md` with no symbolic link on its path. The hook requires Node.js. It does not put the index contents in context. The rule tells the main session to check the selected paths before it passes feature knowledge to an agent. If knowledge is off or a settings layer cannot be read, the hook gives no rule.

## Debug Tracing

Debug logs stored at `~/.devflow/logs/{project-slug}/`.

**Log folder cap (D-LOG-DIR-CAP).** Every hook logs under `~/.devflow/logs/{cwd-slug}/`, one folder per working directory. `devflow init` keeps the 200 (`MAX_HOOK_LOG_DIRS`) most recently written folders and removes the rest, oldest first. It reads at most 100,000 folders a run and removes every one of them beyond the cap, so one init clears the backlog it read (about 2.2 s per 10,000 removals); only a larger backlog waits for the next init. `log-paths`' `devflow_log_dir` prunes too, but only when it creates a new folder — at most 50 per call, bash 3.2, no node — so a machine that never re-inits stays bounded and the common path (the folder exists) costs nothing; the debug trace takes its per-project folder from the same function. Files at the logs root (`proxy.log`) and symbolic links are never counted or removed.

**Debug Tracing**: Single global toggle covering all hooks. Enabled via `devflow debug --enable/--disable/--status` CLI or by setting `DEVFLOW_HOOK_DEBUG=1` in `~/.claude/settings.json` env block (survives reinstalls). All hooks share the `src/assets/scripts/hooks/debug-trace` helper script (sourced via `hook-bootstrap`) so tracing behavior is consistent and updated in one place. Two-phase logging: pre-CWD traces go to global `~/.devflow/logs/.hook-debug.log`; post-CWD traces go to per-project `~/.devflow/logs/{project-slug}/.hook-debug.log`. A 5MB size guard prevents unbounded growth.
