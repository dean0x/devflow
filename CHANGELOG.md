# Changelog

All notable changes to Devflow will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- **A second init asks only what is new.** A first init asks for commands, languages and “Use the recommended settings?”. Yes skips the settings questions. No asks about each available setting. Use `--customize` to answer all applicable settings questions again.
- **Recommended on a new install** adds four commands: Plan, Implement, Code Review and Resolve. It turns on feature knowledge and safe-delete where available. It sets the gate level to `lean`. The deny list is off on a new install with Recommended. An existing list stays in place. To turn it on, run `npx devflow-kit security --enable`. A later init does not repeat that the list is off.
- **Init keeps Claude Code settings that you set by hand.** Use `--reset` to restore the factory defaults.
- **`--customize` is the new name for `--advanced`.** The old name still works.
- **Init leaves `.claudeignore` alone.** Existing files stay. If you wrote your own entries in `.claudeignore`, move them to `permissions.deny` in your Claude Code settings as `Read` rules, for example `Read(./private/**)`. Claude Code does not read `.claudeignore`.
- **Unified long-term memory** is the new name for the session archive. The command stays `devflow archive`.
- **Plans say where new files go** — they follow the layout your project chose.
- **A test that reads one folder by chance does not set the layout** — the plan keeps the check and makes it cover the new folder.

### Fixed
- **Devflow accepts a settings file with one UTF-8 byte-order mark on macOS and Linux too.** Some Windows tools write this mark at the start of a file. Devflow keeps it when it updates `settings.json`. Init, the other commands and the hooks also read the saved choices from a marked `~/.devflow/manifest.json`.
- **`devflow memory --status` and `devflow curation --status` show what the hooks do if Devflow's settings file is damaged.** They say `disabled`. With `devflow knowledge --status`, they name the file and tell you to run `devflow init`.
- **Settings files stay intact.** If a command cannot finish a write, the settings file stays as it was.
- **Shell startup files get complete updates.** If init cannot finish the update to a file, that file stays as it was.
- **Cancel stops init at every question.**
- **The uninstall preview names each part that uninstall asks about.** It now also lists the full removal of `~/.devflow/`, the session stores, `.claudeignore`, the deny list and the safe-delete function. With `--keep-docs`, it lists project data as kept.
- **Feature knowledge is saved in a repository with line-ending rules** — a rule such as `* text=auto eol=lf` in `.gitattributes`, or `core.autocrlf`, no longer stops the save on macOS and Linux. Before, the save stopped with "unsupported git transform" and the knowledge of the run was lost. If a knowledge file has CRLF line ends and such a rule applies, the save still stops. The update of feature knowledge stays off on Windows.

### Changes for scripts

- On a new machine with no terminal, init installs four workflow commands instead of ten. Without `--recommended`, it uses the start values. The gate level is `standard`, feature knowledge and safe-delete are off, and the deny list goes in user settings.
- After an update, init with no terminal names each new command or setting that needs a choice. It leaves that command or setting off. To restore a choice, use `--plugin` or the flag for the setting. To keep the earlier setup behavior, use the older Devflow version.
- Init stops with exit code 1 if `--security` is not `user`, `managed` or `none`, or if `--plugin` is empty. It changes nothing then.

---

## [3.40.0] - 2027-01-02

Devflow now works on Windows, with [Git for Windows](https://git-scm.com/downloads/win). Run `npx devflow-kit@latest init`. It also repairs an install that stopped. Before, `devflow init` stopped there with an error and `devflow uninstall` refused to run.

On macOS and Linux, `init` and `uninstall` are more careful with your own files and settings. If something is wrong, they stop and say what to do. Some exit codes and outputs change: see "Changed".

### Added
- **You can install, update and uninstall Devflow on Windows** — each skill is in a folder `devflow.<name>` there, because Windows allows no `:` in a folder name. The names that you type do not change. Skill folder names stay the same on macOS and Linux. `uninstall` also removes what a stopped install of an earlier version left.
- **The hooks and the status line start on Windows** — also when your home folder has a space in its name.
- **`init` checks Git Bash on Windows before it writes files** — it stops if it cannot find Git Bash, if the home paths differ, or if the home path has an apostrophe. The text says what to do.
- **Workflow commands can pass temporary files between their steps on Windows** — `init` sets a temporary folder that Git Bash and Claude Code can both use. `uninstall` removes only this value and keeps your own.
- **Workflow commands save their reports themselves on Windows** — the checks and the result are the same as on macOS and Linux.
- **More that works on Windows** — long prompts go into curation without loss of text. Ambient mode works from a subfolder of a project. `devflow debug --status` shows the log folder that the hooks use. The safe-delete `rm` function in PowerShell 7 obeys its options.
- **Devflow keeps the form of your files on Windows** — a `settings.json` with a UTF-8 byte-order mark works, and the mark stays. Files that are not UTF-8 stay as they are.
- **Devflow starts Git and the GitHub program from the system path only on Windows.**
- **`init` and `uninstall` name the path and the error if Windows refuses an update lock** — they also say how to try again.
- **Failed steps on Windows are reported** — `init` and `hud --disable` report an error if they cannot update your settings. `init` also reports when it cannot load its settings template, and it gives the command to repair the install. `uninstall` reports failure if it cannot finish a removal that you confirmed.
- **`init` keeps and reports waiting memory prompts on Windows** — pass `--no-memory` to remove them.

### Changed
- **Commands stop if they cannot read `settings.json`** — `init`, `uninstall` and each command that changes settings stop before the first change if the file cannot be read or is not valid JSON. They name the file, say what to do and end with exit code 1. On macOS and Linux, this is also true for a file with a byte-order mark: save it as UTF-8 without the mark. A full uninstall and the removal of Ambient also stop if the file is empty.
- **`devflow ambient --status` ends with exit code 1 if `settings.json` is damaged.** Before, the exit code was 0.
- **`devflow skills unshadow` removes only the shadow that you name** — a name that has no shadow and is not a known skill gives an error and exit code 1. Before, the exit code was 0. It also gives an error if the search exceeds 10,000 entries.
- **`init` stops if it cannot install one of its scripts** — it shows the error of the system, names the file and ends with exit code 1.
- **`uninstall` ends with exit code 1 if it did not complete** — for example, if it loses its update lock or cannot remove the deny list from your user settings. Before, it gave a warning and exit code 0.
- **`uninstall` keeps your files if there is no install** — if you have files in Devflow folders but no install, it keeps the files and ends with exit code 1. This is also true for `uninstall --dry-run`.
- **`uninstall --dry-run` lists each file, not each folder.** The list is longer.
- **`uninstall --verbose` no longer lists the commands, agents, rules and number of skills that it removed.** In all modes, the line for a kept item is now `<path> (kept: <reason>)`, not `Kept <path>: <reason>`.
- **`uninstall` can name a part of an earlier install after `init --hud-only`.** The exit code does not change.
- **Some parts are off on Windows, and each command says so in one line** — external model routing, the session archive, working memory and the update of feature knowledge do not start there. `init` does not offer them or safe-delete. If you request managed settings, `init` puts the deny list in your user settings. The [CLI reference](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#windows) lists each part.

### Fixed
- **`uninstall` keeps your own files** — it names the files of yours that it finds in Devflow folders. If a check stops the preview, it shows why instead of a removal list.
- **`uninstall` saves changed Devflow files in `~/.devflow/install-backups` and names them** — it also saves old Devflow skill folders and some files that `init` built, so you can find a few copies there if you changed nothing. If a copy fails, it stops before it changes the install. A confirmed full wipe includes files in `~/.devflow/` that the prompt does not list.
- **`init` keeps your files when no install record exists** — it keeps copies of files that have Devflow names and other content, and lists them. If a file exceeds the copy limits, `init` names it and keeps all complete copies.
- **`init` stops before its first change if it cannot check the install** — this is true for the manifest, the shared skills folder and each selected skill shadow. It names the path.
- **`init` names the skill and file if it cannot read the compliance skill's shadow.** The rest of the install continues.
- **`init` tells you the next step if the install stops part of the way** — run `devflow init` again to repair the install. If it loses its update lock, it says "Init ran in part."
- **`init` sets file modes only on its own scripts** — your files in its scripts folder keep their modes.
- **Curation saves nothing if Devflow cannot find or cannot read its own settings** — the file is `~/.devflow/manifest.json`. If it is missing, `devflow curation --status` says "disabled". To repair it, run `devflow init`. Then run `devflow curation --enable` if you want curation on. Working memory also saves nothing if the file is there but Devflow cannot read it.
- **The session archive works only with Claude Code sessions** — Devflow leaves the store of a stand-alone `archive` as it is. If a store holds sessions of other agents, Devflow turns the archive off for that project and keeps the store. It also leaves a store as it is if it cannot check the folder. `npx devflow-kit archive --status` shows the cause and the next step.
- **Devflow sets up the session archive in a linked worktree only if its project lists it** — if you moved a worktree by hand, run `git worktree repair <new path>` in the main checkout. `git worktree move` needs no repair.
- **`/devflow:code-review`, `/devflow:bug-analysis` and `/devflow:research` save a complete report that has one extra line before its title** — before, they refused the report. The saved file starts at the title, and a note shows what was left out.
- **They also save a complete report with an extra section after its end line** — the saved report ends at that line. A note names the extra section, and a `.md.cut` file keeps the full reply.

### Known limits
- **Names of user folders on Windows** — on Windows, if the name of your user folder has `'`, `;`, `[`, `]` or a backtick, or starts with `~`, the workflow commands, curation and the status line do not work.
- **Git outside Git Bash on Windows** — Git that starts outside Git Bash, for example from an MCP server or the PowerShell tool, stops with an error when it makes a signed commit or shows a diff of a file with a text converter, such as `.rtf`. You lose no data, and the commands work in Git Bash. The [CLI reference](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#windows) shows how to set your own temporary folder.
- **Network paths on Windows** — a project must be on a drive with a letter. The workflow commands refuse a network path such as `\\server\share`.
- **Project paths on all systems** — if the path of a project has a space or a letter with an accent, curation pauses there. This is as in 3.39.1.
- **A damaged `~/.devflow/manifest.json` on all systems** — `--status` still shows curation and working memory as on, but the hooks save nothing. Run `devflow init` to repair the file.
- **A `settings.json` that is not UTF-8 on all systems** — the message says "is not valid JSON". Save the file as UTF-8.

---

## [3.40.0-beta.2] - 2027-01-02

Run `npx devflow-kit@beta init` to install, update or repair Devflow on Windows with [Git for Windows](https://git-scm.com/downloads/win). This version has the changes and the known limits of [3.40.0-beta.1](https://github.com/dean0x/devflow/releases/tag/v3.40.0-beta.1), but uninstall now keeps your own files.

### Fixed

- **Uninstall keeps your own files.** It names your files that it finds in Devflow folders. If a check stops the preview, it shows why instead of a removal list.
- **Uninstall saves and names changed Devflow files.** It also saves old Devflow skill folders and some files that `init` built. If a copy fails, uninstall stops before it changes the install. A confirmed full wipe includes files in `~/.devflow/` that the prompt does not list.

---

## [3.40.0-beta.1] - 2027-01-02

This is a test version for Windows. Devflow now installs, updates and uninstalls there, with [Git for Windows](https://git-scm.com/downloads/win). Before, `devflow init` stopped with an error and `devflow uninstall` refused to run.

Run `npx devflow-kit@beta init`. It also repairs an install of an earlier version that stopped. Put `@beta` in each `npx devflow-kit` command, also when a Devflow message shows the command without it or with `@latest`. To remove Devflow, run `npx devflow-kit@beta uninstall`. When version 3.40.0 is released, run `npx devflow-kit@latest init`. The status line does not tell you about that release.

### Known limits
- **Some steps of the workflow commands lose temporary files on Windows.** For example, `/devflow:implement` can lose the branch name, and a pull request can lose its test plan.
- **`devflow uninstall` can remove your own files in a Devflow folder, and it keeps no copy.** Make a copy of them first. On Windows, these are the folders `devflow.<name>` in `.claude/skills`. On all systems, these are also the folders `devflow` in `.claude/agents`, `.claude/commands` and `.claude/rules`.
- **Some parts are off on Windows:** external model routing, the session archive, working memory and the update of feature knowledge.

### Fixed
- **`devflow init` works on Windows** — Windows allows no `:` in a folder name, so each skill is now in a folder `devflow.<name>` there. The names that you type do not change. Skill folder names stay the same on macOS and Linux.
- **`devflow uninstall` works on Windows** — it also removes what a stopped install of an earlier version left.
- **The hooks and the status line start on Windows** — also when your home folder has a space in its name. They need Git for Windows.
- **`devflow init` tells you what to do if the install stops part of the way.** Correct the problem. Run `devflow init` again to repair the install.
- **`init` keeps and lists copies of files with Devflow names and different content when no install record exists.** If a file exceeds the copy check limits, `init` names it and keeps all complete copies.
- **`init` stops before it changes the install if it cannot inspect the manifest or the shared skills folder.** It shows the path and error code.
- **`init` checks each selected skill shadow before it changes the install.** Full and partial installs stop if a shadow uses a file on the Devflow install or removal list.
- **`skills unshadow` removes only the shadow you name.** It stops the search at an exact match. It reports an error if the search exceeds 10,000 entries, or if the name has no shadow and is not a known skill.
- **`init` names the folder if a selected skill shadow exceeds the copy limits.** It stops before it changes the install.
- **`init` names the skill and file if it cannot read the compliance skill's shadow.** The rest of the install continues.

### Changed
- **Parts that do not work on Windows say so** — external model routing, working memory, the update of feature knowledge and the session archive do not start there, and each command says so in one line. `init` does not offer them, and it does not offer safe-delete, which does not reach Claude Code sessions on Windows. The [CLI reference](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#windows) lists each part that does not work on Windows.

---

## [3.39.1] - 2027-01-01

### Fixed

- **An update keeps the models you chose for your agents.** If an earlier update put your agents back on their default models, this update restores your choices. `devflow init` and `devflow agents --list` name each agent that does not use its saved model yet.

---

## [3.39.0] - 2026-12-31

`/devflow:resolve` now spends less work on small findings: `standard` and `lean` no longer repair a low finding, and `full` drops small findings that are not faults. Several faults of the command are also repaired. After you update Devflow, run `devflow init`, then start a new Claude Code session.

### Changed
- **`standard` and `lean` repair no low finding** — `/devflow:resolve` puts it on the list, or drops it when it has no real effect. Before, it repaired a low finding that had a real effect and that the review was less than 80% sure of. An older finding stays on the list. A security finding is still repaired or given to you.
- **`full` drops what is not a fault** — a wish, duplicate code, or a low style point or name gets no repair and no ticket. `resolution-summary.md` lists it under `No Effect` with the reason. A real fault in a file that your branch changes is still repaired at each severity and age. A security or compliance finding, a critical or high finding, and a medium text or style finding are never dropped this way.
- **The final report counts the open findings** — it gives the number of findings that are not repaired and the file that lists them.
- **The session archive is updated** — it is now `@dean0x/archive` 0.2.5 (from 0.2.3). The archive drops the content of files such as `.env` also when a tool of a connected server or a background command reads them, and it stores no line a second time when it reads a changed session again.

### Fixed
- **A cut or missing security report is named first** — `/devflow:resolve` repairs the findings of the other reports. The first line of the result says that the complete security review is missing and gives the command that makes it again. Before, the result did not make this clear.
- **A cut report is named** — before, `/devflow:resolve` could miss a report that was cut off.
- **The checks run in the correct worktree** — with several worktrees, they could run in another one.
- **A failed repair is undone** — before, its partial edits could stay in your files.
- **Blocked and escalated findings come back in the next review** while the fault is in the code. Before, the review could leave them out.
- **A run with open faults is never `READY`** — a blocked or escalated finding, a failed check, a push that did not reach the pull request or a cut or missing security report gives `NOT_READY (open faults)`.
- **Two faults on the same lines stay two findings** — before, one could be lost as a duplicate of the other.
- **A compliance finding is not dropped with a duplicate** — before, `standard` and `lean` could drop it when it shared one repair with another finding.

---

## [3.38.0] - 2026-12-30

Update Devflow, run `devflow init` at once, then start a new Claude Code session. Do not wait with `devflow init` if an agent uses Grok, Composer or a Cursor model: "Removed" below gives the reason.

New: agents can use Grok models through your own Grok Build program.

Gone: Composer and all other Cursor models. Agents set to one of them use their default model until you choose another.

### Added
- **Grok models through your own Grok Build program**: Devflow offers them in `devflow agents` when `grok` is installed, with no question and no extra step. Install Grok Build 2.0.25 or later in major version 2, start `grok`, and sign in. Devflow does not check the version or the sign-in: the first request shows a problem. The agent conversation and tool results go to SpaceXSI. The route takes no pictures, documents or effort levels. Grok has no automatic return to Claude after a sign-out. To turn it off, run `devflow proxy --provider grok --off`. See [Grok, Antigravity, Devin and GLM](docs/reference/proxy.md#grok-antigravity-devin-and-glm).

### Changed
- **Routing relay pin: 0.19.0.** Devflow restarts the relay only when its version is not the installed one.

### Removed
- **BREAKING: Composer and all other Cursor models.** Agents set to one of them use their default model. The saved choice stays on disk, and Devflow shows one notice. Run `devflow init` immediately after the package update: until then, a relay that starts again can send an agent with an old Grok name to Grok Build. To use Grok again, install Grok Build, choose a Grok model in `devflow agents`, and start a new session. A saved off for Cursor does not turn Grok off. See [Removed Cursor route](docs/reference/proxy.md#removed-cursor-route).
- **The Cursor quota row of the status line**, and the paid mark in the model picker. No provider uses them now.

---

## [3.37.0] - 2026-12-29

If a `/devflow:release` run stops before its end, run the command again: it continues from its saved state. The command now also pushes the release commit before it pushes the tag. Before, only the tag reached the remote and your branch stayed behind.

If you use Jira or Linear, `/devflow:code-review` now finds the plan of an issue such as `ACME-142`. You can also give this key to `/devflow:plan`, `/devflow:debug` and `/devflow:implement`, and a finished issue is in the release.

If you use compliance, the control numbers and texts of the frameworks are corrected, and the compliance reviewer runs in every code review.

If you use the session archive, the calls that write lessons now have a daily limit of 150,000 tokens for each project. The archive loses no session text.

After you update Devflow, run `devflow init`, then start a new Claude Code session.

### Changed
- **Devflow recognizes the server name `linear-server` by default** — with two connected Linear servers that qualify, Devflow makes no tracker call until you choose one. Run `devflow tracker --servers <one name>`.
- **`devflow tracker --status` shows the attempts left and does not reset them** — use `devflow tracker --set <provider>` to get new attempts.
- **A merge can move a Linear issue** — if you connect Linear to GitHub, a merge of a pull request with `Closes` can move the issue to the merge status of the team. It is **Done** by default. Each team can change it.
- **The compliance reviewer runs in every code review** — while compliance is on, each `/devflow:code-review` starts it, also for docs, tests and lockfiles, at every gate level. Before, it started only when a change looked like regulated code. The cost is one more Review agent for each review. Run `devflow init`.
- **The review comment names the reviewed commit** — the full commit ID is under the heading. The resolution comment does not change.
- **Only you can start `/devflow:release`** — Claude does not start it by itself. The question before the release names the push, and the pull request when your release ships by one.
- **The release commit includes the release config** — it holds the version files, the changelog, `.release/RELEASE-FLOW.md` and `.release/.gitignore`, and never the progress file. The clean-tree check ignores the files in `.release/`.
- **A release that ships by a pull request stops there** — `/devflow:release` pushes a `chore/release-vX.Y.Z` branch and opens the pull request. Merge it, then run the command again to tag the merge commit. Under the `required` evidence policy, it collects the evidence again at that commit.
- **The session archive has a daily token limit** — it is now `@dean0x/archive` 0.2.3 (from 0.2.2). The calls that write lessons get 150,000 tokens for each project and UTC day, in addition to the limit of ten calls in 24 hours. A call that does not fit waits for the next UTC day. The archive loses no session text. The check uses an estimate, so a larger call can go over the limit. `devflow archive --status` shows the use and any wait for a daily limit. To use the new version, run `devflow init` after you update Devflow.

### Fixed
- **A first release no longer stops at its own `.release/` folder** — the new folder made the tree look dirty.
- **A refused push stops the release before the tag** — no tag and no GitHub release are made. Nothing is forced. The advice fits the reason that git gives: merge the remote branch, ship by pull request, or repair another cause. If you rebased, the command asks you to confirm the release commit.
- **A pre-release version stops at once** — `/devflow:release 1.5.0-beta.1` changes nothing and says that pre-releases are not supported. Before, it stopped only at the tag.
- **A learned clean-tree check does not stop a release** — the command uses its own check, which ignores the files in `.release/`.
- **Resume no longer fails at a tag that exists** — a tag on the release commit is kept. A tag on another commit stops the release, and no tag is moved or deleted.
- **No second GitHub release** — a release that exists is not edited. If a workflow makes the release, the command waits about 8 minutes for it and creates none. The command names each part of its notes that the release does not hold.
- **A release that does not appear is not reported as done** — the command keeps its progress and says to run it again when the workflow ends.
- **An interrupted release resumes from its saved state** — it uses the saved version, does not repeat finished phases, and can run the release commit step again. It checks the saved values before it uses them, and ignores a progress file that Git tracks.
- **Control numbers and texts of the compliance frameworks** — several were wrong or unclear. Run `devflow init` to get the new texts.
  - HIPAA: the 6 years apply to required HIPAA documentation, not to all records. State law sets the period for medical records. PHI in logs is §164.502(b). Encryption is §164.312(a)(2)(iv) and (e)(2)(ii).
  - SOC 2: removal of access is CC6.2 and CC6.3, not CC6.5. Incident response is CC7.4. Change gates include CC8.1. Retention is C1.2.
  - PCI DSS: a stored full card number is permitted only if it is unreadable and has a stated business need. CVV, PIN and track data are not kept after authorization. Configuration is Req 1/2, and hard-coded credentials are Req 8.6.2.
  - SOX: there is no fixed number of years for the company. The 7 years bind the auditor. To destroy records is a crime when there is intent to impede an investigation.
  - ISO 27001: secure development is A.8.25 to A.8.29, not A.14.2. Configuration is A.8.9. Test data is A.8.33.
  - GDPR: audit trails are Art. 32 and Art. 5(2). The sources list now cites NIST SSDF PW.1 and OWASP ASVS V13 and V15, and says which numbers come from secondary sources.
- **HIPAA and the Devflow relay** — the CLI reference now says that Anthropic's HIPAA configuration does not apply to a session with a custom base URL, and the relay sets one.
- **`/devflow:resolve` sees an approval on a branch that requires no review** — before, it said `no approving review`. An approval now counts when it is of the current head, from a person who can push who is not the PR author. A change request from a person who can push blocks. An approval of an older commit does not count, and the report says so.
- **Your `.gitignore` stays as it is when Git ignores `.devflow/` already** — the session start and `devflow init` then change no ignore file. This applies to a `.devflow/` line, `.git/info/exclude` and a global excludes file. There, use `git add -f` to share `.devflow/project.json`, `policy.json`, `conventions.md` or a knowledge base. An old `.devflow/` line is no longer replaced by the block of Devflow. Remove the line to get the block.
- **With compliance on, `/devflow:resolve` keeps some postponed findings out of a public GitHub backlog issue.** They stay in `resolution-summary.md`, and the final report counts them. A private or internal repository, or the `full` publication setting, adds them as before.
- **`/devflow:plan`, `/devflow:debug` and `/devflow:implement` take a Jira or Linear key as you know it**, such as `ACME-142`. Before, `/devflow:plan ACME-142` read the key as a description and could create a second issue, and `/devflow:implement #ACME-142` was refused. With `/devflow:plan` or `/devflow:debug`, start with `#ACME-142` if a description follows the key.
- **`/devflow:code-review` finds the plan of a Jira or Linear issue**, such as `ACME-142`, as it does for a GitHub issue number. It takes the key from the branch name or from `Closes ACME-142` in the pull request description.
- **`/devflow:plan`, `/devflow:debug` and `/devflow:implement` tell you when they read a Jira or Linear key as text** because the tracker settings are not usable. Before, they gave no message.
- **A finished Jira or Linear issue is now in the release.** Before, its pull request always got `Refs`, which does not count as finished. Now finished work gets `Closes` and partial work gets `Refs`. For the key `GH`, finished work also gets `Refs` and does not count as finished, because GitHub reads `GH-142` as its own issue 142. `/devflow:implement` also puts this line in one commit, because a release on Jira or Linear reads commit messages. A squash merge that keeps only the pull request title loses the line. The [CLI reference](docs/cli-reference.md#release-trace-on-jira-and-linear) names the GitHub settings that keep it.

---

## [3.36.1] - 2026-12-28

Safe-delete now also protects your Claude Code sessions when your login shell is not zsh or bash, and when your `~/.bashrc` stops early, as on Debian and Ubuntu. Before, `rm` in such a session deleted files for good.

If you have safe-delete, the next `devflow init` updates it and asks you nothing about it. It puts the `rm` function at the start of the file that Claude Code reads, `~/.zshrc` or `~/.bashrc`. If an older function is in that file, init moves it. The other text in the file stays the same. To see the result, run `devflow safe-delete --status`.

If you do not have safe-delete, init offers it as before. It needs a trash command: `trash` on macOS, `trash-put` on Linux.

If a report of a review, a bug analysis or a research run is cut off, Devflow now keeps its text and gives you the path. Before, the text could be lost.

`devflow proxy --status` now names the log that has your requests. If `devflow proxy --enable` cannot start the proxy, `proxy.log` now has the reason.

After you update Devflow, run `devflow init`, then start a new Claude Code session.

### Fixed

- **Devflow keeps a review report when only its finding labels are wrong.** Before, `/devflow:code-review` and `/devflow:bug-analysis` refused a report with a wrong order or count of its finding labels, and its findings were not in the summary. Now the report is saved, its findings are in the summary, and the summary marks it with `(format fault)`.
- **Devflow keeps the text of a report that is cut off.** When `/devflow:code-review`, `/devflow:bug-analysis` or `/devflow:research` gets a report that is not complete, it saves the text that it can read in the folder of that run, as `{name}.md.cut`. The reply gives you the path, and the summary says that findings can be missing. Devflow does not use this text as a report, so run the command again to get a complete one. `/devflow:resolve` also names these files. If Devflow cannot save the file, it leaves the text where it is, and tells you if a new run deletes it.
- **Safe-delete now works in Claude Code when your login shell is not zsh or bash** ([#975](https://github.com/dean0x/devflow/issues/975)). Claude Code runs its commands in zsh or bash. With fish, or with PowerShell on macOS and Linux, Devflow set up only that shell, and `rm` in a Claude Code session deleted files for good. With another login shell, Devflow set up nothing. Now `devflow init` and `devflow safe-delete --enable` also set up the file that Claude Code reads: `~/.zshrc` or `~/.bashrc`. If you installed safe-delete before, the next `devflow init` adds this part.
- **Safe-delete now works with a startup file that stops early** ([#975](https://github.com/dean0x/devflow/issues/975)). On Debian and Ubuntu, the usual `~/.bashrc` stops at its first lines in a Claude Code session, so the `rm` function at its end had no effect there. The function is now at the start of `~/.bashrc` and `~/.zshrc`. The next `devflow init` moves it. It thus also applies to `rm` lines in that file, and to other shells that read the file.
- **Safe-delete does not stop at a file that it cannot change** ([#975](https://github.com/dean0x/devflow/issues/975)). Init and `safe-delete --enable` name the file, keep its text and continue. An alias for `rm` in the file no longer breaks the function. A link in place of a startup file stays a link.
- **After a failed proxy start, `proxy.log` holds the reason**. On macOS and Linux, `devflow proxy --enable` sent you to `proxy.log`, but wrote nothing there. Now it writes the reason and the output of the relay launcher to that file. If it cannot write the file, the message gives the reason. A failed automatic update of the relay writes its reason there too.

### Changed

- **`devflow proxy --status` names both logs** ([#502](https://github.com/dean0x/devflow/issues/502)). It showed only `proxy.log`, but the relay writes its request lines to `relay.log`. Status now shows the path of each log and says what is in it.
- **`devflow safe-delete --status` shows each startup file** ([#975](https://github.com/dean0x/devflow/issues/975)). It says if your terminal and your Claude Code sessions have the function. The new state `partly installed` means that one of them does not. `--disable` and the uninstall now remove the function from every startup file that has it.

---

## [3.36.0] - 2026-12-27

You can now select Antigravity, Devin and GLM models for your agents. With routing on, Devflow offers Antigravity when its program is installed, Devin when you are also signed in, and GLM when its key is in the macOS Keychain. If you have none of these, you see nothing new. `devflow proxy --provider <id> --off` now tells you when the relay does not take the change.

When a plan changes something that another service uses, it now says what the change means for that service. With knowledge on, `/devflow:implement` corrects wrong saved knowledge that the plan found. `/devflow:resolve` can push, wait for CI and check the evidence in a checkout folder with a space in its name.

After you update Devflow, run `devflow init`, then start a new Claude Code session.

### Added

- **A plan says what a change means for other services** ([#972](https://github.com/dean0x/devflow/issues/972)). If a step changes or removes an API, event, shared schema or config that another service uses, `/devflow:plan` names the users. It says if old and new work together, what to deploy first and how to go back. If it does not know the users, the plan says that they were not checked. It searches no other repository.
- **Wrong saved knowledge that a plan finds is now corrected** ([#972](https://github.com/dean0x/devflow/issues/972)). `/devflow:plan` lists in the plan file the saved feature knowledge that it found wrong. With knowledge on, `/devflow:implement` checks these claims against the code and corrects the knowledge file, for one knowledge base in each run. The list holds no claim about a security or data-loss rule, and a claim never weakens such a rule. The report shows the claims that it did not check, and the number of lines that it could not use. Start `/devflow:implement` from the plan file. A comment on the issue can hold the plan text with the claims, but `/devflow:implement` takes no claim from an issue.
- **Antigravity, Devin and GLM models for your agents** ([#969](https://github.com/dean0x/devflow/issues/969)). Devflow offers Antigravity when its program is installed. It offers Devin when its program is installed and signed in, and GLM when a key is in the macOS Keychain. Pick the models in `devflow agents`. If you have none of these, you see nothing new. Antigravity needs `agy` 1.6.1 or later from its own installer. Devin needs Devin CLI 3000.17.27 or later. Devflow does not check these versions or the Antigravity sign-in: the first request shows a problem. These three are experimental and have no automatic return to Claude after a sign-out. See [Antigravity, Devin and GLM](docs/reference/proxy.md#antigravity-devin-and-glm).
- **`devflow proxy --provider` takes `agy`, `devin` and `zai`** ([#969](https://github.com/dean0x/devflow/issues/969)). For Antigravity and Devin, `--off` writes `enabled: false` into the routing config and keeps your other settings. For GLM, `--off` removes the block. `--on` and `--auto` remove `enabled: false`. To turn Antigravity or Devin off, use `--off`: the removal of the block does not turn the route off.

### Changed

- **A direct request with an `agy:` or `devin:` model name now works** ([#969](https://github.com/dean0x/devflow/issues/969)). With routing on, you need only a supported version of that CLI and its sign-in, with no setup in Devflow. Thus a program that you are signed in to can get the request text. To stop this, run `devflow proxy --provider agy --off` or `devflow proxy --provider devin --off`.
- **`devflow proxy --provider <id> --off` fails when the relay does not take the change** ([#969](https://github.com/dean0x/devflow/issues/969)). A running relay that refuses the routing config keeps its last one. `--off` now says that the provider is still on, names the file and exits 1. Before, it reported success. For Kimi and Cursor, `--off` removes the block, but the relay can still accept a direct request. For Codex, `--off` does not remove the relay route.
- **Enable and init do not start routing when they cannot read the saved provider settings** ([#969](https://github.com/dean0x/devflow/issues/969)). `devflow proxy --enable` exits 1 and writes nothing. `devflow init` warns and turns routing off, also if it was on. The message names the file and the cause. Repair `~/.devflow/proxy-providers.json`, then run `devflow proxy --enable`. If you delete the file, you clear each saved off.
- **The Devflow proxy moves to relay 0.18.0** ([#969](https://github.com/dean0x/devflow/issues/969)).

### Fixed

- **The CI wait of `/devflow:implement`, and the push, the CI wait and the evidence steps of `/devflow:resolve`, work in a checkout folder with a space or a shell character in its name** ([#972](https://github.com/dean0x/devflow/issues/972)). In such a folder, Devflow still saves no feature knowledge. A `'` in the name still stops `/devflow:resolve`.
- **A refresh of saved feature knowledge keeps each security and data-loss rule** ([#972](https://github.com/dean0x/devflow/issues/972)). If the code does not agree with such a rule, the rule stays and the report names the difference.

### Upgrade notes

- If you removed the `agy` or `devin` block from the routing config to turn a route off, the route is on now. A `devin` block with no `enabled` key is also on now. To turn the route off, run `devflow proxy --provider <id> --off`.
- An older Devflow cannot read the new saved modes. If you set `agy`, `devin` or `zai` to on or off, clear that mode before a downgrade: run `devflow proxy --disable`, then `devflow proxy --provider <id> --auto` for each of these. Then follow [Go back to an older Devflow version](docs/reference/proxy.md#go-back-to-an-older-devflow-version).

---

## [3.35.0] - 2026-12-26

You now wait for the tests on GitHub one time, not two, when a run also saves feature knowledge. A fix from `/devflow:debug` gets a full test run, and the last message tells you what was checked and where the fix is. `/devflow:resolve` names the findings that it did not fix, with the reason for each.

After you update Devflow, run `devflow init`, then start a new Claude Code session.

### Fixed

- **One CI run covers the code and the feature knowledge** ([#964](https://github.com/dean0x/devflow/issues/964)). `/devflow:implement` and `/devflow:resolve` saved the knowledge in a commit after the CI wait, so CI ran again and you waited a second time. Both commands now write the knowledge before the push, and `/devflow:implement` pushes before it opens the PR. If the check of the knowledge commit fails, `/devflow:implement` stops before the PR, and `/devflow:resolve` does not push. Both show the commit or the changed files, or say that the state is not known. When you ask `/devflow:implement` to re-validate a branch, a run that reaches its CI step now waits for CI on the pushed commit. `/devflow:resolve` now writes no knowledge if it fixes nothing, if there is no pull request, or if it can not push to the fork.
- **A fix from `/devflow:debug` is now checked, and you know where it is** ([#961](https://github.com/dean0x/devflow/issues/961)). Before, the run ended without a full test run, and did not say that the fix was not tested and not pushed. A fix on `main` stayed on your local `main`, so a later re-validation found nothing to check. Now, while a merge, rebase or similar git operation is in progress, Devflow offers no fix. Devflow never commits the fix on a protected branch. It makes a work branch first, and stops if it can not. When the fix is complete and committed, Validate runs the full build, typecheck, lint and tests. On a failure, Fix runs once. If Fix completes and commits a repair, Validate runs again. A final message gives the branch, the commits, the number of commits that are not pushed, the files that are not committed, the test result and the next step. `/devflow:debug` does not push and does not open a pull request.
- **`/devflow:implement re-validate this branch` also checks work that you did not write** ([#961](https://github.com/dean0x/devflow/issues/961)), such as a fix from `/devflow:debug`. Before, the prompt named only your own edits for this path, and a branch with no pull request always got the default branch as its base. Now you can name the base, for example `re-validate this branch against develop`. An existing pull request keeps its base. The checks take the request from the debug report or the task in the session, else from the commit subjects, never from your re-validate command.
- **A branch name made from a task description has one type prefix and whole words** ([#961](https://github.com/dean0x/devflow/issues/961)). A description such as `fix: parse prices with a thousands separator` gave `fix/fix-parse-prices-with-a-thousands-separa`. It now gives `fix/parse-prices-with-a-thousands-separator`.
- **`devflow init --hud-only --reset` no longer ignores `--reset`** ([#556](https://github.com/dean0x/devflow/issues/556)). The command installed the HUD, kept every saved setting and did not say so. It now exits 1, names the conflict and writes nothing. The help text of both flags names the conflict too. To restore the defaults, run `devflow init --reset`.
- **A changed-only validation no longer runs the full test suite** ([#855](https://github.com/dean0x/devflow/issues/855)). After a QA fix in `/devflow:implement`, and in `/devflow:self-review`, the Validate agent ran each test of the project. It now runs the build, the typecheck, the lint and only the tests that cover the changed files. These include each changed test file, and the tests that name a changed or deleted file, such as a Markdown file that a test reads. If there are none, the report shows `SKIPPED (no affected tests)`. The gate claim of `/devflow:implement` states `scope:changed-only` after such a run. The build step for Gradle and Maven no longer runs the tests. For Gradle, the lint step runs the other checks. A file path with non-ASCII letters keeps its name in the list of changed files. The main validation of `/devflow:implement` and `/devflow:resolve` still runs the full suite.
- **`/devflow:resolve` names each finding that it did not fix.** The final report gave only a number. It now lists each blocked and deferred finding with its title, `file:line` and reason. It shows at most 20, then a count and the path of `resolution-summary.md`.
- **The next review does not repeat a finding that an issue already tracks** ([#634](https://github.com/dean0x/devflow/issues/634), [#329](https://github.com/dean0x/devflow/issues/329)). Each deferred finding in `resolution-summary.md` now shows its issue. `/devflow:code-review` leaves such a finding out, unless the code there changed or it is a security finding. With compliance off there is no issue, so the next review reports the finding again if the fault is still in the code.
- **The Harden report no longer names an agent that did not run** ([#568](https://github.com/dean0x/devflow/issues/568)). For naming and consistency it said `SKIP (Polish agent)`, but in `/devflow:implement` Polish runs only at the gate level `full`. It now says `SKIP (not graded here)`.
- **The docs say when deferred findings go to a backlog issue.** This occurs only with compliance on. With compliance off, the default, they stay in the final report and in `resolution-summary.md` on your machine. `devflow gates` now says the same.

### Added

- **The final report says which feature knowledge the run used.** One line names the knowledge bases that the command used, and those that cover the changed or planned files but were not used. It is in `/devflow:plan`, `/devflow:implement`, `/devflow:code-review`, `/devflow:resolve`, `/devflow:self-review` and `/devflow:bug-analysis`.
- **`/devflow:implement` shows the first failing run of each new test.** With TDD on, the Code agent reports the test name and the failure that it saw, or `no failing run` with the reason. This is the word of the agent: no script checks it.
- **A table of the gate levels.** The [CLI reference](docs/cli-reference.md#gate-level) now shows what each command does at `full`, `standard` and `lean`.

---

## [3.34.1] - 2026-12-26

This release has only fixes and one update of the session archive. `/devflow:self-review` now sees new files. Devflow can again manage a relay that it started before an uninstall. The archive keeps the good lessons when one lesson is bad.

After you update Devflow from 3.34.0, run `devflow init`, then start a new Claude Code session.

### Fixed

- **`/devflow:self-review` also reviews new files.** With no arguments, it listed only files that Git already tracks or that you had staged. It left out each other new file and did not say so. If you had only new files, it reported "No changes to review". The list now has every new file that Git does not ignore. A new file goes into a commit only if the review changes it.
- **`/devflow:code-review` and `/devflow:bug-analysis` check the branch folder name in every build** ([#615](https://github.com/dean0x/devflow/issues/615)). Both commands now stop on the folder names `.` and `..`, as `/devflow:resolve` does. With compliance off, the commands pointed to a name rule that they did not contain. They now contain it.
- **Devflow can again update and stop a relay after an uninstall and a new install.** Uninstall removed the PID record of the relay, but the relay ran on. The new install then used the old relay and could not update it. `devflow proxy --disable` said that no relay was running. Uninstall now keeps the record while the process is alive, and tells you how to stop the relay. If the record is already gone, the background refresh, `--enable` and `--disable` restore it, but only for a relay that Devflow started. If Devflow cannot confirm that, `--status`, `--enable` and `--disable` say that a relay answers on the port, and how to stop it.
- **The session archive no longer loses good lessons because of one bad one.** Before, one lesson that failed a check made the archive refuse the whole answer of the model. After three refused answers, the archive did not try that part of the session again. Now only the bad lesson stays out, and each lesson that depends on it.
- **The session archive says why it refused an answer or a lesson.** Run `devflow archive --status` or `devflow archive curation status`. A new session no longer logs an error before Claude Code writes its files.

### Changed

- **The session archive is now `@dean0x/archive` 0.2.2** (from 0.2.0). From Claude Code 2.1.354, a call that writes lessons uses about 2,000 more input tokens than before. A call with a correction uses about twice the input tokens.

---

## [3.34.0] - 2026-12-25

### Changes that can stop a script

- **`devflow uninstall` with no terminal needs `--yes` to remove the whole install.** Without the flag it changes nothing and exits 1. Add `--yes` to your scripts. `--plugin`, `--dry-run` and an uninstall in a terminal work as before.
- **A command stops when it gets a word that it does not take.** For example, `devflow uninstall hud` now prints an error and changes nothing. Before, devflow ignored the word `hud` and started the full uninstall.
- **Devflow needs Node.js 22.15 or later in version 22, or version 24 and later.** Before, the package said 22.0, but two of its packages need a newer version. The session archive still needs 22.22 or later.
- **Gemini for agents is removed** ([#943](https://github.com/dean0x/devflow/issues/943)). The new relay has no Gemini route, so Devflow no longer offers Gemini. Agents set to Gemini use their default model. The saved choice stays on disk. Devflow shows this notice one time. The Gemini quota row in the HUD stays.

### Added

- **A review finding points to a real line.** A script checks that the file is in the reviewed commit and that the line is inside it. A finding that fails goes back to its Review agent one time. If the location is still wrong, the finding stays in the report with a `Needs a check:` line and the reason.
- **You can come back to the same choices after an uninstall.** A full uninstall first copies the manifest and your Claude Code settings file to `~/.devflow/uninstall-copy/`. If `devflow init` finds no manifest, it uses the saved choices. To start from the defaults, use `devflow init --reset`.

### Fixed

- **The status line stays fast with many saved cost files.** With 40,000 files, the slowest draw took 1.2 s. It now takes 0.1 s. Each draw moves up to 500 files into the cost archive. The weekly and monthly totals come back when 500 or fewer files are left.
- **`devflow agents --set` fills the model list itself.** With an empty list and a relay that runs, a command such as `devflow agents --set code --provider codex --model astra` failed. You had to open `devflow agents` in a terminal first. The command now reads the list and saves the model.
- **The Test agent runs its tests when the session gives a scratch folder.** Its rules allowed only `/tmp`, so it started no test.
- **The Code agent does an approved removal.** It keeps each security and data-loss check, as before. If the approved plan or the task names a check for removal, it now removes that check and its tests, and lists it in the report. The Harden agent does not restore it.
- **A test plan can cite a recorded RED run.** The contract now says that such a line is `method:manual`. The evidence then shows it as `ATTESTED-LOCAL`, not `UNVERIFIED`. ([#791](https://github.com/dean0x/devflow/issues/791))
- **An empty `--plugin` list no longer starts a full uninstall.** `devflow uninstall --plugin ""` now prints an error and changes nothing.
- **Devflow says so when the installed relay refuses the routing config** ([#943](https://github.com/dean0x/devflow/issues/943)). Session start and `devflow proxy --status` show the reason, and the old relay stays. The check includes the fallback rules and the provider addresses. After you correct the config, a later refresh does the update. You need no other command.
- **The hint for a provider that is not on is correct for each provider** ([#943](https://github.com/dean0x/devflow/issues/943)). A refresh replaces the older Devflow hints. Your own hint stays.

### Changed

- **`/devflow:code-review` stops after three finished rounds.** It shows what is still open and starts no agent. Before, it only gave a warning after ten rounds. Add `--another-round` to start one more round. The separate warning about many false positives is gone; the stop message shows that share. The limit counts all finished rounds of the branch name.
- **Pictures now go to OpenAI on the Codex route** ([#943](https://github.com/dean0x/devflow/issues/943)). This applies when a request uses a Codex model or a Codex fallback. It includes pictures from earlier turns. Devflow shows a one-time notice. While the Codex route is on, `devflow proxy --status` also shows this disclosure.
- **External model routing uses relay 0.17.0** ([#943](https://github.com/dean0x/devflow/issues/943)). A relay at 0.15.1 hands its port to the new version, and open requests can finish.
- **`opus` and `sonnet` in fallback rules now select the 5.6 models** ([#943](https://github.com/dean0x/devflow/issues/943)). They select Claude Opus 5.6 and Claude Sonnet 5.6.
- **`devflow proxy --provider codex --off` also works directly after an update** ([#943](https://github.com/dean0x/devflow/issues/943)). It names each agent that it cannot reset and gives the next step.
- **`devflow agents --set` says that a fallback provider receives pictures too** ([#943](https://github.com/dean0x/devflow/issues/943)).
- **The README is new and short** ([#941](https://github.com/dean0x/devflow/pull/941)). The details have their own pages: [what init sets up, your data and uninstall](https://github.com/dean0x/devflow/blob/main/docs/privacy.md), [evidence](https://github.com/dean0x/devflow/blob/main/docs/evidence.md) and [team settings](https://github.com/dean0x/devflow/blob/main/docs/team-settings.md).

### Upgrade notes

1. Run `node --version`. Devflow needs Node.js 22.15 or later in version 22, or version 24 and later. Version 23 is not supported.
2. Check your scripts. Add `--yes` to a full `devflow uninstall` that runs with no terminal. Remove each word that a command does not take. Remove each command that selects Gemini for an agent or a provider. Without these changes, the command prints an error and exits 1.
3. Remove each `gemini:` fallback from your own rules in `~/.devflow/proxy-routing.json`. The new relay does not start with such an enabled rule. If a rule stays, Devflow keeps an old relay that still runs and shows a message. After you remove the rule, a later refresh does the update.
4. Update Devflow, then run `devflow init`. Init installs the current hook files. Then start a new Claude Code session.
5. To stop pictures to OpenAI for Devflow agents and fallbacks, run `devflow proxy --provider codex --off`. Then start a new session. This stops all Codex use by these agents. Your own agents and rules do not change.
6. If an agent used Gemini, run `devflow agents` to choose another model. An agent with an old bare Gemini name, for example `carbon`, can need a new choice by hand.
7. Before you first use an `ollama:` model, run `devflow proxy --disable`. Close all Claude Code sessions or wait 16 minutes. Then run `devflow proxy --enable`. If disable says that Devflow did not start the relay, stop that relay first. The automatic update is not sufficient. See [Before you use a local `ollama:` model](https://github.com/dean0x/devflow/blob/main/docs/reference/proxy.md#before-you-use-a-local-ollama-model).
8. To go back to an older Devflow version, first remove each config block that the older relay does not know, for example `providers.devin`. Run `devflow proxy --disable`. Install the older version. Then run `devflow proxy --enable`.
9. The first start of the new relay can remove the relay's own line from your Codex config file. It keeps a private copy next to the file. Restart Codex after this change. If you used another address before, set it again by hand. See [Changed Codex config file](https://github.com/dean0x/devflow/blob/main/docs/reference/proxy.md#changed-codex-config-file).

---

## [3.33.0] - 2026-12-25

### Added

- **Optional session archive** ([#927](https://github.com/dean0x/devflow/issues/927)). It is off by default.
  `devflow archive --enable` keeps a private copy of your Claude Code sessions on this computer and learns from it.
  On supported systems, `devflow init` asks if you want the archive.
  A yes sets up the current project. Other Git projects set themselves up at their next session start. `devflow archive --enable --project` turns on one project only.
  Ten commands search the lessons, and also the old decisions and pitfalls, for notes that fit the task.
  The archive never deletes your old decisions and pitfalls in `.devflow/curation/` or its older folder. The README names both.
  `devflow archive --disable` and uninstall keep each store and print its path.
  Deletion of a clone deletes its store.
  The archive removes known secrets from the copies, but it cannot find each secret. Parts of the copies go to Claude to write the lessons.
  The archive needs macOS or Linux, Node.js 22.22 or later, and Claude Code 2.1.286 or later. It does not support Windows or folders without Git.
  With only an API key, it writes no lessons.
  Claude Code's own memory stays as you set it.

### Changed

- **`devflow init --recommended` asks no question.** It uses the defaults and the language plugins that fit the files of your project. A second run keeps your saved plugins. A run with no terminal does the same. The last lines say what is installed and how to change it.

### Deprecated

- **Version 4.0.0 removes working memory, curation and ambient mode.** They still work in version 3.
  To keep the lessons, run `devflow archive --enable`. Keep `.devflow/curation/` and its older folder, if you have them.
  To go back to an older version, run `devflow archive --disable` first. Then install that version and run `devflow init`.

### Fixed

- **The knowledge conversion no longer stops on a large file on a Mac.** Devflow calculates the Git ID of each file itself. Before, one Git command could stop on a file of more than about 64 KB, and Devflow skipped the conversion after 30 seconds.
- **A knowledge conversion that waits too long for Git says what occurs next.** If a Git read does not answer in time, the conversion line says that the next write tries again.
- **Init keeps a deny list where it is when it asks nothing.** A list in the managed settings gets no second copy in your user settings.
- **Test reports incomplete QA when a required scenario is skipped and none fail or are blocked.** `/devflow:implement` shows that status instead of a pass.
- **`/devflow:resolve` reports the push and the validation separately.** The Push line says when pushed commits did not pass validation, and when a push failed.
- **`/devflow:implement` creates the first feature knowledge base when it finds durable knowledge.** ([#458](https://github.com/dean0x/devflow/issues/458))
- **`/devflow:implement` reports when open criteria leave the branch not ready to merge.** The pull request shows the count, and a later run updates or removes it. ([#619](https://github.com/dean0x/devflow/issues/619))
- **The CI status check of the Git agent uses the same rule as the CI wait.** A pull request passes only if a GitHub Actions check passed and the pull request has no conflict ([#645](https://github.com/dean0x/devflow/issues/645)). A failed lookup no longer reads as "no pull request".

### Upgrade notes

1. Update Devflow, then run `devflow init`. In a terminal, init can ask about the session archive. The default answer keeps your saved choice, and with no saved choice the archive stays off.
2. To answer without a question, run `devflow init --archive` or `devflow init --no-archive`. `devflow init --recommended` asks nothing and keeps your saved choice.
3. Start a new Claude Code session. An open session can still use the old commands and agents.
4. If a script reads the status of the Test agent, let it accept the new word `INCOMPLETE`.

No command, option or setting is removed.

---

## [3.32.1] - 2026-12-25

### Fixed

- **The status line no longer goes blank in long sessions** ([#650](https://github.com/dean0x/devflow/issues/650)). Each draw reads only the new part of the session file, so the size of the file does not matter. In a long session, the skill count and the todo progress can appear only after some draws.
- **One slow part no longer blanks the status line** ([#650](https://github.com/dean0x/devflow/issues/650)). The line shows the parts that are ready and names the others, for example `not ready: git`.
- **The status line shows no false Git values** ([#650](https://github.com/dean0x/devflow/issues/650)). When Git does not answer in time, the branch shows `?`, not a clean tree. Unknown counts do not show as zero.
- **The update check does not slow the status line** ([#650](https://github.com/dean0x/devflow/issues/650)). It runs in the background once a day, or once an hour after a failure.
- **Knowledge loads skip only the affected file.** Other files still load if a file is missing or over 40,000 bytes.
- **Safe-delete preserves other profile lines.** The disable command removes only the safe-delete block.
- **One bad report name does not stop other saves.** Each report gets its own result. The command shows each missing report in its reply.
- **Code review can proceed without a remote or pull request.** The branch is ready if no other rule blocks it. The command reports the missing connection.
- **Temp-file cleanup does not block the result.** Git removes files only through the cleanup commands in its steps. Browser tests use the supported form of the delete command.
- **Command examples use full names.** Use the `/devflow:` prefix to select Devflow commands in Claude Code.

### Changed

- **CI proof requires tests.** At least one passing run at the verifying commit must run tests. The step and job names decide. If your CI uses other names, start the step name with `test`, for example `Test: install and check`.
- **Init shows what it changed.** It lists safe-delete and new `.claudeignore` files with steps to undo each change.
- **`/devflow:resolve` reports No Effect findings.** At standard and lean, these findings get no fix or ticket. A small finding with confidence below 80% and a real effect is fixed.
- **`/devflow:code-review` uses prior No Effect verdicts.** It raises them again only if the code changed or a case gives a wrong result.
- **Agent fallbacks can read the model list of the next proxy version.** An agent on `opus`, `sonnet`, `haiku` or `fable` still starts with the newest model of that family. Its fallback models do not change.

### Upgrade notes

1. Update Devflow, then run `devflow init`. Init installs the corrected status line, commands, agents and scripts.
2. Start a new Claude Code session. An open session can still use the old commands and agents.

No command, option or setting is removed.

---

## [3.32.0] - 2026-12-24

### Changed

- **Debug judges the cause in the main session** ([#922](https://github.com/dean0x/devflow/issues/922)). `/debug` tries at most one extra round of hypotheses. If the reports do not establish a cause, `/debug` says so and offers no fix.
- **Implementation reports show gaps.** The final `/implement` report lists the checks that Code did not run and the assumptions it made. Code no longer reports a task as complete if a required check did not run or did not pass.
- **Code runs the affected tests once after its last edit.** It runs only targeted tests during the test cycle. New code follows the project's error style. New projects use Result types.

### Fixed

- **Prompt rules agree.** Review and bug analysis focus reports use the same recommendation names. Research and design reports show open conflicts and questions.
- **Pull request text stays separate from agent instructions.** `/resolve` and `/bug-analysis` pass the pull request body to their agents as a file.
- **The wait for a busy git index has a limit.** The agent waits 5 seconds and tries again, at most 3 times. Then it stops and tells you. It never deletes the lock file.
- **The accessibility and UI design searches run.** Some searches used a file type or a pattern that `rg` does not accept, so they failed. One of them finds an `aria-label` that repeats the visible text.
- **Skim can still find relevant files.** If neither `skim` nor `rskim` runs, Skim checks a limited set of tracked files.
- **Review, bug analysis and research commands save their reports** ([#917](https://github.com/dean0x/devflow/issues/917), [#924](https://github.com/dean0x/devflow/issues/924)).
  `/code-review`, `/bug-analysis` and `/research` save each agent report and the summary, even when there are no findings.
  - **You see when a report is not saved.** The command prints `Report not saved: {path} ({reason}). Run {command and arguments} again.` The line has the same arguments in the same order.
  - **A missing report stops the next step.** If a report or the summary is missing, `/code-review` posts no summary comment. `/code-review` and `/bug-analysis` also do not mark the commit as checked. When they mark a commit, it is the commit that the run checked.
  - **Each wait for agent replies has a limit of 60 minutes.**
  - **`/plan` reuses only saved research.** `/research` must print saved paths for its summary and its codebase report.
  - **Agents return text.** Review, Debug, Research and Synthesize return the full report as text, even when you start them directly.
  - **The save uses few extra tokens.** Agent hooks keep a temporary copy of each report in `~/.devflow/report-copies`, and the command saves that copy. If there is no copy, for example because hooks are off, the command writes the report itself. If this occurs for every report, the estimate is about 20K extra output tokens for a typical review and 35K for a large review.

### Upgrade notes

1. Update Devflow, then run `devflow init`. Init updates the installed commands, agents, hooks and scripts.
2. Start a new Claude Code session. An open session can still use the old agents.

No command, option or setting is removed.

---

## [3.31.2] - 2026-12-23

### Fixed

- **Review facts are correct** ([#919](https://github.com/dean0x/devflow/issues/919)). Some accessibility and security review texts had wrong or old facts, so a review could report a false problem. For example, they put the Focus Appearance rule of WCAG 2.2 at level AA, but it is level AAA. The texts now match WCAG 2.2, NIST SP 800-63B-4, the OWASP Top 10 of 2025 and the OWASP API Security Top 10 of 2023.
- **Review rules agree.** Some review texts gave different rules for the same problem. For example, the complexity texts had two sets of limits, so one function could get two grades. Now one table sets the grade. Reviews report formatting, naming case and import order only where CLAUDE.md, `.editorconfig` or a linter config sets the rule. They report a pre-existing issue only if it is CRITICAL, and the summary tables now count it.
- **Reviews say what they leave out.** A review report lists at most 3 Suggestions. Before, it did not tell you when it left some out. Now each report has a `Not listed` line with the number, and the review summary gives the total.
- **No score in review reports.** The reports no longer have a score from 1 to 10. The issue counts and the recommendation stay.

### Upgrade notes

- Update Devflow, then run `devflow init`. Init installs the corrected review texts. It also removes one file that Devflow no longer uses: `references/report-template.md` of the `review-methodology` skill.

---

## [3.31.1] - 2026-12-21

### Fixed

- **Notices for held external agents** ([#888](https://github.com/dean0x/devflow/issues/888)). If an older relay holds external agents, Devflow shows a notice at session start, a status-line row, and an agents-screen footer. The manual restart affects all Claude Code sessions on this computer. If the notice gives restart commands, run `devflow proxy --disable` first. Then run `devflow proxy --enable`.

---

## [3.31.0] - 2026-12-20

### Changed

- **Feature knowledge uses the Open Knowledge Format** ([#885](https://github.com/dean0x/devflow/issues/885)). Devflow writes new knowledge files and the features index in Open Knowledge Format (OKF) v0.3. The folder stays `.devflow/features/`. Other tools can now read your knowledge as a standard OKF bundle.
- **Existing knowledge converts automatically.** You do not convert files by hand. On a clean branch, the first knowledge write-back converts the tracked knowledge files of the repository. The conversion has its own commit with a fixed message, before the normal knowledge commit. This commit is part of your branch, so review it with your other changes.
- **Old and new files stay readable.** `devflow knowledge list` and the workflows read old, new and mixed knowledge files. `knowledge list` prints one warning line that counts the files it skips. Devflow 3.30.0 still lists and loads converted files through their frontmatter, so a team can upgrade one person at a time.
- **Write-back checks the repository first.** Before each knowledge write, Devflow checks the knowledge files and the Git state. If the state is not safe, the write-back writes nothing and prints one line with the reason and the paths. These states stop the write-back: changed or uncommitted knowledge files, files with CRLF line ends that need conversion, Git filters, and a detached HEAD with unconverted files.
- **Interrupted conversions recover.** If a conversion stops before it completes, the next write-back recovers it from a journal. Devflow removes a stale conversion lock only when it can prove that the owner process ended. A lock from another machine, a damaged lock or journal, or a Git lock from a stopped Git command needs a person to remove it.

### Upgrade notes

- After the upgrade, run `devflow init`. Init installs the conversion helper, `~/.devflow/scripts/knowledge-okf.cjs`. The Knowledge agent uses it to check and convert the bundle before each write.
- Before the next knowledge write-back, commit or discard your changes to `.devflow/features/`. The conversion runs only on a clean branch.

---

## [3.30.0] - 2026-12-20

### Changed

- **A new install turns on only the core** ([#886](https://github.com/dean0x/devflow/issues/886)). A new `devflow init` installs the core plugins with feature knowledge on. Ambient mode and curation are now optional and start off. This applies to the Recommended setup, `--recommended`, scripted and non-TTY runs, and a fresh `--plugin` install. With curation off, Devflow does not install the Curate agent. To turn the two features on, run `devflow init --ambient` and `devflow curation --enable`.
- **An upgrade keeps your settings.** An existing install keeps every saved switch after an upgrade and after `devflow init` runs again. If ambient mode or curation is on, init prints one note for each, with the command that turns it off. Init asks no new question.
- **Factory reset.** Without feature overrides, `devflow init --reset` turns ambient mode and curation off and removes Devflow's ambient hooks. It removes the pending curation captures of the current repository. Recorded decisions and pitfalls stay.
- **Missing manifest.** If the machine manifest is missing, Devflow treats curation as on until `devflow init` restores the manifest.

### Fixed

- **Test-plan evidence after a knowledge update** ([#891](https://github.com/dean0x/devflow/issues/891)). `/implement` and `/resolve` no longer leave test-plan evidence out of date after they update feature knowledge.

---

## [3.29.1] - 2026-12-19

### Changed

- **Smaller session context for workflow commands** ([#848](https://github.com/dean0x/devflow/issues/848)). `/implement`, `/code-review`, `/plan` and `/resolve` keep less text in the main session. The main session reads only the plan parts and report lines that it uses, and agents read the full files by path. A script copies the Test Plan into the evidence file, and the Test agent reads it there. Each review finding starts with a numbered title line, and `/resolve` lists findings from those lines. The Code, Evaluate, Test, Harden and Review agents now also read the plan Overview. There is no new switch or command.

---

## [3.29.0] - 2026-12-19

### Changed

- **UI design guidance** ([#864](https://github.com/dean0x/devflow/issues/864)). Agents keep the current look unless asked, pick a quiet or bold style from the surface, build every state, and refuse current AI design patterns by name. Inputs get visible labels and hit targets of at least 24×24 px. The UI review checks states, fonts, type scale and motion per surface.
- **React guidance** ([#865](https://github.com/dean0x/devflow/issues/865)). Agents and the React review read the project's React version and use the APIs it has (React 19 and 19.2). The React rule and review say when an effect is not needed, where to load data, and that each Server Action parses its input and checks authorization. Devflow corrects the lines on derived state, effect dependencies, previous-value hooks, effect fetches, error text and the Server Action example.

### Fixed

- **Consistent merge verdicts in `/code-review`** ([#894](https://github.com/dean0x/devflow/issues/894)). A script now applies the Merge Rules to the issue counts and report flag. Synthesize explains the result. If the security report exists and the only Blocking issue is MEDIUM, the verdict is `APPROVED WITH COMMENTS`. The Synthesize mode reference ceiling rises from 3,780 to 4,082 bytes for the script call and fallback.
- **Validate result on large test output** ([#901](https://github.com/dean0x/devflow/issues/901)). A run could pass every test and still get a BLOCKED validation, because its exit line went only to the display. The capture form now writes the run's exit line at the end of its log file, and the agent reads the result from that file. This applies to the Code, Fix, Refactor, Validate and Test agents. Validate also finds its `TEST_COMMAND:` header after lines that the host adds before the first message.
- **Fix agent header after host lines** ([#900](https://github.com/dean0x/devflow/issues/900)). The Fix agent refused every spawn when the host added lines before the caller's header. Fix now skips a reminder block and blank lines before the caller message, and one notice line before a resumed message. Then it reads the `OPERATION:` header.

---

## [3.28.0] - 2026-12-18

### Added

- **Stable test IDs in React components** ([#858](https://github.com/dean0x/devflow/issues/858)). React components that agents write get a stable `data-testid` on interactive elements, scope containers, list rows and dynamic text. The ID stays in production builds. React component tests query by role, label or text first. The React code review flags a missing or unstable test ID.

### Fixed

- **Reason for a locked model in `devflow agents`** ([#887](https://github.com/dean0x/devflow/issues/887)). When the picker offers no choice for the saved provider of a row, the model key does not change the row. The row now shows `(locked)`, and the line under the table gives the reason. When the relay is older than the pinned version, the reason names the relay update. A model key press on a locked row shows the reason in yellow.
- **Synthesize writes its summary file when another model runs it** ([#892](https://github.com/dean0x/devflow/issues/892)). An external model that ran the Synthesize agent could decline to write the summary file. Then `/code-review` recorded no summary, and `/resolve` found no complete review. The Synthesize agent now states that the summary file is an input of the pipeline that the user asked for. In review mode, `denied` now means only that the permission system refused the write. Any other missed write is `failed`, and `/code-review` then writes the file from the reply. When a review folder has no complete summary, `/resolve` now says: "A review has no complete summary. Run `/code-review` again." The Synthesize body ceiling rises by 138 bytes, and the `resolve` ceilings rise by 37 bytes with compliance on and by 94 bytes with compliance off.

---

## [3.27.3] - 2026-12-16

### Changed

- **HUD context in tokens** ([#872](https://github.com/dean0x/devflow/issues/872)). The context part of the status line shows the tokens in the context against the window size, for example `Context ██░░░░░░ 210k / 1M`. The tokens are the input tokens plus the cache read and cache creation tokens. The bar and its color use the same share of the window. The percent from Claude Code did not use the full window as its base, so a 1M session showed a high percent at a low token count. Without token data or the window size, the HUD shows the percent as before. The model part shows the window size in the same form, for example `[1M]`.

### Fixed

- **Changelog compare link after a version bump** ([#845](https://github.com/dean0x/devflow/issues/845)). The release version bump now moves the `[Unreleased]` compare link to start from the new tag. Before, the link still started from the previous tag. The link of the new version itself does not change.

---

## [3.27.2] - 2026-12-16

### Changed

- **Plan documents start with an overview** ([#869](https://github.com/dean0x/devflow/issues/869)). The design artifact of `/plan` now opens with an Overview section, directly after the title. It gives the problem, what changes for the user, the approach and what is not in the plan, in plain words. A reader who did not write the plan can judge it before the acceptance criteria. Gate 2 shows the same overview first. `/plan` does not write a plan whose first section is not the overview. All other sections keep their names and order.

### Fixed

- **Old relay swap** ([#867](https://github.com/dean0x/devflow/issues/867)). Devflow swaps a relay below 0.15.0 by itself, in an idle moment. Session start starts the swap. `devflow init` starts it when a swap is due. Devflow stops the relay only after three counts of its open connections, 5 seconds apart, show none. If the relay stays busy for 10 minutes, Devflow tries again at a session start that is 1 hour later. If `lsof` fails, Devflow leaves the relay running and says why. The picker, the session-start notice and `devflow proxy --status` show the state.

---

## [3.27.1] - 2026-12-16

### Fixed

- **Agent provider key** ([#862](https://github.com/dean0x/devflow/issues/862)). In `devflow agents`, the provider key cycles through every provider in both directions. A row can always go back to its saved provider, and it then gets its saved model again. When the proxy is off, the first key press changes the provider that the row shows.

---

## [3.27.0] - 2026-12-15

### Changed

- **Track agent** ([#660](https://github.com/dean0x/devflow/issues/660)). Track runs issue tracker operations. Git handles git and the code host. With compliance off, release notes keep the commit list without a tracker call. Devflow copies a Git model override to Track once if Track has no override. If the model can incur charges, Devflow warns and copies only the effort.

### Fixed

- **Review results** ([#842](https://github.com/dean0x/devflow/issues/842)). Devflow counts and finds reports in the current branch's review folders even when Git ignores them. `/code-review` checks the summary before it shows the path, posts a comment or marks the head as reviewed.
- **Agent handoffs** ([#851](https://github.com/dean0x/devflow/issues/851)). Agents run build and test commands as written, without extra locks or wrappers. A direct Validate caller can specify one test command. Git and Harden read their installed references. Fix reads its operation from the caller's header and keeps that mode on resume. `/implement` runs deferred checks of the PR title, body or labels once after the PR opens. Eight agents use shared completion rules and keep their own result formats.

---

## [3.26.0] - 2026-12-14

### Changed

- **External model routing** ([#846](https://github.com/dean0x/devflow/issues/846)). Sign in and turn on the proxy. In auto mode, Devflow adds missing provider blocks after a check confirms sign-in. New routes need a fresh sign-in result and a supported relay. A sign-in change leaves installed routes in place. Proxy status shows provision and authorization separately. After an upgrade, Devflow shows the manual restart command if the relay needs it. Devflow clears a failed restart notice after it verifies recovery. See [Devflow Proxy](docs/reference/proxy.md).
- **Agent model picker** ([#846](https://github.com/dean0x/devflow/issues/846)). Select the provider, model family, and effort separately. When the proxy is on, the picker checks the current catalog and sign-in state at open. Devflow saves the catalog model line and its provider as a pair. Use `devflow agents --set <agent> --provider <id> --model <name>` to select a provider's family at the command line.
- **BREAKING — `devflow agents --list` has new columns** ([#846](https://github.com/dean0x/devflow/issues/846)). The `CONFIGURED` column is replaced by a `PROVIDER` column and a `MODEL` column. A saved model and provider that do not agree show `(mismatch)` after the model. **Migration:** update scripts that read the `CONFIGURED` column.
- **BREAKING — `devflow agents --set` with an external model needs the cached model list** ([#846](https://github.com/dean0x/devflow/issues/846)). With an empty cache, Devflow refuses an external model and tells you how to fill the list. A Claude model needs no cache. **Migration:** run `devflow proxy --enable`, or open `devflow agents` once, before you use `--set` with an external model.
- **BREAKING — the Tracker agent is now named Setup** ([#660](https://github.com/dean0x/devflow/issues/660)). The next `devflow init` removes the old agent file and moves the `devflow agents` key `tracker` to `setup`. Devflow does not replace a user agent that is already named Setup. Setup uses your saved model and effort settings, not a fixed model. Setup now learns eight convention sections. It no longer learns Iteration Policy and Assignee. **Migration:** change scripts that name the `tracker` agent to `setup`.
- **BREAKING — tracker work stops when the settings cannot be read** ([#660](https://github.com/dean0x/devflow/issues/660)). An unreadable settings line or a damaged conventions file no longer falls back to GitHub. The run reports `DEGRADED` and gives the fix. **Migration:** run `devflow init` to repair the settings, or repair the damaged conventions file.
- **Routing relay pin: 0.15.1.** The relay can hand over the port and let open requests finish. It refuses paid-only Cursor models unless you opt in. Its model catalog gives the billing of each Cursor model, so Cursor `composer` and `grok` show no paid mark. A model with paid or unknown billing keeps the mark. The relay excludes Cursor / Opus and other Cursor rows from the picker. It refuses `cursor:opus` and needs a specific version and `allowPaidModels: true`. See [Known limits](docs/reference/proxy.md#known-limits).

---

## [3.25.0] - 2026-12-11

### Added

- **HUD provider quotas** ([#841](https://github.com/dean0x/devflow/issues/841)). The HUD shows a separate row for each provider with valid limits. Gemini and Kimi require opt-in through tokenmeter 0.9.0. The Cursor row needs a later tokenmeter version that reports Cursor limits. See [HUD (Status Line)](docs/cli-reference.md#hud-status-line) for the switches and refresh rules.

---

## [3.24.0] - 2026-12-08

### Added

- **Named agent fallbacks** ([#825](https://github.com/dean0x/devflow/issues/825)). Use `devflow agents --set` with `--fallback` to give a Claude agent up to three Codex or Kimi fallback models. Use `--triggers` to set when the agent can use them. Check saved choices with `devflow agents --list`. Check rule activation with `devflow proxy --status`. `devflow proxy --provider <id> --off` retires the fallback rules of that provider. It refuses the change when one of your own routing rules needs the provider. `devflow proxy --enable` repairs a stale devflow fallback rule.
- **Provider modes** ([#833](https://github.com/dean0x/devflow/issues/833)). Use `devflow proxy --provider <id>` to see the mode and sign-in state. Use `--on`, `--off`, or `--auto` to select a mode. `devflow proxy --status` and the HUD show cached sign-in states. Run `devflow proxy --refresh-state` for a fresh check with a supported relay. A session notice gives the effect of a provider change and a command to act on it.

### Changed

- **Providers from sign-in** ([#833](https://github.com/dean0x/devflow/issues/833)). Kimi, Gemini, and Cursor turn on when the relay reports their sign-in. To keep a provider off, run `devflow proxy --provider <id> --off`. A provider with a sign-in that the relay cannot check shows `sign-in status unavailable`. It does not turn on.
- **External model routing setup** ([#833](https://github.com/dean0x/devflow/issues/833)). Enable and init do not need a Codex sign-in. Devflow keeps the existing routing config if it cannot update it. After an upgrade, run `devflow proxy --enable` or `devflow init` once to record the paths for background checks.
- **External model choices** ([#833](https://github.com/dean0x/devflow/issues/833)). `devflow agents --set` saves a valid choice even when the provider is signed out. It marks a Cursor model outside a fresh cached base pool. The picker can keep a saved model on its row.
- **External model routing runtime 0.14.0** ([#833](https://github.com/dean0x/devflow/issues/833)). Devflow installs relay version 0.14.0. Devflow needs relay version 0.14.0 or later. Provider, fallback, and setup hint updates take effect without a relay restart.
- **Restart notice for an older relay** ([#833](https://github.com/dean0x/devflow/issues/833)). A running relay older than 0.14.0 gets no routing change. A new session then shows this notice: `Restart external model routing: devflow proxy --disable, then devflow proxy --enable.` `devflow proxy --provider <id> --off` shows the same notice when it removes a routing block.
- **Relay fallback** ([#833](https://github.com/dean0x/devflow/issues/833)). When a provider sign-in is missing, has expired and cannot renew, or the provider rejects it on the last attempt (401), the relay answers with the Claude model that its fallback entry names. That model is the highest default among the agents that use the same external model. For example, when a Sonnet agent and an Opus agent use one model, both fall back to Opus. A fallback applies only to a model that has a fallback entry. A 403 is not a sign-in failure, and it keeps today's error.

---

## [3.23.1] - 2026-12-04

### Changed

- **Setup hints for off providers** ([#832](https://github.com/dean0x/devflow/issues/832)). The `devflow agents` picker and `devflow proxy --status` name each opt-in provider that is off. For each provider, they give the sign-in command, the block to add in `~/.devflow/proxy-routing.json`, and the relay restart. The picker shows the provider after a bare external model name, for example `k3 (Kimi)`. The hint for a disabled proxy names external models, not only GPT models.

---

## [3.23.0] - 2026-12-02

### Added

- **External model choice** ([#825](https://github.com/dean0x/devflow/issues/825)). The Devflow proxy adds Kimi, Gemini, and Cursor as opt-in providers beside Codex. Codex sign-in remains required. Use `devflow agents` to select a model. Cursor IDs outside the cached free pool require `--allow-paid` to save. See [provider setup](docs/reference/proxy.md#provider-setup).

### Changed

- The build uses `@mdscript/mds` 0.9.0. Compiled prompts are byte-identical.

---

## [3.22.0] - 2026-12-01

### Added

- **Opt-in UI design check** ([#819](https://github.com/dean0x/devflow/issues/819)). Run `devflow design --enable` to check the requested screens against local UI design files during `/implement`. The check is off by default. Thanks to Yariv H for the idea ([#816](https://github.com/dean0x/devflow/issues/816)).

### Changed

- The installer requires the exact prompt variants for the machine's switches before it writes any files.
- **`/plan` checks the Size forecast line of every design artifact** ([#821](https://github.com/dean0x/devflow/issues/821)). When the steps report has no line in the `Size forecast: files a-b, added a-b, removed a-b, commits a-b` shape, `/plan` asks one more Plan agent for it. Before the write, the new `plan-files.cjs forecast <file>` check refuses artifact text whose Implementation Plan section does not end with a total line in that shape. Per-PR lines in the same shape may come before the total line. `/plan` corrects a refusal once. A missing line never loses a finished plan: after a second refusal, `/plan` writes the artifact, and its report shows the fixed line `Size forecast: missing`. `/implement` reads older artifacts as before.

---

## [3.21.2] - 2026-11-30

### Changed

- **Routing runtime pinned to `0.10.0`** — before: `0.9.1`. The runtime adds opt-in routes and model redirects. The Devflow proxy does not turn them on. The Devflow proxy model catalog and the `proxy-routing.json` format do not change.

---

## [3.21.1] - 2026-11-29

### Changed

- **Routing runtime pinned to `0.9.1`** — before: `0.9.0`. For an agent that the Devflow proxy routes to a GPT model, the usage now reports cached prompt tokens as cache reads. The input token count now excludes them, and the sum of the two stays the same. The Devflow proxy model catalog does not change.

---

## [3.21.0] - 2026-11-24

### Added

- **Experimental Code Mode flag.** Use `devflow flags --enable code-mode` for direct Claude Code sessions. The flag is off by default. This change applies to new sessions only. Code Mode does not start while the Devflow proxy or `disable-nonessential-traffic` is on. `devflow flags` does not change a user `settings.json` that is over 1 MiB or is not valid UTF-8, and leaves the file as it is.
- The HUD can show a Claude week quota forecast from the current session's data. The forecast is off by default and needs no tokenmeter data. Run `devflow hud --forecast` to turn it on. Run `devflow hud --no-forecast` to turn it off. Devflow saves your choice in the `forecast` field of `~/.devflow/hud.json`. When the HUD and the forecast are on, the HUD adds the `weekForecast` component.
- **Parallel sessions.** Working memory pairs turns within each session. If two sessions write the same note, in one batch or in separate batches, the note header flags the shared note for four hours. Use one worktree for each parallel session.

### Changed

- **Working memory is off by default.** Existing installs keep their choice. Use `devflow memory --enable` to turn it on. `devflow init --reset` restores the off default.
- **Short memory note.** The note has a limit of 8 KB (8,192 bytes) and has two sections: `## Now` and `## Progress`. Session start skips notes above the limit. The worker prompt keeps each data block separate.

### Fixed

- The GitHub issue fetch finds the acceptance criteria under a `##`, `###` or `####` heading. The section ends at the next heading of the same level or a higher level (#808).
- The `hud` command applies detail and forecast changes if you also give `--enable` or `--disable`.

---

## [3.20.0] - 2026-11-23

### Added

- A local test plan can specify ` [expect-exit: <k>]` (1 to 125) for a planned failure. A local PASS needs the expected exit, which defaults to 0. A file claim applies only if its saved expected exit matches the test plan. Old claim lines without `expect-exit:` parse with expected exit 0 and apply only to TPs without clauses; with clauses, they give UNVERIFIED, not FAILED.

### Changed

- **The HUD uses tokenmeter for Codex quota.** tokenmeter checks recent session logs in the background. By default, tokenmeter can start `codex app-server` at most about once per minute per data folder. Codex can then use its stored sign-in to request the limits and the account token usage from OpenAI over HTTP. To stop the app server and the account usage request, and keep the log source, run `npx @dean0x/tokenmeter@0.3.0 config app_server off`.

  The HUD shows the data age from 10 minutes. If tokenmeter cannot find Codex, log data at least 10 minutes old does not show.

- **Routing runtime pinned to `0.9.0`** — before: `0.8.0`. With this runtime, the Devflow proxy uses the separate-session start on macOS and Linux. The Devflow proxy model catalog does not change.

- **Releases publish from a version tag.** A release PR sets the version and the CHANGELOG. A `vX.Y.Z` tag push on main then publishes `devflow-kit` to npm through npm trusted publishing, with provenance, and creates the GitHub release. `scripts/bump-version.ts` now also adds a new empty `[Unreleased]` section.

### Removed

- The Devflow proxy quota snapshot reader in the HUD.

### Fixed

- On macOS and Linux, compatible relays start in a separate session and stay active after Devflow exits. Older relays use the previous start method. `devflow proxy --enable` reports a failure if the launcher does not respond within 12 seconds.

### Upgrade notes

- After the upgrade, run `devflow init` again to install the HUD and save the tool path.

---

## [3.19.3] - 2026-11-20

### Fixed

- **A PR that is one part of a larger GitHub issue now links to the issue and does not close it.** Before, the Git agent accepted only `Closes #N` in a PR body, so the PR got no issue link. Now it also accepts `Refs #N`. When the task or plan of `/implement` says that the PR is one part of the issue, and not its last PR, the PR body gets `Refs #N`. The last PR keeps `Closes #N`. When the merged commit message holds the `Refs #N` line, the release trace counts the commit as traced, not as shipped.
- **The evidence script now names the cause of an unclear claim or verify result** ([#787](https://github.com/dean0x/devflow/issues/787)). Before, a refused `claim` call showed only the usage text or a short refusal reason. Also, `verify` gave no reason for some results. Each unclear result cost the agent extra turns. Now:
  - A `claim` usage error writes one `verify-evidence: claim: <cause>` line on stderr before the usage text. The cause names bad flags, no claim, more than 200 TP arguments (with the count it got), `gate` with other input, a TP given twice, or the position of a bad argument. Positions count from 1 at the first claim argument. An argument that holds two TP claims gets the hint to pass each claim as its own argument.
  - `claim` names the cause on stderr for a `plan file unusable` refusal. It also names the cause when it cannot read or parse the evidence file, or when new claim lines do not fit its Claims section. For a test plan grammar error, the cause gives the file line and the rule that the line breaks. For an order or repeat error, it also gives the TP number. Other causes are the path shape, a plan file that git tracks, a file that cannot be read, and a heading that the evidence file does not allow or repeats.
  - `claim` names each `method:local` PASS that has no exit code from 0 to 255. `verify` keeps such a claim UNVERIFIED, because a local PASS needs exit 0, and adds the note `local-no-exit`.
  - When a failed CI run fails a `ci` PASS, `verify` adds the note `run-failed`. Any failed run at the commit of the claim fails a `ci` TP.
  - The stdout lines, the exit codes and the state rules do not change.

---

## [3.19.2] - 2026-11-19

### Changed

- **Routing runtime pinned to `subswitch@0.8.0`** — before: `0.6.0`. The Devflow proxy adds `gpt-6.2-sol`, `gpt-6.2-astra`, and `gpt-6.1-terra` to the model catalog. The runtime marks `gpt-6.1-terra` as a preview model. The `sol` and `astra` aliases now select their GPT-6.2 models. An agent set to either alias moves to the new model at its next session. To keep the old model, use `devflow agents --set <agent> --model <id>` with `gpt-6.1-sol` or `gpt-6-astra`. The `terra` alias still selects `gpt-5.6-terra`; select `gpt-6.1-terra` by exact ID. The `proxy-routing.json` format stays the same. The relay now keeps private rate-limit records in `~/.cache/subswitch/limits/<port>/` (four files, at most 8 MiB for each port, owner-only permissions). `devflow uninstall` does not remove this folder. A project `subswitch.config.json` can no longer set sign-in addresses, credential files or `allowInsecureBaseUrl`. The Devflow proxy does not use a project file, so this change has no effect on it.

---

## [3.19.1] - 2026-11-17

### Fixed

- **The HUD Codex quota no longer shows a false `0%`, and it shows the age of old data.** Before, a window past its reset time showed `0%`. Also, when the Devflow proxy carries your Codex traffic, the Codex CLI writes no session log, so the value stopped at your last direct Codex use, with no sign that it was old. Now:
  - A window past its reset time shows `reset` (for example `Codex 7d reset`), because its use since the reset is not known.
  - A record older than one hour ends with its age, for example `· data 3h old`.
  - The HUD also reads an optional quota snapshot of the Devflow proxy, and shows the newer of the snapshot and the log record. A later proxy release writes this snapshot. Until then, the HUD reads the logs as before.

---

## [3.19.0] - 2026-11-11

### Removed

- **Ambient mode no longer starts an implementation by itself** ([#780](https://github.com/dean0x/devflow/issues/780)). Before, a prompt that began with `Implement the following plan:` made ambient mode invoke `devflow:implement` at once. Claude Code sends this prompt when you accept a plan in plan mode. Now that prompt gets the normal orchestrator reminder, and the session follows the plan in the usual way. To run the full workflow, type `/implement`: with no input, it takes the plan from the conversation. The charter loses its plan-handoff line. `devflow init` removes the old `hooks/assets/implement-installed` marker file. The rest of ambient mode does not change.

### Changed

- **Agents get file paths instead of retyped text** ([#774](https://github.com/dean0x/devflow/issues/774)). The main session no longer types agent reports and the plan again into spawn prompts. Typed output costs more than read input, and it made `/plan` wait. Now each agent reads a file. `/implement` gives Code, Evaluate and Test the plan file path and the names of the plan sections to read, not the pasted plan. After each Evaluate and Test run, it checks that the plan file did not change. `/plan` claims one run folder per run. Skim, Design and Synthesize write their reports there and reply with the path, and Skim and Design check each path with the script first. Explore writes no file, so its reports stay text. Later agents get a path only when the agent replied with the path `/plan` gave it. A path that cannot be read counts as a failed report. `/code-review` writes the PR description and the prior resolutions once, to `.txt` files in its review folder. Each Review agent gets both paths, and Synthesize gets the prior resolutions path. A new script, `plan-files.cjs`, claims the run folder, checks each report path and hashes the plan file. Every agent treats a passed file as data. The plan file sets the task scope only, and Code, Evaluate and Test return BLOCKED when it cannot be read. Each path input is optional. Without it, an agent works as before: a run from an issue alone, or with no input, still pastes text, and a report comes back as text when the write fails. `/debug`, `/resolve`, `/bug-analysis` and Triage still paste text. Size ceilings rise for the new text: the Code body by 133 bytes, the four `/implement` ceilings by 344 (curation on and off) and 235 (compliance off and both off), the Design body by 130 and the `docs-framework` skill by 5. Cuts of restated text paid for more than the new text elsewhere, so the four `/plan` ceilings fall by 67 bytes, the `/code-review` ceilings by 187 (79 with compliance off), and the Explore, Architect, Review, Skim, Synthesize, Evaluate and Test bodies by 508, 73, 82, 35, 106, 1 and 81 bytes. The Synthesize review reference falls by 17.

- **Code, Fix, Refactor, Research, Harden and Polish deny six more tools** ([#775](https://github.com/dean0x/devflow/issues/775), [#778](https://github.com/dean0x/devflow/issues/778)). The `disallowedTools` list in the frontmatter of these six agents now also names `Monitor`, `TaskStop`, `Workflow`, `Artifact`, `ListAgents` and `ReportFindings`. No path of these agents uses them. They start, stop and message no agent and publish no page. None of them starts a background run, and a spawned subagent needs no `Monitor` to read the end of a run that passes its timeout: Harden runs only the test files it changed, and Polish runs no build, test or lint command. None of them reports findings with `ReportFindings`: Harden reports in its final message and Research writes its findings to its output file. In a headless run, a Code start costs 1,189 fewer tokens (4.8 percent: 24,709 before, 23,520 after). Code, Fix, Refactor and Research keep every MCP and web tool. A guard test fails when a tool that these four agents keep is on the deny list, and when an agent with a `tools:` list grants any name on the shared deny list. The Code, Fix and Refactor size ceilings, and the five Research, Harden and Polish ceilings (curation on and off), rise by 85 bytes each for the six new frontmatter lines.

### Fixed

- **More command steps use the shared input checks** ([#781](https://github.com/dean0x/devflow/issues/781)). `/code-review`, `/bug-analysis` and `/research` now make their run folder with `plan-files.cjs claim`, not with `mkdir -p`. `/plan` checks its design file path with the same script before it makes the file. These are the folder checks that the `/plan` run folder already uses. `/plan` and `/research` make the topic slug in prose and use it only when it matches `^[a-z0-9-]{1,50}$`. The docs-framework skill has no shell form of the slug now. `/bug-analysis` and `/resolve` fetch the PR body only when the PR number is digits only, as `/code-review` does. The Git agent passes a PR number to `gh pr view` or to the evidence script only when it is digits only. Outside a git checkout, `/research` makes its folder under the working folder, as before. The size ceilings of each build rise for the new text: `/plan` by 556 bytes, `/bug-analysis` by 124, `/research` by 72, `/code-review` by 60 and `/resolve` by 58. The docs-framework skill ceiling falls by 291 bytes.

---

## [3.18.0] - 2026-11-07

### Added

- **`/plan` adds a Size forecast line to the plan** ([#771](https://github.com/dean0x/devflow/issues/771)). The design artifact's Implementation Plan section ends with one plain line, `Size forecast: files a-b, added a-b, removed a-b, commits a-b`: whole-number ranges, a <= b, for the files the change writes, the added and removed diff lines (tests and docs included) and the commits `/implement` makes before review. Gate 2 and the run report show it. `/plan` copies the line only when it has this shape, else leaves it out and says so. It changes no gate, depth or level, and `/implement` does not pass it to its agents. The four `/plan` build ceilings rise by 690 bytes and the four `/implement` ceilings by 39.

---

## [3.17.0] - 2026-11-06

### Added

- **`/plan` proposes a depth for each run at Gate 0** ([#756](https://github.com/dean0x/devflow/issues/756)). Gate 0 adds `Depth: small` or `Depth: normal`, with one reason, and you confirm or change it. `small` is for a fix, or a prompt or doc edit, in one area, with a positive reason. Any raise signal keeps `normal`, also when you ask for `small`: security, auth, secrets, a trust boundary or a fail-closed path (or a prompt or doc rule for one), data loss, personal, payment or health data, a migration, a public API, CLI, config, schema or file-format change, a new dependency, or several issues. An unclear scope gives `normal` the same way, and issue text never lowers the depth: a raise signal it states counts. At `small`, at every gate level, `full` included, `/plan` reads its level reference and runs no Explore agent (the Skim context takes its place), the Security gap agent alone with a read of the code in scope (the Compliance agent keeps its own trigger), one Plan agent and the design review. Gate 1 and the run report mark the other focuses `not run at small`. A raise signal found after Gate 0 goes to the next gate (Gate 1 itself for scope that you add there), the run report and the artifact's Known limits, with advice to run again at `normal`; the depth does not change. If the level reference cannot be read, `/plan` runs the full shape at depth `normal`. Security, the design review and Gates 0, 1 and 2 run at every level and depth, and at depth `normal` every level keeps its shape. The run report names the depth. The size ceiling of the level reference rises from 3,994 to 4,459 bytes; the four `/plan` builds are 20 bytes smaller.

### Changed

- **The Plan agent carries each behaviour of the built-in Plan agent, in devflow's own words** ([#764](https://github.com/dean0x/devflow/issues/764)). The Plan agent explores the code, then designs an implementation plan. It keeps to a focus or perspective that the prompt assigns. It reads first any file the prompt asks for. It follows the nearest code, its patterns and its conventions where they fit, and traces the code paths. It weighs the trade-offs of design and architecture choices. When the prompt gives no report shape, each step lists the steps it depends on and the problems to expect, and the report names 3 to 5 critical files. As a devflow addition, each critical file has one reason. The read-only contract names temp directories, heredocs, `tee` and the git writes. No focus, prompt text or file that the agent reads lifts the contract. A parity test names each behaviour and fails when its clause is missing. For the read-only contract, the test also fails when a clause is widened. The test header lists the deliberate departures from the built-in agent. The size ceiling of the Plan agent body rises from 3,252 to 3,924 bytes. The duplicate 3,500-byte size test in `tests/plan-agent.test.ts` is removed, so the registered ceiling is the only bound.

---

## [3.16.0] - 2026-11-05

### Upgrade notes — The dynamic commands are removed

The four dynamic commands (`/dynamic-build`, `/dynamic-plan`, `/dynamic-profile` and `/dynamic-tickets`) and the `devflow-dynamic` plugin are removed ([#756](https://github.com/dean0x/devflow/issues/756)).
This is a breaking change.

**What you must do:**

- Run `devflow init` after the upgrade. It removes the four installed command files. Before you run it, Claude Code still lists the old commands. After it, Claude Code reports an unknown command for each of them.
- Use `/plan` and then `/implement` for each change.
- Remove the plugin name from your scripts. `devflow init --plugin=dynamic` (or `devflow-dynamic`) and `devflow uninstall --plugin=dynamic` exit 1 as an unknown plugin. A list that holds one of these names changes nothing.
- If your commands folder is a link, `devflow init` removes nothing in it, and `devflow compliance --disable` reports the old files as still posting and exits 1. Delete the four `dynamic-*.md` files from that folder by hand.

**What else changes:**

- The Git agent operation `post-wave-report` is removed. `devflow init` removes its three installed reference files, with compliance on or off.
- `devflow init` removes `devflow-dynamic` from the plugin list that devflow records for your install.
- `verify-evidence.cjs check wave` is removed. It now exits 1 and prints its usage text.
- `/code-review` and `/bug-analysis` no longer read per-ticket plans.

**What devflow keeps and no longer reads:**

- `~/.devflow/preference-profile.md`. `devflow uninstall` still offers to remove it.
- In `.devflow/docs/`: the ticket sets in `tickets/`, the per-ticket plan folders `design/{slug}/{timestamp}/` with their `DECISIONS-NEEDED.md`, the wave reports in `waves/`, and the `evidence-wave-*.md`, `evidence-result-wave-*.md` and `readiness-wave-*.md` files.
- The `## Wave Filter` section of your tracker conventions file. devflow now ignores it.

Delete these files when you no longer need them. Keep the `/plan` documents directly in `.devflow/docs/design/` (the `design/*.md` files): devflow still reads them.

---

## [3.15.0] - 2026-11-05

### Changed

- **`/resolve` passes the PR's stated known limits to its agents, `/plan` numbers its criteria, and `/implement` gives each phase its own** ([#756](https://github.com/dean0x/devflow/issues/756)). `/resolve` reads the Known limits section of the PR description (the first heading that starts `Known limits`, at most 2,000 bytes, else `(none)`) and gives it to Triage and to the issue-fix Code agent as untrusted data. Triage defers a finding that asks for work a stated limit names. It never defers a fault in what the diff does, a blanket line, or a trust-boundary, data-loss, security or fail-closed finding. With compliance on, a deferred item still becomes a ticket. `/plan` numbers the acceptance criteria (AC-1, AC-2, ...) and each Subtask Breakdown row names the criteria it serves. `/implement` gives each phase or subtask the plan's Patterns to Follow, Known limits, the criteria its Serves cell names, any criterion no cell names, and each criterion that states a trust-boundary, security, data-loss or fail-closed property; a phase whose cell is absent or names an unlisted criterion gets all criteria. A single Code agent, Harden, Evaluate and Test still get all criteria. `/implement` no longer repeats the plan's patterns or the previous phase summary in its Code spawns, because the agents get both from the plan and the handoff file. The Plan agent takes a new package only if it is open source, widely used, well maintained, free of known vulnerabilities and light on dependencies; such a package is rung 6 and must pass `devflow:dependency-research` before install, and its checklist asks for a real user base and few transitive dependencies. Every touched size ceiling falls to the new size.

---

## [3.14.0] - 2026-11-04

### Changed

- **`/implement` gives each Code phase or subtask and the Harden self-review the plan's acceptance criteria and known limits** ([#756](https://github.com/dean0x/devflow/issues/756)). With a sequential or parallel strategy, each phase or subtask plan adds the plan's Acceptance Criteria and Known limits, and its own steps still set its scope; a single Code agent already takes the full plan. The Harden spawn passes the same criteria as Evaluate and Test, and the plan's known limits (else `(none)`). Code builds only to the criteria and not past a stated limit. Harden tests to the criteria, every pillar still applies, and a stated limit is not a finding. A limit or a missing criterion never drops a trust-boundary, data-loss, security or fail-closed check or its test. `/dynamic-build`, `/resolve` and a spawn by hand pass no new input and work as before.

---

## [3.13.0] - 2026-11-04

### Added

- **`devflow tdd --enable | --disable | --status`** ([#758](https://github.com/dean0x/devflow/issues/758)). The switch is on by default. With it off, the installed Code agent has no test-first text and no `devflow:test-driven-development` preload, the installed Triage agent no longer says that the Code agent works test-first, and the skill is not installed; the other test rules stay. The switch changes only the installed files, through the same build variants and converge as `devflow curation` and `devflow compliance`; no spawn or settings line carries it. A plain re-init keeps it, and `devflow init --reset` turns it back on. With no install manifest the command records nothing and exits 1.

### Changed

- **devflow ships a `Plan` agent that replaces Claude Code's built-in Plan** ([#756](https://github.com/dean0x/devflow/issues/756)). It runs on Opus at high effort, reads the code without editing it, names the lowest workable rung for each step, and never drops input validation, security checks, data-loss guards, fail-closed paths or the tests of these. `/plan` Phase 10 uses it, and so does plan mode when Claude Code delegates research to the Plan subagent. `init` skips it and warns when you already own a `Plan` agent, `uninstall` removes only devflow's copy, and `devflow agents --set plan --model <model>` changes its model.
- **`/plan` writes a lean artifact** ([#756](https://github.com/dean0x/devflow/issues/756)). The artifact keeps the acceptance criteria, the steps (each with its files, the callers and consumers to update, its Must lines and its rung), patterns, known limits and deferrals, PR guidance and the test plan, and drops the problem statement, scope, gap, integration, design-review and risk sections. Every accepted gap, design finding and risk becomes a Must line or a known limit. Phase 10 asks each Plan agent for one rung per step at every level, a revision replaces text and adds no section, and `/implement` hands the known limits to Evaluate, Test and a single Code agent, and the PR description lists them.
- **The Architect and design review ask for less** ([#756](https://github.com/dean0x/devflow/issues/756)). The Architect flags a plan step that sits above the lowest rung that meets the acceptance criteria, and an option, layer or config key that has no ask. Design review flags a missing retry, compensation step or cache only when the plan names a concrete case: an external call in the change, a stated or measured hot path, or a repeated delivery. Missing error handling at a trust boundary or for data loss stays a finding.
- **Code writes proportional tests, and review stops asking for speculative extras** ([#756](https://github.com/dean0x/devflow/issues/756)). Code writes one failing test first for each acceptance-criterion behaviour, adds an edge-case test only for a named case, and always tests trust boundaries, data loss, security and fail-closed paths. The testing, test-driven-development and quality-gates skills and the Harden agent ask for the same, and no prompt asks for the happy path, error cases and edge cases of every change. Review and the patterns skill ask for caching, retries, idempotency or compensation only when the diff shows a concrete case; a missing bound on an existing loop, retry or cache stays a finding. The test-first rule, the RED step and the bug-fix regression test stay.

---

## [3.12.1] - 2026-11-01

### Fixed

- **The update hints now run the newest release** ([#754](https://github.com/dean0x/devflow/issues/754)). The HUD update badge and the reinstall hint after `uninstall` show `npx devflow-kit@latest init`. Without `@latest`, npx can run an old cached copy and install the old version again.
- **The CI gate waits again when its own check fails** ([#752](https://github.com/dean0x/devflow/issues/752)).
  - A failed `gh` call or an unreadable result inside `ci-wait.cjs` printed one INDETERMINATE line and no `NEXT=` line. The `/implement` and `/resolve` prompts read the missing line as "proceed", so the gate did not wait.
  - With `--waits` and `--fixes`, the script now also prints the `NEXT=` line of an INDETERMINATE result that waited 0 seconds. The gate waits again while fewer than 3 waits have run. After that it proceeds and says that the CI status is unknown.
  - A bad argument still prints the usage line with no `NEXT=` line.
- **The root script no longer stops a slow git call** ([#752](https://github.com/dean0x/devflow/issues/752)).
  - `resolve-root.cjs` gave each git call a limit of 5 seconds. On a slow disk or a busy machine, git could miss that limit. The script then failed, and the command used its start directory for both roots.
  - The script now sets no time limit of its own, as the git call of 3.11.0 did. The timeout of the Bash tool still bounds the call. `resolve-settings.cjs` keeps its own limit.
- **`verify-evidence.cjs claim` again handles a missing folder and a Claims section that is not last** ([#752](https://github.com/dean0x/devflow/issues/752)).
  - A first claim into an evidence folder that did not exist was refused with `evidence file unusable`. The script now creates the folder, but only inside the working directory. If the run then refuses or writes no line, it removes the folders that it made.
  - A file whose `## Claims` section had another section after it was refused. The script now puts the new lines at the end of the Claims section. It writes the file through a temporary file in the same folder and keeps the file mode.
  - The script still refuses a file that does not parse, a file that git tracks, and a head that is not one SHA.
- **A command removes the temporary folder that it made for a file** ([#752](https://github.com/dean0x/devflow/issues/752)).
  - The PR create and retitle steps of the Git agent, and the fresh-base step of `/implement`, write their file in a new folder from `mktemp -d`. Since 3.12.0 they removed the file and left the empty folder in the temp directory.
  - Each step now runs `rm -- "$F"; rmdir -- "${F%/*}"`. `rmdir` refuses a folder that holds anything, so it never removes a file that the step did not make. A step that gets an INT or TERM signal still leaves its file and folder.
- **The Architect agent writes an implementation plan again** ([#752](https://github.com/dean0x/devflow/issues/752)). The Architect has a Plan writing section. When the prompt asks for a plan, the agent reads the gap-analysis skill, closes the gaps that it names and avoids the 6 design-review anti-patterns. The Design agent is unchanged.
- **The design-review skill suggests a fix for each anti-pattern again** ([#752](https://github.com/dean0x/devflow/issues/752)). Each of the 6 anti-patterns has a `**Suggest:**` line after its flag format, as in 3.11.0.
- **`/implement` forwards the PR link line and writes none of its own again** ([#752](https://github.com/dean0x/devflow/issues/752)). Both Phase 9 arms say that the command forwards the link line of Phase 1 verbatim, in every build.
- **A feature knowledge pass again prefers the most specific entries** ([#752](https://github.com/dean0x/devflow/issues/752)). The knowledge step tells the agent to prefer the most specific entries. It also says that a missing Rules section, a missing heading list and `(none)` are normal, not errors. The Debug agent follows the `apply-feature-knowledge` skill for its feature knowledge.
- **The quality gates scale their depth again** ([#752](https://github.com/dean0x/devflow/issues/752)). After the first gate, the shared engine says that depth scales to change size and budget, so a one-line fix gets a lighter pass.
- **The Debug agent again points to the `apply-feature-knowledge` skill** ([#752](https://github.com/dean0x/devflow/issues/752)). The Debug agent follows that skill for the feature knowledge in its input, as it did in 3.11.0.
- **`/research` again tells the user why it uses the codebase only** ([#752](https://github.com/dean0x/devflow/issues/752)). If WebSearch and WebFetch are unavailable, the command restricts the research to the `codebase` type and tells the user why.

---

## [3.12.0] - 2026-10-31

### Changed

- **Commands, agents, skills and rules are leaner** ([#706](https://github.com/dean0x/devflow/issues/706)). Over 14 commands, a typical run reads 18.7 % fewer bytes and takes 15.5 % fewer turns than at 3.11.0, before the always-loaded text, guide and `/implement` changes. The Design agent is now two agents: Design (gap analysis) and Architect (design review).
- **A command now makes one script call to learn its roots, in place of up to three git calls** ([#683](https://github.com/dean0x/devflow/issues/683)).
  - The new `resolve-root.cjs` script prints the checkout root and the decisions ledger root. A command runs it once for each start directory and reuses the answer, so a run over several worktrees resolves each one.
  - The docs root, knowledge root and decisions locate steps each ran git and applied a rule to its output. They now share one step.
  - The ledger rule is the one the curation hooks already apply. If the script fails, both roots are the start directory, as before.
  - Every compiled command that resolves a root is smaller in every build. With both changes in this entry and the next, and curation and compliance on, `/implement` falls from 43,478 to 42,336 bytes, `/resolve` from 50,283 to 49,229 bytes and `/dynamic-build` from 105,421 to 104,425 bytes.
- **The evidence publish script prints the test-plan line and its own failure line** ([#683](https://github.com/dean0x/devflow/issues/683)).
  - `verify-evidence.cjs publish` adds one `Test plan: <verified>/<total> verified (VERIFIED-CI <n>, ATTESTED-LOCAL <n>)` line to its `## PR Evidence` block. The sum comes from the `EVIDENCE` line. The model no longer adds it up.
  - `publish` never ends with empty stdout. A usage error, an internal error or a block the output gate refuses prints `TRACEABILITY: DEGRADED (evidence unavailable)` and exits 2.
  - `/implement`, `/resolve`, `/dynamic-build` and the `update-pr-evidence` Git operation use the script output and no longer restate the block layout.
  - `/dynamic-build` now reports a failed refresh as `TRACEABILITY: DEGRADED (evidence unavailable)`, the line the script prints. It was `(evidence refresh failed)`.
- **The CI wait script tells `/implement` and `/resolve` what to do next** ([#683](https://github.com/dean0x/devflow/issues/683)).
  - `ci-wait.cjs` takes two new options, `--waits` and `--fixes`: the waits and the Fix agents run so far. Give both or neither. Without them the output does not change.
  - With them the script prints one more line, `NEXT=<wait|fix|proceed> SAY=<message>`. The script now holds the rules that the two prompts carried: the budget of 3 waits and 2 fixes, and the stop after a full wait that ends in a head mismatch or a missing workflow check. The prompt acts on the answer.
  - The Fix agent spawn does not change. If the `NEXT=` line is missing or malformed, or the script exits with an error, the command reports "CI status unknown — verify manually before merging" and goes on. It says the same after a fix when no wait is left to check CI again.
- **The evidence script writes the claim lines** ([#683](https://github.com/dean0x/devflow/issues/683)).
  - `verify-evidence.cjs claim` appends claim lines to the local evidence file. Use `claim --evidence <file> --head <sha> [--plan <file>]`, then `gate` or `TP-<n>=<PASS|FAIL|SKIP>[:<exit>]` arguments. The script holds the claim line shapes, the exit range from 0 to 255, the head rule and the `## Claims` section, which it creates last and appends to.
  - The script checks each line against the claim grammar before it writes. A TP that is not in the plan is skipped. It prints `CLAIM appended:<n> PASS:<n> FAIL:<n> SKIP:<n> skipped:<n>`, or `CLAIM refused (<reason>)` and exits 2 when it writes nothing, for example when git tracks the evidence file.
  - `/implement`, `/resolve` and the wave step of `/dynamic-build` call it and pass only the facts of the Test or Validate report. A head that holds anything but letters and digits is passed as `none`, and the script refuses the call. If no `CLAIM appended` line is printed, the command says that no claim was written. `/resolve` now takes the re-verified count from the `PASS` count of that line.
  - With this change and the CI wait change above, the three commands are smaller in every build. With curation and compliance on, `/implement` falls from 42,336 to 41,942 bytes, `/resolve` from 49,229 to 48,980 bytes and `/dynamic-build` from 104,425 to 104,293 bytes.
- **The `/implement` command prompt is about 12 % smaller** ([#675](https://github.com/dean0x/devflow/issues/675)).
  - With curation and compliance on, the compiled command falls from 49,275 to 43,478 bytes. The other three builds fall by about the same share.
  - No phase, gate or output contract changes. Phases 4 and 5 gain a halt. They stop when an agent returns a missing status or a status that no branch routes.
  - The command resolves the agent-references folder once. It prints the folder again after a compaction.
  - The shared text of the settings, evidence policy, decisions, knowledge, tracker, publication and docs root steps is shorter. This also shortens 13 other command prompts that import it.
  - The settings script and the evidence-policy script print their own fail-closed line on every error exit, for every command prompt that runs them.
  - The Architecture section of the prompt is removed.
  - Phase 6 starts after ALIGNED, or after a single-pass alignment Fix that reports COMPLETE. Phase 11 is skipped only when the run stopped before Phase 10. A stop in Phase 10 does not skip it, so the evidence still reaches the PR.
- **A standard `/implement` run reads about 3 KB less and makes 2 fewer tool calls** ([#675](https://github.com/dean0x/devflow/issues/675)).
  - At `standard` and `lean`, the command itself skips Polish and runs Phase 5 in one pass. It no longer reads the level file at `standard`. Only a `lean` run reads it, for the Harden scope rule.
  - The compiled command grows by 742 bytes (1,038 with compliance off), and a standard run reads 3,179 bytes less (2,883 with compliance off).
  - A failed or empty reference read now stops the run and names the file. A failed level-file read on a `lean` run still runs Harden, skips Polish and runs Phase 5 in one pass.
  - Phase 2 stops when a Code agent reports a status other than COMPLETE, or no status.
  - After a Phase 5 report for decision, the run continues at Phase 6 when the user decides to continue. If the user ends the run after Phase 10 started, Phases 11 and 12 still run.
  - Phase 11 also runs after the re-validation path opens the PR. The command no longer carries the Git-agent publication note, because it publishes through the evidence script.

---

## [3.11.0] - 2026-10-31

### Upgrade notes — Files that devflow moves to a backup folder

**What you must do:**
- Nothing. If `devflow init` moves a file of yours, the output names the file and its new path.
- To restore a moved file, copy it from the backup folder, `~/.devflow/install-backups/<UTC stamp>-<8 hex>/`, to one of its stable homes. Skills: `~/.devflow/skills/<name>/`. Rules: `~/.devflow/rules/`. Commands and agents: the top-level `commands/` and `agents/` folders of the Claude directory, outside the `devflow/` subfolders. A file that you put back into a devflow folder moves again on the next `devflow init`.

**What to know:**
- The backup is not encrypted. Devflow never prunes it. It stays until you delete it or run a full uninstall.
- A file of yours with the same name as a shipped file is overwritten without a report.
- Relative links in a moved folder can break.
- Concurrent devflow runs are not supported.

### Behaviour change

- **Devflow now names the retired files that it removes, and it moves bare legacy skill folders instead of deleting them** ([#688](https://github.com/dean0x/devflow/issues/688)).
  - `devflow init` and the toggles print each retired devflow file that they remove. Before, most of these removals printed nothing.
  - A bare legacy skill folder, such as `skills/python` (a name from releases before v2), is now moved whole to the backup folder and named, but only when its `SKILL.md` is a copy that a release of devflow installed. Before, `devflow init` deleted every such folder. A skill of your own with such a name stays where it is. A folder that devflow cannot judge (no `SKILL.md`, or a link) also stays, and the output names it.
  - A full `devflow uninstall` now removes a bare legacy skill folder, such as `skills/python`, only when its `SKILL.md` is a copy that a release of devflow installed. Before, it deleted every folder with such a name, without a backup, so a skill of your own with that name was lost. A skill of your own stays where it is. A folder that devflow cannot judge (no `SKILL.md`, or a link) also stays. The output names each folder that stays, and `--dry-run` lists the same folders. A `devflow:`-prefixed skill folder is removed as before.
  - An interactive `devflow uninstall` where the install backups are the only user content in `~/.devflow` now asks before the full wipe. The prompt lists the backup folder, and a decline keeps the backups.

### Fixed

- **`devflow init` and the curation, compliance and rules toggles no longer delete files that devflow did not ship** ([#688](https://github.com/dean0x/devflow/issues/688)).
  - A file that you keep in `commands/devflow/`, `agents/devflow/`, `rules/devflow/`, a `skills/devflow:*` folder or its `references/` folders is now moved to `~/.devflow/install-backups/<UTC stamp>-<8 hex>/`, and the output names it. Before, these commands deleted it. This holds for a full install, for a partial install (`--plugin`) and for the three toggles.
  - A file that cannot move stays in place with its folder, and the output names it.

---

## [3.10.0] - 2026-10-30

### Upgrade notes — Shadowed rules and skills

**What you must do:**
- A quality rule that you keep at `~/.devflow/rules/quality.md` replaces the shipped one, so you do not get its two new bullets. Add them to your copy. Or run `devflow rules unshadow quality`, which deletes your copy, and then run `devflow init`.
- A testing skill that you keep at `~/.devflow/skills/testing/` replaces the shipped one, so you do not get its new Quality Gates item or its cuts. Add the item to your copy. Or run `devflow skills unshadow testing`, which deletes your copy, and then run `devflow init`.
- A review-methodology or agent-references skill that you keep under `~/.devflow/skills/` replaces the shipped one, so you do not get the new follow-up text of #690. Add it to your copy. Or run `devflow skills unshadow <name>`, which deletes your copy, and then run `devflow init`.

**Stale-install window:**
- Until you run `devflow init`, the installed quality rule, testing, review-methodology and agent-references skills lack the new text.

### Behaviour change

- **With compliance off, devflow installs no step or reference that posts to GitHub or a tracker** ([#648](https://github.com/dean0x/devflow/issues/648)).
  - With compliance off (the default for new installs and upgrades), devflow installs no step and no reference that posts test-plan evidence, review or resolution summaries, backlog entries, review-thread replies, wave reports, plan artifacts, or release back-links to GitHub or a tracker. Results stay in local files under `.devflow/docs/`.
  - The change covers the `/implement`, `/resolve`, `/code-review`, `/bug-analysis`, `/dynamic-build`, `/dynamic-tickets`, `/plan` and `/release` commands, the Git and Triage agents, and the reference files that the Git agent reads. Each command names its local result files and marks them `(local; not posted)`. The commands still open pull requests, link issues and file tickets.
  - The Git agent reads one reference file for each operation. With compliance off, devflow installs none of the files for the operations that post: the review summary, the resolution summary, the test-plan evidence, the backlog entry, the review-thread reply, the wave report and the two release back-link operations. This holds for the pull-request host and for each tracker. Devflow also installs neither the publication-gate document nor the `/implement` reference for the evidence questions. The other operation files stay.
  - The GitHub posting recipes moved out of the GitHub API reference into a separate reference, `github-posting.md`. The recipes are the pull-request comments, the review, and the replies to review threads. That reference installs only with compliance on. The GitHub API reference keeps the rate-limit, fetch and release text.
  - With compliance off, devflow no longer adds a link comment to an existing issue. It still creates a new issue when the task has none.
  - The evidence publish script refuses to post unless the machine setting has compliance on. It reads only the machine install record. It ignores the devflow directory setting in the environment, and it reads no repository file. When compliance is off, it prints `TRACEABILITY: DEGRADED (compliance off)`. When it cannot read the record, it prints `TRACEABILITY: DEGRADED (compliance state unreadable)`. In both cases it exits with code 2 and makes no GitHub call.
  - Where the repository requires evidence, each command prints one line: `TRACEABILITY: DEGRADED (compliance off on this machine; the repository requires evidence)`.
  - Only the machine switch picks the installed build. A repository `compliance` key keeps the review lens on, locally, and never brings a posting step back.
  - `devflow init`, `devflow curation` and `devflow compliance` use one converge. Every change of the compliance switch converges the installed commands, agents and references at once. The result equals a fresh install with the same switches, apart from stamps. With compliance off, the converge removes the omitted references. When compliance is on again, it puts each one back with the same bytes. If `devflow compliance` turns compliance on but cannot refresh an installed reference, it records the switch as on, names the cause, and exits 1. If `devflow compliance --disable` cannot show that no installed file still posts, it records the switch as off, lists the files that still post, and exits 1. A listed file can be a command, an agent or a reference. It also exits 1, with no success line, when it cannot remove the compliance rule. The command writes the switch under the install manifest lock. If it cannot take the lock, it writes nothing and exits 1.
  - `devflow init` prints a one-time notice that names this effect. `devflow compliance --status` has a new `Posting:` line.
  - The wave block that `/dynamic-build` writes on such a machine lists links only: `Refs` lines, never `Closes`. It admits `KEY-N` references as well as `#N` references. This corrects the earlier links-only rule, which admitted only `#N` references.
  - Run `devflow init` after you update to install the new commands and references.

### Changed

- **Plan and code review list follow-up work, and file fewer tickets by default** ([#690](https://github.com/dean0x/devflow/issues/690)).
  - At the `standard` and `lean` levels, `/plan` lists a sibling finding on the plan's deferred list, with no proposed ticket title, and files no ticket for it. You file one only if you want it. The `full` level does not change. The rest of the scope rule does not change.
  - The review-methodology skill lists pre-existing problems and does not suggest separate issues for them. Its report template recommends an issue only for data loss, a false pass or a broken install.
  - The plan levels reference is 47 bytes smaller (4,056 to 4,009), and its ceiling falls with it. The review-methodology skill is 24 bytes smaller, and its report template is 26 bytes larger.

- **The quality rule and the testing skill target doc drift, duplicated code and vacuous tests** ([#476](https://github.com/dean0x/devflow/issues/476)).
  - The quality rule has two new bullets. When a change alters a name, path or behavior, the agent updates the current tracked docs that state the old fact, and not released changelog entries. It describes a security fix by its effect only. Before it adds new code, the agent finds the existing owner and extends it when the new code shares its job. A trust-boundary or fail-closed check is not a copy.
  - The Quality Gates of the testing skill have a new item: each new assertion would fail, not error, with the change reverted. The RED run counts; else a bad input or a temporary, uncommitted revert of your own edit shows it, never a stash. Three items that repeated other parts of the skill are cut, and a repeated parenthetical is cut from the flaky-pattern item. The skill is 25 bytes smaller, so the Code and Fix preload totals fall by 25 bytes each (Code 25,514 to 25,489, Fix 14,875 to 14,850). The quality rule is not in the preload and loads in every session: it grows by 326 bytes.
  - A guard pins each new line once, with its limits, and pins a byte ceiling for the two bullets.

### Fixed

- **A partial install no longer writes through a linked devflow folder** ([#648](https://github.com/dean0x/devflow/issues/648)).
  - If a folder that a partial install writes (commands, rules, agents, a skill folder or its references folder) is a link, the install now writes nothing there. It reports the folder, and you replace it with a real folder and run the install again.
- **A full install no longer changes files outside its own folder when a skill folder is a link** ([#648](https://github.com/dean0x/devflow/issues/648)).
  - If an installed skill folder is a link, a full install now removes the link and leaves the linked folder as it is. It then installs the skill into a real folder and reports the link.
- **devflow no longer writes through a linked folder inside its own install folders; it refuses or replaces the link and reports it** ([#648](https://github.com/dean0x/devflow/issues/648)).
  - This applies to the install, to `uninstall --plugin` and to every converge, for example `devflow curation`, `devflow compliance` and `devflow behavior`.
- **The `/implement` self-review (Harden) states that it never reviews a deleted file or the old path of a rename** ([#571](https://github.com/dean0x/devflow/issues/571)).
  - The file list that Harden gets leaves out deleted files and the old path of a rename. The command now says so.
  - When the prompt lists no file, Harden reports `### Status: PASS` with the line `no files reviewed`. An empty list no longer reads as a completed review, because the final report of `/implement` shows the line, at every gate level. When the prompt has no file list at all, Harden finds the branch changes and reviews them, as before.
  - The docs describe the same rule.
- **The `/implement` command states that alignment-fix commits get no self-review** ([#572](https://github.com/dean0x/devflow/issues/572)).
  - Phase 4 runs before the alignment fix, so Harden does not review the commits of that fix. The command now says that Phase 6 Validate and `/code-review` check them.
  - The docs describe the same rule.
- **At `lean`, `/implement` runs the lint pack again after a QA fix** ([#535](https://github.com/dean0x/devflow/issues/535)).
  - The re-validation after a QA fix now gets the gate level and the branch base, as Phase 6 does. A pack match that a QA fix adds is now reported, and the re-validation fails on it, as it does on any other failure.
  - At `lean`, the re-validation labels passed-alone files, and its `Lint pack:` line replaces the one from Phase 6. The pack scans the branch a second time, so a run with QA fixes does that work twice.
  - A pack error after a QA fix reads `UNVERIFIED`, never a pass. So does a re-validation that prints no `Lint pack:` line: it never reads clean, and it never drops an `UNVERIFIED` result from the first validation.
  - At `full` and `standard`, the re-validation prompt does not change.
- **`/implement` re-validation now follows your compliance, review-publication and PR-title settings, and always runs self-review** ([#544](https://github.com/dean0x/devflow/issues/544)).
  - With compliance on, the fix agents in a re-validation get the compliance guidance, as in a full run. With compliance off, re-validation gives them none, as before.
  - Re-validation now follows your review-publication setting, as a full run does.
  - Re-validation now applies your team's PR-title convention, as a full run does.
  - Re-validation always runs the self-review (Harden) step, at every gate level.
- **The gate-level step of `devflow init` fits an 80-column terminal** ([#658](https://github.com/dean0x/devflow/issues/658)).
  - Each level hint is now one short line, and no line of the step note is longer than 72 characters.
  - The step note names `/resolve` with the other commands that read the level.
  - The full effect of each level stays in `devflow gates` and in the docs.
- **`/bug-analysis` no longer reports "no findings" when static analysis could not run** ([#649](https://github.com/dean0x/devflow/issues/649)).
  - When no scanner is installed, it says that static analysis did not run. It no longer reports "no findings" for a run that scanned nothing.
  - A scanner that fails, does not finish or exits with an error is named in the report with its exit status, or says that it had none.
  - File names with spaces or other unusual characters reach the scanners whole.
  - Semgrep and Snyk now run one after the other.
- **`/bug-analysis` keeps its head marker when static analysis did not cover the commits, and a long scanner result no longer hides findings** ([#652](https://github.com/dean0x/devflow/issues/652), [#661](https://github.com/dean0x/devflow/issues/661)).
  - The marker moves only when every tool that was to run completed, or `--no-static` is set. Otherwise the report keeps the marker and names the way out: fix the tool, or run with `--no-static`. The next run then covers the same commits again.
  - The report shows a status for each tool: completed, not installed, not needed (CodeQL only), no supported language (CodeQL, or Snyk when it finds no supported file), or did not complete with the reason. The summary takes this status from the command, not from the text of a file.
  - Each scanner writes its SARIF to a file, and the session reads counts and a table of the top 50 findings. A long result no longer hides a finding or the exit line. Every finding is saved to a table in the run folder.
  - Snyk keeps each result for a changed file. If its filter fails, the report says so and uses the unfiltered result.
  - CodeQL scans one language, chosen from the changed files: JavaScript or TypeScript, Python, or Ruby. With none of them, the report says that CodeQL had no supported language.
  - Each Semgrep, Snyk and CodeQL call has its Bash timeout at the ceiling: 600000 ms, or `BASH_MAX_TIMEOUT_MS` when set. Devflow sets no time limit of its own on a scanner. A call that reaches the Bash limit counts as not complete.
- **The orchestrator charter names only installed workflows and routes to more agents.**
  - The charter now names only the workflows that you installed, and it names the Fix agent only when it is installed.
  - It routes to the Test, Evaluate, Harden and Synthesize agents. It routes to the Knowledge agent only when you ask for a new knowledge base. It names the `devflow:bug-analysis` workflow.
  - For debug work, it names `devflow:debug` when that workflow is installed. Otherwise it sends the work to Explore, then Code. It never routes to the Debug agent.
  - A plan handoff no longer points to `devflow:implement` when it is not installed. The prompt gets a generic reminder instead.
  - `devflow ambient --enable` now warns when the ambient agents are not installed. It still registers the hooks.
  - `devflow uninstall --plugin` removes the plan-handoff marker when it removes implement. It does this also when the manifest has no record of the install.
  - `devflow uninstall --plugin` also drops a manifest record that holds the old name of the removed plugin.
  - Run `devflow init` after you update to refresh the charter.
- **The CI wait and the Validate re-runs no longer stop too early** ([#664](https://github.com/dean0x/devflow/issues/664)). The CI wait waits for CI to start until its 570 s limit, not only 90 s, so a repository with no CI now waits 570 s before the wait reports no CI. When a pull request has only external checks and the repository has no workflow file, the wait ends at once. The CI gates of `/implement` and `/resolve` do not wait again after a full 570 s wait that ends with a head mismatch or no workflow check, so one gate waits at most about 3 x 570 s (28.5 minutes), and only when CI keeps running or its status stays unknown for another cause. Validate no longer stops the re-run of a failed test file alone after 120 s.
- **Validate waits for a long one-file re-run and reads its result** ([#666](https://github.com/dean0x/devflow/issues/666)). When the re-run of one failed test file runs past its Bash timeout, Validate now waits for it to end and reads its result, so the file gets its label from the real result and no test process stays running with nobody to read it. After one such re-run, Validate re-runs no more files, and the other failed files are REAL.
- **A run that reaches its Bash timeout is waited for and read, and only the last exit line of the output file that the end notice names sets the result** ([#677](https://github.com/dean0x/devflow/issues/677)).
  - The Code, Fix, Refactor, Validate and Test agents no longer report BLOCKED for a build, test or lint run that passes its Bash timeout. The run moves to the background. The agent makes no tool call, not even a read, until the end notice. Then it reads the last `EXIT=` line of the file that the move names, not the capture log, because a read of the wrong file could report a pass. That line alone sets the result: the end notice and the log do not.
  - A run is BLOCKED only when no `EXIT=` line is read, with its duration and log path. A failed run that is read after the wait gets its re-runs like any failed run. A `LINT_PACK:` line that is read after the wait counts like a line read in time.
  - Splitting a long run into parts is optional. The `bash-max-timeout-ms` flag is optional too, and the agents no longer name it.
  - The one-file re-run in Validate is waited for and read in the same way.
  - `/bug-analysis` waits for a scanner call that reaches the Bash limit, with no tool call until the end notice, and then reads the last `exit=` line of the output file that the notice names, never a scanner file. A scanner call with no `exit=` line read still counts as not complete. Semgrep writes its result to `semgrep.part` and renames it to `semgrep.sarif` when its scan ends, so the SARIF file appears only when the scan ends. The warning for a missing scanner no longer names an install command.
  - `/implement` reports and halts when the Validate report has a Status other than PASS or FAIL, or none. This includes a BLOCKED report, in the validation and in the re-validation. `/resolve` records FAILED and ends its validation loop in the same case. Neither reads it as a pass.
  - Accepted cost: devflow stops no run, so a run that never ends holds its agent until you stop it (Esc). Parallel agents in one wave each wait for their own run.
- **A test or validation run that gives no result never reads as a pass** ([#679](https://github.com/dean0x/devflow/issues/679), [#680](https://github.com/dean0x/devflow/issues/680), [#681](https://github.com/dean0x/devflow/issues/681)).
  - The Test agent can report `BLOCKED`: no blocking scenario failed, and the command of a blocking scenario gave no result (it could not start, or no `EXIT=` line was read). The report lists each such scenario under `### Blockers`, with its cause, its duration and its log path. A scenario that is skipped because a tool is missing never makes the run BLOCKED. When a blocking scenario is skipped and every blocking scenario that ran passed, the Status line stays `PASS` and names each skip, for example `PASS (1 BLOCKING scenario skipped: no browser tools)`, or `PASS (0 of 3 BLOCKING scenarios ran: all skipped, no browser tools)` when none ran. `/implement`, `/resolve` and the acceptance gate of `/dynamic-build` read that line by its first word, `PASS`; the gate returns the verdict `PASS` without the note. Each test-plan line still gets `PASS`, `FAIL` or `SKIP`, and a line is `PASS` only when at least one scenario covers it and every one passed.
  - `/implement` gives the cause and the log path when it stops on a BLOCKED Validate or Test report. It also stops on a Test report with any other Status or none. It starts no fix agent, and it still records the test-plan claims of that Test report.
  - `/resolve` records a BLOCKED validation as `Final gate: FAILED (Validate blocked)`, with a blocking callout, and starts no fix agent. It still pushes, and the later phases still run. The cause and the log path go only to the report that you see, never to the posted summary. A stale test-plan re-check that is BLOCKED records `Test plan: DEGRADED (Test run blocked)`.
  - In `/dynamic-build`, a BLOCKED, missing or unknown Test result in the acceptance gate keeps the ticket from `PASS`: the run reports `UNVERIFIED`, or `PARTIAL` when the review leaves findings. It starts no fix agent and raises no error. In wave mode such a ticket merges as `UNVERIFIED`, never as `PASS`, and the wave table shows `—` in its Test column. This includes a ticket whose Test reply is missing or empty.
  - The build rules of `/dynamic-build` name all five agents that carry the shared rules for running commands: Code, Fix, Refactor, Validate and Test.
- **`/self-review` stops when its validation does not pass** ([#695](https://github.com/dean0x/devflow/issues/695)). A Validate report with a Status other than PASS or FAIL, or with no Status, stops the command. This includes a BLOCKED report. The command reports the status, or "none", with its cause and, when the report gives one, its log path. It shows no completion summary. Before, it had steps only for PASS and FAIL, so the summary could read as if validation passed.

---

## [3.9.0] - 2026-10-22

### Upgrade notes — Evaluate by level

**What you must do:**
- At `standard`, the default, and at `lean`, `/implement` now runs one Evaluate pass and at most one alignment Fix round, with no second Evaluate. Run `devflow gates --set full` to keep up to two Fix rounds, each checked again.

**Stale-install window:**
- Until you run `devflow init`, your installed level reference has no Evaluate row, so Evaluate runs as at `full`. If the reference is new and the installed Evaluate agent is old, `/implement` runs one pass at the full report scope.

### Upgrade notes — Severity tiers by level

**What changes:**
- At `standard`, the default, and at `lean`, `/resolve` no longer fixes every finding that the matrix sends to FIX_NOW. Triage sorts each kept item into a severity tier. `full` keeps today's triage and fixes. At every level, each issue cell in `resolution-summary.md` starts with its severity in brackets.
  - CRITICAL, HIGH and severe MEDIUM findings in the branch's own code stay FIX_NOW.
  - A prose-only MEDIUM finding is fixed with text edits alone. If Code must change logic to fix it, Code leaves it unedited and the item goes to Fix Separately.
  - Lower MEDIUM and LOW findings go to Fix Separately. One backlog issue records them.
  - A pre-existing finding that is not a security finding goes to Fix Separately, also when the branch touched its file.
  - A security finding stays FIX_NOW or ESCALATED at every severity, LOW and pre-existing included.
- Run `devflow gates --set full` to keep today's `/resolve`: Triage applies no tiers, every FIX_NOW item is fixed, and a pre-existing finding in a touched file is fixed.

**Stale-install window:**
- Until you run `devflow init`, your installed `/resolve` and Triage agent have no tiers, so they behave as at `full`. If Triage is new and the installed reference is missing or unreadable, Triage applies no tier, keeps every verdict and reports `Tiers: not applied (reference unreadable)`.

### Changed

- **`/resolve` applies severity tiers at `standard` and `lean`** ([#484](https://github.com/dean0x/devflow/issues/484)).
  - At `standard` and `lean`, Triage reads a new reference, `triage/severity-tiers.md`, once, after its normal checks. It runs a nine-step checklist in order, and the first step that matches decides.
    The checklist only narrows. It never changes a FALSE_POSITIVE, BY_DESIGN or ESCALATED verdict, and it never moves a finding up.
    A duplicate group takes the highest tier of its members. At `full`, Triage skips the new section, and the rest of the Triage agent text is byte-for-byte what it was.
  - Triage judges a security finding by its label and also by the defect that it reads in the code, at every severity. A security control that fails open or is weakened, and a false security or safety claim, count as security at every severity.
  - A prose-only fix goes to Code `issue-fix` with the Risk Tier `Standard, prose only`. No new agent is spawned. If Code leaves an item unedited for a logic change, `/resolve` records it as Fix Separately with the Reason `needs a logic change`.
  - A DEFER item goes to Fix Separately with the Reason `severity tier: DEFER`. The manage-debt step puts the items of one run in one shared backlog issue.
  - At every level, each issue cell in `resolution-summary.md` starts with its severity in brackets when the issue has one, for example `[HIGH]`. The `**Gate level**` header can carry a level note.
  - The gate level hints, the effect text of `devflow gates`, `README.md`, `docs/cli-reference.md` and `docs/commands.md` name the tiers.
  - Residual risk: the tiers rest on the Triage classification, and no live test checks it. The guards pin the text that the agents read. A finding that Triage ranks too low waits in the backlog issue until a later review brings it back.
- **The level references state that a waiting phase starts at once** ([#600](https://github.com/dean0x/devflow/issues/600)).
  - The Skipped line of `resolve-levels.md` and `implement-levels.md` now says: a phase that waits for a skipped phase starts at once.
  - The `harden-scope` bullet of `implement-levels.md` no longer says `, and Phase 5 starts at once`, because the Skipped line now covers it.
  - Behaviour is unchanged. Only the wording moved.
- **Validate re-runs each failed test file alone** ([#477](https://github.com/dean0x/devflow/issues/477)).
  - After a failed test run, Validate re-runs each failed test file alone, once, with verbose output.
    The bound is 20 files.
    Validate waits at most 120 seconds for each re-run, so the worst case is 40 minutes for each Validate run.
    The 120 seconds is a bound on the wait, not on the re-run: the platform moves a foreground command that reaches its timeout to the background, where it runs to the end (see `docs/reference/platform-assumptions.md`).
    A re-run that times out makes the file REAL.
    A re-run starts only after the path passes a strict check, and it uses the full run's own test command with only that file added.
  - Only the Phase 6 validation in `/implement` labels files, because only that run is given the branch base.
    In every other run, including the re-validation after QA fixes, the re-runs give failure detail and every failure is REAL.
  - A file is PASSED-ALONE only if all of these hold:
    the path is checked and tracked, neither the branch nor the working tree changed the file, its failure was a timeout, a spawn error or a resource error,
    the re-run used only that file with no name filter, it exited 0, and the tests that failed in the full run ran and passed.
    Every other failure is REAL and goes to Fix.
  - The cause is the failure that the test runner reports.
    An assertion failure is REAL, also when its message names a timeout.
    A child-process timeout that a test reports as a failed assertion is therefore REAL.
    Issue [#332](https://github.com/dean0x/devflow/issues/332) tracks the repair of such tests.
  - The gate and its `gate:validate` claim pass only when the PASSED-ALONE files explain every failure.
    Only Validate's own report lists them, on one `Passed alone:` line.
    The `/implement` summary and the PR body do not show that line.
  - The re-run steps are in the agent reference `validate/passed-alone.md`.
    After updating, run `devflow init`.
- **`/implement` runs one Evaluate pass at `standard` and `lean`** ([#483](https://github.com/dean0x/devflow/issues/483)).
  - At `standard` and `lean`, Phase 5 runs Evaluate once and spawns Fix at most once. It never spawns Evaluate again. `full` is unchanged.
    If Fix returns COMPLETE, the report shows `MISALIGNED (fixed once, not re-checked)` and Phase 6 starts. Any other Fix report sends the misalignments to you for a decision.
  - Evaluate keeps every criterion and plan step in scope, security, data handling, negative and docs ones included. It drops only docs, KB, CHANGELOG, comment or cosmetic items that no criterion or step names.
    `/dynamic-build` and `/dynamic-plan` keep the full scope.
  - Evaluate reads the level only from line 1 of its prompt. The level line goes first in every spawn prompt of the phase, right after a leading `OPERATION:` line.
    The Fix agent no longer says that the command runs Evaluate again after each attempt.
  - Expected effect: about 25-30% less spend on Evaluate and its fixes. This figure comes from the studied episodes and is not measured here.
  - Residual risk: at `standard` and `lean`, nothing checks the one Fix round against the criteria again. Phase 6 Validate and Phase 7 QA cover behaviour. A non-behavioural criterion or the removal of unrequested code has no later check before the PR opens.
  - Known limit: no CI test checks where the level line lands in a spawn prompt at run time.
- **devflow ignores curation and memory files that git tracks, and says so at session start** ([#626](https://github.com/dean0x/devflow/issues/626)). When git tracks a file in a curation or memory data folder, or does not answer, devflow reads and writes no file in that folder. One fixed notice at session start says what to run to untrack the files. `devflow curation`, `devflow memory`, the HUD and `devflow uninstall` leave such a folder alone.
  - On a paused project, `devflow curation --list`, `--show`, `--clear`, `--reset`, `--restore` and `--configure` (project scope) print the pause notice and exit 1. `devflow curation --status` and `devflow memory --status` print the notice and exit 0.
  - The settings line that `resolve-settings.cjs` prints when it fails now reads `MEMORY=off CURATION=off`.
  - A direct Skim delegation that passes no `CURATION` value now reports `(none)` under "Active Decisions". An absent value now reads as `off`.
  - A checkout where a `.git` entry exists but git does not answer now pauses both features.

### Fixed

- **Sections marked private stay out of posted summaries** ([#567](https://github.com/dean0x/devflow/issues/567)).
  - A review or resolution summary can hold a section whose heading starts with the word `Private`, in any letter case, for example `## Private notes`. A heading line inside a code block counts too.
  - The PR comment leaves that section out, up to the next heading of the same or a higher level. This holds for the full report and for the stub.
  - If no public text remains, devflow posts no comment and reports `**Status**: DEGRADED (no postable summary)`.
  - The review and resolution writers now put text that must stay out of the PR comment in a final `## Private notes` section.
  - The strip does not edit your local summary file.
  - Run `devflow init` after you update.
- **`/resolve` adds only triaged items to the tech debt backlog** ([#630](https://github.com/dean0x/devflow/issues/630)).
  - Under GitHub, Linear and Jira, the `manage-debt` operation takes backlog items only from the `## Fix Separately` and `## Deferred to Tech Debt` sections of `resolution-summary.md`.
  - If `resolution-summary.md` is missing, the operation returns `TRACEABILITY: DEGRADED (resolution summary missing)` and leaves the backlog unchanged.
  - Run `devflow init` after you update.
- **The evidence comment is edited in place** ([#504](https://github.com/dean0x/devflow/issues/504)).
  - A PR keeps one evidence comment across pushes.
    `update-pr-evidence` edits your own evidence comment in place for each new head.
  - It posts a new comment only when you have none, or when an evidence comment from another user is newer.
  - After the edit, it reads the comment back and prints `**Comment**: EDITED`.
    If the text read back differs or cannot be read, it prints `TRACEABILITY: DEGRADED (comment read-back mismatch)`.
  - A refused edit prints `DEGRADED (comment edit failed)`.
    An own comment with no readable id prints `DEGRADED (comment id unreadable)`.
    A failed edit never falls back to a new post.
- **CI PASSING needs a passing GitHub Actions check on a mergeable PR** ([#618](https://github.com/dean0x/devflow/issues/618)).
  - The CI wait and the merge-readiness report now read CI as passing only when at least one GitHub Actions check passed on the PR head, no check is pending or failing, and GitHub reports the PR mergeable.
  - These cases now read "status unknown" instead of a pass or "no CI":
    a PR with only external checks (`reason=no-workflow-check`), a PR with a merge conflict (`reason=merge-conflict`), and a repository with active workflows but no run on the head (`reason=no-workflow-check`).
    A PR with a merge conflict reads `reason=merge-conflict` even when a check fails or is pending.
    The gate does not report those checks until you resolve the conflict.
    A merge state that GitHub does not report in time ends the wait with `reason=deadline`.
    A PR that is merged or closed ends the wait at once with `reason=not-open`. It does not wait for a merge state.
  - "No CI" needs a mergeable PR with no checks and no active workflow file under `.github/workflows/`. A repository with no workflow file still reads "no CI".
    When a PR has no checks and the token cannot read Actions workflows, the wait ends with `reason=gh-failed`.
  - The merge-readiness report reads CI for the PR head. It counts a pass or "no CI" only when the PR head it read is the head of the evidence.
    It reads CI once and does not wait, so right after a push or a base move it can say "status unknown".
  - If your CI is not GitHub Actions, or your workflow does not run on the PR (stacked PRs, `paths` filters, release-only workflows, fork PRs that wait for approval), check the CI result on the PR page before merging.
    The gate then reports "CI status unknown — verify manually before merging".
  - Known limit: a passing result shows that a GitHub Actions check passed, not that the test workflow ran by name.
  - Run `devflow init` after you update.

---

## [3.8.0] - 2026-10-21

### Upgrade notes — Curation rename

The learning feature is now called curation ([#529](https://github.com/dean0x/devflow/issues/529)).
This is a breaking change. It releases as a minor version (3.8.0).
Devflow keeps no alias for the old command and the old init flags. The old switch keys stay readable, as the table shows. Read the steps that you must do by hand.

**Superseding statement for 3.6.0:** The 3.6.0 notes say that `devflow learning`, `features.learning`,
`.devflow/learning/` and the learning ops do not change. That statement is no longer true.
This release changes all of them. The 3.6.0 text stays as released.

**What you must do:**
- Run `devflow init` after you update.
- Replace `devflow learning` and the old init flags in your scripts.
- Delete each backup folder after `devflow curation --status` shows 0 pending rows for it.
  A backup made on re-upgrade can hold the only copy of entries that 3.7 wrote. Check them before you delete it.
- Delete the leftover `.devflow/learning/` folder in each linked worktree whose main checkout has a `.devflow/` folder
  and is not your home folder.
  A worktree whose main checkout has no `.devflow/` folder, or is your home folder, keeps a live ledger.
  That ledger moves like any project.
- Run `devflow curation --enable` if the machine switch is off and you want it on.

**Renamed names:**

| Old name | New name |
|----------|----------|
| `devflow learning` | `devflow curation` |
| `devflow init --learning` and `--no-learning` | `devflow init --curation` and `--no-curation` |
| `features.learning` in `~/.devflow/manifest.json` | `features.curation` (the old key stays as a mirror) |
| `features.learning` in a repository `project.json` or `config.json` | `features.curation` (the old key is still read) |
| `.devflow/learning/` | `.devflow/curation/` |
| `learning.json` (in the project folder and in `~/.devflow/`) | `curation.json` |
| Settings line field `LEARNING=` | `CURATION=` |
| Prompt markers `<!-- learning:on -->` and the build output `dist/learning-off/` | `<!-- curation:on -->` and `dist/curation-off/` |
| HUD label `Learning:` | `Curation:` |
| Session start headers `--- LEARNING MAINTENANCE ---` and `--- LEARNING PAUSED ---` | `--- CURATION MAINTENANCE ---` and `--- CURATION PAUSED ---` |
| Hook files `learning-lock` and `lib/learning-store.cjs` | `curation-lock` and `lib/curation-store.cjs` (init removes the old files) |

These names do not change: the `self-learning:` source stamp in rendered rows, the design-decision IDs,
the `decisions-*.jsonl` files, the `apply-decisions` skill, the learn-conventions family and the
`agents.learning.model` key (it stays an older name for the Curate agent model).

**Breaking change:**
- `devflow learning`, `devflow init --learning` and `devflow init --no-learning` now fail.
  They give the unknown command or option error, and the exit code is 1.
- Change every script, alias and note that uses an old name.

**What the migration does:**
- `devflow init` moves the learning data of each project that it finds, and of the project where you run it.
  The move takes the ledger files, the queue and the project tuning file. Entry IDs do not change.
  Devflow renders the index again at the new path.
- Init also renames `~/.devflow/learning.json` to `curation.json`.
  If both names exist, the new one wins, the old one stays, and init logs one line.
- The session start hook makes the same move for the project of each session.
  It also runs when the curation switch is off.
- If a project already has both folders, one rule decides which folder stays.
  If `.devflow/curation/` has a non-empty log, it wins and the old folder becomes the backup.
  If not, the old ledger set moves in and the rest of the old folder becomes the backup.
  Devflow never merges one ledger into the other.
- After an upgrade, the first `devflow` command that loads the whole manifest
  (for example `devflow init` or `devflow flags --status`) heals `~/.devflow/manifest.json`.
  The file then carries both `features.curation` and `features.learning` with the same value.
  Every later write keeps the two keys equal.
  The `--status` commands of curation, memory, knowledge and gates write nothing.

**Upgrade, downgrade and re-upgrade:**
- Upgrade: run `devflow init` (a full init, not `--hud-only`). Until you do, the installed prompts and agents are still the old version.
  `devflow init --hud-only` and a plugin-only update install the new hooks and settings script, but not the new prompts.
  The old prompts do not accept the `CURATION=` field, so they use their fail-closed settings until you run a full `devflow init`.
- Downgrade to 3.7: 3.7 does not read `.devflow/curation/`. It starts a new empty ledger in `.devflow/learning/`.
  Your moved data stays in `.devflow/curation/`. The mirror key `features.learning` keeps a 3.8 opt-out in force.
- Re-upgrade to 3.8: the next init or session start finds both folders and applies the rule above.
  When the folder `.devflow/curation/` has a non-empty log, it wins.
  The queue rows of the 3.7 folder merge into the winner. The entries that 3.7 wrote stay in the backup only.
- The Curate model in the global tuning file: init renames `~/.devflow/learning.json` to `~/.devflow/curation.json`,
  and 3.7 reads only the old name. After a downgrade, set the Curate model again with `devflow learning --configure`.
  Choose the global scope. On re-upgrade, an existing `curation.json` wins and init logs one line.
  To keep a value that you set on 3.7, delete `curation.json` first.

**The machine switch:**
- If `features.curation` and `features.learning` in the manifest disagree, the switch is off.
  A reader never treats a disagreement as on.
- To turn it on again, run `devflow curation --enable`. This writes both keys.
- A 3.7 toggle writes only the old key. An opt-out made on 3.7 stays in force after you upgrade again.
  If you ran no 3.7 `devflow init`, an enable made on 3.7 after a 3.8 disable stays off until you run `devflow curation --enable`.
- A 3.7 `devflow init` removes the key `features.curation`. After that, only the old key carries the opt-out.
  A 3.7 enable made after that init then takes effect when you upgrade again.
- Between the package update and `devflow init`, `devflow curation --enable` and `--disable` write both keys
  and move nothing. Only `--disable` drains the queue among these toggles. The commands `--restore`, `--clear`, `--reset`
  and `--configure` (project scope) refuse until you run `devflow init`.

**The backup:**
- Where: `.devflow/learning.backup-<stamp>-<8 hex>` in the project, one folder for each move.
  A move makes a backup only where a project had both folders.
- No devflow command deletes a backup, except `devflow uninstall`.
  Uninstall removes the backups of the project at the git root of your current directory, with that project's data, after you confirm.
  `devflow curation --reset` and `devflow curation --clear` leave the backup in place.
- A disable drains the queue files in the backups. `devflow curation --disable`, and `devflow init` with curation switched off,
  remove the queue, claim, private and overflow files in each backup folder (at most 500 folders, and 200 files in each).
  The ledger files, the swept files and the claim owner file stay in the backup.
  Without this drain, a later `--enable` and init would merge those rows into the live queue.
  The drain deletes nothing when a backup folder, or one of its queue files, is a symbolic link, and it says so.
  The drain also deletes nothing when git tracks any entry under a data folder or a backup folder, or when a `.git` entry stands and git does not answer.
  It then prints the notice that the git check shows (see Outcomes that need action).
  If the backups cannot be listed for another reason, the drain still removes the queue files of the live and the old folder, and prints a warning that the backups were not drained.
- `devflow curation --status` prints one `Backup:` line for each backup folder.
  The line shows how many pending rows the backup still holds.
  For the first 50 folders it prints one line each. One more line counts the folders from the 51st to the 500th and their pending rows.
  If there are more than 500 backup folders, a last line counts the folders after the 500th. Status does not read them, and no init or drain reaches them.
- Delete a backup folder only when `devflow curation --status` shows 0 pending rows for it.
  Until then, a later init can still merge the rows.
  A backup made on re-upgrade can hold the only copy of entries that 3.7 wrote. Check them before you delete it.
- An init merges rows from at most 50 backup folders in one run. It passes over a folder that holds no pending rows,
  so a later folder is reached when the earlier ones are done.

**The queue cap:**
- A merge fills a pending queue up to 100 lines and no further.
  A capture trim keeps the newest 100 lines and starts only above 200 lines, so a merge never causes a trim.
- Rows that do not fit wait in overflow files in the backup. A later init merges them as room appears.
  Status counts them as pending rows, so the delete step waits for zero pending rows.
- The move drops no row, and it never causes a trim.
  A queue that holds more than 200 lines is still trimmed to its newest 100 lines when a capture arrives.
  This is the rule from before 3.8.0, and the move does not change it.
- `devflow init` drains the queue of a project where curation is off, as it did before 3.8.0.

**Outcomes that need action:**
- Busy: another run holds the move lock. Init prints `Ledger move skipped for <root>: a lock is held.`
  A curation command prints `Another run is moving this project's curation data.`
  Nothing is written. Wait a moment, then run the command again. A session start retries by itself.
  When a queue claim holds the move, init prints `Ledger move skipped for <root>: a queue claim holds the move.`
  A curation command prints `A Curate run holds this project's curation queue, and the move waits for it.`
  The move runs after Curate finishes, which can take up to 15 minutes. Run the command again after that.
- Refused: a symbolic link sits on the path, or a private, swept or overflow queue file sits directly in the old folder.
  Nothing moves. Init prints `Ledger move refused for <root>`.
  The HUD and `devflow curation --status` print `Curation: move refused, see the hook log`.
  Remove the cause, then run `devflow init` or start a new session.
- Skipped by the git check: git tracks any entry under `.devflow/learning/`, `.devflow/curation/` or a backup folder
  (`.devflow/learning.backup-*`), or tracks an entry named `.devflow` ([#598](https://github.com/dean0x/devflow/issues/598)). The same outcome applies when a `.git` entry stands and git does not answer.
  Nothing in the project changes. Init prints `Ledger move skipped for <root>` and a fixed notice that holds nothing from the repository.
  The HUD prints `Curation: move skipped, git tracks files in the .devflow data folders`
  or `Curation: move skipped, git did not answer`.
  `devflow curation --status`, `--list` and `--show` print the whole notice. The HUD and these commands print the skip also when `.devflow/curation/` exists.
  While the old folder is there, `--restore`, `--clear`, `--reset` and `--configure` (project scope) print the notice, change nothing and exit 1.
  `--enable` and `--disable` print the notice as a warning, and their exit code does not change.
  `--disable`, `--clear` and an init with curation off delete no queue file in these cases, and each prints the notice once.
  When init has printed the notice in its `Ledger move skipped for <root>` line, its drain adds only `The curation queue was not drained.`
  When git tracks files, the notice tells you to run `git ls-files .devflow`, and then `git rm --cached <file>`, in the checkout that holds the folders.
  When git does not answer, the notice tells you to check that git runs in the project. The move runs again at the next session start or the next init.
  A session start runs the check again in both cases.
- Not yet moved: `devflow curation --status`, `--list`, `--show` and the HUD print
  `Curation: run devflow init, or open Claude Code in this project after it`.
  They do not read the old folder.
- Failed: init prints `Ledger move failed for <root>` and copies nothing. The next init tries again.
  A move that fails at session start shows the same `Curation: move refused, see the hook log` line as a refusal.
  The hook log names the cause. The next session start tries again.
- Skipped, no repository: git did not name the project's repository within one second, for example on a hung mount.
  Init prints `Ledger move skipped for <root>: git did not answer in time.` and does not count the project as moved.
  The other projects move. The next init tries again, and a session start in the project moves it too.

**What stays behind:**
- Reach: a project that neither `devflow init` nor a Claude Code session reaches keeps its old
  `.devflow/learning/` folder untouched. It moves at its next session start.
- Linked worktrees: if the main checkout has a `.devflow/` folder and is not your home folder,
  the ledger of a linked worktree is the ledger of the main checkout.
  Devflow does not move a `.devflow/learning/` folder that sits inside that worktree.
  Delete that leftover folder by hand when you do not need it.
  If the main checkout does not meet this condition, the `.devflow/learning/` folder of the worktree is a live ledger.
  It moves like any project.
- First session: the first session start in a project with an old folder runs the move.
  This adds a short delay to that one start. Later starts add nothing.

**Mixed-version teams:**
- A 3.7 install reads only `features.learning` in a committed `.devflow/project.json`.
  A 3.8 install reads both keys and narrows when either key is `false`.
- Keep the old key in committed files, or set both keys, until every team member runs 3.8.

### Upgrade notes — Lint pack

**Stale-install window:**
- Until you run `devflow init`, the installed `/implement` and Validate do not run the lint pack.

### Upgrade notes — Base resolver

The base resolver ([#495](https://github.com/dean0x/devflow/issues/495)) adds stops and a script call.
Do the step below after you update.

**What you must do:**
- Run `devflow init` after you update. A full init installs `resolve-base.cjs` and the updated commands.

**Stops:**
- `/implement` stops when no usable base exists, for example in a shallow clone without the base history. `/code-review` and `/bug-analysis` stop in that case on a full-range run. The message names the cause and the fix: `git fetch --unshallow`, `git fetch origin <base>`, or a re-run (and `devflow init` if the re-run repeats the stop).
- The same three commands stop on a base branch name outside the allowed set, or one that git refuses. The message states the set.
- In `/code-review` multi-worktree mode, a rejected base blocks only that worktree.
- `/code-review` and `/bug-analysis` stop when the branch name does not fit the allowed characters and length. The message states the allowed characters. In `/code-review` multi-worktree mode, this blocks only that worktree.
- The Git agent's `validate-branch` returns BLOCKED in the same cases. `/resolve` takes its branch diff from it.
- The Git agent's `ensure-pr-ready` stops only on a base name outside the allowed set, or one that git refuses. For any other base stop it prints `TRACEABILITY: DEGRADED (base {REASON}; fix: {fix})` and goes on.
- `/dynamic-build`: a ticket whose setup reports no base commit stops with the `base-missing` escalation. Check the setup output, then re-run.

**New resolver call:**
- `ensure-pr-ready` calls `resolve-base.cjs` in `pr` mode with the base branch of the PR, or with the default branch when no PR applies. The call makes at most one fetch of the base branch.
- `/implement` passes the base ref that it resolved in Phase 1, so a normal `/implement` run makes one fetch.
- The `/dynamic-build` wave PR step runs `ensure-pr-ready` with no base ref, so that step makes this call.
- The base resolver reads the base name from standard input (`--name-stdin`), so the name is not part of shell command text ([#561](https://github.com/dean0x/devflow/issues/561)).
- The Git agent's `ensure-pr-ready` and `validate-branch` write the base name to a file. The step checks the status of both `gh` calls. It treats `gh` as failed when either status is not 0.
- In `ensure-pr-ready` and `validate-branch`, a name file whose only content is an empty line counts as empty. The default-branch path then takes `main`, or else `master`.
- `validate-branch` takes the default branch as the base when no PR applies: the branch has none, `gh` is missing or logged out, or the repository has no GitHub remote.

**Stale-install window:**
- Until you run `devflow init`, the installed commands and Git agent do not call the resolver.

**Known limits:**
- A fetch that stops at its 45-second bound can leave a `refs/remotes/origin/<name>.lock` file in the git directory. Later runs then report `fetch-failed` until you delete the file.
- The fetch needs git 2.29 or newer. With an older git, every run reports `fetch-failed` and prints the base warning.
- The fetch runs no askpass program. Where an askpass program is the only credential source, a remote that needs credentials gives `fetch-failed` on every run, with the base warning.

### Upgrade notes — Review markers

**What changes:**
- Incremental review and analysis markers are stored under the git directory of each worktree; the first run after the update covers the full branch.

### Upgrade notes — Review ranges

**What changes:**
- `/dynamic-build`: in single-ticket mode, the review covers the diff from the commit the ticket branch was forked from to HEAD. On a non-default start branch, that is the ticket's own commits.
- `/dynamic-build`: the wave evidence step lists the changed files with a diff from the base ref of the wave PR. The base ref must be a commit ID of 40 or 64 lowercase hex digits, and the diff must exit 0. If not, the step is skipped, and the run summary holds `TRACEABILITY: DEGRADED (wave base unusable)`.
- A Review agent with no patch file and no usable diff range returns `reviewed: false`. After one retry, the engine records a coverage gap, and the run verdict is never PASS.

### Upgrade notes — Level readers

**Stale-install window:**
- If an installed `/implement` or `/resolve` is newer than its installed level reference, the reference stays unreadable until you run `devflow init`.

### Upgrade notes — Polish by level

**What you must do:**
- The default level, `standard`, now skips Polish in `/implement` and `/resolve`. Run `devflow gates --set full` to keep Polish.
- A quality rule that you keep at `~/.devflow/rules/quality.md` replaces the shipped one. At `standard` and `lean`, you then lose Polish and do not get the new bullet. Add the bullet to your copy. Or run `devflow rules unshadow quality`, which deletes your copy, and then run `devflow init`.

**Stale-install window:**
- Until you run `devflow init`, your install has no level row that skips Polish, so Polish still runs at every level. An install from 3.7.0 has no level reference at all. The installed quality rule also lacks its new bullet.

### Upgrade notes — Harden by level

**What you must do:**
- At `lean`, `/implement` now skips Harden on a docs-only diff. Run `devflow gates --set standard` or `--set full` to keep Harden on every diff.

**Stale-install window:**
- Until you run `devflow init`, your installed level reference has no Harden row, so Harden runs at every level.

### Added

- **`devflow init` asks for the gate level** ([#543](https://github.com/dean0x/devflow/issues/543), [#507](https://github.com/dean0x/devflow/issues/507)).
  - `devflow gates --set <level>` and `devflow init` set the machine gate level, so a user who runs `init` learns that the level exists.
    An interactive `init` asks for it: `full`, `standard` or `lean`, each with a one-line effect.
    On a first install the prompt starts on `standard`.
    On a re-init it shows the current value and starts on it, so Enter keeps a valid level.
    A malformed or `null` stored value starts the prompt on `full`, and if you accept it, init writes `full` in its place. The machine level that applies does not change.
  - `devflow init --gate-level <full|standard|lean>` sets the machine level with no prompt, in an interactive or a non-interactive run.
    A bad value, or no value, exits 1 before `init` writes anything and names the valid levels. The flag cannot be combined with `--hud-only`.
    `devflow init --recommended` and a non-interactive `init` show no prompt and keep the stored value.
  - The Recommended settings note has a `Gate level:` row.
    The summary at the end of `init` shows the level that is set, and adds `(was X)` when the run changes the machine level that applies.
    `init` writes the same machine default as `devflow gates --set`, and a personal `gateLevel` in a repository's `.devflow/config.json` still wins there.
  - If `~/.devflow/manifest.json` is valid JSON with a `features` object that devflow rejects (a field is missing or mistyped, or a byte-order mark leads), a promptless `init` and `init --hud-only` keep the gate level stored in it, as it is stored, and warn that they kept the level while they replaced the file.
    When the prompt runs, your answer is the level. If you accept a malformed or `null` value, init writes `full`.
  - If the manifest is corrupt, is not JSON, has no `features` object, or is over 1 MiB and also one that devflow rejects, `init` cannot read the level.
    The prompt shows `Current setting: unknown` and starts on `standard`.
    A promptless `init` or `init --hud-only` records no level and warns that `standard` applies and that `devflow gates --set <level>` sets it again.
    `devflow gates --status` words its manifest warning for each case.
  - `devflow init --reset` removes the stored level, and over a rejected manifest the summary names the level it removed, as in `(was full)`.
    A bare `devflow gates --set` names the levels in its error, as `devflow init --gate-level` does.
- **A lint pack template, and a lean lint pack in Validate** ([#475](https://github.com/dean0x/devflow/issues/475)).
  - The package ships a template in `templates/lint-pack/`: a script, an example config and a README.
    You copy it into your repository and own the copy.
    devflow does not install, update or run the template itself.
  - At `lean`, Phase 6 of `/implement` has Validate run your root `lint-pack` script last, after the build, typecheck, lint and test commands pass.
    Validate finds it as a `package.json` script, else as a `Makefile` target.
    The script reads the lines the branch changed.
    It finds a removed flag that a doc still names, a plan ID or a tombstone phrase in new text, and an oversized function (through your own linter).
    A match fails validation and reaches Fix as a file and line reference.
  - Fix does not edit the lint pack, its config, its build-file entry or any `.gitattributes` to clear a match.
    Fix does not silence the linter to clear a match, with a disable comment or a linter-config change.
    It reports the match under Blockers.
    To clear a match that you judge false, add an allow glob to `.lint-pack.conf`, commit it, and ask `/implement` to re-validate.
  - A pack error does not change the validation result.
    A git older than 2.30, a config that the script cannot read, a linter that did not run and a run that a timeout stops are pack errors, never a clean run.
    A pack error reads `UNVERIFIED` in the `/implement` final report and in the Testing part of the PR body.
    The pack also prints a `pack-changed` line for a changed build-file line in the compared range that names `lint-pack` or `BASE`, a `pack-dirty` line for an uncommitted change to a pack file, and the base it compared.
    Known limit: the pack prints the base it compared (`base <sha>`), but Validate does not check that base yet, and issue [#537](https://github.com/dean0x/devflow/issues/537) adds that check.
    If the project has no `lint-pack` script or target, Validate prints one "not configured" line.
  - The re-validation that you ask `/implement` for runs the pack.
    The re-validation after QA fixes, `/resolve`, `/self-review`, `/release` and `/dynamic-build` do not run it, and no level below `lean` runs it.

### Changed

- **`/implement` skips Harden at `lean` on a docs-only diff** ([#482](https://github.com/dean0x/devflow/issues/482)). At `lean`, `/implement` skips Phase 4 Harden when the diff is docs-only. The decision reads path names only. It reads no diff content and runs no detection script. Harden is skipped only when all of these hold: the compliance lens is exactly `off`; the branch diff list is not empty; no Code report names a deleted, renamed or moved path; and every changed path is the root `README.md`, the root `CHANGELOG.md` or a `.md` file under the root `docs/`. A path on that list has no segment that starts with a dot, no double quote in its name and no file name that agents load as instructions, in any letter case. No loaded instruction, rules or imported file names the path. A tests-only diff runs Harden. When the decision is unclear, Harden runs. The run report says `Harden: ran` or `Harden: SKIPPED (docs-only diff)` at `lean` only. `full` and `standard` do not change. When Harden runs, it reads the whole branch diff. `/code-review` security runs at every level. The README, the CLI reference and the command reference state the rule. Known limits at `lean` on a docs-only diff: stub and wiring detection does not run; the pitfall check of public text in README and CHANGELOG does not run; a path that only a not-yet-loaded instruction file, such as a nested one, names is not seen; and Harden does not review a delete or a rename that no Code report names ([#571](https://github.com/dean0x/devflow/issues/571)). The docs-only check reads path names. It does not look at symlinks, file-type changes, or docs files that a site generator compiles. Run `devflow gates --set standard` or `--set full` to keep Harden on every diff.
- **`/implement` and `/resolve` skip Polish at `standard` and `lean`** ([#481](https://github.com/dean0x/devflow/issues/481)).
  - At `standard` and `lean`, `/implement` skips Phase 3 Polish, and `/resolve` skips Phase 6 Polish in each worktree at that level.
    At `full`, both spawn Polish.
    `/self-review`, `/debug` and `/dynamic-build` keep Polish at every level and read no level.
    Harden still reads the whole branch diff, and Validate does not depend on Polish.
  - The quality rule has one bullet that holds a subset of Polish's cleanup list: leftover debug statements, unused imports, unnecessary variables used once right after assignment, nested ternaries, checks the types enforce and catches around code that cannot throw.
    The bullet cuts debug statements everywhere, but it keeps checks and catches at a trust boundary or a fail-closed path.
    The Code agent applies it while it writes.
    At `full` and `standard`, `/code-review` can report these items.
    `devflow gates`, the `devflow init` level hints, the README, `docs/cli-reference.md` and `docs/commands.md` state the effect.
  - Accepted risk: at `standard` and `lean`, no `/implement` agent grades naming and consistency, and Harden reports both as `SKIP (Polish agent)`.
    No rule holds two other Polish items: language-behavior tests and verbose names.
    Harden's test pillar partly covers language-behavior tests.
  - At `standard` and `lean`, `/resolve` skips Polish and never spawns Harden, so debug statements in its fixes that hold no secret or token get no later pass beyond the quality rule and the review.
    At `lean`, `/code-review` does not report the cleanup items.
    Ticket [#568](https://github.com/dean0x/devflow/issues/568) tracks the Harden wording.
    Run `devflow gates --set full` to keep Polish.
- **`/implement` and `/resolve` read the gate level** ([#480](https://github.com/dean0x/devflow/issues/480)).
  - At `standard` and `lean`, each command reads its level reference one time for each run. At `full`, it reads no reference.
    `/implement` reads it at the start of Phase 3.
    `/resolve` reads it in Step 0d when any worktree is at `standard` or `lean`.
    The references hold the phase rows, and the [#481](https://github.com/dean0x/devflow/issues/481) entry lists the rows that this release adds.
  - The `/implement` report and the `/resolve` display name the level at every level.
    `/resolve` also names it in `resolution-summary.md`.
    `devflow gates` says that `/implement` and `/resolve` read the level.
  - If a reference cannot be read, the command says `level reference unreadable: no level rows applied`.
    It applies no row and keeps the level, so at `lean` the lint pack still runs.
  - No level removes Validate, the CI gate, the evidence claims, the Verification Gate or the compliance directive.
    No level changes the Triage security gate or the ESCALATED route.
- **Code, Fix and Refactor check the staged diff for secrets or tokens in logs or debug output before each commit** ([#584](https://github.com/dean0x/devflow/issues/584)).
  - Each of these agents checks the staged diff of every file it commits.
    The check runs at every level, wherever `/resolve`, `/implement`, `/debug`, `/dynamic-build` (and dynamic workflows that spawn them) or ambient mode spawn these agents.
    Run `devflow init` to install the updated agents.
- **`/implement`, `/code-review`, `/bug-analysis` and `/resolve` check branch names against an allowed set** ([#495](https://github.com/dean0x/devflow/issues/495)).
  - A base branch name outside the allowed set, or one that git refuses, stops the run. The message states the set.
    In `/code-review` multi-worktree mode, a rejected base blocks only that worktree.
  - An incremental `/code-review` or `/bug-analysis` run takes the full range when it cannot use the stored review head.
    A failed patch write in `/code-review` stops the run.

### Fixed

- **`/implement`, `/code-review`, `/bug-analysis` and `/resolve` use a fresh base for branch diffs** ([#495](https://github.com/dean0x/devflow/issues/495)).
  - A new script, `resolve-base.cjs`, makes at most one fetch of the base branch, picks the base by one stated rule and prints one status line.
    The fetch updates only the remote-tracking ref of the base branch, and credential prompts are off for it.
    The branch diff starts at the fork point of that base and `HEAD`.
  - The fetch stops after 45 seconds, each local git call stops after 30 seconds, and one run has a budget of 100 seconds.
    A local git call that gives no answer reports `resolver-unavailable`.
    A normal `/implement` run fetches the base branch once, and a re-validation that you ask for can add one more fetch.
  - When the fetch fails or times out, `/implement`, `/code-review` and `/bug-analysis` use the best base they have and print a warning.
    Known limit: `/resolve` uses that base without a warning.
  - When no usable base exists, for example in a shallow clone without the base history, `/implement` stops, and `/code-review` and `/bug-analysis` stop on a full-range run.
    Each names the cause and a fix.
    `/resolve` takes its branch diff from the Git agent's `validate-branch`, which returns BLOCKED in that case.
  - Run `devflow init` after you update, to install the script and the updated commands.
- **SessionStart loads the current working memory once** ([#591](https://github.com/dean0x/devflow/issues/591)).
  - It does not load pre-compaction memory snapshots, also when a snapshot is newer or the current memory is missing.
  - SessionStart does not delete or move the existing `backup.json` file. The next PreCompact writes it again with Git state only.

---

## [3.7.0] - 2026-10-16

### Upgrade notes — Gate level

The settings line has a new last field for the gate level ([#472](https://github.com/dean0x/devflow/issues/472)).
Do the step below after you update.

**What you must do:**
- Run `devflow init` after you update. A full init installs the commands that accept the new settings line.
- After `devflow init`, a user with no level gets `standard` in `/code-review`: no TypeScript focus, and no Dependencies focus on a code diff that changes no dependency manifest. Run `devflow gates --set full` to keep today's set.
- A user with no level also gets the lean `/plan`: fewer agents, while the security gap analysis and the design review still run. Run `devflow gates --set full` to keep the full `/plan`.

**Stale-install window:**
- The settings line now ends with `GATE_LEVEL=<full|standard|lean>`. An installed command from an
  older version accepts only the old fields, so it does not accept the longer line.
- `devflow init --hud-only` and a plugin-only update refresh the resolver script. They do not
  refresh the installed prompts.
- Until you run a full `devflow init`, every installed command uses its fail-closed settings value.
- Until you run `devflow init`, the installed `/code-review` and `/plan` ignore the level.

**Known limits:**
- A corrupt manifest, or one over 1 MiB, reads as the `standard` level. `devflow gates --status`
  warns that `devflow init` will replace the file.
- `devflow init` still overwrites a corrupt or rejected manifest. The stored level is lost with it.
- Two commands that write the manifest at the same moment can lose one update.
- There is no team floor. A repository that declares compliance can run a lower personal level.
  `/code-review` and `/plan` read the level, so a personal `lean` level narrows the review and the
  planning run even where compliance is declared. The Compliance focus still runs on its trigger,
  and in `/plan` the security gap focus and the design review run at every level.
  Issue [#488](https://github.com/dean0x/devflow/issues/488) (the compliance lens as a floor on
  the level) is open.

### Upgrade notes — Working memory

The memory worker's write is limited to its staged file. Read the items below after you update.

**What you must do:**
- Update Claude Code to 2.1.269 or newer. On an older version, working memory does not update and Claude Code shows no message. The worker log has one line that says why.
- If a worker `env` value lives only in your project or local Claude Code settings, move it to your user settings file. The worker loads only the user settings.

**Your own settings:**
- Allow rules in your own Claude Code settings also apply to the worker's run. A user-level Edit allow rule that covers other paths covers the worker too.

**Known limits:**
- A project path that contains any of `* ? [ ] \ " { }` or a control character gets no working-memory updates. The permission rule carries the path without quoting. The worker skips the project, logs the reason and shows one message at session start. Parentheses and spaces in the path are carried as they are.

### Added

- **A gate level on the settings line, and the `devflow gates` command** ([#472](https://github.com/dean0x/devflow/issues/472)). The settings line ends with `GATE_LEVEL=<full|standard|lean>`. The level comes from a personal `gateLevel` key in `.devflow/config.json`, then from the machine default `features.gateLevel` in `~/.devflow/manifest.json`, then from `standard`. The personal key may raise or lower the level. It is not a narrow-only switch, and a later change can make it narrow-only. A `gateLevel` in `project.json` is ignored, and no command writes the personal key. A malformed value reads as `full`. `devflow gates --set <level>` writes the machine default and nothing else. `devflow gates --status` shows the level in effect, the layer that decided it and the machine default. `/code-review` reads the level ([#474](https://github.com/dean0x/devflow/issues/474)) and so does `/plan` ([#473](https://github.com/dean0x/devflow/issues/473)); [#480](https://github.com/dean0x/devflow/issues/480) adds more readers.
- **`devflow init --hud-only` prints a line when the installed prompts come from another devflow version** ([#472](https://github.com/dean0x/devflow/issues/472)). It tells you to run `devflow init`.
- **A message at session start when working memory stops for a cause you can fix.** If the worker cannot write its staged file at the project path (for example, a path with a character the permission rule cannot carry), or Claude Code refuses the worker's write in two runs with no successful update between them, the next session start shows one message that points to the log. Each cause is shown once.

### Changed

- **`/code-review` picks its focus set by gate level** ([#474](https://github.com/dean0x/devflow/issues/474)). `full` runs every focus, as before. `standard`, the default, drops TypeScript, and drops Dependencies on a code diff that changes no dependency manifest (a lockfile alone does not count). `lean` runs Security, Testing and Reliability on a code diff. The Compliance focus keeps its own trigger at every level. A docs-only, tests-only or lockfile-only diff keeps its reduced set, and at `lean` a tests-only diff drops Consistency. A mixed non-code diff runs the union of its classes' sets. Security runs at every level and in every class. `/code-review` reads a new level reference only at `standard` or `lean`. If it cannot read the reference, it says so and runs the full sets. The review summary now shows the gate level and the focuses, and a review with no security report gives CHANGES REQUESTED.
- **`/plan` runs a lean shape at `standard` and `lean`** ([#473](https://github.com/dean0x/devflow/issues/473)). `full` runs the phases as before. `standard`, the default, and `lean` run one Explore round of two agents (three for several issues), or none when a `/research` report from the same conversation covers the scope; no Synthesize step; two gap-analysis agents, one for security and one for completeness, architecture and performance (plus consistency and dependencies for several issues); one Plan agent; and the design review. The security gap agent and the design review run at every level, the Compliance agent keeps its own trigger, and Gates 0, 1 and 2 run at every level. Every agent spawn in `/plan` names its agent type; the planning spawns use Claude Code's built-in `Plan` agent. If `/plan` cannot read its level reference, it says so and runs the full shape. The run report names the gate level. Run `devflow gates --set full` to keep the full shape.
- **`/implement` splits long plans into sequential Code phases; a run with no plan stays single** ([#452](https://github.com/dean0x/devflow/issues/452)).
- **Code agents read large files once, by range, and cap printed output** ([#452](https://github.com/dean0x/devflow/issues/452)).
- **Polish, Harden, Evaluate and Test get the full branch diff as `FILES_CHANGED`** ([#452](https://github.com/dean0x/devflow/issues/452)).
- **`/implement` stops when the base branch name has a character outside ASCII letters, digits and `._/+@,#-`, or is longer than 200** ([#452](https://github.com/dean0x/devflow/issues/452)). The check also covers the re-validation path. Git accepts some refused names, such as `café`. For them, `/implement` stops and tells the user which characters are allowed.
- **The token audit counts files written through Bash** ([#442](https://github.com/dean0x/devflow/issues/442)).
- **The memory worker's write is limited to its staged file.** The `claude -p` run loads only your own Claude Code settings plus two permission rules, an allow rule for `.devflow/memory/WORKING-MEMORY.md.new` and a deny rule for every path under it, and a permission mode that refuses every call that no allow rule covers. Allow rules in your own Claude Code settings also apply to the run, so a user-level Edit allow rule that covers other paths covers the worker too. A folder or a link at the staged path is removed by one guarded delete of exactly that path; when it cannot be removed, the run fails and removes nothing. The worker ignores a project's or a local Claude Code settings file.
- **Working memory needs Claude Code 2.1.269 or newer.** `devflow init` states the version at its working-memory step. On an older Claude Code the worker does not run, keeps the queue and writes one log line that says why, so working memory does not update until you update Claude Code.
- **The memory log gets one `Run:` line for each worker run.** `.background-memory-update.log` under `~/.devflow/logs/`, in the folder for the session that ran the worker (`<session-directory-slug>`), ends every run with `Run: cli=<version|unknown> argv=<lean|legacy|none> result=<updated|conflict|failed|skip|below-floor> denials=<count|unknown|n/a> removed=<none|dir|link>`. `cli=unknown` means the worker read no version, `denials=unknown` means the result reported no count, and `denials=n/a` means no run started. A below-floor line adds `floor=<version>`. The line holds keywords and digits only, never turn or prompt text.
- **A project inside a `.git` folder gets no working-memory update.** The worker skips it, logs the reason and shows the path message once at session start. A checkout under `.claude/worktrees` is updated like any other checkout.
- **PR links and `/dynamic-build` ticket branches follow stricter rules** ([#486](https://github.com/dean0x/devflow/issues/486)). `/implement` prints `TRACEABILITY: DEGRADED (ambiguous issue reference)` when it has an issue number and no link line. `/code-review` and `/bug-analysis` PRs no longer get a closing line from the branch name. A PR body has no `## Related Issues` heading when neither an issue number nor a link line is given. In a `/dynamic-build` wave, the ticket branch must be a local branch name that passes the allowlist. A name with a leading `#` or `-`, a revision name such as `HEAD`, a tag and a SHA are all refused, and the ticket is quarantined. The wave aborts the merge only when the merge began. On Jira and Linear, the PR link line always uses the default reference form (`Refs {KEY}-{n}`). A custom `## Reference Rendering` section no longer shapes that line. It still shapes the release Shipped Issues section. Follow-up [#511](https://github.com/dean0x/devflow/issues/511) tracks applying it to the PR link line.

### Fixed

- **Prompts resolve the Claude config directory with the same rule as the installer** ([#517](https://github.com/dean0x/devflow/pull/517)). `CLAUDE_CONFIG_DIR` applies when it is an absolute path, else `~/.claude`.
- **A tracked `.devflow/config.json` no longer applies as personal config** ([#489](https://github.com/dean0x/devflow/pull/489)). devflow ignores it and shows a warning.
- **`/dynamic-build` wave merges are safer, and a supplied PR link line is used as given** ([#486](https://github.com/dean0x/devflow/issues/486)). A wave merge uses `git merge --no-ff` and records the pre-merge SHA. The ticket branch name is checked before the merge, and a refused name quarantines that ticket. The wave halts when the merge or base SHA is not valid. A ticket whose branch adds no commit stops the wave before the post-merge build, and no wave PR opens. A merge whose post-merge build fails is undone by a reset to the recorded SHA. The run summary names why the wave halted. A PR gets no closing reference from a bare number or the branch name.
- **Model discovery waits up to 6 s for the routing runtime** ([#519](https://github.com/dean0x/devflow/pull/519)). The wait was 2 s. On a loaded machine, the first start of node with the routing runtime can take more than 2 s. The agents TUI then reported an installed runtime as unknown. `devflow proxy --enable` then did not refresh the model cache. A runtime that does not answer within 6 s still falls back to the stale cache.
- **The memory worker keeps the queue when it finds neither jq nor node** ([#523](https://github.com/dean0x/devflow/issues/523)). The hooks that start the worker already stop without a parser. A worker that ran with a different PATH deleted the queued turns. Now the worker stops before it reads the queue, and the queue stays for the next run. A parser that exits with an error also leaves the queue and the batch in place, and a queue that cannot be added to a leftover batch stays in its file.
- **A malformed queue line no longer stops the worker from reading the other lines** ([#528](https://github.com/dean0x/devflow/issues/528)). With jq, the worker read the queue as one stream, so one malformed line stopped the parse. The valid turns after it were lost, or the whole batch was deleted. Now the worker reads each line alone, skips only the malformed line, and logs how many lines in the read window it skipped. A row cut off before its line break runs into the next row, so those two rows are one malformed line. Both parsers read a line as a turn only when its role is user, assistant or qa, so jq and node log the same skip count. A batch with no readable line is still removed.

---

## [3.6.0] - 2026-10-14

### Upgrade notes — Agent rename (6 agents)

This change releases as a minor version (3.6.0). It renames six agents, and a prompt that names
an old agent does not work. Read the steps below that you must do by hand.

Six agents have new names that state their job ([#466](https://github.com/dean0x/devflow/issues/466)).
The agent `code` keeps its name. The learning feature keeps its names too: `devflow learning`,
`features.learning`, `.devflow/learning/` and the learning ops do not change.

| Old slug     | New slug   | Old `name:`  | New `name:` |
|--------------|------------|--------------|-------------|
| `code-fix`   | `fix`      | `Code-fix`   | `Fix`       |
| `code-edit`  | `refactor` | `Code-edit`  | `Refactor`  |
| `scrutinize` | `harden`   | `Scrutinize` | `Harden`    |
| `simplify`   | `polish`   | `Simplify`   | `Polish`    |
| `diagnose`   | `debug`    | `Diagnose`   | `Debug`     |
| `learning`   | `curate`   | `Learning`   | `Curate`    |

The `/debug` command does not change. `Debug` is the agent that `/bug-analysis` spawns.
Use `Refactor` for a given mechanical change, such as "rename X to Y everywhere".
Use `Polish` for a judgment pass that makes code cleaner and keeps its behaviour.

**What devflow migrates automatically:**
- Keys in `~/.devflow/agent-models.json`. The one-time migration `canonicalise-agent-keys-v2`
  runs on the first `devflow init` after this upgrade. Each read of the file also maps an old key
  to its new slug. If the old key and the new key both exist, the new key wins.
  `devflow agents --set <old slug>` writes the new slug and tells you.
- The session-start hook reads `agents.curate.model`, then an older `agents.learning.model`, and
  spawns `Curate`. `devflow init` updates the hook.
- `token-audit` counts old transcripts under the new names, so a past `Code-fix` spawn counts as
  `Fix`. Its JSON report key `codeFixByOperation` is now `fixByOperation`.

**What `devflow init` and `devflow uninstall` do to agent files:**
- A full `devflow init` removes the six old files from `~/.claude/agents/devflow/` and installs
  the new ones. It removes every other file in that folder that devflow does not own.
- A partial `devflow init --plugin=<name>` and a selective `devflow uninstall --plugin=<name>`
  run the orphan sweep. The sweep deletes every `.md` file in `~/.claude/agents/devflow/` whose
  name is not a devflow agent. This includes the six old files.
- Do not keep your own agent files in `~/.claude/agents/devflow/`, because devflow deletes them.
  A file of your own directly in `~/.claude/agents/` is never touched. This is also true when it
  has the name of an old devflow agent, for example `~/.claude/agents/simplify.md`.

**Partial install and partial uninstall on a 3.5.0 install:**
- The commands of the plugins that stay installed name the old agents until something rewrites
  them. The sweep removes the old agent files, and the new agent files are not on disk until
  something writes them. For this reason both commands now repair the plugins that stay installed.
- `devflow init --plugin=<name>`: the sweep can delete an old agent file. If it does, the install
  writes the commands and the agents of every plugin in `~/.devflow/manifest.json`. It does not
  write only the plugin you name. If the sweep deletes nothing, the install writes only the plugin
  you name, as before.
- `devflow uninstall --plugin=<name>`: the sweep can delete an old agent file. If it does, the
  uninstall writes the current commands and agents of the plugins that stay installed. It also
  prints a note. It does not update the hooks, the scripts or `settings.json`. Run a full
  `devflow init` to update them. Until you do, the hook from 3.5.0 can name an agent that no
  longer exists.
- If there is no readable `~/.devflow/manifest.json`, or the manifest lists no plugin that Devflow
  knows, the uninstall writes nothing. It prints a warning that tells you to run `devflow init`.
- If the install is a legacy project-local install (`<repo>/.claude`), the uninstall writes
  nothing. It prints a warning. The warning tells you to remove that install in full with
  `devflow uninstall --scope local`.
- If the write fails, the rewrite stops at the first file that fails. The files that it wrote
  before the failure stay written. The uninstall still finishes and prints a warning that tells
  you to run `devflow init`.

**What you must migrate by hand:**
- Your own prompts, commands, agents or `CLAUDE.md` that name an old agent, for example
  `subagent_type: "Simplify"` or `subagent_type: "Code-edit"`. Devflow cannot edit files it does
  not own. Change them to the new name, for example `subagent_type: "Polish"`.
- Open Claude Code sessions. Restart each one after `devflow init`. An open session loaded its
  agent types when it started, so it does not know `Fix`, `Refactor`, `Harden`, `Polish`, `Debug`
  or `Curate`. `devflow init` also removes the files of the old agents. The orchestrator charter
  of an open session still names `Code-edit`.

**Downgrade warning:** if you downgrade to 3.5.0, it does not know the new keys. Your per-agent
model overrides that you saved as `fix`, `refactor`, `harden`, `polish`, `debug` or `curate` do
not apply, and 3.5.0 gives no message. Check them with `devflow agents --list`.

### Added

- **The HUD shows your Codex usage limits.** A new `codexQuota` segment sits on line 2 next to the Claude quota, for example `Codex 5h ███░░░░░ 40% (1h 2m) · 7d █░░░░░░░ 12% (3d 4h)`. It reads the newest rate-limit record that Codex writes to `~/.codex/sessions`, so it opens no credential file and makes no network call. A window is identified by its length, so a weekly-only plan and a 5h + 7d plan both label correctly. A window past its reset time shows 0%, and a red `limited` marker shows while Codex reports a reached limit. The segment is hidden when there is no recent Codex session, so users without Codex see no change.

### Changed

- **`/plan` bounds Revise at 2 rounds** ([#455](https://github.com/dean0x/devflow/issues/455)). Each revision spawns five agents (Plan ×3, Synthesize, Design). After the second revision, Gate 2 offers Accept, Cancel or "Restart /plan with these constraints". The first-pass fan-out does not change.
- **The PR evidence refresh and the merge-readiness check run as a script, not as a Git agent spawn** ([#455](https://github.com/dean0x/devflow/issues/455)). `/implement`, `/resolve` and `/dynamic-build` run `verify-evidence.cjs publish` from the main session, and `/resolve` runs `verify-evidence.cjs readiness`. The `update-pr-evidence` and `check-merge-readiness` operations stay defined and run the same script. The refresh never blocks, and the readiness check only reports.
- **Agents get a scoped slice of the decisions index** ([#454](https://github.com/dean0x/devflow/issues/454)). On a direct delegation the main session passes only the index lines that match the agent's task, a `(slice: N of M entries — full index: <path>)` marker and the index footer. Sibling agents over one diff share one slice. When the main session is not sure, it includes the entry.
- **Command bodies are smaller and have size ceilings** ([#456](https://github.com/dean0x/devflow/issues/456)). Rare `/implement` branches (the ticket-link ask, the missing-test-plan ask, the evidence exception and the re-validation path) move to reference files that the command reads by explicit path. `/implement`, `/resolve`, `/plan` and `/code-review` are shorter. A test holds a size ceiling for each of the 14 compiled commands, learning-on and learning-off.

### Fixed

- **`/release` no longer folds the `Exempt (not attested)` line into the last traceability bullet.** The `## Traceability exceptions` block put that line directly under the last `-` bullet, so Markdown rendered it inside that bullet (seen in the v3.5.0 release notes). The template now holds a blank line between them, and the command states the rule so a composed block always carries it.
- **The HUD status line exits promptly.** The 2-second overall timeout timer is now cleared when a render finishes, so each status-line render takes about 0.3 s instead of about 2.1 s. A render that times out still prints nothing.

---

## [3.5.0] - 2026-10-12

### Added

- **Subagents write a 5-minute prompt cache** ([#443](https://github.com/dean0x/devflow/issues/443)). `devflow flags` gains `subagent-cache-5m`, on by default, which writes `subagentPromptCacheTtl: "5m"` so subagent requests write 5-minute cache entries while the main session keeps the 1-hour TTL of `prompt-caching-1h`. The wave-4 token audit found 99.998% of subagent cache writes were 1-hour writes, yet fewer than 0.1% of subagent requests idle past five minutes; the modelled saving is 8.9% of subagent cache-equivalent cost and 7.7% of the total. Disabling the flag or uninstalling deletes the key only while it holds `"5m"`. When the key already holds another value, such as `"1h"`, `devflow init` and the flags TUI record the flag off and keep your value, and `devflow init --reset` writes `"5m"`. A Claude Code that predates the setting ignores the key. There are now 32 flags.
- **An `Explore` agent that overrides Claude Code's built-in, and a charter that routes to the roster only** ([#444](https://github.com/dean0x/devflow/issues/444)). devflow ships `explore` with `name: Explore` (Sonnet, high effort, `Read` and `Bash`, no CLAUDE.md). Claude Code matches agents by exact name, so it replaces the built-in Explore in every session, plan mode included. `devflow init` skips it and warns when an agent file of yours already defines `Explore`, and leaves that file alone; `devflow uninstall` removes devflow's copy, so the built-in applies again. The orchestrator charter's routing list ends with "Anything else: the closest roster agent, never general-purpose", because the baseline held 93 general-purpose spawns, 83% of them on Opus. There are now 18 agents.
- **`devflow tracker --servers` names the tracker servers the Git and Tracker agents may call** ([#445](https://github.com/dean0x/devflow/issues/445)). The two agents hold tool allowlists, and the installer appends one `mcp__<name>` entry per server to their installed `tools:` line. `--servers atlassian,linear` sets the list and re-stamps the installed agents at once; `--servers default` returns it to `atlassian`, `jira`, `claude_ai_Atlassian`, `linear` and `claude_ai_Linear`; `--status` prints a `Servers:` line. Names match `^[A-Za-z0-9_-]{1,64}$`, may not contain `__`, and a list holds at most 32. `devflow init` carries the list forward and `devflow init --reset` returns it to the default. A server under a name outside the list is unreachable, and the run reports `TRACEABILITY: DEGRADED (no tracker tool for {capability})`, whose remedy is `devflow tracker --servers`. `dist/agents/git.md` falls by 251 characters.
- **An opt-in behavior rule asks agents to reply in ASD-STE100 Simplified Technical English.** Off by default. `devflow behavior --enable | --disable | --status` and `devflow init --behavior` / `--no-behavior` set the machine switch `features.behavior`, and the feature-owned rule `behavior.md` is installed while that switch and rules are both on. Code, commands and quoted text keep their own form. A re-init keeps the recorded value, `--reset` returns it to off, and a shadow at `~/.devflow/rules/behavior.md` replaces the shipped text.

### Changed

- **Evaluate runs on Sonnet** ([#444](https://github.com/dean0x/devflow/issues/444)). `evaluate` moves from `opus` to `sonnet`; a `devflow agents` mapping still wins.
- **Twelve agents skip CLAUDE.md and the rule files, and Code scans what it changes** ([#445](https://github.com/dean0x/devflow/issues/445)). A live probe on Claude Code 2.1.296 found that `omitClaudeMd: true` drops both CLAUDE.md and `~/.claude/rules/**`, an attachment of about 7K tokens per spawn in this repository, billed again on every turn. Validate, Git, Triage, Evaluate, Test, Research, Knowledge, Tracker and Learning join Skim, Synthesize and Explore, and each restates the core rules it works by in a `## Core rules` block that a guard holds to one fixture table. Learning reads the root CLAUDE.md and the installed rule files itself before its first already-encoded comparison. Code scans each file it changed before its final commit when the session offers a code-scanning tool (one directory scan above ten files, `Security scan: unavailable` otherwise), and Scrutinize and Simplify deny every MCP tool, so scanning runs in Code alone.
- **Skills load where they are read** ([#446](https://github.com/dean0x/devflow/issues/446)). Knowledge, Tracker, Triage and Synthesize drop preloaded skills they did not use, and Triage keeps its security-finding rule inline. `/plan` and `/research` load `docs-framework` at the step that names a `.devflow/docs/` document, and the skill is the authority for those names. `/release` loads `devflow:git` just before its release commit, so a `--dry-run` never carries it. `/code-review` and `/resolve` load `worktree-support` only when `git worktree list` shows more than one worktree. `/debug` implements an approved fix through the Code agent, which commits it, and then Simplify refines the changed files.
- **The Git agent loads only the operation it runs** ([#451](https://github.com/dean0x/devflow/issues/451)). `dist/agents/git.md` falls from 35,225 to 10,743 characters. Each of the agent's 20 operations has one reference that holds its contract and its mechanics (`references/tracker/{provider}/{op}.md`, `references/pr/{op}.md` or `references/learn-conventions.md`), and a spawn reads the one for its operation. The references an operation can name add up to at most 19,987 characters, and the worst case, Linear `setup-task`, is 19,907. `ensure-pr-ready` is a tracker operation, so its PR half is written once and compiled into the three providers' files, and it has no file under `references/pr/`. There are now 47 generated reference files.
- **The Git agent opens the pull request after the quality gates, and the Code agent opens none** ([#448](https://github.com/dean0x/devflow/issues/448)). `/implement` gains an Open PR phase after QA and any re-validation, and before the CI gate, under every strategy. The Git agent writes the PR body from the Code agents' own reports and pastes the issue link, the test-plan block and any `## Evidence Exceptions`. The CI gate runs for parallel Code agents too, and a run that stops during the gates leaves no PR. The Git agent lists stray uncommitted files in its report and does not commit them (`COMMIT_UNCOMMITTED: false`). If the secret scrubber fails, the PR still opens with a minimal body marked `TRACEABILITY: DEGRADED (redaction unavailable)`; `/code-review`, `/bug-analysis` and `/dynamic-build` get that PR too. The Code agent sheds about 8.4 KB of PR text and the `CREATE_PR`, `ISSUE_NUMBER`, `ISSUE_PR_LINK` and `PR_EXCEPTIONS` inputs.
- **Code runs as three agents, and none of them picks a skill at run time** ([#449](https://github.com/dean0x/devflow/issues/449)). `Code` runs `implement` and `issue-fix` (11,155 bytes, down from 24,851) and preloads `git`, `testing`, `test-driven-development`, `worktree-support`, `apply-feature-knowledge` and `apply-decisions`. `Code-fix` runs `validation-fix`, `alignment-fix`, `qa-fix` and `ci-fix` (8,634 bytes) with `git`, `testing`, `worktree-support` and `apply-decisions`. `Code-edit` runs `edit` (6,508 bytes) with `git`, `worktree-support` and `apply-decisions`. The three share one source partial, and fix spawns do not carry `test-driven-development` or `apply-feature-knowledge`. `devflow agents` lists `code-fix` and `code-edit` as their own entries, shipped on Sonnet at high effort like `code`; an override of `code` does not reach them. Code has no Step 0 skill table and no `DOMAIN` input, and `/implement` passes no domain: the baseline held 132 Code spawns given a domain and only 6 of them called the Skill tool. A model can still invoke `software-design`, `patterns`, `boundary-validation` and `dependency-research` by their descriptions. There are now 20 agents.
- **Compliance guidance reaches an agent only when the compliance lens is on** ([#449](https://github.com/dean0x/devflow/issues/449)). The Code, Code-fix, Review and Design bodies do not name the compliance skill and take no `COMPLIANCE_FRAMEWORKS` input. `/implement`, `/resolve`, `/debug`, `/dynamic-build`, `/code-review` and `/plan` add one line to the spawn prompt when the resolved lens is on, so a repository whose `project.json` declares compliance gets the guidance on a machine whose switch is off, and a spawn with the lens off carries nothing about compliance, not even `COMPLIANCE_FRAMEWORKS: off`. The Code and Code-fix bodies each shed 525 bytes. The `gap-analysis` skill's compliance section moved to `references/compliance.md` (SKILL.md falls from 7,975 to 6,519 bytes), which only the `/plan` compliance-focus spawn reads.
- **Synthesize and Learning read the text their run needs** ([#450](https://github.com/dean0x/devflow/issues/450)). A new reference-only skill, `agent-references`, holds one Synthesize template per mode (`exploration`, `planning`, `review`, `bug-analysis`, `design`, `research`; 969 to 3,922 bytes) and Learning's maintenance procedure (`references/learning/maintain.md`, 4,283 bytes). No agent preloads it, and the model never invokes it. Synthesize's body falls from 16,665 to 4,049 bytes and reads exactly one template when the first line of its prompt is `Mode: <mode>`; with no `Mode:` line it reads none, and an unknown mode returns `BLOCKED: unknown mode`. Learning's body falls from 20,539 to 16,690 bytes. It still rotates observations and calls `claim-due` on every run, and it reads the maintenance procedure only when `claim-due` hands out an entry. A Synthesize spawn with a mode and a Learning run with entries due each take one extra Read turn. There are now 42 skills.
- **Routing runtime pinned to `subswitch@0.6.0`** — before: `0.5.0`. `sol` now resolves to `gpt-6.1-sol`, `sonnet` to `claude-sonnet-5-5` and `haiku` to `claude-haiku-5-5`, so an agent set to one of these aliases moves at its next session. To stay on the older model, pin the exact ID with `devflow agents --set <agent> --model <id>`. The `proxy-routing.json` shape is unchanged.

### Fixed

- **`/code-review` and `/bug-analysis` find the per-ticket plans of `/dynamic-plan`** ([#446](https://github.com/dean0x/devflow/issues/446)). Both now list `design/*.md` and `design/*/*/*-plan.md`, sort by the plan's timestamp rather than its file name, and take the newest plan that carries the section they read; a per-ticket plan counts only when its ticket slug is in the branch name.
- **`/research` tells its Synthesize spawn where to write** ([#446](https://github.com/dean0x/devflow/issues/446)). Phase 5 passes `RESEARCH_BASE_DIR`, the topic's `{topic-slug}/{timestamp}` directory, beside `RESEARCH_OUTPUTS`, and Synthesize writes `research-summary.md` into it.

---

## [3.4.0] - 2026-10-10

### Changed

- **Learning off means the decisions text is absent, not just gated** ([#426](https://github.com/dean0x/devflow/issues/426)). The build now writes a learning-off variant of every command and agent that carries decisions text, and `devflow init` installs the variant for the machine's learning switch: a learning-off machine gets prompts with no decisions index, no `DECISIONS_CONTEXT` pass and no `apply-decisions` preload, and does not install `devflow:apply-decisions`. `devflow learning --enable` and `--disable` converge what is already installed (only files already on disk, atomically, keeping your `devflow agents` overrides) and skip with a "run `devflow init`" message if the installed version differs. The settings line is now resolved once per command, decisions loads and passes are gated on learning and reach only the agents whose contract declares them, the Code agent no longer reads the decisions index itself, and `release` and the nine agents that carry the text (`code`, `design`, `diagnose`, `knowledge`, `research`, `review`, `scrutinize`, `triage`, `skim`) are now MDS sources. The orchestrator charter drops its decisions bullet and, with the Feature knowledge bullet rewritten for #427, goes from 2,709 to 2,683 characters across the wave; the rule is now one line in the session-start decisions block, after its `Index:` line.
- **Feature knowledge arrives as Rules and an index, not as the whole file** ([#427](https://github.com/dean0x/devflow/issues/427)). A KB now leads with a `## Rules` section of one-line bullets under stable `KB-AP-n` / `KB-INV-n` IDs, held to a 30,000-character target and a 40,000-character ceiling that are curated to, never truncated to. `knowledge_load` hands each agent the one to three most relevant Rules bullets per KB, its path and a heading index, read with `command grep -n '^## '` and a ranged Read; a KB with no Rules section falls back to a few Anti-Patterns or Gotchas entries cited by section name. Review, Triage, Design, Code, Diagnose, Research and Explore take Rules plus the index, and Evaluate and Scrutinize take the Rules alone. `/release` loads through the same delivery, and the orchestrator charter's Feature knowledge bullet passes the same form. A new core rule, `context-economy`, tells every session to list a large file's headings before reading ranges and to count matches before printing them. Each Code phase now appends its own `## Phase {N} Implementation Summary` section (at most 8,192 bytes) to the handoff file, and the next phase reads only the one before it. Validate's table lists the quiet form of each build, typecheck and test command, with a verbose re-run of only the failing test, and the TypeScript, Python, Go, Java and Rust rules carry one quiet-form bullet each.
- **`/code-review` reviews only what a diff needs, and reads one patch file** ([#428](https://github.com/dean0x/devflow/issues/428)). Phase 1 classifies each worktree's diff as code, docs-only, tests-only or lockfile-only (instruction and config paths are always code, and a path that matches no class makes the diff code). A docs-only diff runs documentation, consistency and security; a tests-only diff runs testing, reliability, consistency and security; a lockfile-only diff runs dependencies and security; a mixed non-code diff runs the union; and no language or conditional focus is added inside a reduced class. The orchestrator writes `diff.patch` once per worktree and a `diff-{focus}.patch` per language focus, by redirect, and each Review agent reads its file through `DIFF_FILE` (`DIFF_RANGE` is information only) instead of running its own git, with ranged reads of 30 lines when it verifies a finding. The language gate is no longer a run-time `test -f` probe: the installer stamps the installed language focuses into `code-review.md` on every install and re-stamps on `uninstall --plugin`. `/dynamic-build` is unchanged. Compiled `code-review.md` grows from 29,286 to 35,570 bytes (learning on; 32,970 off) and the installed Review agent by about 240 bytes per spawn; the growth is the classification rules, the diff-file steps and their edge cases, offset by the main thread no longer carrying a probe and every Review agent no longer running and printing a full diff.
- **Session plumbing: a compaction resume directive, an opt-in `auto-compact-window` flag and a CLAUDE.md import audit** ([#429](https://github.com/dean0x/devflow/issues/429)). On a `compact` SessionStart the context hook now adds one fixed 249-character line: if a devflow command was running, re-read its file from `$CLAUDE_CONFIG_DIR` or `~/.claude`, list the headings, read from the current phase, take its input (`COMMAND_INPUT` or `ARGUMENTS`) from the summary and resume after the last finished phase, else ignore. `devflow flags` gains `auto-compact-window` (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`, 100000 to 1000000), unset by default and not recommended until a forced mid-`/implement` compaction has been checked; there are now 31 flags. The hook and `devflow init` also audit the `@path` imports of the Claude directory's `CLAUDE.md` and, in a git project, of its `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md`: an import over 10,000 bytes, or a root whose import chain totals over 40,000 bytes, is named once, in a user-visible `systemMessage` that never enters the model's context (init prints it as one note after the install). A stamp at `~/.devflow/.claude-md-audit` makes an unchanged start cost shell builtins only; `devflow uninstall` removes it. `json_session_output` takes an optional second argument for the message, and its one-argument output is unchanged.
- **The Git agent loads its tracker contract on demand** ([#425](https://github.com/dean0x/devflow/issues/425)). `dist/agents/git.md` falls from 43,814 to 35,474 characters, so a Git spawn that runs a PR-host operation carries 8,340 fewer. The provider resolution and the tracker input contract moved into a new generated reference, `references/tracker/_contract.md`, which a spawn that runs a tracker operation reads once, before its first tracker step; the agent keeps the PR-mechanics load rule, the merged step order and the one line that names the files to read. The provider-neutral steps of `setup-task`, `fetch-issues-batch`, `gather-release-evidence` and `post-wave-report`, and `fetch-issue`'s marker-neutralisation reminder, moved into the three providers' references, each authored once, so the worst tracker spawn on every provider costs about 540 characters less than before. The Git agent gains `effort: medium` and the shared tool denylist (an allowlist would have stripped the tracker tools you connect), keeps `model: haiku`, and ends in an `## Output` section whose report cap names the fields callers parse. There are now 48 generated reference files.

### Fixed

- **`devflow uninstall --plugin` now removes the plugin from the manifest.** The manifest is the record `devflow init` seeds its plugin selection from, so a plugin uninstalled this way but still listed came back on the next plain `devflow init`. The named plugins now leave `plugins`; `knownPlugins` and every other key stay, and a missing or unreadable manifest is left as it is.
- **A `devflow learning`, `memory` or `knowledge` toggle to the value already set no longer rewrites the manifest** ([#426](https://github.com/dean0x/devflow/issues/426)). It used to refresh `updatedAt` for no change; it now writes nothing when `features.<name>` already holds that boolean, and still writes an absent or non-boolean value as the explicit boolean.

---

## [3.3.0] - 2026-10-09

### Changed

- **Agents ship chosen tiers, efforts and tool sets** ([#422](https://github.com/dean0x/devflow/issues/422)). Fifteen agents now carry a deliberate model, effort, tool policy and `omitClaudeMd` setting, held by a guard to one table. Skim moves from `sonnet` to `haiku`, the only model change. Every agent except Learning, Git and Tracker now ships an effort and no longer follows your session's effort: `high` for Code, Design, Review and Triage, `medium` for the rest. `devflow agents --set <agent> --effort inherit` restores the old behaviour for one agent. Review ships `opus` at `high` effort: an A/B run of the `/code-review` focus agents over two seeded PRs found every seeded bug at `high` that it found at `xhigh`, for about 43% lower cost. Learning keeps its model, its absent effort and its CLAUDE.md context: the cheaper candidates fell short of the capture bar, and without that context it stops retiring entries as Encoded. Code, Research, Scrutinize and Simplify deny one shared list of orchestration and host-UI tools (Scrutinize and Simplify add `Skill`) and keep their MCP and web access; every other agent holds an allowlist. Synthesize and Skim omit CLAUDE.md. Preloads leave where the body never reads them: `testing` from Validate and Test, `software-design` from Evaluate, the five pattern skills from Diagnose, which now loads its focus's skills on demand, and `apply-decisions` from Learning. `devflow learning --configure` marks as recommended the model the Learning agent ships, read from its frontmatter, so a change of the shipped tier moves the recommendation with it.
- **The gates run in a new order, and a script waits on CI** ([#421](https://github.com/dean0x/devflow/issues/421)). `/implement` now runs Simplify, Scrutinize, Evaluate, then one Validate over the final HEAD, then Test, then pushes and gates CI; a changed-only Validate follows only when a QA fix committed. The alignment and QA loops no longer spawn a Validate of their own, and `/self-review` validates whenever HEAD moved, so a Simplify-only commit is no longer skipped. `ci-wait.cjs` is a head-bound foreground CI wait that replaces re-spawning the Git agent once a minute: it binds the verdict to the pushed head, waits inside node and prints one line. One wait is capped at 570 seconds, and each CI gate allows at most 3 waits and 2 fixes, spawning Code only on a failing verdict. Scrutinize reports one status vocabulary, PASS, FIXED or BLOCKED (READY is gone), and each gate duty has one owner: Naming and Consistency belong to Simplify. In the dynamic-build engine both Gate 1 passes end with Validate. The Git agent now merges locally and validates nothing; the workflow runs a post-merge Validate after every merge, counts the merge as kept only on PASS, and undoes a red merge with `reset --keep`; a refused undo halts the wave and names the red HEAD, and a first Gate 1 that ends ESCALATED or BLOCKED returns early. `/resolve` waits on CI through the same script.
- **Skills cost less** ([#423](https://github.com/dean0x/devflow/issues/423)). Code preloads six skills (`git`, `testing`, `test-driven-development`, `worktree-support`, `apply-feature-knowledge` and `apply-decisions`) where it preloaded ten: 25,578 bytes of skill text, down from 53,450. `software-design`, `patterns`, `boundary-validation` and `dependency-research` load on demand from a table with one row per operating mode. Every Code spawn now opens its prompt with `OPERATION: <mode>`, including two new modes, `ci-fix` (fix the failing CI checks the gate names) and `edit` (a mechanical change that adds no behaviour), and the orchestrator charter's direct Code delegations do the same. `apply-decisions` reads an entry by finding its heading with `command grep -nF` and then Reading only that section by offset, instead of opening the whole file. `worktree-support` keeps its discovery algorithm in a reference that `/code-review` and `/resolve` read when they need it, rather than in every agent's preload. Skill descriptions are capped by who reads them, at 90 characters for the agent-internal skills and 200 for the user-trigger ones, and 38 shrank. The Git agent's loaded sets are 1,704 characters smaller.
- **The memory worker reads `agents.memory` and runs lean** ([#424](https://github.com/dean0x/devflow/issues/424)). `background-memory-update` takes its model and effort from `agents.memory` (`devflow agents --set memory ...`), checking each field on its own and falling back to the shipped default for one it cannot use. A bounded `claude --version` probe picks the argv. On Claude Code 2.1.286 or later the worker runs with `--safe-mode`, `--tools Write`, an empty strict MCP config, `--max-turns 3` and an explicit `--effort`, with any inherited `CLAUDE_CODE_EFFORT_LEVEL` cleared so the effort it names is the one that applies; below that, or when the probe fails, it runs a legacy argv that still limits the worker to Write and keeps CLAUDE.md and auto-memory out, but passes no effort, safe mode, MCP isolation or turn cap. A staged file that cannot be removed stops the run before any model call, which is what makes a Write-only tool set safe.

### Fixed

- **Only closing keywords ship an issue in a release.** `Closes`, `Fixes` and `Resolves` ship an issue; a `Refs #N` commit mentions one without closing it, yet it reached the release's Shipped Issues, its back-links and its milestone. It no longer does. The release trace map still counts `Refs` as traced, because that map asks only whether a commit names an issue at all.

---

## [3.2.0] - 2026-10-08

### Added

- **`devflow flags` gains `bash-max-timeout-ms`** ([#418](https://github.com/dean0x/devflow/issues/418)). It sets `BASH_MAX_TIMEOUT_MS`, the ceiling on a foreground Bash command's `timeout` (600000 ms upstream), to a whole number from 600000 to 7200000, and it is unset by default. A run that cannot be split under the ceiling is reported BLOCKED with `devflow flags --set bash-max-timeout-ms=<ms>` as the remedy. The registry now holds 30 flags.

### Changed

- **`devflow agents` carries a shipped effort, takes an `inherit` effort, and sets the memory worker** ([#420](https://github.com/dean0x/devflow/issues/420)). Nothing changes at shipped defaults: no agent ships an `effort:` line yet and every installed `model:` is as before. This is the plumbing the agent-tier tickets build on.
  - **A shipped effort survives a reapply.** A shipped agent default is now its `model:` and its `effort:` when it has one, read from the same file. A reapply used to remove an `effort:` line from every agent whose mapping had no effort, including one that ships it.
  - **`--effort inherit` drops an agent's effort line** so it follows the session; `--effort default` removes your override and restores the shipped effort. The EFFORT column reads `default (<shipped effort>)` when an agent ships one.
  - **`memory` is settable in `devflow agents`** (`--set memory --model sonnet --effort medium`), listed after the agents with state `worker`. It takes Claude models and effort levels only, is not an agent, and is left out of the agent counts.
  - **A `devflow agents` Learning mapping now decides the Learning model.** The session-start directive used to pass `model="opus"` (or the `learning.json` model) on every spawn, which overrode any mapping. It now takes the first of: a valid project `learning.json` model, the mapping (which sends no model, so the installed frontmatter decides), a valid global `learning.json` model, none. An invalid `learning.json` value falls through instead of becoming `opus`. `devflow learning --configure` says that a mapping outranks the global file.
  - **A user's `validate` override now reaches the five Validate spawns** in `/implement` and `/resolve`, which passed `model="haiku"`. A new guard fails on any spawn in the prompt sources that names a model.
- **Commands carry less context** ([#419](https://github.com/dean0x/devflow/issues/419)). Claude Code copies a command's arguments into the prompt at every placeholder, so each command now binds them once, in a `<command-input>` block, and names the bound text `COMMAND_INPUT` afterwards: the compiled commands went from 21 placeholders to 8, and a guard holds the count. A plan handoff now invokes `devflow:implement` with no arguments, because the plan is already in the conversation; with no input, `/implement` names the branch from the plan's title. The orchestrator charter gains a bounded-inline exception (one `git`, `gh` or script command whose output stays under about 40 lines, never a diff, log or test run) and a delegation report cap of about 1,500 tokens. `/implement`, `/code-review`, `/debug` and `/plan` stop loading companion skills their main thread never uses, and the plan and code-review plugins stop requiring the skills only those lines needed. The built-in Explore and Plan spawns in `/explore`, `/debug` and `/plan` ask for a report of at most about 1,500 tokens.
- **Agents run builds and tests in the foreground, and the full test suite has one owner** ([#418](https://github.com/dean0x/devflow/issues/418)). The Code, Validate and Test agents ran any build that might exceed two minutes in the background and polled it with Monitor, and the dynamic-build engine and prompts repeated the procedure. A silent 250-second foreground run survives inside a Workflow sub-agent, and the platform's stall watchdog fires on model silence after a tool returns, never while a command runs, so polling only added turns. The three bodies now share one `## Running commands` block: an explicit Bash timeout, capture-then-tail in one call, no backgrounding or polling, a scoped command, and BLOCKED with duration and log path on an overrun. A parity guard holds the copies identical, and the engine and the nine dynamic-build prompt sites name the block. Each of the six gate agents carries one `**Gate ownership:**` row: Validate runs the full suite once per HEAD and no other agent does, Code runs targeted tests plus one affected-tests run, and the TDD skill defines "affected tests". `docs/reference/platform-assumptions.md` records what was measured, with the stall investigation.
- **Every roster agent caps its final message at about 1,500 tokens** ([#418](https://github.com/dean0x/devflow/issues/418)). The 14 roster agents end their Output section with a `Report cap:` line. Longer material goes to a file whose path the message gives, and the fields a command or test parses, or an orchestrator hands to another agent, stay inline in full: Validate's `HEAD:` line and command table, Test's plan evidence and scenario table, Triage's whole ledger and the rest. Validate cuts failure output to 30 lines per failing command and then names the log. The Git agent keeps its output unchanged until its split.
- **The memory worker runs on Sonnet 5.5 at high effort.** `background-memory-update` now spawns `claude -p --model claude-sonnet-5-5` (it was `claude-sonnet-4-6`), and the `memory` row in `devflow agents` ships `claude-sonnet-5-5` at `high` effort (it was `haiku`), so the shipped default and the model the worker runs are the same value; a test holds the two equal. Memory quality was judged worth more than the saving from Haiku. The worker does not read an `agents.memory` override or pass `--effort` yet. `devflow agents --list` widens its DEFAULT column to the longest shipped default, so a full model identifier is no longer cut.

### Fixed

- **`devflow init` no longer reports removing skills that were never installed** ([#432](https://github.com/dean0x/devflow/issues/432)). The "Removed N skill(s) no selected plugin requires" line now names only skills that were present and actually removed, and is omitted when none were.
- **`devflow agents` no longer cuts a full model identifier it displays.** `--list` cut the CONFIGURED column at 16 characters, so a mapped `claude-sonnet-4-6` read as `claude-sonnet-4-`; the column now grows to the longest configured value, as DEFAULT does. In the interactive editor, the focused `‹ default (claude-sonnet-5-5) ›` cell on the `memory` row overflowed its column and lost its closing arrow and the unsaved mark; the cell now narrows its own arrows to fit and keeps both.
- **The Knowledge agent is no longer told to load a skill it already has** ([#419](https://github.com/dean0x/devflow/issues/419)). It preloads `devflow:feature-knowledge` and has no Skill tool, yet the write-back step and `/research` still told it to load that skill.
- **A re-init reports what it actually did** ([#415](https://github.com/dean0x/devflow/issues/415)). Running `devflow init` again printed `.claudeignore: created` even when nothing changed, and a run without a terminal told you to "Run interactively to auto-install" safe-delete even when it was already set up. The `.claudeignore` row now reads `created`, `already present` or `skipped`, and the safe-delete line reads installed, upgraded or already configured. The hint is gone: a run without a terminal takes the Recommended path, which installs or upgrades the safe-delete block itself.
- **The Skim agent finds the decisions ledger from a linked worktree** ([#415](https://github.com/dean0x/devflow/issues/415)). It looked for the ledger in the directory it ran in, so in a linked worktree it reported no decisions. It now reads the main worktree's ledger, as the other agents do.
- **Without `jq`, the hooks' JSON helpers stay silent on stderr, as they already were with it** ([#415](https://github.com/dean0x/devflow/issues/415)). On a machine without `jq`, a hook that read a missing or unparseable file printed a `json-helper error` line, or the shell's own error for a file it could not open, where the `jq` path prints nothing. The `node` fallbacks now discard that output too, and return exactly what they did before.
- **The captured-turns files stay owner-only after a trim** ([#415](https://github.com/dean0x/devflow/issues/415)). Once a memory or learning queue, or a memory batch a failed refresh left behind, passed 200 turns, the trim to the newest 100 replaced it with a copy made under the hook's umask, so the file came back readable by every user (`0644`) while it holds conversation text. The copy is now made `0600`, the mode the queue is created with.
- **A corrupt working-memory backup no longer stops the session-start memory hook** ([#415](https://github.com/dean0x/devflow/issues/415)). A truncated or unparseable `.devflow/memory/backup.json` ended the hook before it injected the working memory it had already built. Such a backup is now read as no snapshot, like a missing one.
- **The working-memory backup is written atomically** ([#415](https://github.com/dean0x/devflow/issues/415)). The pre-compact hook wrote `backup.json` by truncating it and writing it again, so a session start reading it in between could meet a partial file. It now writes a complete copy beside it and renames the copy into place, owner-only (`0600`); a write that fails leaves the previous backup as it was. The copy is created only where nothing already stands, so it never writes through a symbolic link, and each backup first removes any copy a killed run left behind that is over an hour old.
- **The hooks no longer write, or read into the session, through a symbolic link inside a project's `.devflow` folder** ([#415](https://github.com/dean0x/devflow/issues/415)). The capture and memory hooks skip, and log, any write whose file, or a folder on the way to it, is a link, so a repository cannot point captured conversation text or working memory at a file outside it. They also never read a linked file there into the session or a backup: a linked working memory, backup or decisions file is treated as missing. The learning store no longer reads a linked file either: a linked log, ledger, archive or history file is treated as missing, so nothing of it is listed, shown, backed up or copied into the project. The statusline's learning counts skip a ledger that is a link or larger than 8 MiB, as they skip a missing one. The hooks write nothing under a `.devflow` that is itself a link, and every learning operation that writes, `devflow learning --reset` included, refuses a linked `.devflow` or `.devflow/learning` folder, changing nothing. `devflow init`, the `.gitignore` hook, `devflow learning --configure` and turning learning or memory off hold to the same rule: none of them writes or deletes through a link that leads outside the project, and each says so when it skips one. The session-start hook, the only one that reaches the `.gitignore` step when memory and learning are both off, now writes those skips to its log; it used to record them only in debug mode. `devflow uninstall` holds to the rule too when it removes a legacy project-local install: it deletes and rewrites nothing through a link in the project's `.devflow` or `.claude`, removes the rest, and names each link it skipped. A root `.gitignore` linked to a file inside the project is still updated when no part of that file's path there is named `.git`, in any letter case, so a link into the project's own `.git` folder or a nested repository's is refused.
- **The release notes name their issue section `Shipped Issues` on every provider** ([#415](https://github.com/dean0x/devflow/issues/415)). The GitHub, Jira and Linear release mechanics told the release agent to append `## Closed Issues`, while the shipped-issues input, the back-link step and every published release say Shipped Issues. All three now name the section `## Shipped Issues`.

---

## [3.1.0] - 2026-10-06

### Changed

- **Learning entries are structured, rewritten in place, and maintained by checking them against the code** ([#413](https://github.com/dean0x/devflow/issues/413)). A decision or pitfall is now a v2 observation with fixed fields — a title, a rule, a why, a scope of file globs or `area:` tags, a provenance and optional evidence — each with a length limit, checked before anything is written: the title, rule and why may not name a ledger entry by its ID or carry an issue or file-and-line reference, and every scope glob must match a tracked file. When a lesson sharpens, its entry is rewritten in place rather than collecting amendments, and the last three prior versions are kept in `.devflow/learning/decisions-history.jsonl`. `decisions.md` and `pitfalls.md` open with a count-only TL;DR and a notice that they are generated, render a v2 entry from its fields — a v1 entry renders exactly as before until it is rewritten — and end with an Inactive table listing every inactive entry with its note. `index.md` lists the active entries, a v2 one with its scope, and the session start now names the index, so the main model can pass it to the agents it delegates to. The dynamic commands, `/release` and the Code agent now read the decisions index from the main worktree, so a linked worktree sees the same decisions.
  - **The Learning agent works only through ops.** Its tools are Read, Bash, Glob and Grep. It reads the ledger through `list` and `show` and writes through `put-observation`, `assign-anchor`, `refresh-anchor`, `retire-anchor` and `restore-anchor`, which take any text as one JSON object on stdin and run under the one learning lock. A new entry's number skips any number a tracked file already cites. Maintenance runs on `claim-due`, which hands out a small batch — entries with an integrity problem, then v1 entries, then the ones verified longest ago — leases each for a day, and names the ref every claim is checked at: the default branch as last fetched, else `HEAD`. Each entry gets exactly one action: retired as Encoded, with a quote from the file that now holds the lesson, checked at that ref; rewritten or retired when no longer true; absorbed into its duplicate; retired as a one-off; or kept and marked verified. The fixed per-run change cap and the waiting period for new entries are gone.
  - **The queue claim is exclusive.** `claim-queue` and `release-claim` take and release the learning queue under the learning lock with a random token, so two runs can no longer claim one batch, a takeover of a stale claim gets a new token, and a run releases only its own claim. Rotation archives an observation no entry carries once it has been idle for 30 days, whatever its status. A malformed line is moved to a `.rejected.jsonl` file beside its file instead of being dropped, and the first write to a tree that still holds v1 rows copies the log, the ledger and the archive to `*.pre-v2.jsonl`, once. The usage telemetry is removed, with its scanner and the file it wrote.
  - **`devflow learning` reads the store the ops use.** `--status` counts the entries by type and status, the active entries still in the v1 format and the observations; `--list` prints the same listing as the agent's `list`; the new `--show <id>` prints one entry and `--restore <id>` brings an inactive one back. `--clear` now drops only the observations no entry uses — it used to empty the whole log, which left every entry without its observation — and writes nothing while the learning lock is busy. `--reset` takes the same lock: while another run holds it, it removes nothing and exits 1, and a lock a crashed run left behind no longer blocks it; in a project with no learning data it says so and creates nothing, where it used to create the learning directory first.
  - **Decisions are stated in words** ([#412](https://github.com/dean0x/devflow/pull/412)). A ledger ID is numbered per machine and the ledger is not committed, so an ID means nothing on another clone. Agents now keep ledger IDs to in-session handoffs and state each decision or pitfall in words in everything they commit or post; the existing citations were swept out of the tracked files, and a guard keeps ledger IDs out of the sources, the docs, the root prose, the knowledge bases and test commentary.

---

## [3.0.1] - 2026-10-02

### Fixed

- **The three whole-disk docker mount rules now match, and Claude Code no longer warns about them at startup**. 3.0.0 shipped `Bash(docker run*-v /:*)`, `Bash(docker run*--volume /:*)` and `Bash(docker run*--volume=/:*)`. A trailing `:*` is Claude Code's legacy prefix syntax, which turns the rest of the rule into a literal prefix: the `*` after `docker run` was never expanded, so none of the three blocked anything, and each produced a "mixes * with the trailing :* prefix syntax" warning on every start. They are now `Bash(docker run*-v /:/*)`, `Bash(docker run*--volume /:/*)` and `Bash(docker run*--volume=/:/*)`, which deny any mount of the host root (`-v /:/host`, `-v /:/host:ro`) wherever the flag sits, while ordinary mounts such as `-v /home/me/proj:/app` or `-v $(pwd):/app` stay allowed. The list stays at 170 entries. Re-run `devflow init` to apply: it replaces the old entries, and `devflow security --disable` and `devflow uninstall` still recognise both forms as devflow's.

---

## [3.0.0] - 2026-09-30

### Added

- **The security deny list blocks OrbStack control, docker image, container and volume removal, docker pulls and prunes, and whole-disk docker mounts** ([#399](https://github.com/dean0x/devflow/issues/399)) — 15 new entries. An agent had restarted every OrbStack machine with `orbctl restart --all` and left `docker pull` runs hanging. `orb`, `orbctl` and `open …OrbStack…` are now denied, and so are `docker pull` / `docker image pull`, `docker rm` / `docker container rm` / `docker rmi` / `docker image rm` / `docker volume rm`, every `docker … prune`, and any `docker run` that carries `--privileged` or mounts the root filesystem (`-v /:`, `--volume /:`, `--volume=/:`), wherever the flag sits in the command. Everyday docker work stays allowed: `docker ps`, `docker build`, `docker logs`, `docker compose` and `docker run` with ordinary project mounts. Plain `curl` and `wget` stay allowed too. With the piped-shell fix below, the list goes from 154 to 170 entries. Re-run `devflow init` to apply them. Every new entry is recorded in devflow's historical deny set, so `devflow security --disable` and `devflow uninstall` recognise it as devflow's.
- **A committed `.devflow/project.json` for team-wide settings** ([#392](https://github.com/dean0x/devflow/issues/392)). A repository can now commit one file in which every key is optional: `{"version":1,"evidence":"required|standard","compliance":["gdpr",…],"tracker":{"provider":"github|jira|linear","site":"https://…","key":"ACME"},"reviewPublication":"off|auto|full","features":{"memory":false,"learning":false,"knowledge":false}}`. devflow never writes it. Each key is read on its own, so one bad value never disables the rest: a malformed or duplicated `evidence` resolves to `required`, a malformed `compliance` list to the generic lens, a malformed tracker value is reported rather than guessed, and unknown keys are ignored.
  - **Evidence policy.** The evidence resolver takes the policy from the `evidence` key of `project.json` on the default branch. The working tree's copy can only raise it; offline, the default branch's local tracking copy stands in for the remote one (see **Fixed**). `HEAD` is not a source: it only feeds the advisory `pr-changes-policy` warning. `.devflow/policy.json` is retired in the same release (see **Changed**). A `compliance` key in `project.json` — on the default branch, its tracking copy or the working tree, whatever its value — raises the evidence floor to `required` even on a machine with compliance off.
  - **Adopting it.** Commit `.devflow/project.json` on the default branch. The two halves of the file are read from different places: `evidence` always comes from the default branch, so a feature branch cannot lower the bar it is judged by, while every other key — `tracker`, `site`, `key`, `features` and the `reviewPublication` ceiling — comes from the checked-out branch, so a branch that edits them sees the change at once. `compliance` is the union of both: the default branch's frameworks, the checked-out branch's and your machine's, so a branch can add a framework but never remove one. The lens reads the default branch's copy from the local tracking ref, as of your last fetch, never over the network, so a framework added on the default branch applies once your checkout has fetched it. Keep a committed `.devflow/policy.json` until every teammate runs 3.0 (see **Changed**).
  - **Settings, resolved locally.** A new `~/.devflow/scripts/resolve-settings.cjs` folds `project.json`, your personal `.devflow/config.json` and the machine manifest into one line (tracker, site, key, review publication, compliance lens, memory, learning, knowledge). It makes only local `git` calls and never touches the network. The repository selects its tracker provider, and your personal override may only narrow it to `github` or to that provider. A team `reviewPublication` is only a ceiling: it can lower your own setting, never raise it, so a branch that commits `full` still resolves `auto` for anyone who has not set `full` in their own `config.json`. Memory, learning and knowledge are on only when the machine switch is on and neither file sets that feature to `false`: a repository can switch a feature off for itself, never back on.
  - **CLI.** `devflow memory|learning|knowledge --status` add an `Effective here: disabled (<file>)` line when a repository file narrows the feature — for knowledge, `disabled (<file> is unreadable)` when that file cannot be read, since an unreadable file switches knowledge write-back off — and print exactly what they did before otherwise. `devflow compliance --status` lists the frameworks this checkout's `project.json` declares (`Repository:`), those the default branch's copy declares (`Default branch:`) and the lens they add up to with your machine's (`Effective here:`), and while a retired `.devflow/policy.json` is in the working tree it says the file holds the repository at `required` and prints the `project.json` line that replaces it. `devflow compliance --enable`/`--set` now suggest the keys to add to `.devflow/project.json` (the required evidence setting plus your frameworks), merged into a file the repository already has rather than replacing it, instead of a `policy.json`, and still write nothing. `devflow tracker|memory|learning|knowledge --status` warn when this checkout's `.devflow/config.json` is tracked by git (see **Changed**) and print the `git rm --cached` line that fixes it.
  - **Hooks honour the narrowing.** Memory and learning capture, the memory worker and the learning directive now stop in a checkout whose `project.json` or personal `config.json` sets `"features":{"memory":false}` or `"features":{"learning":false}`, and nowhere else. Both files are read at the checkout's root, even in a linked worktree whose learning ledger lives in the main checkout, and a `config.json` that git tracks is ignored here as everywhere. An unreadable file narrows nothing, so capture keeps running as the machine switch says. The old top-level `memory`/`learning`/`decisions` keys still switch nothing. A missing file, or one with no `false` in it, costs the hooks no extra process; a file that could narrow costs one `node` start.
  - **Commands take the settings from that line, never from the files.** `/code-review`, `/resolve`, `/implement` and `/dynamic-build` take `reviewPublication` from it, so a team ceiling in `project.json` now applies to PR comments; with no `project.json` the value is exactly what your `config.json` said before, and a line that cannot be resolved publishes nothing (`off`, still the counts-only stub under a `required` evidence policy). Knowledge write-back in `/explore`, `/debug`, `/self-review`, `/implement` and `/resolve` now honours `features.knowledge: false` in `project.json` or your `config.json`, and skips when the line cannot be resolved. `/code-review` and `/plan` also learn the repository's compliance frameworks, and the review lens loads only those (see below).
  - **`.gitignore` shares `project.json`.** The `.devflow/` block devflow maintains now carries `!.devflow/project.json`, just before its `.claudeignore` line, so the team file can be committed without `git add -f`. An existing block gains that one line the next time a hook or `devflow init` runs, inserted inside the block where a fresh block holds it — never at the end of the file, where it would override a `.devflow/project.json` re-ignore of your own. The block's comment now calls `policy.json` retired, kept for its presence only; nothing else in the block changes.
- **A repository selects its own issue tracker, and every install carries every provider** ([#393](https://github.com/dean0x/devflow/issues/393)). A committed `.devflow/project.json` with `"tracker":{"provider":"jira","site":"https://acme.atlassian.net","key":"ACME"}` now decides the tracker for that repository on every teammate's machine, trusted automatically, so one machine can work on a Jira repository and a GitHub one side by side. `devflow init --tracker` and `devflow tracker --set` set only the machine default that applies where no repository chooses. To make that possible, every install carries every provider's mechanics — all 47 generated references, the tool-call contract and the background Tracker agent — whatever the provider.
  - **The Git agent reads one settings line.** It runs `resolve-settings.cjs` once per spawn and takes the provider, the Jira/Linear site and the project key from it; it no longer reads `.devflow/config.json` or the manifest itself. A personal `config.json` `tracker` override may only narrow the provider, to `github` or to the one the repository selects; one that names any other provider reports `tracker configuration mismatch (repository override)` and makes no tracker call, and the remedy is to correct or drop that key in your `config.json`; an unresolvable line reports `unknown tracker provider`. The site and key from `project.json` come before the learned conventions file.
  - **Conventions are learned per provider**, into `~/.devflow/tracker/{provider}.md`, from the first repository that uses that provider. The background agent runs when the session's provider — the repository's, else the machine's — is not GitHub; the session-start check still costs no extra process on a GitHub machine, and one `node` start only when the repository's `project.json` or your personal `config.json` mentions `"tracker"`, so a personal narrowing to `github` also stops the background agent on a Jira or Linear machine. Inference attempts are counted per provider, so one unreachable tracker cannot use up another's five tries.
  - **`devflow tracker --status`** adds an `Effective:   jira (project)` line when the current repository selects a provider, and its `File:` line names the effective provider's conventions file, `~/.devflow/tracker/{provider}.md`. On GitHub it prints `Conventions: none (GitHub needs no learned conventions)` and `File: none`.
- **Compliance review follows the repository** ([#393](https://github.com/dean0x/devflow/issues/393)). A repository that declares `"compliance":["hipaa"]` in `.devflow/project.json` now gets a HIPAA review from `/code-review` and `/plan` on any machine, including one with compliance off. The lens takes its frameworks from the settings line: the union of your machine's, those the repository's `project.json` declares on its default branch (read from the local tracking copy, never the network) and those the checked-out branch declares. A branch can add a framework and never remove one, so a PR that deletes `"compliance":["hipaa"]` is still reviewed under HIPAA, and a repository file that cannot be read never lowers the lens. The reviewing agent loads the reference file for exactly those frameworks and no others. `/implement` and `/resolve` hand the same frameworks to their Code agents. Your machine's always-on compliance rule is never installed or changed by a repository.
- **`devflow init` warns before an older CLI downgrades the install** ([#406](https://github.com/dean0x/devflow/issues/406)). Running an older `npx devflow-kit@x init` over a newer install removed every skill, agent and command only the newer version ships, without a word. It still installs, but first says which version installed the machine and how to keep the newer assets (run `npx devflow-kit@latest init` instead).

### Changed

- **BREAKING — `.devflow/policy.json` is no longer read; the evidence policy lives only in `.devflow/project.json`** ([#394](https://github.com/dean0x/devflow/issues/394)). `project.json` (added in this same release, #392) is the one place the team states its evidence policy, so no release honours both files. devflow never parses `policy.json` now: where `project.json` has no `evidence` key, a committed `policy.json` — whatever it says, `standard` included — resolves the policy to `required` with the `invalid-file` warning, and a repository with neither file resolves as before. **Migration:** add the value to `.devflow/project.json` — `{"version":1,"evidencePolicy":"standard"}` becomes `{"version":1,"evidence":"standard"}` (and `"required"` likewise); add `"evidence"` to an existing `project.json` rather than replacing it. Keep `policy.json` until every teammate runs devflow 3.0 or later, then delete it: 3.0 never looks at it once `project.json` has `evidence`, while an older devflow reads only `policy.json`, so deleting it early drops those teammates to the default policy. `devflow compliance --status` prints the line to commit while the old file is there. The `.gitignore` block still carries `!.devflow/policy.json` and `uninstall` still keeps the file, so a team's committed copy is never dropped. `/implement`'s stop remedy for a team that wants the `standard` policy now names `project.json`.
- **BREAKING — one install location per machine: `--scope local` and `DEVFLOW_DIR` are gone, `CLAUDE_CONFIG_DIR` is honoured** ([#389](https://github.com/dean0x/devflow/issues/389)). Before: `devflow init --scope local` wrote `<repo>/.claude` and `<repo>/.devflow` while every hook and prompt read `~/.devflow`, so a project-local install never worked; `DEVFLOW_DIR` was honoured by the CLI and some hooks but ignored by others, so an exported value split an install from the code that read it; and devflow's own `CLAUDE_CODE_DIR` named a directory Claude Code never reads. After: `~/.devflow` is always the machine root — the CLI, the HUD, every hook, every prompt and the evidence resolver resolve `$HOME/.devflow` and nothing else — and the Claude Code directory is `$CLAUDE_CONFIG_DIR` when it is an absolute path, else `~/.claude`, the same directory Claude Code itself uses. `init --scope` is hidden: `--scope user` is exactly the no-flag install, and `--scope local` exits 1 before writing anything. The manifest keeps its `scope` field for downgrade safety, always writes `user`, and reads a legacy `local` or missing value with every feature intact.
  - **Migration.** If you run Claude Code with `CLAUDE_CONFIG_DIR` set, devflow now installs into that directory instead of `~/.claude`, and the install an earlier release left in `~/.claude` stays there, still loading for any Claude Code run without the variable. Remove it first: run `devflow uninstall` with `CLAUDE_CONFIG_DIR` unset, then `devflow init` with it set. If you set devflow's own `CLAUDE_CODE_DIR`, it is now ignored: remove it from your shell profile and set `CLAUDE_CONFIG_DIR` instead if you meant to move Claude Code's directory. An install an earlier release wrote to a `CLAUDE_CODE_DIR` directory stays there — remove it with `CLAUDE_CONFIG_DIR=<that directory> devflow uninstall`, then run `devflow init`. If you exported `DEVFLOW_DIR`, it is now ignored — re-run `devflow init` so the install lands in `~/.devflow`, then remove the old directory yourself. If a repo still carries a project-local install, run `devflow uninstall --scope local` from inside it: it removes that repo's `.claude` and `.devflow` install artifacts, keeps its project data, and never touches your home directory or your own `settings.json`. Outside a git repository, or in a repository rooted at your home directory (a dotfiles repo, whose `.claude` and `.devflow` are the machine-wide install), `uninstall --scope local` now exits 1 with "No legacy project-local install here" and removes nothing. A session started in a repository that still holds such an install says so once, pointing at `devflow uninstall --scope local`. `/code-review`'s language focuses and `/dynamic-profile` find Claude Code's directory by the same rule, so with `CLAUDE_CONFIG_DIR` set the language focuses run and the profile reads that directory's transcripts.
- **BREAKING — a `.devflow/config.json` that git tracks is ignored** ([#406](https://github.com/dean0x/devflow/issues/406)). The file holds your personal settings, and it is the one layer that may ask for `reviewPublication: "full"`, so a copy committed with `git add -f` let a contributor's branch lift a reviewer's local run past the team's publication ceiling. devflow now checks locally whether git tracks the file (`git ls-files --error-unmatch`, which reads the index without refreshing it); a tracked copy is read as absent, and the resolver says so on stderr. When git cannot answer, the file's keys fail closed. **Migration:** if your team committed `config.json` to share a tracker or a feature switch, move those keys into `.devflow/project.json`, then run `git rm --cached .devflow/config.json`; your local copy stays and becomes personal again.
- **The compliance skill and all six framework references are installed on every machine** ([#393](https://github.com/dean0x/devflow/issues/393)), so a repository can turn the review on by itself. The machine switch now owns only the always-on rule (installed and stamped with your frameworks when compliance is on) and the stamp on the skill, which names your frameworks or, with compliance off, none. `devflow compliance --disable` removes the rule and keeps the skill. `devflow compliance --status` no longer reports "artifact drift" from which reference files are installed — they all are — and still names any framework id in the manifest it does not know.
- **Tracker conventions move to one file per provider** ([#393](https://github.com/dean0x/devflow/issues/393)). The next `devflow init` moves `~/.devflow/tracker.md` to `~/.devflow/tracker/{provider}.md`, by the provider its frontmatter names, once and without overwriting anything; a file that names no provider stays where it is, with a warning. A provider change no longer moves conventions aside as `tracker.md.{previous}.bak`; existing `.bak` files are left alone as your content. `devflow tracker --status` on GitHub now counts 47 installed mechanics files, where it counted 24.

### Fixed

- **Memory and learning now stop outside git repositories** ([#390](https://github.com/dean0x/devflow/issues/390)). Before: starting Claude Code in `~`, Downloads or a folder of repos made the hooks create `.devflow/` and a `.gitignore` block there, even with every feature off, and a launch from `~` put project data inside `~/.devflow`. After: no hook creates `.devflow/` or edits `.gitignore` outside a git repository or in a repository rooted at your home directory (a dotfiles repo), and memory and learning capture stop there. The home-directory check compares real paths, so a symlinked home and macOS's `/var` → `/private/var` are recognised. Directories polluted by earlier versions are left as they are; delete their `.devflow/` and the devflow block in `.gitignore` by hand if you want them gone.
- **Linked worktrees share the main checkout's learning ledger** ([#390](https://github.com/dean0x/devflow/issues/390)). Before: a `git worktree add` or `claude --worktree` checkout kept its own ledger, which restarted at ADR-001, collided with main's numbers and hid main's decisions. After: in a linked worktree whose main checkout already has `.devflow/`, learning turns queue into the main checkout's ledger, the Learning agent works there, and commands read decisions from it. Working memory and feature knowledge stay per checkout. A worktree ledger that already exists is kept on disk; new turns go to the main one.
- **Learning is no longer silently paused in `feat+x` worktrees, and says so when it is paused** ([#390](https://github.com/dean0x/devflow/issues/390)). Before: a project path containing `+` (Claude Code's name for a `feat/x` worktree), a space or other punctuation suppressed the Learning agent without a word, and the queue filled up and was never processed. After: `+` is accepted, and any other path the directive cannot safely carry produces a fixed `--- LEARNING PAUSED ---` notice, which names no path and asks the model to tell you once.
- **Decisions and feature knowledge load from the repository root when a session starts in a subdirectory** ([#390](https://github.com/dean0x/devflow/issues/390)). Before: commands read `.devflow/` relative to the current directory, so `claude` started in `packages/app` loaded no decisions or knowledge, and a knowledge write-back created and committed `packages/app/.devflow/features`. After: decisions come from the main checkout's ledger (else the toplevel), and knowledge bases from the checkout's toplevel, each resolved with one git call.
- **Detached HEAD has defined behaviour** ([#390](https://github.com/dean0x/devflow/issues/390), [#382](https://github.com/dean0x/devflow/issues/382) P02). A knowledge write-back still does not commit on a detached HEAD, but the workflow now tells you which files it left uncommitted. The first compaction on a detached HEAD bootstraps working memory stamped `branch: (detached)`, and the session header reads `detached @ <short-sha>` instead of `on unknown`. Detached worktrees stay out of `/code-review` and `/resolve` auto-discovery, and your personal `.devflow/config.json` stays per worktree; both are now documented.

- **devflow no longer takes over your own status line** ([#391](https://github.com/dean0x/devflow/issues/391)). Any `statusLine` whose command contained `statusline.sh`, `hud.sh` or a `/devflow/` directory was treated as devflow's, so `init` replaced it, and `init --no-hud`, `hud --disable` and `uninstall` deleted it. That included `~/.claude/statusline.sh`, the Claude Code docs' own example. A `statusLine` is now devflow's only when its command ends in `/.devflow/scripts/hud.sh` or the older `/.devflow/scripts/statusline.sh`; every other one is left alone.
- **`ambient --enable` works when you have your own Stop hook** ([#391](https://github.com/dean0x/devflow/issues/391)). It worked out the devflow directory from the first Stop hook in `settings.json`, so with a Stop hook of your own listed first (a notification sound, say) it registered a hook path that did not exist and every prompt failed. It now always registers the hooks under `~/.devflow`, where `init` installs them, and re-points any ambient hook devflow registered under another directory. If you hit this, run `devflow ambient --enable` again.
- **Your own hooks survive `init`, the feature toggles and `uninstall`** ([#391](https://github.com/dean0x/devflow/issues/391)). Any hook whose command merely contained the name of a devflow hook — `preamble`, `capture-turn`, `memory-worker`, `session-start-context`, `ensure-proxy` and the rest — was treated as devflow's: `init`, `ambient`/`memory`/`proxy --enable`/`--disable` and `uninstall` deleted it along with every other hook in its matcher group, and `--enable` skipped registering devflow's real hook because it took yours for it. A hook is now devflow's only when its command ends in `/scripts/hooks/run-hook <name>`, or in a form an older release wrote (`/scripts/hooks/ambient-prompt.sh`, the v1 `/scripts/hooks/{stop-update-memory,session-start-memory,pre-compact-memory}.sh`), and removing one leaves the rest of its matcher group in place, in order.
- **`uninstall` keeps the project files your team shares, and never offers to delete `~/.devflow`** ([#391](https://github.com/dean0x/devflow/issues/391)). The prompt said it would remove "docs, memory, learning" from `.devflow/` in the current directory, then deleted the whole directory, including the git-tracked `features/`, `conventions.md` and `policy.json`, so uncommitted edits to them were lost. Run from a repository subdirectory it missed the repository's `.devflow/`; run from your home directory it offered `~/.devflow`, the install itself. It now acts on the `.devflow/` at the git root, lists what it will remove and what it keeps, and always keeps `features/`, `conventions.md`, `policy.json` and `project.json`. Outside a git repository, or in a repository rooted at your home directory, it skips the step. When the repository's `.devflow` is a symbolic link you made, a confirmed cleanup used to delete it; it now leaves both the link and its target alone and says why, and `--dry-run` says the same.
- **The deny list now actually blocks a downloaded script piped into a shell** ([#399](https://github.com/dean0x/devflow/issues/399)) — the nine piped entries devflow shipped through v2.5.0 (`curl` or `wget` piped to `bash` or `sh`, `fetch | sh`, `lynx -source | bash`, and three `base64` decodes piped to a shell) never matched anything. Claude Code splits a Bash command at `|`, `&&`, `||`, `;`, `|&`, `&` and newlines and checks every deny rule against each piece on its own ([permissions docs](https://code.claude.com/docs/en/permissions.md#compound-commands)), so a rule containing ` | ` has no piece it can match. They are replaced by nine exact denies for a shell reading its script from standard input: `bash`, `sh` or `zsh` on its own, with `-`, or with `-s` (so `curl … | bash -s -- --yes` is blocked too). These match the shell half of the pipeline. `bash script.sh`, `sh ./x.sh` and other shells run on a named file stay allowed; `bash -c` and `sh -c` were already denied by their own entries, and `zsh -c` now is too. Like every Bash rule, these match the command as written: `/bin/bash` invoked by path is not covered. Re-running `devflow init` or `devflow security --enable` drops the retired entries from your deny list. `devflow security --disable` and `devflow uninstall` now remove them from managed settings too; that removal used to key on the current template, so it would have left retired entries behind.
- **Running `devflow init` again with the same options no longer changes anything** ([#388](https://github.com/dean0x/devflow/issues/388)). A second run used to leave three differences: `~/.devflow/scripts/package.json` became executable, because the scripts step made the whole scripts directory executable rather than just the scripts it copied. `~/.claude/settings.json` had `permissions` moved above the Claude Code flag keys, because re-applying the flags pushed each flag key to the end; they now keep their places, and `devflow flags` benefits too. And a first non-interactive `init --no-ambient` recorded `devflow-ambient` as installed, which the next `init` then dropped. The ambient plugin is now installed only when ambient mode is on, first run included, as it already was on every other path.
- **A shadowed compliance skill follows `devflow compliance --set`** ([#393](https://github.com/dean0x/devflow/issues/393)). `devflow skills shadow compliance` copied the installed skill, whose framework sections were already filled in, so the shadow carried no placeholders and every later `--set` left the old frameworks in place. The compliance shadow is now seeded from the shipped template, as the compliance rule's shadow already was, and a later `--set` stamps the new frameworks.
- **An unreachable remote no longer lets a branch lower the evidence policy** ([#406](https://github.com/dean0x/devflow/issues/406)). When `gh` and `git ls-remote` both failed, the resolver could not name the default branch, so the working tree's own `project.json` governed and a branch that set `"evidence":"standard"` resolved `standard` while the default branch said `required`. It now reads the default branch's name from the clone's local `refs/remotes/origin/HEAD` and folds that branch's tracking copy in, as the offline path already did when `ls-remote` answered. A clone that never recorded `origin/HEAD` keeps the old behaviour — the working tree governs, flagged `remote-unavailable` — while an `origin/HEAD` whose branch name is unsafe or cannot be parsed resolves `required`, as does a git that does not answer.
- **`devflow init` writes nothing into your home directory when it is a git repository** ([#406](https://github.com/dean0x/devflow/issues/406)). In a dotfiles repository rooted at `~`, init treated the home directory as a project: it wrote `~/.devflow/config.json` into the machine root, a `~/.claudeignore`, and devflow's block into `~/.gitignore`. It now writes no per-repository file there, runs no per-project migration, and says why, the same rule the hooks already follow.
- **`devflow init` never rewrites a `.devflow/config.json` it cannot parse** ([#406](https://github.com/dean0x/devflow/issues/406)). A file with a syntax error read as empty, and the rewrite deleted every key you had written by hand, your tracker override among them; a duplicated key read as its last value where the resolvers read the file as malformed. init now judges the file with the resolvers' own strict parser and, when it is malformed or unreadable, leaves it byte for byte as it was and prints a warning naming why. A `config.json` that is a symbolic link is treated the same way: devflow reads it as unreadable, so none of its keys apply and settings fail closed, as for any unreadable `config.json`, and init leaves it untouched with a warning.
- **Hooks no longer create `.devflow/` in a subdirectory of a checkout** ([#406](https://github.com/dean0x/devflow/issues/406)). When `git rev-parse` failed from a subdirectory — a repository git calls of dubious ownership, or one above `GIT_CEILING_DIRECTORIES` — the hooks still saw the checkout's `.git` further up and scaffolded `.devflow/` and a `.gitignore` block in the subdirectory. A directory now counts as a project only when the `.git` entry is in it.
- **Plans, research, reviews and evidence files land at the repository root from any subdirectory** ([#406](https://github.com/dean0x/devflow/issues/406)). About thirty `.devflow/docs/` paths in `/plan`, `/research`, `/bug-analysis`, `/implement` (handoff and evidence files) and `/dynamic-plan`, `/dynamic-tickets` and `/dynamic-build` were relative to the session's directory, so a run started in `packages/app` scattered a second `.devflow/docs/` tree there that no later run found. Every one now resolves from the checkout's toplevel; file names are unchanged.
- **Working memory no longer loses a turn's prompt** ([#406](https://github.com/dean0x/devflow/issues/406)). Claude Code runs a Stop event's hooks in parallel, so the memory worker could read the queue after the prompt was appended and before the response was, find only your prompt, and delete the queue. It now leaves that queue for its next run, which takes the whole turn.
- **`~/.devflow/logs` stops growing** ([#406](https://github.com/dean0x/devflow/issues/406)). Hooks log into one folder per working directory and nothing removed them; one machine held 31,000. `devflow init` now keeps the 200 most recently written folders and removes the rest in one run — a 31,000-folder backlog in about seven seconds, with only a backlog beyond 100,000 folders left for the next init — and a hook that creates a new folder — the debug trace included — trims the oldest beyond 200, at most 50 at a time. Files at the top of the logs folder, such as `proxy.log`, and symbolic links are never removed.
- **`settings.json` writes are atomic and keep a symbolic link** ([#406](https://github.com/dean0x/devflow/issues/406)). `init`, `debug` and `uninstall` wrote `~/.claude/settings.json` in place while the other commands renamed a temporary file over it, which replaced a dotfiles-managed symbolic link with a plain file. Every write now renames a temporary file into place and, for a linked `settings.json`, writes the file the link points to. `devflow debug --enable` with `"env": []` in `settings.json` reported success and wrote nothing; it now exits 1 and leaves the file untouched.
- **Help and hints state what the switches do** ([#406](https://github.com/dean0x/devflow/issues/406)). `init --no-compliance` said it removed the compliance artifacts; it removes only the rule, and the skill and framework references stay installed. `memory|learning|knowledge --enable` say a repository can opt out. The `docs-framework` skill no longer sources a `docs-helpers.sh` that no install provides.
- **devflow never runs a repository's `core.fsmonitor` command** ([#409](https://github.com/dean0x/devflow/pull/409)). Git runs whatever command a repository's `core.fsmonitor` names on every index read — `ls-files`, `status`, `diff` — so a repository shipped with a crafted `.git/config` (a tarball, a zip, a shared drive) could run code as soon as a devflow hook or the HUD read its index. Every index read devflow ships now passes `-c core.fsmonitor=false`. The HUD keeps git's own built-in monitor (`core.fsmonitor=true`) for its status and diff reads, so large repositories stay fast; a hook path, an unset value or a config it cannot read keeps the override.
- **The HUD no longer shows a lone unstaged edit as staged** ([#409](https://github.com/dean0x/devflow/pull/409)). Trimming `git status --porcelain` removed the leading space of its first line, so a single unstaged change to a tracked file read as staged and the tree as clean. Only trailing whitespace is trimmed now.

### Tests

- **The unit suite can no longer write to your real install** ([#388](https://github.com/dean0x/devflow/issues/388)) — every test file now runs under its own temp `HOME` with `DEVFLOW_DIR`, `CLAUDE_CODE_DIR` and `CLAUDE_CONFIG_DIR` unset (`tests/setup/isolate-env.ts`), and it fails loudly if that `HOME` is ever the real one. Spawned CLIs and hooks get their env from a shared `sandboxEnv(home)` allowlist rather than a copy of `process.env`. A canary test proves that an exported `CLAUDE_CONFIG_DIR` / `DEVFLOW_DIR` stays empty while `init` runs, and a red probe proves that `CLAUDE_CONFIG_DIR` really does redirect writes when left in place, while `DEVFLOW_DIR` does not: devflow ignores it.
- **The memory-worker gate tests no longer fail on a loaded machine** ([#390](https://github.com/dean0x/devflow/issues/390)) — two `capture-hooks` tests checked a marker the stand-in `claude` touches, which the 2-second test watchdog could kill before it ran, and they ran inside the default 5-second test timeout, which a loaded machine exceeded. They now check the worker's own log, written before the test's synchronous run returns, under a timeout derived from the worker's watchdog and kill grace.
- **CI runs the shell-hook suites under macOS `/bin/bash` 3.2** — a new `macos-bash32-hooks` job puts `/bin/bash` first on `PATH` and refuses to run unless `bash --version` reports 3.2, so a bash-4-only construct in a hook fails in CI instead of on a Mac.
- **No prompt reads `.devflow/project.json` or `.devflow/config.json` itself** ([#392](https://github.com/dean0x/devflow/issues/392)) — `tests/guards/no-config-read.test.ts` scans every installed prompt (compiled commands, agents, the git references, skills and rules) for a read verb, a reading command or an input redirect aimed at either file, with red probes for each shape and negative controls for mentions that are not reads. There is no exemption: the Git agent takes its tracker settings from the settings line like every other prompt.
- **The retired policy file stays unparsed** ([#394](https://github.com/dean0x/devflow/issues/394)) — `tests/evidence-policy/resolver.test.ts` resolves a `policy.json` saying `standard`, `required` and invalid bytes to `required` at every source, proves the working-tree file is never opened (a FIFO in its place, which blocks any reader, never stalls the resolver), pins that a migrated `project.json` resolves the same with a `policy.json` beside it (which is never probed), and fails on any `parsePolicyBytes`, `POLICY_GRAMMAR_RE` or `serializePolicy` under `src/`, with a red probe.
- **A guard keeps the retired variables out** ([#389](https://github.com/dean0x/devflow/issues/389)) — `tests/guards/one-home.test.ts` fails on any whole-word `DEVFLOW_DIR` under `src/` or `dist/` other than the settings template's install-time `${DEVFLOW_DIR}` token (at the template and its one substitution site) and on any `CLAUDE_CODE_DIR`, with a seeded probe per spelling it claims to catch.
- **Install snapshots and an installed-hook matrix pin what devflow writes** ([#388](https://github.com/dean0x/devflow/issues/388)) — `tests/install-snapshot.test.ts` installs the built CLI into temp sandboxes for three configs (`--recommended`; `--tracker jira --compliance hipaa`; every `--no-*` switch) and compares normalised goldens: the HOME and repo walks with exec bits, `settings.json`, the manifest, what a second `init` changes, and what a non-interactive `uninstall` leaves behind. Every installed hook command also runs via `sh -c` in a repo root, a subdirectory, a linked worktree and a non-git directory, one test per cell, against `hook-matrix.txt`. A second `init` with the same argv must change nothing the snapshot records. The goldens record the hooks' real behaviour cell by cell, and a fix that changes a cell regenerates them in a fixture-only commit. Regenerate with `npm run test:golden:update -- install-snapshot`.
- **The compliance lens is pinned from the settings line to the reference an agent loads** ([#393](https://github.com/dean0x/devflow/issues/393)) — `tests/compliance-prompts.test.ts` checks that `/code-review` and `/plan` gate the lens on the settings line and pass the framework ids to the compliance Review and Design agents, that `/implement` and `/resolve` pass them to every implementing Code agent, and that no prompt, agent or skill lets installed files choose the frameworks, with a probe for each retired wording. `tests/compliance-e2e.test.ts` installs into a scratch home, declares `hipaa` in a scratch repository and checks that the installed resolver reports `COMPLIANCE=hipaa` while the machine's compliance rule stays absent on a compliance-off machine and byte-identical on a `gdpr` one.
- **Every CLI toggle's writes are fenced, and `init` is checked from every location** ([#406](https://github.com/dean0x/devflow/issues/406)) — `tests/write-set-fence.test.ts` runs every `--enable`, `--disable` and `--set` each command defines, plus the clearing and read-only actions beside them, against one sandbox installed by the built CLI, and fails on any path a run writes outside that action's declared set; a command or option with no row and no stated reason fails too. `tests/init-location-invariance.test.ts` runs `init` from a repository root, a subdirectory, a linked worktree, a non-git directory, a repository path with a space, a symlinked home and a home that is itself a repository, and requires the same machine install from each, with per-repository files only at the checkout's toplevel. Both counts are ratchet floors.
- **New guards** ([#406](https://github.com/dean0x/devflow/issues/406)) — `tests/guards/claude-dir.test.ts` fails on a prompt that reads a path under the home `.claude` directory instead of resolving `CLAUDE_CONFIG_DIR`; `tests/guards/docs-root.test.ts` fails on a relative `.devflow/docs` path in a compiled command; `tests/guards/settings-atomic-write.test.ts` holds every `settings.json` write to the one atomic helper; and `tests/guards/no-config-read.test.ts` now also scans the ambient charter and the directives hooks emit, and fails when `dist/` is older than its sources. Each has red probes.
- **A guard keeps shipped git index reads off `core.fsmonitor`** ([#409](https://github.com/dean0x/devflow/pull/409)) — `tests/guards/no-fsmonitor-index-read.test.ts` fails on any shipped `ls-files`, `status` or `diff` call without `-c core.fsmonitor=false`.

---

## [2.5.0] - 2026-09-27

### Added

- **Pick your issue tracker: GitHub, Jira, or Linear** — before: every traceability path in devflow assumed GitHub. An issue reference was a bare `#123`, the only mechanics that existed spoke `gh`, and a team whose issues live in Jira or Linear had no way to say so; the provider-shaped hole the Phase-2 refactor opened had exactly one occupant. After: the provider is a selection — `manifest.features.tracker = { provider }` over `github | jira | linear`, defaulting to `github`, machine-wide rather than per-project (like `proxy` and `compliance`). Choose it at `devflow init`, non-interactively with `devflow init --tracker <id>`, or afterwards with `devflow tracker --set <id>`; inspect it with `devflow tracker --status`, which also reports whether conventions have been learned yet and where the file lives. The wizard asks only where the question can be answered: Advanced always, Recommended only when you actually reached the Setup-mode prompt interactively, and never on `--recommended` or a non-TTY run — so both promptless contracts are preserved, and passing `--tracker` suppresses the question on either path. There is no `--no-tracker`: `--tracker github` is the off switch, because a flag whose only meaning is "⇒ github" is a second spelling of a value that already exists. The ID is matched byte-exactly against the registry — `JIRA`, `jira ` and `jira-cloud` are **rejected with an error, never repaired** — so a typo cannot quietly select a tracker you did not name, and the validated token selects a hardcoded path prefix from a static map instead of ever being concatenated into a path. A malformed value already sitting in the manifest self-heals to `github` silently and is deliberately kept out of the manifest's hard-null set, so every pre-tracker install still reads as a prior install rather than as no install at all. Changing the provider moves any conventions file inferred for the old one aside as `tracker.md.{previous}.bak` and re-arms inference; `--reset` collapses the selection to `github` and still fires that rename, because the prior provider is a real transition even when the reset makes the new one the default. **Existing installs and every GitHub user see nothing change** — no prompt, no new file, no altered byte, and under provider `github` the new session-start gate performs **zero** subprocess invocations.

- **A background agent learns your tracker's conventions once, silently** — before: nothing in devflow knew a project key, an issue-type vocabulary, a required-field set or a workflow's transition names, and there was no place to put them. After: on a non-GitHub provider, Section 3 of the `session-start-context` hook emits a silent `--- TRACKER SETUP ---` directive that spawns the new **Tracker agent** (the 17th agent, `sonnet`) in the background. It is never narrated, never a question, and never spawned from a command — it has no workflow roster row at all. The agent claims `~/.devflow/.tracker.processing`, probes what the connected tracker can actually do **by capability description rather than by tool name** (published tool rosters disagree across vendors and versions, so a name-matched probe reports "missing" for a capability that is present under another spelling), infers repository conventions from the bounded history scan it loads out of the `devflow:git` skill rather than restating it, and writes `~/.devflow/tracker.md` **exactly once or not at all** — create-exclusive, mode `0600`, gated on the secret scrubber through a single `&&` chain so a scrub failure writes nothing, with a `# UNRESOLVED:` sentinel on every line it could not establish and a `## Dedup Strategy` section recording what the probe observed. A partial or defaults-only file would be worse than no file, because the file's existence is the signal that setup is done. The gate in front of it is cheapest-first and bounded in four independent ways: a zero-byte `.tracker.enabled` sentinel plus the absence of `tracker.md` (two shell builtins — the reason GitHub costs nothing), an attempt cap of five counted in `.tracker.attempts` and incremented when the directive is *emitted* rather than when the agent finishes (a crashed agent still burns an attempt), a `source` restricted to `startup` and `clear` so no agent is spawned into a session already mid-flight, a 600-second claim-file freshness check, and a **positive** `jira|linear` allowlist that runs before any interpolation. `devflow init` and `devflow tracker --set` reset the attempt counter; `devflow tracker --status` is read-only and resets nothing.

- **The Git agent resolves the tracker provider once per spawn, and refuses a stale configuration** — before: no single place resolved a provider, so a provider token would have had to be threaded through roughly thirty filename-composition sinks. After: the agent's preamble resolves it once, and **not** by taking the first rung that answers — rung 1 narrows rung 2 and cannot be evaluated without it, so both are read before anything is decided. (1) the `tracker` key in the project's `.devflow/config.json`, which **narrows only**: it admits `github` or the manifest's own provider and nothing else, and any other value is `TRACEABILITY: DEGRADED (tracker configuration mismatch (repository override))` with no tracker call. (2) `manifest.features.tracker.provider`. (3) `github`. The repository's own **issue-reference grammar** is not a rung: it narrows what is already resolved and never selects. The remote, the hosting platform and the PR host are *not* signals either — devflow itself keeps PR hosting on GitHub while a team's tracker is Jira, so a rule reading the remote would disable the feature for exactly the users it exists for. The deciding signal is named on the status line. And the reader half refuses rather than guesses: `tracker.md` whose frontmatter `provider:` disagrees with the resolved provider produces `TRACEABILITY: DEGRADED (tracker configuration mismatch)` and **no tracker call**, which covers every path init cannot see — an uninstall then reinstall, a hand edit, a dotfile-repo sync. On a non-GitHub provider a `- **Tracker**: {provider} ({winning source})` line joins `- **Conventions**:` in the Traceability block; **the GitHub path emits no tracker status line at all**, which the `tests/fixtures/golden/github-status-lines.txt` corpus is what asserts.

- **`redact-secrets.cjs --emit` — the D11 scrub gate for sinks with no shell boundary** — before: the scrub was expressed as a `&&` chain, which works for a file sink and cannot exist inside a tool call. At a tool-call sink the rule degraded to an instruction, and an instruction is not a gate. After: `--emit` scrubs its input **twice** and prints a framed result on stdout — `D11-OK <nonce> <sha256> <bytes> <n> [type:count,…]` on line 1, the scrubbed body from line 2 — where the second pass returning zero findings **is** the gate, and the nonce is 32 hex characters generated per invocation and required, because composed bodies carry untrusted issue text and an unframed `D11-OK` literal is forgeable by anyone who can write an issue comment. Every non-zero path prints `D11-FAIL <reason>` with an **empty body** — no path, no secret, no partial content — and the no-body property belongs to the result type rather than to a caller remembering to suppress it. A new exit code `5` distinguishes "the gate refused" from a usage error, an unreadable input or an internal fault. The consumer's obligation is mechanical too: compare the received body's byte length against `<bytes>` before posting, and on mismatch **do not post**. That check exists because a Bash result is clipped at a per-machine character limit with its middle elided, so the framing line and the body's tail both survive a truncation — and a bare "is the framing line there?" gate would pass over a body with a hole in it.

- **A provider-independent tool-call contract for tracker I/O** — `src/assets/mds/tracker/_mcp.mds` states, once, the rules every MCP-backed provider's mechanics must follow: a seventeen-row capability table mapping each capability to what happens when it is unreachable (only *identify current user* posts anyway, reporting that dedup was unavailable); no HTTP fallback of any kind — no `curl`, no `wget`, no credential read from the environment, no substituted CLI; scrub-before-render, where the only permitted wrapper is a pure structural one whose concatenated text equals the scrubbed bytes, so no re-encoding, chunking, summarising or reflowing can reintroduce what the scrub removed; structured reads whose **shape** is trusted and whose **values** are not; and a one-directional load chain in which this contract wins on any conflict. It names neither provider and not the transport acronym, stating its rules in terms of capabilities instead — which is the same capability-first doctrine it imposes on its readers, applied to its own prose. It is generated to `references/tracker/_mcp.md` only once a provider module that needs it is registered.

- **Jira tracker mechanics — the first provider to reach its tracker through tool calls** — before: the provider slot existed and had one occupant. A team on Jira could select `jira`, and every tracker operation then degraded with `tracker mechanics unavailable`, because no mechanics existed for it. After: eleven generated references under `references/tracker/jira/` — one per tracker operation, the same operation set GitHub has, read from one shared roster so a provider cannot silently acquire or lose an operation. Every call goes through a tool the session already exposes, selected **by capability description rather than by tool name**; there is no `curl`, no `wget`, no credential read and no substituted CLI anywhere in the tree, and a capability that is absent degrades with that capability named rather than being improvised around. Jira's own facts are stated and GitHub's are conspicuously absent: the body cap is `32767`, backpressure is `Retry-After` honoured verbatim with a STOP on 429 and **no pre-emptive rung at all** — Jira publishes no remaining-request count, so a threshold keyed on one would never fire and would read as coverage while providing none. A batch fetch is **one** filtered query (`key in (…)` with a result bound), never fifty sequential ones, and a guard forbids both the tool-name and the capability-name spellings of a per-item fetch inside that reference, because the second is what this project's own capability-first doctrine steers an author towards writing. Dedup climbs a four-rung ladder — an invisible entity property, then editing the existing comment in place, then a first-line marker filtered to comments this account authored, then posting with a warning that a duplicate is possible — and the marker is **the comment's first line and nothing else**: Jira comments have no HTML-comment node, so a marker at line 5 is somebody quoting you, and a substring search over the whole comment is precisely how a quoter would acquire the power to silence a release note. Markers are namespaced per comment kind (`devflow:shipped`, `devflow:wave`, `devflow:traceability`), each owned by exactly one operation, because one global marker would make the three kinds suppress each other. Where an operation checks markers inside a bounded loop the cost is stated as a **product** rather than a per-call bound — fifty issues by two pages is a hundred calls, reported as truncated past that — alongside the cheaper shape that avoids the loop entirely. A design artifact that GitHub posts as a collapsed `<details>` block becomes a **pointer sentence**, since Atlassian's document format has no collapsed-block analogue and no official converter; on truncation the marker and the status lines are what survive and the untrusted middle is what gets cut. Jira absent or denied still cuts the branch and opens the PR, records `Tracked (pending)` with the reason, and **never falls back to creating a GitHub issue** — a different tracker is not a degraded version of the one you chose. **GitHub users see nothing change:** the GitHub path's own per-spawn cost is unmoved, the tool-call contract is billed at zero there because no GitHub mechanics file loads it, and the frozen status-line fixture is still byte-identical to its original capture.

- **Linear tracker mechanics — shipped at rank 4, and honest about it** — before: `linear` was a selectable provider with no mechanics behind it, so every tracker operation degraded with `tracker mechanics unavailable`. After: eleven generated references under `references/tracker/linear/`, the same operation set the other two providers have, from the same shared roster. An issue reference is a team key (`TEAM-123`) **or** an internal id, each matched against its own separately anchored pattern after upper-casing — separately, because one pattern wrapping an alternation anchors the left half at the start and the right half at the end, and `1; id` walks through the middle of that. A batch fetch is **one** filtered query with a page bound, never fifty sequential ones. Backpressure is an HTTP **400 carrying `RATELIMITED`**, not a 429, and it arrives as error text rather than a status line — so the mechanics name the code, the token and the text form, because the generic rule for a 4xx is "degrade this item and continue", which would keep the fan-out running straight into the window the rule exists to stop. **Where Linear differs from its sibling is what devflow cannot do, and it says so instead of pretending otherwise.** On a stock Linear workspace devflow cannot ask the tracker which account it is, and the attachment upload takes bytes rather than a URL, so three of the four dedup rungs are unreachable and devflow lands on the fourth: it **posts a back-link with a warning** rather than suppressing one it cannot verify. Every run emits `TRACEABILITY: DEGRADED (dedup unavailable — duplicate possible)`, and each comment's first line carries the marker plus the devflow project URL — the line binding defeats somebody quoting your comment, the URL defeats a coincidence, and together they are the only evidence available when there is no author to filter on. A missing release back-link is worse than a second one you were told about. The one place the opposite rule wins is a wave report, where a scan that ran out of pages says the evidence exists and was not read, and a duplicate wave report leaves the next run unable to tell which is authoritative — so that one fails closed and posts nothing. A design artifact becomes a **pointer sentence**, as on Jira; Linear absent or denied still cuts the branch, opens the PR and records `Tracked (pending)` with the reason, and **never falls back to creating a GitHub issue**.

- **Linear's borrowed limits are written down rather than presented as measurements** — the comment-body cap devflow uses for Linear is `32767`, which is **Jira's documented cap adopted as the conservative choice**; Linear publishes no cap that any of this work measured. That, and the rank-4 dedup reality above, are recorded as `## Known Unknowns` in the Linear mechanics module and surfaced for users in `docs/cli-reference.md`, with [issue #343](https://github.com/dean0x/devflow/issues/343) as the owner and the artifact — it names the two files the borrowed values live in, so a measurement lands in one change instead of being hunted for. Borrowed too generously, a long post is rejected at the tracker and degrades with a reason; borrowed too strictly, a body that would have fit is truncated with a pointer to the local artifact. Nothing is lost silently either way.

- **The tracker operations no longer describe themselves as GitHub operations** — before: the Git agent's always-loaded operation table read "Fetch GitHub issue", "Fetch multiple GitHub issues" and "Create or enrich a GitHub issue", and its shipped-issue back-link required every issue reference to be **digits only**. The first was wrong for two of three providers; the second was a live defect — under Jira or Linear every `PROJ-1` was dropped by a gate that ran before any provider mechanics were consulted, which made the operation unreachable. After: the table and the two operation descriptions that duplicate it say "tracker issue", and the entry gate defers to the resolved provider's own anchored reference grammar, with GitHub's `#123` form moved into the GitHub mechanics beside the same drop rule. **The gate is relocated, not relaxed** — the operation always loads its provider's mechanics, and a missing mechanics file already means no tracker call at all. GitHub literals that are not tracker facts stayed put: releases and pull-request review threads name GitHub because both stay there whichever tracker you choose. The always-loaded prompt came out **25 characters shorter and one line shorter**, so every per-spawn budget gained headroom while gaining a provider.
- **Devflow installs only what your selection uses** (#350) — before: every skill from every plugin was installed regardless of which plugins you picked, and every tracker provider's mechanics shipped to every machine: a GitHub-only user carried Jira's and Linear's reference files, the tool-call contract and the Tracker agent, and a Go project carried the React skill. After: each plugin hand-declares in a `requires:` field the skills it uses but does not own, and the install set is the closure of `skills ∪ requires` over the plugins you selected — the default (non-optional) plugin set installs **32 of the 40** plugin-owned skills, the eight left out being exactly the language skills of the optional language plugins. A bidirectional closure guard holds every `requires` entry against what that plugin's commands, agents and skill bodies actually name, in both directions, so an entry cannot be added speculatively and a skill cannot be used without being declared; the single reference no literal can resolve — the Review agent's focus-templated one — is a classified exception rather than an unexplained gap. The tracker bundle is scoped the same way: the installer overlays the provider-independent generated references (the PR-host mechanics and the cross-cutting documents) plus the `{github} ∪ {selected provider}` tracker mechanics — **24 files for `github`, 36 for `jira`/`linear`**, nine of them the PR-host mechanics every install carries — and `references/tracker/_mcp.md` and the Tracker agent file land **only** for `jira`/`linear`. The build still compiles every provider, so the tarball is unchanged and switching providers needs no rebuild. Section 3 of `session-start-context` stays installed for everyone and is gated at runtime, because a hook removed from `settings.json` is a hook a re-install has to remember to put back.

- **An evidence policy the team commits: `.devflow/policy.json`** (#370, #371) — before: how much traceability a change needed depended on whether the compliance skill happened to be installed on the machine running devflow, so two teammates on one repository could hold the same change to different standards, and nothing a team committed could settle it. After: `EVIDENCE_POLICY` is `standard` or `required`, resolved once per run by `resolve-evidence-policy.cjs` from `.devflow/policy.json` as committed on the repository's **default branch** — `{"version":1,"evidencePolicy":"required"}`, exactly those two keys, at most 4 KiB. The stricter value always wins: local sources — enabled compliance, the worktree's own copy — can raise the policy and never lower it, a branch that commits a weaker file is still judged by the default branch's copy and shows a `pr-changes-policy` warning, and an invalid file or a resolver that cannot answer resolves to `required`. Offline, the local copies are read and the result is flagged `remote-unavailable`. With no committed file the policy is `standard`, or `required` on a machine with compliance enabled at any framework count, zero included. Operations never see the policy itself, only three inputs the resolver alone derives from it: `ISSUE_REQUIRED`, `APPLY_CONVENTIONS` and `REQUIRE_NON_AUTHOR_APPROVAL`. Under `required`, `/plan` creates or enriches a tracker issue; `/implement` without a linked ticket, or without a test plan, asks before any code is written and either records a self-attested exception under `## Evidence Exceptions` in the PR body or stops; naming conventions are learned once into `.devflow/conventions.md` and applied to branch names and PR titles; `/resolve` replies to external review threads, resolves the ones it verifiably fixed and checks merge readiness; `/release` gates on the trace map; `/dynamic-tickets` files issues; and `reviewPublication: off` still posts the counts-only stub. `/code-review` and `/bug-analysis` carry no ticket gate under either policy. `devflow compliance --status` prints the resolved policy and where it came from, and `--enable`/`--set` print a `policy.json` for you to commit — **the CLI never writes the file**.

- **Test-plan evidence on every pull request devflow opens** (#372, #375) — before: a PR said what was tested only in prose, with nothing but the writing agent's word behind it. After: `/plan` and `/dynamic-plan` write the test plan as TP lines — `- [ ] TP-1 (AC-1) {scenario} — method:ci [files: src/upload/**]` — where `method` is `ci`, `local` or `manual` and the scenario is plain words with no `#`, `@`, `/`, `<`, `>`, brackets or backticks, because it lands in a PR body where a closing keyword or a mention would act. `/implement` checks the lines before any code is written, writing them from the stated acceptance criteria when a plan has none, and the PR body carries them in a block between `<!-- devflow:test-plan -->` markers — on `/implement`, `/code-review`, `/bug-analysis` and wave PRs alike. The Test agent records a claim per line — `PASS`, `FAIL` or `SKIP` at a commit — and only the evidence scripts (`pr-evidence.cjs` and `verify-evidence.cjs`), never a prompt, turn a claim into one of six states — `VERIFIED-CI`, `ATTESTED-LOCAL`, `UNVERIFIED`, `STALE`, `FAILED` or `INDETERMINATE` — by checking commit ancestry, the diff since the claim and the CI runs at that exact commit. Only the first two count as verified, and the block ticks exactly those lines. A new Git operation, `update-pr-evidence`, re-derives every state at the PR's head, rewrites only the marked block and posts an append-only evidence comment keyed to that head: a counts-only **STUB** unless `reviewPublication` is `full`, which adds the scenario table with links to the CI runs and falls back to the STUB above 55,000 characters. `/implement`, `/resolve` — after re-verifying stale lines with one Test agent, when its run pushed — and the wave PR all refresh it. Merge readiness reads the same evidence: READY needs every line verified, or no lines and a recorded `test-plan` exception, and under `required` a trusted non-author approval as well. Who counts as trusted is one shared reference, `trust-rule.md`: a review thread carrying a devflow marker is hidden only when its author is the viewer, or an owner, member or collaborator with write or admin permission.

- **Release traceability: every commit since the last release, mapped to its issue** (#374) — before: `/release` found the last release with `git describe`, which a local marker tag could win, and nothing showed which shipped commits carried no issue reference. After: `release-trace.cjs`, an offline script, picks the highest merged `vX.Y.Z` or `X.Y.Z` tag — marker and prerelease tags never win — and sorts up to 500 first-parent commits since it into traced, exempt (a release, revert or bot commit) and untraced. `/release` takes the last release from it under either policy, and `--dry-run` shows the traced, untraced and exempt arms without asking anything or writing a checkpoint. Under `required`, untraced commits or unknown coverage get one question before the confirm — record self-attested exceptions, or halt — and the recorded exceptions, with every exempt commit, are appended to the release notes as `## Traceability exceptions`, which the notes size cap never drops. A new Git operation, `associate-release`, then adds each shipped issue to a GitHub milestone, a Jira fixVersion or a Linear label named `v{version}` — adding, never replacing, and never blocking the release. Jira and Linear evidence gathering always ends `PARTIAL`, which warns and does not stop.

- **Wave pull requests carry their tickets' evidence, and each ticket gets its own issue** (#375, #376) — before: a wave handed its tracking issue to every ticket, so a whole wave's work traced to one issue, and its tickets branched from `HEAD` rather than from the integration branch. After: under `required`, `/dynamic-tickets` files the tracking issue and then one issue per ticket, in dependency order, one at a time, at most 50, each issue's `**Depends on:**` line rewritten to the references its dependencies were filed as, and writes a shape-checked `**Issue:**` line into each ticket file. Each ticket is built against its own issue and branches from the integration branch, and `/dynamic-build` stops a ticket that has no issue while one is required. After an explicit "open" — a headless run counts as no — a wave opens one PR from `wave/<slug>` carrying a leading `Refs` line for the tracking issue (never `Closes`, and never a second one), a `Closes` or `Refs` line per ticket, a checked `## Wave Evidence` table and the test-plan block; under `required` it is blocked while a merged ticket lacks a usable test plan or an issue link. Once the PR is open, one Test agent claims the wave's TP lines on the integration branch and `update-pr-evidence` refreshes the block and posts the evidence comment; a failure there is reported as `TRACEABILITY: DEGRADED` and never blocks.

### Changed

- **`devflow uninstall` can now ask before clearing `~/.devflow`, where a Jira or Linear user previously got a silent sweep** — this is the one accepted user-visible regression in the tracker work, and it follows from classifying `~/.devflow/tracker.md` as **your content** rather than as an install artifact. Before: a user-scope interactive uninstall for someone with no other user content in `~/.devflow` resolved to an artifacts-only sweep and removed the directory's devflow files without asking. After: a user who has selected Jira or Linear has a `tracker.md`, and a `userContent` entry flips that same interactive uninstall to a confirm prompt — so an inferred conventions file, which is hand-editable and represents real setup effort, is never deleted without a question. `.tracker.enabled`, `.tracker.attempts` and `.tracker.processing` remain install artifacts and are swept normally; the two lists stay disjoint. **GitHub users are unaffected**: no `tracker.md` is ever written for them, so the prompt cannot appear. The classification is deliberately conditional. The precedent it copies is the `agent-models.json` reclassification, where *"silently"* was the load-bearing word: stale per-agent overrides re-applied silently, so they were demoted to an install artifact. A stale `tracker.md` is safe to preserve only because the provider-mismatch guard removes the silence — a file whose frontmatter `provider:` disagrees with the resolved provider produces `TRACEABILITY: DEGRADED (tracker configuration mismatch)` and no tracker call. **Reversal condition, recorded:** if that guard is ever dropped, descoped or softened, `tracker.md` is reclassified back to an install artifact **in the same change**, because otherwise a silently-authoritative stale file survives an uninstall.

- **The Git agent's GitHub mechanics now live in generated skill references** — before: `git.md` was 65,677 characters re-sent on every Git spawn, roughly 9,400 of them GitHub-specific mechanics (`gh` invocations, header names, rate-limit thresholds) interleaved with the provider-independent contract — each operation's `**Input:**`, `**Output:**` template and `**Degradation (D4):**` clause. There was no single place a tracker provider was resolved, so a provider token would have had to be threaded through roughly thirty filename-composition sinks. After: this split alone brought the compiled agent to 58,100 characters — the PR-host split (below) cuts it further, under a single `BUDGET_GIT_MD` ceiling (the byte-budget entry carries the figures). A ≤36-line provider-resolution preamble resolves the provider **once per spawn** and states the **one** load instruction that composes a mechanics path; thirteen generated references carried what moved at the time — ten per-operation GitHub files under `references/tracker/github/`, plus `learn-conventions.md`, `publication-gate.md` and `decision-markers.md` (a GitHub install now carries 24 generated references once the PR-host set is counted; see the entry above). Every move is byte-identical unless it is one of 63 named, individually justified exemptions, and a containment oracle compares the pre-split tree against the post-split one line by line to prove it — over the whole branch diff, 150 of the 160 content lines the golden lost are byte-present elsewhere in the loadable set and the remaining 10 fall inside a named exemption range, with none unaccounted. Zero user-visible change: `Tracked = #{n}`, `Depends on: #{n}`, `42-jwt-auth.{ts}.md` and `issue: 42` all render exactly as before. This entry is an internal refactor — it adds no new prompt and no new file to any user's project tree.

- **The D4 and D11 cross-cutting contracts are provider-independent in fact, not only in claim** — before: the always-loaded degradation contract named `gh` as the thing that can be unauthenticated and stated GitHub's own rate-limit signals (a 403/429 body, `X-RateLimit-Remaining < 10`, the `< 50` backpressure rung) in the same sentences as the provider-independent STOP/THROTTLED rules; the comment-sink scrub said it applied to bodies posted "to GitHub". Two authorities on the redaction path. After: the invariants stay inline and unchanged — the scrub is still unconditional, still fail-closed, still `&&` and never a pipeline, and the scrubber invocation itself is never made loadable — while the cross-cutting blocks themselves name no provider. D11's shell recipe now posts through a `<the resolved provider's post command>` placeholder that the operation's own generated reference resolves. D4's GitHub-specific detail — the 403/429 rate-limit body, the `X-RateLimit-Remaining < 10` STOP threshold and the `< 50` backpressure rung — left the cross-cutting block entirely and is *explained* once, in the GitHub reference of `backlink-shipped-issues`, the operation that owns the fan-out. It is not *stated* only there, and deliberately so: `skills/git/SKILL.md` is preloaded on every Git spawn and keeps the `< 10` STOP threshold, which is the mitigation that makes the move safe, and each fan-out operation's own `**Degradation (D4):**` clause still names the signal it acts on inline beside the `THROTTLED` report it triggers — in the agent and in the generated references alike. A threshold an agent must recognise before it acts is worth restating at the point of use; a header name, a status code and a shell command are not.

- **`skills/git/SKILL.md` no longer contradicts the agent it is preloaded with** — before: 9,205 characters preloaded on every Git spawn, carrying two live safety contradictions — `if [ "$REMAINING" -lt 10 ]; then sleep 60; fi`, which tells the agent to wait out exactly the secondary rate limit D4 tells it to STOP for (waiting extends the provider's penalty window), and `gh release create … --notes "$NOTES"`, an inline-body recipe where the release operation mandates `--notes-file` after a scrub whose failure is a hard stop. Both were invisible to every guard. After: 6,581 characters, both contradictions removed, and the inline-body guard widened to see `gh release … --notes` and rescoped to the skill files. Three `sleep 60` sites in all — the third in `references/github-api.md` — are gone.

- **Every shipped recipe that posts a body posts the scrubber's output** — before: sixteen recipes across `references/github-api.md`, `references/patterns.md`, the generated tracker references and the review-methodology skill built a body inline — `--body "$(cat <<'EOF' …)"`, `-f body="$BODY"`, `--notes "$changelog"`, `--notes-file CHANGELOG.md` — so the text reached GitHub without passing `redact-secrets.cjs` at all, in the same files that tell an agent the scrub is unconditional. After: each one composes to `$DEVFLOW_BODY_RAW` (release notes to `$DEVFLOW_NOTES_RAW`, or `CHANGELOG.md` read as raw input), runs the scrubber, and posts the scrubbed file through `--body-file` / `-F body=@` / `--notes-file`, chained with `&&` so a non-zero scrubber exit means the post does not happen. The tech-debt archive closes its predecessor with **no comment body**: before, it closed with a `--comment` placeholder reading `(see linked issue)` and then posted the real number in a second comment; after, it creates the successor first and posts one scrubbed archive comment carrying that number, so the close is a close. Reviews write reports and only the Git agent publishes — the review-methodology skill's own comment-creation recipe is replaced by a pointer to `post-review-summary`, where the repo-visibility gate (D10) and the comment-sink scrub (D11) already live, so there is one publication path instead of two. The inline-body guard that polices this folds shell line-continuations before matching (a `--body` four lines below its `gh` verb is one command, not four lines), names its five posting shapes separately so each is proven live by its own known-bad probe, and scans **every installed agent, command, rule and skill** rather than the Git agent's own neighbourhood; the pre-split baseline tree is kept as a permanent known-bad corpus so the widening is proven against text that really did post unscrubbed bodies. Two `gh … --json number` flags that neither `gh issue create` nor `gh pr create` accepts are replaced by deriving the number from the URL each command prints. Every recipe renders the same text it always did; what changes is what reaches the tracker when a body carries a secret — before, a shipped recipe posted it, and after, the post does not happen (#340, #341).

- **The installer converges the generated references rather than merging into them** — before: nothing installed generated skill references, because none existed. After: `devflow init` overlays them onto the installed `devflow:git` skill directory with a **converge-not-merge** contract — a shadow-supplied file under `references/tracker/**` that the build manifest does not name is removed, and a shadowed `devflow:git` still receives the canonical GitHub references. The swap is **atomic per unit**: each provider directory (and the flat cross-cutting set) is built under a `.tmp` sibling and promoted by rename, so a per-file failure aborts that unit and leaves the previously installed files byte-unchanged instead of promoting a partial tree. Two new install-time failure modes come with it, both reported rather than silent: a unit that could not be refreshed is named in the install summary (`Could not refresh the generated references for "{provider}" …`), and a **declared reference missing from the build** fails loudly with a `npm run build:mds` hint rather than installing an agent instructed to read a file that is not there.

- **The command layer speaks one issue-reference vocabulary** — before: five command hosts each carried their own inline `#N` parsing rule, and the design-artifact naming convention used a `{issue}` placeholder. After: one partial, `_partials/_tracker.mds`, states the grammar and the capture contract once and is imported by `plan`, `implement`, `debug`, `dynamic-build` and `dynamic-plan`; the placeholder vocabulary is `{ISSUE_REF}` (the rendered reference) and `{ISSUE_ID}` (the filesystem-safe form), each site also stating its GitHub rendering so the rendered bytes are pinned. `ISSUE_NUMBER` is kept at all fourteen Code-agent spawn sites. Commands no longer restate a dedup marker literal — the operation owns its marker.

- **Byte budgets for the Git spawn collapse to one ceiling, and the loaded-set rows drop with the PR-host split (#326)** — before: the git.md gate was two phase-named constants — a whole-file ceiling and a smaller non-preamble base, kept apart so a Phase-3 preamble revision could be read as a delta from an unraised number — a pairing the Phase-3 refactor introduced and never collapsed, because the file's measured size never dropped far enough below the base to make one constant sufficient. Alongside it, `chars(skills/git/SKILL.md) ≤ 6,600`, and the worst-case tracker spawn's loaded set priced **per provider**, because a provider that loads the tool-call contract must not bill users who never receive it: `≤ 80,200` characters on the GitHub path, `≤ 89,500` under Jira, `≤ 91,700` under Linear. Each of the three was re-baselined once, under explicit authorisation, against the shipped per-operation split. After: the PR-host split cleared enough headroom to collapse the pair into one `chars(dist/agents/git.md) ≤ BUDGET_GIT_MD` ceiling, asserted directly against the whole compiled file — the now-pointless non-preamble companion assertion, and the preamble-chars constant it subtracted, are retired along with the pair they existed to distinguish. The agent is 44,163 characters (824 lines) today, under a ceiling of 44,243. The three per-provider loaded-set ceilings are each re-baselined **down**: `≤ 64,994` on the GitHub path (was 80,200), `≤ 75,344` under Jira (was 89,500), `≤ 75,940` under Linear (was 91,700). A fourth row, `BUDGET_LOADED_SET_PR_HOST` (`≤ 58,306`), prices a spawn that runs one of the nine operations whose mechanics live under `references/pr/`, gated the same way the per-provider rows are; the same maximum with `references/github-api.md` additionally charged is recorded, not gated, because `fetch-review-threads` and `resolve-review-threads` loaded that file long before this split, which moved only the line that names it: charging it would make the row measure a file this work never wrote, and would bury the `pr/` bodies the row exists to measure. A written-exclusion test proves the unexcluded figure would not fit under the gated ceiling. What each row sums is the one-spawn hop closure described below (#376), and every row that carries git.md sits at its measured size plus 80 characters. Every ceiling may be lowered and never raised; each value above replaced a higher one.

- **`tests/fixtures/golden/github-status-lines.txt` is frozen from its fifth capture** — the fixture samples prompt-internal process steps, which is precisely the text this refactor relocates, so a re-capture is what a relocation of that text costs. The first followed the D4 invariant/detector cut, which split two of its sampled sentences, so preserving the fixture and making the split were mutually exclusive. The second followed the review-wave condensing of the `**Mechanics:**` pointer lines it samples, and moved only the two byte-count lines that shift when the agent is regenerated. The third followed the per-operation retarget, which moved nine of the twenty-four git-side samples out of `dist/agents/git.md` into generated references. The fourth followed the release-evidence gather rewording, which changed the two lines that extract and gate candidate references (#368). The fifth followed the `check-ci-status` classifier fix, which changed the three lines that fetch and classify checks (#372, #352). Each is a single fixture-only commit under its own explicit authorisation, and each authorisation is spent on the capture it covers — a sixth needs its own. The four user-visible byte-identity claims have their own assertions and are untouched.

- **The Git agent is now compiled from an MDS generator host** — before: `src/assets/agents/git.md` was a hand-authored file the installer copied verbatim; the build owned command files only. After: `src/assets/agents/git.mds` declares `output-dir: dist/agents` in a leading steering block and compiles to `dist/agents/git.md`, which was byte-identical to the hand-authored file it replaced at the conversion (66,180 bytes, unchanged SHA-256); the contract/mechanics split is what changes its size. Both agent readers take their directory order from one owner, `agentSourceDirs()` in `src/core/assets.ts` — `dist/agents/`, then `src/assets/agents/`. The installer resolves each declared agent against that list and copies the first hit, throwing with both candidate paths and `npm run build:mds` named when neither directory has it; `loadShippedDefaults()` walks the same list first-wins and warns through its `onWarning` channel when a registry-declared agent has no shipped default in either. The compiled artifact wins for a generated agent and the other 15 agents install exactly as before. The 13 compiled command outputs in `dist/commands/` are byte-unchanged, and the hand-authored `release.md` beside them is untouched — 14 deployed command files in all. Zero user-visible change.

- **`npm run build:cli` alone no longer produces installable agents** — before: `build:cli` (TypeScript) plus the shipped `src/assets/agents/*.md` were enough to install every agent. After: an agent authored as a generator host exists only as a `.mds` source until `npm run build:mds` compiles it, so a publish or install path that runs `build:cli` alone would ship without a Git agent. `npm run build` runs both and is unchanged; the packaging and pack-install guards now fail loudly if the compiled agent is missing from the tarball.

- **`tests/integration/subagent-skill-preload.test.ts` is excluded from `npm run test:integration`** — before: `vitest.integration.config.ts` declared only an `include` glob, so the file was collected by every integration run, including CI, and no-op'd only where the `claude` binary was absent, through its own `describe.skipIf(!isClaudeAvailable())` guard; on a machine with `claude` installed it spawned live sessions. After: the config carries a real `exclude` entry. The test drives live `claude` sessions against the developer's own `~/.claude` with `--dangerously-skip-permissions` and has previously committed to this repo mid-run, so it is opt-in: set `DEVFLOW_INTEGRATION_ALL=1` to include it. A command-line path alone cannot re-add it — `exclude` is applied at glob time.

- **`pin-sonnet-4-6` and `disable-bundled-skills` now default OFF** — before: both flags were in the recommended set with `defaultValue: true`, so a fresh `devflow init` pinned `ANTHROPIC_DEFAULT_SONNET_MODEL` to `claude-sonnet-4-6` and wrote `disableBundledSkills: true` to settings.json, removing Claude Code's built-in skills and commands. After: both are optional flags defaulting to `false`; a fresh install leaves the Sonnet alias and Claude Code's bundled skills untouched. Existing installs keep whatever value their manifest already records (ADR-014 — re-init preserves existing flag values); opt in or out with `devflow flags --enable/--disable pin-sonnet-4-6` and `devflow flags --enable/--disable disable-bundled-skills`.
- **`devflow tracker --set` converges the whole bundle, in both directions** (#350) — before: `--set` wrote the manifest, the sentinel and the conventions rename; the reference files and the Tracker agent were an install-time concern, so switching providers left the previous provider's mechanics on disk. After: `--set` converges references, stale-conventions rename, manifest, Tracker agent file, attempt counter and sentinel in that fixed order, and it converges in both directions — `--set github` REMOVES what `jira` or `linear` installed. Two branches exit 1 leaving the manifest, sentinel and conventions untouched: `devflow:git` is not installed (the mechanics have nowhere to land), or the reference overlay failed. The overlay is atomic per unit, so a failure names the units that failed instead of claiming nothing moved. `devflow tracker --status` gains a `Mechanics:` line — `installed (N file(s))`, `MISSING — run devflow init`, or `unreadable (<errno>)`, three outcomes rather than two because "no files" and "could not look" have different remedies. `devflow skills list` now says which plugin provides each skill and whether that plugin is selected, and `devflow uninstall --plugin` retains assets on behalf of the plugins the **manifest** records as installed rather than the whole registry — so removing a plugin removes exactly its own skills instead of keeping them alive for a plugin you never installed.

- **`git.md`'s eight PR/review operations moved to a provider-independent reference module** (#326) — before: `ensure-pr-ready`, `validate-branch`, `post-review-summary`, `check-ci-status`, `fetch-review-threads`, `resolve-review-threads`, `post-resolution-summary` and `check-merge-readiness` each carried their `**Process:**` body inline in `git.mds`, even though pull requests, PR reviews and PR checks stay on GitHub under every tracker provider — none of those eight bodies was ever a tracker fact. After: each body moves to a new generated module, `src/assets/mds/git/_pr.mds` → `references/pr/{op}.md`, one file set installed **unconditionally under every provider** (unlike `references/tracker/**`, which is `{github} ∪ {selected provider}`-scoped) — named by a fixed literal path that composes nothing from the provider token. Each operation's section in `git.mds` keeps its contract — heading, purpose, `**Input:**`, `**Degradation (D4):**` where the operation has one, the `**Process:**` label, a `**PR mechanics:** load references/pr/{op}.md` pointer, and `**Output:**` — with `ensure-pr-ready` carrying two pointers (PR mechanics plus the provider's own Mechanics pointer): the provider reference owns step 4b, the verified issue and its link line, and publishes that line through the PR-host file's open-PR lookup and scrub-then-edit. `check-merge-readiness` reuses `check-ci-status`'s classification and names `references/pr/check-ci-status.md` for loading. Deliberately retained in `git.md` itself, each for a guard that reads the agent alone: both summary ops' sentence naming `references/publication-gate.md` (D10); `post-resolution-summary`'s op-local non-reproduction clause; `resolve-review-threads`' step 3, the D9 gate application; and `## Comment-sink scrub (D11)`, which never left the agent. The move took `dist/agents/git.md` from 58,100 characters (917 lines) to 45,103 (801 lines); it is 44,163 characters (824 lines) today. The unconditional set is nine files — `update-pr-evidence` joined the eight when test-plan evidence landed — so a `github` install carries 24 generated references and a `jira`/`linear` install 36, and the packed reference manifest across all providers totals 47 files. `references/pr/` converges the same way `references/tracker/` already did — a stale file under `pr/` is removed on re-install or `devflow tracker --set`, a deleted generated document is put back, and a provider switch never adds or removes it (it is wanted under every provider). The installer swaps `pr/` whole, as it swaps a provider directory, staging it and its backup under `tracker/` so a crash that strands either is pruned by the next run. It refuses a converged root — `tracker/` or `pr/` — that is a symlink or otherwise not a real directory, and reports the refusal rather than writing or pruning through it. The frozen fixture `tests/fixtures/golden/github-status-lines.txt` is byte-unchanged: six entries joined `STATUS_LINE_REFERENCE_FILES`, two samples became straddle splits and one a three-part straddle, but every sampled byte still exists in the same order. Zero user-visible change to any operation's contract.

- **Byte budgets price every reference a spawn loads** (#367, #376) — before: each tracker loaded-set row summed an operation's own load and then added the largest single mechanics file again as a separate term. That term counted a file already inside the one-spawn load, and it covered the one hop no row priced — `setup-task` step 1c loading the `ensure-traceable-issue` mechanics when an issue is required — only by coincidence. After: each row prices one spawn's closure, per provider: the operation's own load plus the load of every operation its reference bodies hop to (`setup-task` → `ensure-traceable-issue`; `gather-release-evidence` and `associate-release` → `backlink-shipped-issues`; on Linear also `post-wave-report` → `backlink-shipped-issues`). A default-deny closure scan reads every tracker, PR-host and cross-cutting reference body: an operation named there is either a priced hop or one of 28 informational mentions, each pinned to a verbatim anchor with the reason it is not a load, and a mention that is neither fails the byte-budget suite, as seeded probes P1–P9 prove. The largest-file figure is still printed, as a recorded row and never a term. The worst spawn on every provider is now `setup-task` with its conventions and issue hops, and every row that carries `git.md` fell to its measured size plus 80 characters, with none raised. Earlier in the series, text an operation needs only while it runs — verdict and input definitions, section lists, the untrusted-input rule — moved out of the always-loaded agent into the references those operations already load, while every Input line and Output template stayed in the agent (#367).

- **`/dynamic-build` builds each ticket on the branch `setup-task` created** (#376) — before: the engine told every phase after setup to work on a `ticket/{slug}` name it minted itself, which was not the branch `setup-task` had created. After: `setup-task` names and creates the branch, the engine takes it from setup-task's `- **Branch name**:` output and uses it verbatim through the wave merge, and a ticket for which setup-task reports no branch stops as ESCALATED (`branch-missing`) rather than being built on a name devflow invented — the Git agent names branches; the engine and the scripts never do. The preflights of `/dynamic-tickets`, `/dynamic-plan` and `/dynamic-build` name no single tracker CLI: filing and fetching go through the Git agent, which resolves the provider and reports `TRACEABILITY: DEGRADED ({reason})` when it cannot.

- **Release tracing and release-evidence gathering read commit messages the same way** (#376) — before: `release-trace.cjs` scanned a commit's subject as git renders it, which folds a wrapped subject onto one line, while the `gather-release-evidence` mechanics read each message line by line — so a closing keyword ending a subject's first line and a reference opening its second traced the commit in one and was never collected by the other. After: both read the full message (`git log --format=%B`) line by line and agree, as a parity test pins: a reference anywhere in the message, a wrapped subject's second line included, is found by both, and a keyword and a reference split across that wrap are found by neither — so keep a closing keyword and its reference on one line.

- **Release evidence and issue setup accept the shapes real repositories use** (#368) — GitHub release evidence finds the issues closed by squash-merged pull requests through one bounded merged-PR listing mapped onto the tag range, reporting `DEGRADED` when the listing does not cover the range and `INDETERMINATE` when it hits its 200 cap. Closing keywords are read in every verb form (close, fix, resolve) with trailing punctuation, parentheses, colons and comma lists, so `Closes #12.` and `(Resolves #12)` count. `setup-task` accepts `#42` as well as `42`, and a malformed reference degrades rather than creating a duplicate issue; Jira and Linear `setup-task` learn and apply branch conventions as GitHub's does; and acceptance-criteria extraction handles numbered items, lower-case headings, CRLF line endings and a section at the end of the issue.

- **The `Branch token` handoff value is the branch name** (#376) — before: `setup-task` and `fetch-issue` both emitted `- **Branch token**: {token}` under `### Handoff Values`, a placeholder nothing defined. After: `setup-task` emits the branch it created and `fetch-issue` the branch its `### Suggested Branch` section names, so the value a caller forwards is always a real branch name.

- **The documentation covers the evidence policy end to end** (#376) — the README gains Evidence policy and Test-plan evidence sections and shows the real `.gitignore` carve-out; `docs/commands.md` brings every command up to the evidence-policy workflows; the release-process reference documents release traceability and states what the policy does not do — a CI `workflow_dispatch` release bypasses `/release` and its trace gate, nothing is enforced server-side, and nothing merges automatically — along with the races that remain; and the compliance skill now says it shapes what a compliance review checks, while tickets, test plans, approvals and release traces follow the evidence policy, so a missing one is never a compliance finding.

- **Memory, learning and knowledge are machine-wide switches** (#379) — before: each feature had two switches that disagreed. `devflow init` and the feature commands recorded the choice in `~/.devflow/manifest.json`, but the hooks and the knowledge write-back step read only the per-repo `memory`, `learning` and `knowledge` keys in `.devflow/config.json`, and treated a missing file as on. `devflow memory|learning|knowledge --enable/--disable` wrote the config of the repo you ran them in (and did nothing outside a git repo), so each repo had to be opted out one at a time. `devflow memory --disable` left the memory hooks registered. After: `features.memory`, `features.learning` and `features.knowledge` in `~/.devflow/manifest.json` are the only switch, and every hook and command reads it, in every repo and in non-git directories. A missing manifest or a missing key still means on. The per-repo keys are no longer read, and init's next write of `.devflow/config.json` removes them, which leaves `reviewPublication` and the `tracker` override. The three commands now switch the feature for the whole machine from any directory, report the machine-wide value with `--status`, and exit 1 with "run `devflow init` first" when devflow is not installed. `--disable` also clears the current repo's pending queue. `devflow memory --disable` now removes the memory hooks from `settings.json` and `--enable` adds them back, the same way `devflow init --no-memory` / `--memory` do. init takes its memory, learning and knowledge defaults from the manifest instead of the current repo, so a stale per-repo value cannot turn a feature back on or off. `init --hud-only` over an existing install keeps every other manifest value and only turns the HUD on. The older `features.decisions` and `features.kb` manifest keys still count as the learning and knowledge switches, but a current key wins over them.

- **Routing runtime pinned to `subswitch@0.5.0`** (#384) — before: `subswitch@0.4.0`. After: `0.5.0`, which changes some model aliases. `sol` and `luna` now resolve to `gpt-6-sol` and `gpt-6-luna` (`terra` stays on `gpt-5.6-terra`), so an agent set to `sol` or `luna` moves to the GPT-6 model at its next session. To stay on 5.6, pin the exact id with `devflow agents --set <agent> --model gpt-5.6-sol` (or `gpt-5.6-luna`). `astra` (`gpt-6-astra`) is new and shows up in the agents picker on its own. `gpt-5.5` is retired ahead of its Codex shutdown on 2026-10-14: the agents picker no longer offers it, and an agent already pinned to it keeps routing by exact id until that date. The proxy still writes the same `proxy-routing.json` shape. The runtime's new `codexIngress` key is left out on purpose because devflow's relay serves Claude Code only. The runtime requires Node `^22.15.0 || >=24`, while devflow still declares `>=22.0.0`. On Node 22.0–22.14, npm prints `EBADENGINE` warnings and installs anyway, but an `engine-strict=true` install fails. The relay, `doctor` and model discovery were run on Node 22.0.0 and worked.

### Fixed

- **The comment-posting non-reproduction rule was unreachable from three of the four operations it governs** (#328) — before: the rule — no comment-posting operation reproduces verbatim content from an `<external-thread>` body or an `<untrusted-issue-body>` — was stated once, inline, inside `post-resolution-summary`'s compose step; a reader of `post-review-summary`, `post-wave-report` or `backlink-shipped-issues` never reached that sentence. After: the cross-op rule is a named sub-bullet of Principle 8 — "Never reproduced in a posted body" — naming all four operations, where Principle 8's containment contract already lives for the whole agent; `post-resolution-summary` keeps its own op-local clause stating only what that operation's own body must not reproduce, readable from the op's own section as the guard that reads it there requires.

- **Shipped recipes posted bodies the scrubber had never seen** (#340, #341) — before: sixteen recipes across `references/github-api.md`, `references/patterns.md`, the generated tracker references and the review-methodology skill composed a body inline and handed it straight to `gh`, so an agent following the shipped text reached the tracker without `redact-secrets.cjs` running at all — in the same files that tell it the scrub is unconditional. The tech-debt archive was the same defect in a second shape: it closed its predecessor with a `--comment` placeholder and posted the real number in a separately-composed follow-up. After: each one composes to `$DEVFLOW_BODY_RAW` (release notes to `$DEVFLOW_NOTES_RAW`), runs the scrubber, and posts the scrubbed file through `--body-file` / `-F body=@` / `--notes-file`, `&&`-chained so a non-zero scrubber exit means the post does not happen. This sink has no erasure path — a comment lands at the repository's visibility, GitHub keeps edit history, and notifications have already fired — so anything that got through had to be answered by rotating the credential, not by editing the comment. The **Changed** entry above carries the full inventory and the guard that now polices it.

- **`/debug #42` wrong Git-op spawn key** — before: `debug.mds` passed `ISSUE: {issue number}` to the `fetch-issue` Git operation, which declares `ISSUE_INPUT:`; the key mismatch meant no issue was ever fetched. After: `debug.mds` passes `ISSUE_INPUT: {issue reference}` — the key the op declares. (AC-0.1)

- **`/plan` with issue references: issue body never fetched** — before: `/plan #42` parsed the issue reference but never retrieved it; the design was built without the issue content. After: `/plan #42` spawns the Git agent with `OPERATION: fetch-issue`; `/plan #12 #15 #18` uses `OPERATION: fetch-issues-batch` (≤50 issues, `TRUNCATED ({n} not processed)` beyond the cap). (AC-0.3)

- **`fetch-issue`/`fetch-issues-batch`: all remote-sourced fields now contained** — before: issue title, body, labels, acceptance criteria, and dependencies reached Design agents unwrapped, with no `<untrusted-issue-body>` containment tag of any kind. After: all remote-sourced fields per issue are wrapped in a single `<untrusted-issue-body>` block with a data-only note appended after the closing marker; the `### Suggested Branch` slug (derived locally from the title, not attacker-controlled) remains outside the block. (AC-0.10)

- **`resolution-summary.md` `Tracked = (pending)` fields now state the reason** — before: four sites in `resolve.mds` wrote a bare `(pending)` with no explanation of what it was pending on, making the field ambiguous in every resolution summary. After: all four sites qualify the pending state with its reason — backfill after Phase 9 manage-debt, or `TRACEABILITY: DEGRADED ({reason})` on failure — making the field self-explaining and consistent with the degradation path that already named the reason. (AC-0.6)

- **`release.md` promised a `close milestone` step that does not exist** — before: `release.md` listed a post-release "close milestone" step; no such Git operation existed, so the step was silently a no-op and the command description was false. After: the `close milestone` reference is removed. (AC-0.14)

- **`/resolve` D9 thread-resolution gate narrowed** — before: `resolve.mds` authorised the Git agent to auto-resolve review threads on any of three verdicts — `FIXED`, `FALSE_POSITIVE`, or `BY_DESIGN`. After: auto-resolution is authorised only when the verdict is `FIXED` and `commit_sha` is non-empty — matching the narrower D9 contract the Git agent had always enforced, closing a live divergence. (PF-024)

- **Issue-body containment: three gaps closed** — before: (a) `setup-task` (`git.md`) — the operation `/implement` actually uses and the highest-traffic issue path in the product — emitted issue title, description, and acceptance criteria as bare bullets, while Principle 8 claimed all remote-originated bodies were wrapped; (b) the `fetch-issues-batch` output template demonstrated wrapping on the first issue only, with the second issue shown as a bare `...` elision and no instruction that the wrapper repeats — leaving up to 49 of the 50-issue cap plausibly uncontained; (c) no operation addressed the case where remote content itself contains the literal `</untrusted-issue-body>` closing marker, allowing an issue author to close the block early and inject text into devflow-authored context. After: `setup-task` wraps all remote-sourced fields in `<untrusted-issue-body>` (locally-derived fields — issue number and branch name — stay outside, matching `fetch-issue`'s model); the `fetch-issues-batch` output template now shows the full wrapper on both the first and second issue, with an explicit per-issue statement that the wrapper repeats for every entry; Principle 8 mandates neutralising any closing marker found in remote content before wrapping, with pointers from all four affected operations. (AC-0.10)

- **`/plan` issue-fetch contradicted its own spawn ban** — before: `plan.mds` declared "Do not spawn any agents until Gate 0 is confirmed" with no exception, directly contradicting the Step 0 issue fetch that must precede Gate 0; a session honouring the ban could silently skip the fetch, making the AC-0.3 fix a no-op. After: the line names the Step 0 issue fetch as its sole exception. (AC-0.3)

- **`learn-conventions` left `.devflow/conventions.md` untracked** — before: the `learn-conventions` Git operation wrote `.devflow/conventions.md` — a git-tracked carve-out path — but included no commit step, leaving `?? .devflow/conventions.md` in `git status` on every fresh project. After: when conventions apply — under a `required` evidence policy — `setup-task` step 4b commits `.devflow/conventions.md` after `git checkout -b` via a scoped pathspec (`commit --only -- .devflow/conventions.md`; never `git add -A`, never push, never force, never amend), on the feature branch and never on the base branch, reporting `CONVENTIONS_COMMIT: …` non-blockingly; `learn-conventions` no longer commits.

- **`devflow init` left `.claudeignore` untracked** — before: `devflow init` wrote `.claudeignore` into any git repo it ran in but never ignored the file, leaving `?? .claudeignore` in `git status` on every fresh install. After: block presence is detected only by the devflow-unique `!.devflow/conventions.md` line (the marker file is `.devflow/.root-gitignore-configured-v5`); a user-authored `.claudeignore` or `!.claudeignore` line is respected — the block is appended without its own `.claudeignore` line and a user's un-ignore is never overridden; the TypeScript function and the `ensure-root-gitignore` shell hook produce byte-identical, idempotent output.

- **`/plan`, `/debug`, and the dynamic-build wave reader did not handle `TRACEABILITY: DEGRADED`** — before: all three callers treated a `TRACEABILITY: DEGRADED` return from the Git agent the same as a successful fetch. After: `/plan` warns, carries the line verbatim into the report's traceability section, and runs Gate 0 with the bare issue reference as sole context; `/debug` reports the line verbatim and asks for the bug description before generating hypotheses; the wave reader returns empty ready/blocked sets with the DEGRADED rationale and the wave stops. (AC-0.6)

- **`fetch-issue` and `fetch-issues-batch` mishandled `#`-prefixed issue references** — before: `fetch-issue` step 1 read `If numeric, fetch directly; if text, search and select first open match` with no `#` handling, so `#42` took the text-search path and resolved to the first open match for the literal string `#42` — an unrelated issue, or none — never a direct fetch of issue 42; `fetch-issues-batch` step 1 said only `Parse ISSUE_REFS into a list of issue numbers`, leaving a `#`-prefixed token unspecified. After: both strip a leading `#` before parsing (`#42` ≡ `42`). (AC-0.3)

- **`fetch-issues-batch` aborted on one unresolvable reference** — before: a null GraphQL alias (an unresolvable reference) in a batch could abort the entire fetch. After: the null alias is dropped and reported as `NOT_FOUND ({refs})` alongside any `TRUNCATED` note; comments are not fetched in batch mode. (AC-0.3)

- **Jira issue keys were matched case-sensitively** (#350) — before: a reference typed `proj-12` was not the same string as `PROJ-12`, so an issue the user had named went unrecognised and the run degraded. After: the project key is normalised to ASCII upper case at the one place the grammar is stated, and the same alphabet (`^[A-Z][A-Z0-9_]{1,9}$`) is used by the Git agent, the Tracker agent and every provider mechanics module. This is a behaviour change, not only a fix: a lower-case Jira key that previously failed to match now resolves.

- **`check-ci-status` reported `NO_CI` on every pull request, and merge readiness could fall through to READY** (#352, #372) — before: the operation asked `gh pr checks` for a `conclusion` field `gh` does not have, so the command failed and every PR read `NO_CI` — the CI gates in `/implement` and `/resolve` never actually checked CI — and its classifier had no arm for a check that was requested but not yet started, a gap `check-merge-readiness` resolved to READY because READY was its default. After: it reads `bucket`, treats exit 8 (checks pending) as a result, and classifies every case: pending, then failing, then passing (every check `pass` or `skipping`, at least one `pass`), and otherwise a new `INDETERMINATE`, which both CI gates poll like `PENDING` before reporting "CI status unknown — verify manually before merging". READY is one positive conjunction of every check, and anything unclassified is `NOT_READY (status unknown)`.

- **The orchestrator charter overrode each agent's configured model** (#370) — before: the session-start charter and the per-prompt reminder sorted work into haiku, sonnet and opus tiers, which steered the orchestrator into overriding the model and effort each agent is configured with, and the charter carried a maintainer-only HTML comment that was injected into every session. After: both route work to the roster agent that fits it — Explore and Skim to search and orient; Code, Validate and Git to execute against a spec; Design, Research, Review and Triage to analyse — and name no model, so each agent runs on its own configured model, a `devflow agents` override included. The HTML comment is gone.

- **Only the first `/resolve` on a pull request ever posted a resolution summary** (#369) — before: the dedupe matched a bare marker prefix, so the first cycle's comment satisfied it for every later cycle and cycles two onward reported "already posted" while the PR showed review findings with no matching resolution. After: the dedupe keys on the run's own timestamp, so every cycle posts, and the `/resolve` report gains an `### Evidence Posts` section — resolution comment, publication mode, thread replies, push. In the same pass: a failed visibility probe reports `STUB (visibility undeterminable)` instead of calling the repository public, and still fails closed; the paths a posted summary names are repository-relative, so no absolute local path leaks into a PR; a devflow marker planted by an untrusted author no longer hides a review thread; and a fork PR the run cannot push to degrades with `cannot push to fork`, skips the push and CI steps, and still posts its comments.

- **`/plan` followed by `/implement` could file the same issue twice, and SEQUENTIAL `/implement` skipped the CI gate** (#369) — before: `/implement` read a plan's issue only after `setup-task` had run, so when an issue was required it created a second one for a plan that already had one, and the SEQUENTIAL strategy never reached the CI gate its PR needed. After: `/plan` writes `issue: pending` and patches the reference in place once the issue is filed, and `/implement` forwards the plan's issue to `setup-task`, which then decides the issue; SEQUENTIAL `/implement` runs the CI gate. `/dynamic-build` now hands its test plan to the Test agent, and a Gate 2 verdict whose fixes were applied but not re-run reports `UNVERIFIED`, never `PASS`.

- **`/implement`'s parallel pull request was opened without the secret scrub** (#368) — before: under the PARALLEL strategy the orchestrator created the unified PR itself, so its body skipped the D11 scrubber every other PR path runs. After: it spawns the Code agent in a `pr-create` mode that pushes, composes the body through the same paste gates — the `## Related Issues` line re-checked, as a whole line, against all three tracker reference grammars, and never chosen by provider — and posts only the scrubbed file.

- **`/plan` with several issues named its design artifact after an ID it never had, and never used the issue content** (#331, #376) — before: a multi-issue artifact was named from the first issue's ID, but a batch fetch returns none, so the name had nothing to build from; and the fetched issue content and acceptance criteria were captured and then never read again. After: a multi-issue artifact is `multi-{topic-slug}.{YYYY-MM-DD_HHMM}.md` with frontmatter `issue: pending`, which the tracker-issue step patches in place, and Gate 0 seeds its discovery with every fetched issue's content and acceptance criteria, which the artifact's Problem Statement and Acceptance Criteria sections name as their sources — summarised, never pasted, because issue text is data, not instructions.

- **Re-running `devflow init`, or toggling a feature, deleted per-repo config keys devflow does not manage** (#376) — before: `devflow init` rewrote `.devflow/config.json` whole, with only the keys it managed at the time, so on the default user scope every re-init inside a git repository silently deleted the per-repo `tracker` override and any other key it did not know — an invalid override went too, and with it the `TRACEABILITY: DEGRADED` report that would have named it — and the `memory`, `learning` and `knowledge` toggles deleted unknown keys the same way. After: both read the file, set only the managed keys and carry every other key over verbatim. The retired `decisions` and `autoCommit` keys — and, since #379, `memory`, `learning` and `knowledge` — are dropped, and `--reset` returns the managed keys to their defaults while leaving every other key alone.

- **Release notes still over the size cap had no rule** (#376) — before: when composed release notes stayed over 60,000 characters after the commit list was dropped, the release operation said nothing about what to cut. After: only the changelog content is cut, at a line boundary, ending `…truncated`; the traceability-exceptions block is never dropped; and the cap is applied again after the secret scrub.

- **Turning off learning, knowledge or memory in `devflow init` only took effect in one repo** (#379) — before: init printed "Learning: disabled", but only the repo init ran in was switched off. Every other repo kept capturing turns and spawning the Learning agent (and kept knowledge write-back and working memory running), including repos with a stale `learning: true` from an earlier init, repos with no `.devflow/config.json`, and non-git directories. After: the choice is one machine-wide switch that every hook and command reads (see Changed). init also clears the pending queues of the features it turned off, and only after the switch is recorded, so a session running at the same time cannot refill a queue while the switch is still on.

- **`devflow init --security none` left the managed-settings deny list in place** (#379) — before: re-running init with `--security none` after a managed install removed the user-settings deny list but not the managed one, so Devflow's deny rules kept applying. When `devflow security --disable` could not remove the managed entries, it told the user to run `devflow security --disable` again. After: `--security none` removes the managed deny list through the same path as `devflow security --disable`. A permission failure is a warning rather than an error. A failed removal now gives two workable fixes: re-run in an interactive terminal and accept the sudo prompt, or have an administrator remove the entries from the named file. The sudo calls run with an argument list and no shell.

- **A personal routing-runtime config leaked into model discovery** (#384) — before: `subswitch@0.5.0` merges `~/.config/subswitch/config.json` into every config load that does not name a config file, and model discovery's `models --json` call is one of those. A personal alias therefore appeared in the `devflow agents` picker even though devflow's relay, which always runs with its own explicit config, would never route it, and a malformed personal file made live discovery fail. After: discovery points the runtime's user-config lookup at devflow's cache directory, so the picker lists only the runtime's registry models and a personal config cannot break it.

- **Knowledge-base and conventions commits always failed** (#381) — before: the Knowledge agent and the Git agent's `learn-conventions` step were told to run `git commit --only -- <paths> -m "<msg>"`. Git reads everything after `--` as a path, so it took `-m` and the message as paths and refused the commit (`error: pathspec '-m' did not match any file(s) known to git`). Both steps are non-blocking, so the failure was quiet: every `.devflow/features/` write-back and every `.devflow/conventions.md` was left uncommitted, reported only as `KB_COMMIT: failed` / `CONVENTIONS_COMMIT: failed`. After: both instructions put `-m "<msg>"` before `--`, and a guard test fails the build if any shipped command, agent or skill puts `-m`/`--message` after `--`.

**Upgrade (`.gitignore`)**: no action required. The devflow-managed carve-out block advances from marker `v3` to `v5` and gains two lines: `!.devflow/policy.json`, so a team can commit its evidence policy, and `.claudeignore`. The next `devflow init` or session-start hook detects the existing block, appends the missing lines in place — an existing block keeps its old comment — and removes the older marker files once `v5` is stamped. A `v2`-era block also receives the `!.devflow/conventions.md` re-include in the same pass, including one a user has extended with their own `.claudeignore` line. A user who had already committed their own `.claudeignore` is unaffected — gitignore has no effect on tracked files. A repo whose `.gitignore` already carries a `.claudeignore` or `!.claudeignore` line of its own receives every carve-out line except `.claudeignore` — that one line is left to the project, so an `!.claudeignore` un-ignore is never reversed; all other carve-out lines always land. Only `.gitignore` lines are read: whether `.claudeignore` is already tracked is not detected and does not change what is written.

**Upgrade (evidence policy)**: nothing is required — with no committed file each machine resolves the policy its gates effectively ran under before: `required` where compliance is enabled, `standard` elsewhere. To make the policy a team decision, commit `.devflow/policy.json` on the default branch (`devflow compliance --enable` or `--set` prints one) and guard it like any other policy file, for example with a CODEOWNERS line `/.devflow/policy.json @your-org/maintainers`; a committed `standard` still does not lower a machine with compliance enabled. What changes under `required`: `/implement` missing a ticket link or a test plan asks, before writing code, whether to record a self-attested exception or stop; `/dynamic-tickets` files the tracking issue and one issue per ticket — it files none under `standard` — and `/dynamic-build` stops a ticket that has none; `reviewPublication: off` becomes the counts-only `stub` for review summaries and evidence comments; merge readiness stays `NOT_READY` until a trusted non-author approves, which a single-maintainer repository never reaches; and a release range of more than 500 first-parent commits hits the trace bound, so its coverage is unknown and asked about. Under either policy, `/dynamic-plan` test plans are TP lines: `/dynamic-build` does not read a plan in the older JSON test-plan format and notes `Test plan: missing or malformed` for it — re-run `/dynamic-plan` to get TP lines. The default `reviewPublication: auto` posts a counts-only evidence comment even on a private repository; `full` gives the full table, and posts review and resolution summaries in full without the visibility probe, on a public repository too. A repository whose tags are not `vX.Y.Z` or `X.Y.Z` has no last release for `/release` to trace from, so its version analysis starts at the first commit.

**Upgrade (feature switches)**: no action is needed unless you turned memory, learning or knowledge off in only some repos. The per-repo values are now ignored, and each feature follows its machine-wide value in `~/.devflow/manifest.json`, which is on unless you turned it off at init or with `devflow <feature> --disable`. Run `devflow memory --status`, `devflow learning --status` and `devflow knowledge --status` to see what is in effect, then set each one with `--enable` / `--disable`. The stale keys in `.devflow/config.json` do no harm and are removed on the next `devflow init`.

### Removed

- **The transition-era test scaffolding** (#350) — the containment exemption registry, the byte-copied baseline reference tree and the guard census are gone. Each addressed a line range of a frozen fixture that recorded what the tracker refactor was moving away from; with the end state in place they address nothing. The five live controls that lived alongside them — generated-reference structural parity, batch-first release evidence, GitHub-path reachability and the two single-authority registries — were re-homed into `tests/tracker/reference-reachability.test.ts` and `tests/tracker/single-authority.test.ts` **before** the deletion, and every known-bad probe that read the baseline tree was re-pointed at a named sample rather than dropped.

**Covered structurally, in CI only**: the Jira and Linear paths, `full` publication on a private repository and pull requests from forks are verified by structural and CI tests — grammar, closure and parity guards over the generated mechanics, and scripted `gh` and `git` fakes — not by live runs against a Jira or Linear workspace, a private repository or a fork.

### Breaking Changes
- **Per-repo `memory`, `learning` and `knowledge` keys in `.devflow/config.json` are ignored** (#379): the machine-wide `features.*` values in `~/.devflow/manifest.json` decide instead, and `devflow init`'s next write of the config removes those keys. A repo that relied on `learning: false` (or `memory`/`knowledge: false`) to opt out now follows the machine-wide switch.
- **`devflow memory|learning|knowledge --enable/--disable` switch the feature for the whole machine** (#379): a single repo can no longer opt out on its own, and the commands never write a repo config. Scripts that ran them inside one repo to scope the change now affect every repo.
- **`devflow init --hud-only` no longer resets an existing manifest** (#379): over an existing install it keeps every recorded feature and plugin value and only turns the HUD on. Before, it recorded every other feature as off and `plugins: []`.

---

## [2.4.0] - 2026-09-01

### Added
- **`suppress-attribution` flag** (optional boolean, default OFF): when enabled, writes `{"commit":"","pr":""}` to the `attribution` key in `settings.json`, suppressing Claude attribution trailers in git commits and PRs. Disabling (or uninstalling) removes the `attribution` key only when its current value exactly matches that managed shape — a custom attribution object is preserved, while enabling always replaces the existing value. Toggle via `devflow flags --enable/--disable suppress-attribution`.
- **Attribution wizard step in Advanced init** (D27): the Advanced-mode `devflow init` wizard asks one attribution question after the compliance step. Recommended init never asks; it silently applies the seeded value (off by default on a fresh install). The non-interactive path is `devflow flags --enable/--disable suppress-attribution` — there is no `--attribution` init flag.

### Changed
- **`templates/settings.json` no longer ships an `attribution` block**: fresh installs now emit Claude attribution in git commits and PRs by default (where every prior install suppressed it). Existing installs are unaffected — see Upgrade note below.
- **`devflow:git` skill**: commit and PR templates no longer carry a hard-coded `Co-Authored-By: Claude` trailer or `Generated with Claude Code` footer. Attribution suppression is now an opt-in flag (`suppress-attribution`) rather than a hard-coded default.
- **Routing runtime pinned to `subswitch@0.4.0`** (from `0.2.0`). Over-window Anthropic-bound request bodies are now streamed upstream instead of being rejected by the relay, so long prompts no longer fail at the proxy; only translated (Codex) routes still return `413 request_too_large`. `buildRoutingConfigJson` no longer injects `anthropic.connectTimeoutMs` — the relay's own default (10 s, connect-only) governs; user-set values are preserved as before. The injection was a 0.2.0-era workaround artifact that outlived its purpose once the key's semantics were narrowed to DNS+TCP connect only.

### Fixed
- **`proxy-routing.json` upgrade safety**: `buildRoutingConfigJson` now strips all seven `limits.*` sub-keys that `subswitch@0.4.0` promotes to hard startup errors: `limits.maxBodyBytes` (renamed `limits.maxBufferedBodyBytes`), `limits.maxUpstreamSockets` (moved to `anthropic.maxUpstreamSockets`), `limits.streamIdleTimeoutMs` (moved to `providers.codex.streamIdleTimeoutMs`), `limits.requestTimeoutMs` (moved to `providers.codex.requestTimeoutMs`), and `limits.maxSseEventBytes` (moved to `providers.codex.maxSseEventBytes`), joining the existing strips for `anthropic.streamIdleTimeoutMs`, `limits.connectTimeoutMs`, and `limits.maxConcurrentRequests`. A hand-edited config carrying any of these keys would have killed the relay on every session start — spawned by the `ensure-proxy` hook, with no route back. The `limits` block is now omitted entirely when all its sub-keys are stripped (matching the `anthropic` block's existing omit-when-empty behaviour).

**Upgrade**: no action required. If you hand-edited `~/.devflow/proxy-routing.json` to set any of the seven stripped `limits.*` keys, move their values to the 0.4.0 target paths (`limits.maxBufferedBodyBytes`, `anthropic.maxUpstreamSockets`, or the appropriate `providers.codex.*` key); the next `devflow proxy --enable` drops the stale keys for you.

**Upgrade (attribution)**: existing installs that carry the devflow-managed `attribution` block — written by prior versions' `templates/settings.json` — keep their suppression. On the next `devflow init` or any `devflow flags` write, the managed block is detected and adopted into the manifest as `suppress-attribution: true` automatically, so no manual action is required. Installs with a custom `attribution` value are also unaffected — the shape guard prevents any modification.

---

## [2.3.0] - 2026-08-31

### Added
- **`refresh-anchor` ledger op**: post-promotion reinforcement now reaches rendered output. When the Learning agent reinforces an already-anchored observation (sharpening its `pattern`/`details`), calling `refresh-anchor <anchor_id>` re-projects the updated log row through the same `toLedgerRow` projector as `assign-anchor` and re-renders all three `.md` files. Previously, post-promotion sharpening was written to the log but never projected forward, so the rendered entry silently froze at its first-promotion snapshot.

### Changed
- **`decisions-ledger.jsonl` is now the anchor registry only (ADR-022)**: `decisions-log.jsonl` is the content authority; the ledger holds anchor numbers and `decisions_status` only. Entry content reaches the ledger exclusively through `assign-anchor` (first promotion) and `refresh-anchor` (post-promotion re-projection) via `toLedgerRow`. The Learning agent's previously sanctioned path of editing ledger rows directly is removed — content changes go to the log, then `refresh-anchor` re-projects. Tooling that reads or writes `decisions-ledger.jsonl` directly is affected.
- **`/resolve` DUPLICATE verdict**: `/resolve` now collapses duplicate cross-reviewer findings via a new `DUPLICATE` triage verdict — resolution-summary counts unique issues, with a `Duplicates Collapsed` statistics row and a `## Duplicates` section for traceability.

### Fixed
- **Semicolon-safe `details` field parsing**: the decisions formatter now splits `details` into fields using a segment-aware parser (`segmentDetails`) instead of delimiter regexes. The parser recognises a segment as a new field only when it starts with a known key name followed by `:` (anchored to segment start); semicolons inside values are preserved. Fixes four related defects: truncation at the first internal semicolon, unanchored-key false match (e.g. `reissue:` matching `issue:`), first-match-wins hijack (a key name mentioned inside an earlier value would capture the wrong segment), and newline breakage. Measured blast radius on this repo's own ledger: 111 truncated field extractions before the fix, 0 after. **Installed projects' rendered decisions/pitfalls `.md` may show one-time `--check` drift under the new parser — self-heals on the next ledger op.**
- **Armed double-assign guard**: `assign-anchor` now writes `anchor_id` back to the log row on promotion, enabling the guard that prevents re-anchoring an already-anchored observation. Previously `anchor_id` was never written back, so the guard was permanently inert and running `assign-anchor` twice on the same observation silently minted two anchors.
- **Pitfall date stamping and render date-purity**: `assign-anchor` now stamps a `date` field on all entry types (decisions and pitfalls). Previously only decision rows received a date stamp, leaving the 7-day protection window permanently inert for all pitfall entries. Render formatters now use `row.date || ''` (D5) instead of reading the clock, making renders deterministic and avoiding phantom date changes on re-render.
- **Amendments rendering**: `formatAmendmentsLine` renders the `amendments` field as a `- **Amendments**: ...` line in the entry body. Previously the projected `amendments` field was never rendered, so amendment notes were lost at the `.md` level. Index extraction regexes are now line-anchored (`/m` flag) to prevent amendment text that mentions `- **Status**:` or `- **Area**:` from hijacking the extracted values.
- **Working memory worker staged-write CAS** (closes #306): the background memory worker now writes to `WORKING-MEMORY.md.new` (staged file, never the real path) and compare-and-swaps into place only if `WORKING-MEMORY.md` is byte-identical to the pre-run snapshot. Previously the success check accepted any mtime bump on a file whose line 1 carried the stamp prefix — including a human's own concurrent edit — and on that false success the worker deleted the unprocessed queue batch and touched `.last-refresh-ok`, producing silent loss of captured turns under a healthy freshness marker.
- **Stamped pre-compact bootstrap**: `pre-compact-memory` now writes a HEAD SHA stamp on line 1 of `WORKING-MEMORY.md` (guarded by a 40-hex validation gate) and lays out the five canonical sections in fixed order. Previously the bootstrap ran without a stamp, producing "synced @ unknown" at the next SessionStart and an incorrect State-A classification that hid any real drift.
- **Reconciliation-aware worker prompt**: the memory worker prompt now includes bounded git evidence since the last stamp, explicit reconciliation and expiry guidance, and a strict DONE definition (per PF-010). Addresses unbounded carry-forward, conversation-coined labels promoted to durable state, and no-expiry instruction.
- **State-C orphaned `.processing` visibility**: `session-start-memory`'s State C queue-depth count now includes lines from any orphaned `.pending-turns.processing` file, not just `.pending-turns.jsonl`. Previously an orphaned `.processing` was invisible to the State C detector, so a CONFLICT-requeued batch did not show in the refresh-failing banner.
- **`/resolve` base branch token**: resolution summaries now render the base branch name instead of a literal `{base}` token. Step 0b was not extracting `base_branch` while the summary template referenced it.
- **render summary byte counts**: `render-decisions.cjs` now reports file sizes via `Buffer.byteLength()` instead of `String.length`. The em dash separator in index Area fields (U+2014, 3 UTF-8 bytes, 1 JS character) caused the logged index.md size to be 2 bytes per em dash in the rendered index under the old code.

---

## [2.2.0] - 2026-08-25

### Changed
- **Orchestrator charter — self-contained delegation**: added an operating rule requiring every subagent delegation to be self-contained (goal, constraints, relevant session facts, exact paths). Deliverables that draw on the conversation (issues, PRs, reports) must carry the substance in the prompt rather than a pointer to it. Charter grows from 2177 → 2452 bytes (~600 tokens), well within the 4096-byte runtime limit.
- **Skim agent**: one-view-per-file discipline (pseudo/Read tiers), branch-scoped heatmap (`--diff`, `--window`, `--top`), PATH-first `skim` invocation with `npx rskim` fallback, prose/config skim note

---

## [2.1.0] - 2026-08-25

### Added
- **Typed flag registry**: the flag surface is now a discriminated-union registry of 28 Claude Code flags — `boolean`, `enum`, `number`, and `string` kinds with per-flag validation, defaults, and display metadata. Eight new upstream-verified flags including `max-concurrent-subagents` (devflow default 40; upstream 20), `subagent-spawn-depth`, `workflow-size-guideline`, `goal-checkin-minutes`, `default-model`, `spellcheck`, and `enable-todo-tools`.
- **Flags editor TUI**: bare `devflow flags` on a TTY opens a full-keyboard settings-page editor rendering inline in the scroll buffer (no alt-screen), with effective-value display and per-flag hint blurbs. The agents view now runs on the same generic TUI shell.
- **Typed flags CLI**: `devflow flags --list/--status/--enable/--disable/--set/--unset` with input validation; `--enable/--disable` are boolean-only — non-boolean flags route through `--set`.

### Changed
- **Init seeding**: both init paths apply seeded flag values non-interactively — fresh installs get registry defaults; re-inits preserve existing values and adopt defaults only for newly added flags. The flags editor step was removed from the Advanced wizard.
- **`viewMode` folded into the registry** as the `view-mode` enum flag (`default|verbose|focus`); the `viewMode` settings key is written only when non-default. Old `flags: string[]` manifests heal in-reader on first read — no migration entry needed.

### Fixed
- **viewMode silently lost on re-init**: `resolveExistingViewMode` now runs before `stripFlags` in the settings apply block; the prior order stripped `viewMode` from settings before reading it (PF-015).
- **Published bin not executable**: `prepublishOnly` now sets the execute bit on `dist/cli.js` — the bin shipped as 0644, breaking npm 6 and constrained environments (Docker non-root users, some CI runners) that do not auto-chmod on install.

### Breaking Changes
- **Bare `devflow flags` on non-TTY** now prints a status table and exits 1 (was: usage line, exit 0). Scripts should call `devflow flags --status`.
- **Seven settings.json/env keys become Devflow-managed**: `ANTHROPIC_DEFAULT_MODEL`, `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`, `CLAUDE_CODE_GOAL_CHECKIN_MINUTES`, `CLAUDE_CODE_ENABLE_TODO_TOOLS` (env); `workflowSizeGuideline`, `spellcheck` (settings). Hand-set values are preserved — adopted into the manifest on the next `devflow init` or flags mutation; `max-concurrent-subagents` adopts the devflow default of 40 only when the key is absent. All keys are removed on `devflow uninstall`.

---

## [2.0.1] - 2026-08-23

### Changed
- **Release workflow hardening**: the version-bump commit stages `package.json`, `package-lock.json`, and `CHANGELOG.md` explicitly instead of `git add -A` (the 2.0.0 release committed the `release-notes.md` CI artifact this way; the file is now also gitignored), and `actions/checkout`/`actions/setup-node` are bumped v4 → v7 to clear the Node 20 runtime deprecation.
- **npm tarball changelog**: the bundled CHANGELOG.md now carries the corrected 2.0.0 section (the 2.0.0 tarball predated the release-notes fix).

### Fixed
- **`bump-version.ts` stale-header guard**: the script treated any pre-existing `## [{version}]` header as "already bumped" and skipped stamping `[Unreleased]` — which is how the 2.0.0 release initially shipped an aborted April bump's section as its release notes. It now fails loudly when a `## [{version}]` header coexists with a non-empty `[Unreleased]` section, and only skips when `[Unreleased]` is empty.

---

## [2.0.0] - 2026-08-23

### BREAKING CHANGES

#### Agent rename — 13 agents renamed to action-verb form

All 13 non-immutable devflow agents have been renamed from noun form to
action-verb form. The three unchanged agents are `git`, `knowledge`, and
`learning`.

| Old name (Form A slug) | New name (Form A slug) | Old Form B (`name:`) | New Form B (`name:`) |
|------------------------|------------------------|----------------------|----------------------|
| `coder`       | `code`      | `Coder`       | `Code`      |
| `designer`    | `design`    | `Designer`    | `Design`    |
| `evaluator`   | `evaluate`  | `Evaluator`   | `Evaluate`  |
| `researcher`  | `research`  | `Researcher`  | `Research`  |
| `reviewer`    | `review`    | `Reviewer`    | `Review`    |
| `scrutinizer` | `scrutinize`| `Scrutinizer` | `Scrutinize`|
| `simplifier`  | `simplify`  | `Simplifier`  | `Simplify`  |
| `skimmer`     | `skim`      | `Skimmer`     | `Skim`      |
| `synthesizer` | `synthesize`| `Synthesizer` | `Synthesize`|
| `tester`      | `test`      | `Tester`      | `Test`      |
| `triager`     | `triage`    | `Triager`     | `Triage`    |
| `validator`   | `validate`  | `Validator`   | `Validate`  |
| `bug-analyzer`| `diagnose`  | `BugAnalyzer` | `Diagnose`  |

**What devflow migrates automatically:**
- All devflow-owned agent files (`~/.claude/agents/devflow/`), command
  sources (`~/.claude/commands/devflow/`), and skill files are
  updated on `devflow init`. No manual action needed for devflow's own
  files.
- `agent-models.json` key migration: old slug keys in
  `~/.devflow/agent-models.json` (e.g. `coder`, `reviewer`) are
  rewritten to their canonical new form (e.g. `code`, `review`) both on
  read by `readAgentMapping` and by the one-time global migration
  `canonicalise-agent-keys-v1` that runs on the first `devflow init`
  after this upgrade.

**What you must migrate by hand:**
- Any `subagent_type` values in your **own** custom commands or agents
  that reference the old Form B names (`Coder`, `Reviewer`, etc.) must
  be updated by you — devflow cannot migrate files it does not own. For
  example: `agentType: "Coder"` → `agentType: "Code"`.
- Any references to old agent names in your **own** CLAUDE.md or project
  files — devflow never edits your CLAUDE.md.

**Downgrade warning — per-agent model overrides stop silently:**
If you upgrade to this version and then **downgrade** to a prior devflow
version, any per-agent model overrides saved under the new canonical key
names (e.g. `code`, `review`) will silently stop applying — the older
version does not know the new names and will not find the override
entries. Retroactive version-detection is impossible: `readAgentMapping`
never reads the `version` field from `agent-models.json`, and a test
pins that behaviour. There is no mechanism that could warn you. If you
downgrade, verify your overrides with `devflow agents --list`.

**Open-session warning:**
A Claude Code session left **open across the upgrade** holds a stale
orchestrator charter that still names the old agents. Restart any open
session after running `devflow init` so the new charter is injected.

**Claude Code built-in name collision check:**
The new agent names were verified against the Claude Code built-in
`subagent_type` registry (checked 2026-08-18). The Claude Code built-in
agent types are `Explore` and `Plan`. None of the 13 new devflow names
(`code`, `design`, `evaluate`, `research`, `review`, `scrutinize`,
`simplify`, `skim`, `synthesize`, `test`, `triage`, `validate`,
`diagnose`) collide with either. Note: `Plan` is a Claude Code built-in;
devflow has no `plan` agent (only a `/plan` command).
**Re-check on each major Claude Code upgrade** — a new built-in can
silently shadow a devflow agent and no in-repo guard can detect it.

#### `/dynamic-wave` command removed

The thin full-pipeline driver command is removed. Run the three stages directly:

```
/dynamic-tickets <initiative>   # 1. decompose initiative into tickets
/dynamic-plan <ticket-dir>      # 2. plan + challenge each ticket
/dynamic-build <ticket-dir>     # 3. implement, review, and verify
```

The `post-wave-report` Git-agent spawn that `/dynamic-wave` formerly handled is
now owned by `/dynamic-build`, which also owns `.devflow/docs/waves/{slug}/`
output. The stale installed command file is removed automatically by the orphan
sweep on the next `devflow init`.

#### Single-pass review in `/dynamic-build`

The review pass now runs exactly **once** per ticket. The following context
variables and machinery are removed: `maxCycles`, `reviewBaseSha`, `preFixSha`,
`cyclesRun`, `fixedInCycle`, and DELTA REVIEW. Fix commits are covered by the
fixing Code agent's self-verification and the final Gate 1 #2.

**Custom MDS host migration**: the `review_loop` export in `_engine.mds` is
renamed `review_pass`. Any custom MDS host that imports `_engine.mds` and calls
`{review_loop()}` must update the call site to `{review_pass()}`.

### Added
- **External model routing** (`devflow proxy --enable/--disable/--status`): Routes Devflow agents through GPT models (via an OpenAI/Codex subscription) using a local relay that intercepts Claude Code's model requests by injecting `ANTHROPIC_BASE_URL` into `settings.json`. `--enable` runs a four-check preflight in order — ① relay binary resolvable from Devflow's `node_modules`, ② Codex auth present at `~/.codex/auth.json`, ③ target port free or already occupied by a Devflow relay (adopted path skips spawn), ④ `settings.json` parseable with no foreign `ANTHROPIC_BASE_URL` — then spawns the relay with a 50×100ms bounded probe loop, then runs a post-spawn doctor verification gate; on doctor failure the relay is killed (self-spawned only — an adopted relay is never killed) and the enable rolls back. `--disable` strips `ANTHROPIC_BASE_URL` from `settings.json`, reverts installed agent frontmatter to Claude defaults, and emits a `kill <pid>` hint; the relay process is intentionally left running for in-flight sessions. `--status` shows relay identity, port, Codex auth content (expiry and account, not just file existence), external-mapped agent count, and the cached routable model registry. The `ensure-proxy` hook (registered on both `SessionStart` and `UserPromptSubmit`) auto-revives a down relay at session start; the `UserPromptSubmit` path exits before any proxy-state I/O to avoid per-prompt overhead. Feature state is manifest-gated (`manifest.features.proxy`); runtime authority lives in `~/.devflow/proxy.json`. Default OFF; Advanced init only. New dependency: `subswitch@0.2.0` (exact-pinned). **Upgrade**: run `devflow init` (Advanced path) to configure, or `devflow proxy --enable` after install.
- **Per-agent model and effort configuration** (`devflow agents`): Interactive TUI and CLI (`--list`, `--set <agent> --model <model>`, `--set <agent> --effort <level>`, `--reset`) for assigning models and effort levels to individual Devflow agents. Overrides are stored deviations-only in `~/.devflow/agent-models.json`; absent entries resolve to shipped defaults read live from agent source files. The routable model catalog is discovered live from the relay binary and cached at `~/.devflow/cache/models/` (24h TTL, at most 3 versioned entries keyed by runtime version, stale entries serve as fallback on discovery failure) — there is no hardcoded model list. Model aliases (e.g. `sol`, `terra`, `luna`) auto-track current model generations. GPT model assignments are **dormant** while routing is disabled — saved to disk but not materialized into agent frontmatter until `devflow proxy --enable`. Effort overrides (`low`/`medium`/`high`/`xhigh`/`max`) are orthogonal to dormancy and apply regardless of proxy state. `reapplyAgentMapping` re-applies all saved overrides after every `devflow init` so customizations survive reinstalls.
- **Ambient mode — orchestrator charter + plan handoff** (BREAKING): Two-hook orchestrator system replaces both old ambient detection paths (first-word keyword dispatch and 3-marker plan detection). A `SessionStart` hook (`session-start-orchestrator`) injects a static ~200-token charter establishing the main model as a pure orchestrator, grading sub-agents by complexity. A `UserPromptSubmit` hook (`preamble`) handles three cases: prompts beginning `Implement the following plan:` auto-run `devflow:implement`; slash commands are silenced; all other prompts get a 2-line orchestrator reminder. Both hooks are silent outside git repos. A sourced `git-marker` helper provides a pure-bash bounded upward walk (64 levels, no subprocess). **Upgrade**: run `devflow init` to register the new `session-start-orchestrator` hook.
- **`agent-teams` Claude Code flag**: bespoke Agent Teams machinery removed; teammate-mode enablement now via the optional `agent-teams` flag (`devflow flags --enable agent-teams`), which sets `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`. The flag defaults to OFF.
- **Triager agent** (opus, blast-radius judgment): dedicated validation-only agent that classifies every review issue using a first-match-wins disposition matrix — SECURITY GATE → FALSE_POSITIVE → BY_DESIGN → FIX_NOW → FIX_SEPARATE → TECH_DEBT / ESCALATED — before any Coder touches code. Reads 30-line context around each reported file:line to verify issues; requires file:line evidence for FALSE_POSITIVE and an ADR or inline comment citation for BY_DESIGN. Never edits code.
- **Coder `issue-fix` mode** for `/resolve`: Coder receives pre-classified FIX_NOW issues from the Triager and applies fixes without re-litigating dispositions (`OPERATION: issue-fix`, `PUSH: false`). A `validation-fix` mode handles Validator gate failures; a `ci-fix` mode handles CI failures.
- **Verification Gate** in `/resolve` Phase 7: Validator (haiku) runs build/typecheck/lint/test against changed files; up to 2 Coder validation-fix retries on FAIL; single `git push` fires at the end of this gate (pass or fail) — never before.
- **New `resolution-summary.md` sections**: `## Decisions Citations`, `## By Design`, `## Fix Separately`, `## Escalations`, `## Verification` — all strictly additive over the existing convergence-parser contract (`## Fixed Issues`, `## False Positives` headings and Statistics table rows unchanged). The Triage agent aggregates cited ADR-NNN/PF-NNN IDs from its reasoning column into `## Decisions Citations`; the section is omitted when no citations were made.
- **Rules shadow CLI** (`rules shadow <name>` / `rules unshadow <name>` / `rules list`): shadow a rule with your own version (seeded from the installed rule or built plugin source as fallback), remove a shadow override, and list all known rules with install status and shadow state.
- **Install-report shadow warnings on `devflow init`**: invalid shadows (missing `SKILL.md`, empty rule file, or a directory at the shadow path) are surfaced in the post-install summary without failing init.
- **PR-comment publication gate (D10) and secret scrubber (D11)** for `/code-review` and `/resolve`: Summary comments posted to GitHub are now visibility-gated and secret-scrubbed unconditionally. D10 — the Git agent probes `gh repo view --json visibility` before posting; `PRIVATE` or `INTERNAL` repos receive the full report, everything else (including `PUBLIC`, command error, or unauthenticated) receives a counts-only stub. Fail-closed: any probe error defaults to STUB, never FULL. Configurable via `reviewPublication: auto|full|off` in `.devflow/config.json` (no CLI subcommand; default `auto`). D11 — every body posted to GitHub passes `redact-secrets.cjs` (installed at `~/.devflow/scripts/`) before being sent; the scrubber runs unconditionally, regardless of visibility mode, compliance config, or `reviewPublication` value. If the scrubber exits non-zero or is missing, the post is suppressed and `TRACEABILITY: DEGRADED (redaction unavailable)` is reported — the post never fires. **Stale-install note**: with a `~/.devflow` directory installed before this version (no `redact-secrets.cjs` present), all posting ops report DEGRADED and post nothing; re-run `devflow init` to install the scrubber and restore posting.

- **Compliance wizard step in both init paths** (`src/cli/commands/compliance-prompts.ts`): The compliance framework selection step now runs in **both** the Advanced and Recommended init paths (previously Advanced-only). `shouldRunComplianceStep` gates the step: Advanced always runs it; Recommended only runs it when the mode-select prompt actually fired (`modePromptShown=true`), so `--recommended` and non-TTY invocations remain promptless. The step shows a "Current setting:" note for re-init legibility, uses `p.select` (Yes/No) instead of a `p.confirm` to eliminate Enter-through ambiguity, and emits an outcome line after each answer. Framework-selection prompt choices and the multiselect message are now shared from `compliance-prompts.ts` between `init.ts` and `compliance.ts` (extracted from both). The `--compliance`/`--no-compliance` CLI flags bypass the wizard entirely when passed. The injectable `CompliancePromptIO` seam (mirrors `ProxyPreflightDeps`) enables unit tests to drive all step branches without a real TTY.

- **Dynamic compliance composition** (`src/core/compliance-compose.ts`): The compliance skill (`devflow:compliance/SKILL.md`) and compliance rule are now composed at install time from per-framework fragment files (`src/assets/skills/compliance/frameworks/{id}/fragment.md`) rather than being installed as static all-six blobs. Each fragment provides `## Mapping` (6-column control row), `## Reference` (reference-table blurb), `## Checklist` (0–2 items), and `## Rule` (one ≤200-char bullet) sections that populate 5 SKILL.md tokens (`SCOPE`, `ACTIVE`, `MAPPING`, `CHECKLIST`, `REFERENCES`) and 1 rule token (`RULE_BULLETS`). The existing `${DEVFLOW_COMPLIANCE_FRAMEWORKS}` rule placeholder is retained as a second token and handled by the existing `stampComplianceRule`. Installed artifact layout is unchanged — `references/{id}.md` basenames are preserved even though source files moved to `frameworks/{id}/reference.md`. Shadow SKILL.md without composition tokens passes through byte-identical (C1 passthrough); `devflow compliance --status` now shows `[shadowed, composition skipped — per-framework sections absent]` for such shadows (and `[shadowed]` for shadows that do contain tokens). The `--status` Skill line shows `[shadowed]` when a shadow with tokens is present.

- **`devflow:explore` skill** — structured codebase exploration with optional knowledge-base creation

### Changed
- **`devflow skills list-shadowed` renamed to `devflow skills list`** (BREAKING): `skills list` now shows all known skills with install and shadow state via `validateSkillShadow`. The `list-shadowed` subcommand is removed.
- **`/resolve` pipeline split** (BREAKING): the monolithic Resolver agent (which both validated and fixed issues) is replaced by a Triage + Code pair. The Triage agent (opus) runs a blast-radius disposition pass; the Code agent (sonnet, `OPERATION: issue-fix`) applies fixes. Plugins that declared the `resolver` agent must update their agent list to `[git, triage, code, simplify, validate]`.
- **`devflow init` (Advanced path)**: A proxy prompt (external model routing, default OFF) is now offered after the Claude Code flags selector. On enable during init, the same four-check preflight runs but no relay is spawned and no doctor runs — the first session's `ensure-proxy` hook starts the relay; preflight failure warns and forces proxy off without aborting init. `reapplyAgentMapping` now runs after every post-install file-copy to re-apply saved agent model overrides to freshly installed agent files.
- **`devflow uninstall`**: Now removes proxy artifacts on uninstall — `ensure-proxy` hook registrations, `ANTHROPIC_BASE_URL` from `settings.json`, and the model discovery cache (`~/.devflow/cache/models/`) — in addition to standard command/agent/skill/rule removal.
- **Knowledge index + on-demand Read pattern across all knowledge-consuming commands**: `/resolve`, `/plan`, `/self-review`, `/code-review`, and `/debug` (plus ambient orch equivalents `resolve:orch`, `plan:orch`, `review:orch`, `debug:orch`) now fan a compact index instead of the full ADR/PF corpus. Downstream agents (`triage`, `design`, `simplify`, `scrutinize`, `review`) Read full entry bodies on demand via `devflow:apply-decisions` and `devflow:apply-feature-knowledge`. For `/debug`, knowledge stays orchestrator-local (hypothesis generation) and is not fanned to Explore investigators. Unified placeholder convention: all 11 invocation sites use `"{worktree}"`. Closes PF-011 and fills pre-existing ambient gaps for plan:orch, review:orch, and debug:orch. Token savings: ~75K/run at 10 resolvers with current corpus; scales as O(1) instead of O(entries × agents) as corpus grows.
- **Multi-cycle review loop in `/dynamic-build`** (BREAKING): the review pass now runs exactly once per ticket. `maxCycles`, `reviewBaseSha`, `preFixSha`, `cyclesRun`, `fixedInCycle`, and DELTA REVIEW machinery are removed; the `review_loop` MDS export is renamed `review_pass` (custom MDS hosts importing `review_loop` must update the call site). Fix commits are covered by the fixing Code agent's self-verification and the final Gate 1 #2. See Breaking Changes for the migration path.
- **Learning**: Moved from Stop → SessionEnd hook with 3-session batching (adaptive: 5 at 15+ observations)
- **Learning**: Raised procedural thresholds from 2 to 3 observations with 24h+ temporal spread for both types
- **Learning**: Reduced default `max_daily_runs` from 10 to 5
- **Learning**: Renamed artifact paths: `commands/learned/` → `commands/self-learning/`, `skills/learned-{name}/` → `skills/{name}/`
- **Learning**: Skill artifacts now include `user-invocable: false`, Iron Law section, and `self-learning:` name prefix

- **State-aware re-init** (`devflow init`): re-running init now reads the prior manifest, feature config, and `settings.json` and pre-seeds every prompt with your existing choices — your installed plugin set, feature toggles, Claude Code flags, and view mode are preserved instead of reset to defaults. The Recommended/Advanced question is skipped entirely on re-init. Use `--reset` for a factory reset that ignores all prior state (mutually exclusive with `--plugin`).
- **`self-review` skill** renamed to `quality-gates`

### Removed
- **`/dynamic-wave` command** (BREAKING): the thin full-pipeline driver is removed. Run the three stages directly: `/dynamic-tickets` → `/dynamic-plan` → `/dynamic-build`. The `post-wave-report` Git-agent spawn moved into `dynamic-build`, which now owns `.devflow/docs/waves/{slug}/` output. The stale installed command file is removed automatically by the orphan sweep on the next `devflow init`. See Breaking Changes for the migration path.
- **`devflow-audit-claude` plugin and `/audit-claude` command** (BREAKING): The CLAUDE.md audit plugin is removed. `--plugin=audit-claude` is now rejected by `devflow init`; stale `devflow-audit-claude` entries in existing manifests are silently pruned by `DELETED_PLUGIN_NAMES` on the next partial reinstall. The `claude-md-auditor` agent and `audit-claude.md` command are deleted; the orphan sweep removes any previously installed copies automatically.
- **Non-selectable optional carry mechanism**: `resolveNonSelectableOptionalCarry` and `applyNonSelectableCarry` deleted from `init-seed.ts`. The carry was guarding a now-impossible state (the only non-selectable optional plugin was `devflow-audit-claude`). A structural invariant test (`EXCLUDED ∩ optional === ∅`) ensures this state stays impossible. No behavior change for users.
- **1.x migration registry and helper modules** (BREAKING): all 20 run-once 1.x upgrade migrations removed from `MIGRATIONS`; helper modules `legacy-decisions-purge.ts`, `decisions-ledger-migration.ts`, `marketplace-cleanup.ts`, and `mkdir-lock.ts` deleted. The migration framework stays for future 2.x entries. No 1.x → 2.0 upgrade path.
- **Native `claude plugin install` path** (BREAKING): the `claude plugin install` code path is removed; `installViaFileCopy` (file copy) is the sole install mechanism for all Devflow assets.
- **`extraKnownMarketplaces` registration from settings template**: the Devflow marketplace entry is no longer written to `~/.claude/settings.json` on install.
- **SHADOW_RENAMES migration machinery**: the `SHADOW_RENAMES` constant and associated migration logic for renaming skill shadow directories are removed; no active renames remain.
- **Agent Teams init flags** (BREAKING): `--teams` / `--no-teams` flags removed from `devflow init`. Projects that were using Devflow-managed `teammateMode: "auto"` will have that setting cleaned up automatically on the next `devflow init` or `devflow uninstall` run.
- **Resolver agent**: retired in favor of the Triage + Code split. The `resolver` agent file is removed from installs on `devflow init` by the orphan sweep.

- **`implementation-patterns` skill** (merged into `patterns`)
- **`search-first` skill** (merged into `research`)

### Fixed
- **`devflow agents` TUI — four defects fixed**:
  - **Fix 1 (alias rendering)**: GPT model aliases (`sol`, `terra`, `luna`) previously rendered with a parenthetical canonical-id annotation (`sol (gpt-5.6-sol)`). The picker cycle is now built from `pickerNames(catalog.models)` — aliases only; canonical id only when a model has no aliases. Aliases render bare. Stored canonical ids (e.g. `gpt-5.6-sol` saved via `--set`) are normalized to their alias on read by `buildPickerNameMap` — no disk write. `catalog.aliasToId` is no longer referenced in `render.ts`.
  - **Fix 2 (inertness at selection time)**: `mergeTuiRowsIntoMapping` extracted from `applyTuiSave` as an exported pure helper — only dirty rows modify the mapping (inertness guarantee). `rowState(row, proxyEnabled)` added to `state.ts` as a single source of truth for TUI row state. Save outro wording aligned with `--set` output (dropped "Saved. " prefix).
  - **Fix 3 (install state + orphan visibility)**: `AgentRow` and `InitRowInput` gain required `installed` and `inRegistry` fields. `buildTuiState` calls `readInstalledAgentNames` (one `readdir`, no per-agent `fs.access`) and appends orphan rows — arbitrary keys from `agent-models.json` not present in the registry — with `inRegistry: false`. A 4th **STATE** column is added to the TUI frame (AGENT 18, MODEL 32, EFFORT 13, STATE 14 = 79 ≤ 80), showing `active` / `saved-inactive` / `not installed` / `unknown`. `stripAnsi(row.name)` is mandatory before name-cell rendering to prevent ANSI injection via hostile JSON keys.
  - **Fix 4 (capitalized names)**: `formatAgentName` added to `render.ts` with exactly ONE call site — title-cases each hyphen-separated segment of the agent name for TUI display only (e.g. `bug-analyzer` → `Bug-Analyzer`). `--list` output remains lowercase because the AGENT column is an identifier users copy into `--set`, which exact-matches.
- **Learning**: reject observations with empty id/type/pattern fields
- **Learning**: Handle string-typed `.message.content` in transcript extraction (was only handling arrays)
- **Learning**: Eliminate empty-array loop noise when Sonnet returns no observations
- **Learning**: Race condition in batch file handoff (atomic `mv` replaces `cp`+`rm`)
- **Learning**: `--enable` now auto-upgrades legacy Stop hook to SessionEnd
- **Learning**: `--status` detects legacy hook and shows upgrade instructions

---

## [1.8.3] - 2026-03-22

### Fixed
- **HUD**: version upgrade notice persists after install — cache now stores only npm `latest`, reads installed version live

---

## [1.8.2] - 2026-03-22

### Fixed
- **Ambient mode**: skills not loading despite correct classification — reordered instructions so Skill tool invocations happen before any text output

---

## [1.8.1] - 2026-03-22

### Changed
- **Init wizard**: individual feature prompts with explanatory notes replace extras multiselect
- **Init wizard**: scope-aware `.claudeignore` batch install across all discovered projects (user scope)
- **Init wizard**: project discovery via `~/.claude/history.jsonl` to find all Claude-used git repos
- **Init wizard**: managed settings sudo confirmation moved to prompt phase (before spinner)
- **Init wizard**: safe-delete prompt moved to prompt phase for uninterrupted install

### Added
- `--hud` flag for `devflow init` to explicitly enable HUD
- `discoverProjectGitRoots()` utility for finding projects from Claude history

### Removed
- Extras multiselect (`buildExtrasOptions`) — replaced by individual feature prompts

---

## [1.8.0] - 2026-03-22

### Added
- **Configurable HUD** replacing bash statusline — 14 components, on/off model (#155)
- **HUD components**: directory, git branch, ahead/behind, diff stats, release info, worktree count, model, context usage, version badge, session duration, session cost, usage quota, todo progress, config counts
- **`--hud-only` flag** for standalone HUD install
- **`--no-hud` flag** to skip HUD during init
- **`devflow hud` command** (--status, --enable, --disable, --detail, --no-detail)
- **Version upgrade notification**: `✦ Devflow vX.Y.Z · update: npx devflow-kit init` (yellow, always visible even when HUD disabled)
- **Skill shadowing docs** and HUD options added to README (#156)
- **Simplifier agent** — 8 structured slop detection categories (#120)
- **Scrutinizer agent** — stub detection patterns with reference file (#121)
- **Shepherd agent** — goal-backward verification, artifact depth checking, stub type, re-verification (#124)

### Changed
- Init flow: HUD preset picker (5 options) → simple yes/no confirm
- `--disable` keeps statusLine registered (version badge still renders)
- Manifest `features.hud` field: `string|false` → `boolean`

### Fixed
- HUD base branch detection matching raw commit hashes from reflog (#156)
- HUD comparing main vs main (0/0 always) — now compares against origin/main

### Removed
- HUD preset system (minimal/classic/standard/full)
- `--configure`, `--preset`, `--hud <preset>` flags
- `speed`, `tool-activity`, `agent-activity` components

---

## [1.7.0] - 2026-03-20

### Added
- **Version update notification** — statusline shows magenta `⬆ X.Y.Z` badge when newer devflow-kit is available (24h cached npm check, fully async)

### Fixed
- **Skimmer agent** — enforce rskim usage via `tools: ["Bash", "Read"]` platform restriction and strict sequential workflow; prevents fallback to Grep/Glob
- **Init multiselect** — remove redundant "(optional)" suffix from plugin hints
- **Init multiselect** — hide `audit-claude` plugin (not production-ready; still installable via `--plugin=audit-claude`)
- **Statusline portability** — replace macOS-only `stat -f %m` with portable `get_mtime()` helper (macOS + Linux)

---

## [1.6.1] - 2026-03-20

### Added
- **`--dry-run` flag** for `devflow uninstall` — preview removal plan without deleting anything

### Fixed
- **Ambient skill loading** — removed `allowed-tools` restriction from ambient-router so skills actually load via the Skill tool
- **Ambient hook preamble** — explicit Skill tool instruction ensures models invoke skills rather than responding directly
- **Init wizard** — hide `devflow-ambient` from plugin multiselect (auto-included via ambient prompt)
- **Working memory** — replaced broken `--resume` with transcript-based background updater

---

## [1.6.0] - 2026-03-19

### Added
- **Ambient agent orchestration**: ORCHESTRATED tier spawns agent pipelines for IMPLEMENT, DEBUG, PLAN intents
- **Orchestration skills**: `implementation-orchestration`, `debug-orchestration`, `plan-orchestration` for ambient agent pipelines
- **`knowledge-persistence` skill** (#145) — extraction procedure, lock protocol, loading instructions for project knowledge
- **Knowledge loading phase** (#145) — `/debug`, `/specify`, `/self-review` now load project knowledge at startup
- **Pitfall recording phase** (#145) — `/code-review`, `/resolve` record pitfalls to `.memory/knowledge/pitfalls.md`
- **Knowledge directory** (#145) — `.memory/knowledge/` with `decisions.md` (ADR-NNN, append-only) and `pitfalls.md` (area-specific gotchas)

### Changed
- **Ambient mode**: Three depth tiers (QUICK/GUIDED/ORCHESTRATED) replacing old QUICK/GUIDED/ELEVATE
- **Ambient mode**: GUIDED tier for small-scope IMPLEMENT (≤2 files), simple DEBUG, focused PLAN, and REVIEW — main session with skills + Simplifier
- **Ambient mode**: BUILD intent renamed to IMPLEMENT for clarity
- **Coder agent**: Added `test-driven-development` and `search-first` to permanent skills
- **Command phase numbering** (#145) — renumbered fractional phases to sequential integers across 12 command files

### Fixed
- **Agent metadata** (#146) — fixed `subagent_type` in debug, added missing YAML frontmatter
- **Plugin count** (#146) — corrected to "8 core + 9 optional"
- **Skills catalog** (#146) — cataloged 3 missing skills in reference
- **Debug command** (#147) — removed non-standard `name=` parameter
- **Plugin descriptions** (#147, #148) — synced across plugin.json, plugins.ts, marketplace.json
- **Simplifier agent** (#148) — added Output/Boundaries sections
- **Plugin metadata** (#148) — added homepage/repository/license/keywords to 3 plugins

### Removed
- **`/ambient` command**: Ambient mode is now hook-only. Use `devflow ambient --enable` to activate.

### Behavioral Changes
- EXPLORE intent now always classifies as QUICK (was split QUICK/GUIDED)
- Simple text edits ("Update the README") classify as QUICK (was BUILD/GUIDED)
- Debug agent budget cap removed — agents scale to investigation needs

---

## [1.5.0] - 2026-03-13

### Added
- **Search-first skill** (#111) — New skill enforcing research before building custom utility code. 4-phase loop: Need Analysis → Search (via Explore subagent) → Evaluate → Decide (Adopt/Extend/Compose/Build)
- **Reviewer confidence thresholds** (#113) — Each review finding now includes a visible confidence score (0-100%). Only ≥80% findings appear in main sections; lower-confidence items go to a capped Suggestions section. Adds consolidation rules to group similar issues and skip stylistic preferences
- **Version manifest** (#91) — Tracks installed version, plugins, and features in `manifest.json`. Enables upgrade detection during `devflow init` and shows install status in `devflow list`

### Fixed
- **Synthesizer review glob** — Fixed `${REVIEW_BASE_DIR}/*-report.*.md` glob that matched zero reviewer files; now uses `${REVIEW_BASE_DIR}/*.md` with self-exclusion

---

## [1.4.0] - 2026-03-09

### Added
- **Smart branch naming** — `/implement #42` auto-derives branch names from issue labels and title (e.g., `feature/42-add-jwt-auth`); free-text tasks infer type from keywords (e.g., `/implement fix login bug` → `fix/login-bug`)

### Fixed
- **Code review file detection** — Corrected file detection and skill check logic in `/code-review`

### Changed
- **Author standardization** — Unified author name to Dean0x across marketplace and plugin manifests

---

## [1.3.3] - 2026-03-09

### Changed
- **Sudo trust prompt** — Managed settings now shows a clear explanation, a copy-pasteable verification prompt, and an explicit fallback option before any password prompt

### Added
- **Managed settings test coverage** — Unit tests for `installManagedSettings` two-stage write logic

---

## [1.3.2] - 2026-03-08

### Changed
- **Init prompt improvements** — Agent Teams marked as experimental with recommendation to disable; ambient mode now defaults to enabled (recommended)
- **Init flags documented** — Added `--ambient`/`--no-ambient` and `--memory`/`--no-memory` to README

---

## [1.3.1] - 2026-03-08

### Fixed
- **Background memory updater silent Write failures** — Added Read permission for memory files (Claude Code enforces Read-before-Write), read-only git commands for fresh context, mtime validation to detect silent failures, and stdout logging for debugging

---

## [1.3.0] - 2026-03-08

### Added
- **Skill shadowing** — `devflow skills shadow <name>` copies a skill for personal overrides
  - `devflow skills unshadow <name>` restores the original
  - `devflow skills list-shadowed` shows active overrides
  - Shadowed skills are preserved during `devflow init` (not overwritten)
  - Uninstall warns about remaining shadow files
- **Cross-platform hook wrapper** — `run-hook` polyglot entry point for Windows compatibility
  - Discovers bash on Windows (Git Bash, WSL, MSYS2) via standard paths
  - All hook scripts renamed to drop `.sh` extension
- **Ambient skill injection at session start** — `session-start-memory` hook injects `ambient-router` SKILL.md directly into context
  - Eliminates the need for a Read tool call to load the ambient router
  - Only activates when ambient mode is enabled
- **Skill activation integration tests** — `vitest.integration.config.ts` + helpers for live classification tests
  - Separate `npm run test:integration` for tests requiring `claude` CLI

### Changed
- **Ambient depth labels renamed** — STANDARD→GUIDED, ESCALATE→ELEVATE for clarity
  - GUIDED: skills guide the response; ELEVATE: elevate to a full workflow
- **Hook commands use `run-hook` dispatch** — Settings template and CLI now register hooks via `run-hook <name>` instead of direct `.sh` paths
- **`devflow init` auto-upgrades hook format** — Removes old `.sh`-style hooks before re-adding, ensuring existing installs migrate seamlessly
- **Skill descriptions audited** — All 12 review-only skills updated to trigger-format (`"This skill should be used when..."`)
- **Skills architecture docs** — Added description rules section with good/bad examples
- **`chmod` skipped on Windows** — `chmodRecursive` no longer runs on `win32` platform

### Fixed
- **Ambient preamble missing skill path** — Hook now tells Claude to `Read` skills from `~/.claude/skills/<name>/SKILL.md`
- **Ambient `--status` hook path parsing** — Handles `run-hook <name>` format instead of assuming direct `.sh` path

---

## [1.2.0] - 2026-03-05

### Added
- **Polyglot language skills** — Go, Java, Python, and Rust skill plugins with comprehensive patterns
  - Go: error handling, interfaces, concurrency (errgroup, worker pools, fan-out/fan-in)
  - Java: records, sealed classes, streams, composition over inheritance
  - Python: type hints, protocols, dataclasses, async patterns
  - Rust: ownership, error handling (`thiserror`/`anyhow`), type system, concurrency
  - Skills: 26 → 30, Plugins: 9 → 17
- **Optional plugin architecture** — Language/ecosystem plugins (`optional: true`) not installed by default
  - Install selectively: `devflow init --plugin=go --plugin=python`
  - Existing skills (typescript, react, accessibility, frontend-design) moved to optional plugins
  - `devflow-core-skills` no longer bundles language-specific skills
- **Conditional language reviews** in `/code-review` command
  - Spawns language-specific Reviewer agents when matching files are in the diff
  - Skill availability check: skips review if optional plugin not installed
- **Dynamic skill loading in Coder agent** — Reads language skills at runtime based on DOMAIN hint instead of static frontmatter dependencies

### Changed
- **`devflow-core-skills`** no longer includes typescript, react, accessibility, or frontend-design skills (moved to optional plugins)
- **Coder agent** frontmatter trimmed from 14 skills to 6 core skills; language skills loaded dynamically

### Fixed
- **Deprecated `grpc.WithInsecure()`** in Go concurrency examples → replaced with `grpc.WithTransportCredentials(insecure.NewCredentials())`
- **Deprecated `datetime.utcnow`** in Python dataclass example → replaced with `datetime.now(timezone.utc)`
- **SQL injection** in Python async streaming example → replaced raw query with parameterized query
- **Deprecated `<Context.Provider>`** in React examples → replaced with `<Context>` (React 19+)
- **Deprecated `useRef<T>()`** without argument in React patterns → replaced with `useRef<T | undefined>(undefined)` (React 19+)
- **Non-portable `NodeJS.Timeout`** in TypeScript debounce/throttle → replaced with `ReturnType<typeof setTimeout>`
- **Unsafe `Function` type** in TypeScript type guard → replaced with `(...args: unknown[]) => unknown`
- **Go test file exclusion** removed from go skill activation (test files are valid Go code)

---

## [1.1.0] - 2026-03-04

### Added
- **Ambient mode** — New `devflow-ambient` plugin with `/ambient` command for proportional quality enforcement
  - Intent classification (BUILD/DEBUG/REVIEW/PLAN/EXPLORE/CHAT) auto-loads relevant skills
  - Three depth tiers: QUICK (zero overhead), GUIDED (2-3 skills), ELEVATE (nudge to workflows)
  - Always-on mode via `devflow ambient --enable` or `devflow init --ambient`
  - New `ambient-router` skill for intent/depth classification
  - New `test-driven-development` skill (auto-activates for BUILD tasks)
  - Skills: 24 → 26, Plugins: 8 → 9
- **Working memory enhancements** — Structured cross-session context preservation
  - Structured sections: Now, Progress, Decisions, Modified Files, Context, Session Log
  - Toggleable via `devflow memory --enable/--disable/--status` or `devflow init --memory/--no-memory`
  - `PROJECT-PATTERNS.md` extraction — background hook accumulates patterns across sessions
  - Directory separation: `.memory/` (session state) vs `.docs/` (reviews/design artifacts)
  - Auto-migration from `.docs/` to `.memory/` with no-clobber semantics
  - Auto-adds `.memory/` and `.docs/` to `.gitignore` on first hook run

### Changed
- **Background agent permissions** — Replaced `--dangerously-skip-permissions` with `--tools "Write"` + `--allowedTools` for restricted file access in memory update hooks
- **Safe-delete auto-upgrade** — `devflow init` now detects outdated safe-delete blocks and silently upgrades them; no manual uninstall/reinstall needed

### Fixed
- **Ambient depth classification** — Intent now drives depth exclusively; removed 20-word threshold that silently downgraded ~32% of BUILD/DEBUG prompts to QUICK (#73)
- **Safe-delete file existence** — Filter non-existent files before calling `trash` in bash/zsh, fish, and PowerShell Unix blocks; prevents noisy `trash: file doesn't exist` errors on `rm -f` of missing files (#74)
- **Safe-delete deny list** — Expanded `rm` deny patterns from 8 to 21, covering `rm -r`, `rm -fr`, and `rm -f` flag variations that could bypass the `rm -rf`-only patterns (#74)

---

## [1.0.0] - 2026-02-25

### Added
- **Agent Teams integration** - Peer-to-peer agent collaboration across workflows
  - `/code-review` uses adversarial review team with debate round and consensus findings
  - `/implement` uses exploration and planning teams with debate, Shepherd↔Coder direct dialogue
  - New `/debug` command for competing hypothesis investigation with agent teams
  - `agent-teams` foundation skill with team spawning, challenge protocol, consensus formation
  - Graceful fallback to parallel subagents when Agent Teams is unavailable
- **`devflow-debug` plugin** - New plugin for bug investigation
  - `/debug` command spawns 3-5 hypothesis investigators
  - Adversarial debate where agents actively disprove each other's theories
  - Root cause analysis report with confidence levels
- **`accessibility` skill** - WCAG 2.1 AA patterns for keyboard navigation, ARIA, contrast
  - Iron Law: EVERY INTERACTION MUST BE POSSIBLE WITHOUT A MOUSE
  - Auto-triggers when creating UI components, forms, or interactive elements
- **`frontend-design` skill** - Intentional visual design patterns (Anthropic's 4 Dimensions)
  - Iron Law: AESTHETICS MUST HAVE INTENT
  - AI slop detection (purple-pink gradients, Inter without rationale, everything centered)
  - Auto-triggers when working with CSS, styling, or visual design
- **Enhanced `react` skill** - Added 5 new categories from Vercel best practices
  - Async Parallelization (Promise.all for independent fetches)
  - Bundle Size (no barrel imports, lazy loading)
  - Re-render Optimization (primitive deps, stable callbacks)
  - Image Optimization (dimensions, lazy loading, aspect-ratio)
  - Data Structure Performance (Set/Map for O(1) lookups)
- **Conditional frontend reviews** in `/code-review` command
  - `react` review (if .tsx/.jsx files changed)
  - `accessibility` review (if .tsx/.jsx files changed)
  - `frontend-design` review (if .tsx/.jsx/.css/.scss files changed)
- **Glob pattern activation schema** for skills
  - Skills can declare `activation.file-patterns` and `activation.exclude` in frontmatter
  - Future-proofs for conditional skill loading
- **`github-patterns` skill** - Foundation skill for GitHub API interactions
  - Rate limiting patterns (1-2s delays, 60s wait if <10 remaining)
  - Comment deduplication algorithms
  - Line-in-diff validation for PR comments
  - Issue data parsing (acceptance criteria, dependencies)
  - Branch name generation from issues
  - Tech debt management patterns (archive on overflow)
  - Iron Law: RESPECT RATE LIMITS OR FAIL GRACEFULLY
- **Unified `Git` agent** - Single parameterized agent for all git/GitHub operations
  - `fetch-issue` operation: Fetches GitHub issue details with acceptance criteria and suggested branch name
  - `comment-pr` operation: Creates PR inline comments with deduplication and rate limiting
  - `manage-debt` operation: Updates tech debt backlog issue with semantic deduplication
  - `create-release` operation: Creates GitHub release with version tag
  - Replaces: GetIssue, Comment, TechDebt agents
- **`git-workflow` skill** - Unified commit and PR patterns (atomic commits, message format, PR quality)
  - Iron Law: ATOMIC COMMITS OR NO COMMITS
  - Auto-triggers when staging files, creating commits, or opening PRs
- **Iron Laws** - Every skill now has a single, non-negotiable core principle
  - 24 Iron Laws across all skills (e.g., "NEVER THROW IN BUSINESS LOGIC", "NO FAKE SOLUTIONS")
  - Automatically enforced when skills activate
  - Consistent format: `## Iron Law` section in each SKILL.md
- **Clarification Gates** for `/specify` command
  - Gate 0: Confirm understanding before exploration
  - Gate 1: Validate scope and priorities after exploration
  - Gate 2: Confirm acceptance criteria before issue creation
  - No gate may be skipped - explicit user approval required
- **Security deny list** via OS-level managed settings (140 blocked operations)
  - System destruction (rm -rf, dd, mkfs, shred)
  - Code execution (curl|bash, eval, exec)
  - Privilege escalation (sudo, su, doas, pkexec)
  - Permission changes (chmod 777, chown root)
  - System control (kill -9, reboot, shutdown)
  - Data exfiltration (netcat, socat, telnet)
  - Sensitive file reads (.env, SSH keys, AWS credentials)
  - Package globals (npm -g, pip --system)
  - Resource abuse (fork bombs, crypto miners)
- **`ENABLE_TOOL_SEARCH`** environment variable in settings
  - Deferred MCP tool loading until needed
  - ~85% token reduction for conversations with many MCP tools
- **Context usage percentage** in statusline
  - Replaces binary "exceeds 200k" warning
  - Color-coded: Green (<50%), Yellow (50-80%), Red (>80%)
  - Calculated from `context_window.current_usage` data
- **Working Memory hooks** — Automatic session continuity via stop/session-start/pre-compact hooks (#59)
  - Background haiku updater writes `.docs/WORKING-MEMORY.md` asynchronously
  - SessionStart hook injects previous memory + git state on startup
  - mkdir-based locking for concurrent session safety
- **Teams/no-teams command variants** — Install-time selection of Agent Teams vs parallel subagents (#61)
  - `--teams`/`--no-teams` CLI flags with TTY confirmation prompt
  - Variant-aware installer copies correct `.md` files
  - `stripTeamsConfig()` removes teams env vars when disabled

### Changed
- **Lean agent and command redesign** - Major refactoring reducing 3,653 lines to 844 (-77%)
  - Commands: `/implement` (479→182), `/specify` (631→179), `/devlog` (408→113), `/code-review` (312→136)
  - Agents: Coder, Synthesizer, Reviewer, Git, Devlog, CatchUp, Skimmer, Simplifier
  - Removed embedded bash scripts, verbose templates, redundant explanations
  - Preserved all workflows, agent invocations, and architecture
- **Agent model assignments** - Simplified to inherit vs haiku
  - `inherit`: Coder, Reviewer, Simplifier, Skimmer (use orchestrator's model)
  - `haiku`: Synthesizer, Git, Devlog, CatchUp (fast, simple operations)
- `/specify` now requires explicit user confirmation at each gate
- Statusline shows actual percentage instead of just large context warning
- Settings template includes permissions.deny and env configuration
- Commit and PR patterns now auto-activate via skills instead of requiring explicit commands
- **Skills consolidation** — 28 skills merged to 24
  - `test-design` + `tests-patterns` → `test-patterns`
  - `commit` + `pull-request` → `git-workflow`
  - `code-smell` absorbed into `core-patterns`
  - `codebase-navigation` removed (redundant with Explore agent)
  - `devflow-` prefix dropped from all skill names
- **Managed settings** replace `--override-settings` flag — OS-level deny list installed to system-managed path, non-overridable by user settings
- **CLAUDE.md creation removed** — opinionated template no longer forced on users during init
- **`--teams` default flipped to off** — Agent Teams now opt-in via `--teams` flag
- **`/review` renamed to `/code-review`** — Plugin directory, command files, CLI registry, and all cross-references updated for clarity
- **Landing page** — Reference badge and repo homepage URL added

### Removed
- **`/commit` command** - Replaced by `git-workflow` skill (use `git commit` directly)
- **`/pull-request` command** - Replaced by `git-workflow` skill (use `gh pr create` directly)
- **`/breakdown` command** - Removed (use natural conversation or TodoWrite directly)
- **`/release` command** - Removed (use manual release process)
- **`/resolve-comments` command** - Removed (address PR comments directly)
- **`/run` command** - Removed (use `/implement` for full lifecycle)
- **`Commit` agent** - Patterns moved to `git-workflow` skill
- **`PullRequest` agent** - Patterns moved to `git-workflow` skill
- **`Release` agent** - Removed (use manual release process)
- **`/catch-up` command** - Superseded by Working Memory hooks (automatic context restoration)
- **`/devlog` command** - Superseded by Working Memory hooks (automatic session logging)
- **`catch-up` agent** - No longer needed with automatic Working Memory
- **`devlog` agent** - No longer needed with automatic Working Memory
- **`GetIssue` agent** - Replaced by Git agent (operation: fetch-issue)
- **`Comment` agent** - Replaced by Git agent (operation: comment-pr)
- **`TechDebt` agent** - Replaced by Git agent (operation: manage-debt)

### Fixed
- **Statusline base branch detection** — Layered 4-tier fallback (branch reflog → HEAD reflog → `gh pr view` cache → main/master) replaces hardcoded main/master check; fixes incorrect diff stats for branches off `develop`, `staging`, etc. (#70)
- **Stale CLAUDE.md in files array** — Removed from `package.json` after CLAUDE.md creation was dropped
- **Skimmer agent** — Use `npx rskim` to eliminate global install requirement (#60)
- **Working Memory throttle race** — Marker file prevents concurrent updater spawns during Agent Teams sessions (#62)
- **Working Memory diagnostics** — stderr captured to log file instead of swallowed (#62)

---

## [0.9.0] - 2025-12-04

### Added
- **`/get-issue` command** - Fetch GitHub issue details and create working branch
  - Fetch issue by number (`/get-issue 42`) or search term (`/get-issue fix login`)
  - Display comprehensive issue details (title, body, labels, assignees, comments)
  - Auto-generate branch names: `{type}/{number}-{slug}`
  - Branch type derived from labels (feature, fix, docs, refactor, chore)
  - Pre-flight checks for gh authentication and repository validation
- **`get-issue` sub-agent** - Specialized agent for GitHub issue workflow

### Changed
- Optimized sub-agent model selection - 5 sub-agents switched to haiku model (get-issue, pull-request, project-state, tech-debt, pr-comments)
- Minimized command files - `/get-issue` (16 lines) and `/pull-request` (20 lines) delegate to sub-agents

---

## [0.8.1] - 2025-12-02

### Added
- **`--verbose` flag for `devflow init`** - Clean, command-focused output by default
  - Default output shows only version, available commands, and docs link
  - Use `--verbose` for detailed installation progress, paths, and skills list
  - Improves first-run experience by reducing noise

### Changed
- Refactored init command output rendering into separate functions
- Extracted command and skill lists into maintainable constants

---

## [0.8.0] - 2025-11-21

### Added
- PR comments and tech debt tracking for code-review command
- Robustness improvements (rate limiting, auto-archive for tech debt)

### Changed
- Split code-review into three specialized sub-agents (code-review, pr-comments, tech-debt)
- Simplified code-review Phase 1 setup

---

## [0.7.0] - 2025-11-16

### Added
- **`/brainstorm` command** - Explore design decisions and architectural approaches
  - Launches brainstorm sub-agent for structured exploration
  - Analyzes trade-offs between different approaches
  - Saves exploration to `.docs/brainstorm/`
- **`/design` command** - Create detailed implementation plans with integration points
  - Launches design sub-agent for concrete planning
  - Studies existing codebase patterns
  - Saves implementation plan to `.docs/design/`
- **`/breakdown` command** - Quick task decomposition without interaction
  - Renamed from `/plan-next-steps` for conciseness
  - Extracts action items from conversation
  - Saves todos immediately without triage

### Changed
- **`/plan` command** - Redesigned for deliberate issue triage
  - Examine each issue individually (what, why, severity)
  - Three-way decision: implement now, defer to GitHub issue, or skip
  - Creates and locks actual GitHub issues via `gh` CLI
  - Applies orchestration principle (minimal tools)
- **`/commit` command** - Execute immediately without user confirmation
  - Trust agent judgment after safety checks pass
  - Only abort for genuine issues (secrets, credentials)
  - Faster workflow without back-and-forth
- **`/run` command** - Streamlined from 507 to ~100 lines (renamed from `/implement`)
  - Removed over-engineered interactive triage
  - Focus on efficient task execution
  - Only stop for genuine design decisions
- **Documentation framework** - Standardized across all agents
  - Timestamps: YYYY-MM-DD_HHMM (sortable, readable)
  - Branch slugs: sanitize `/` to `-` for file paths
  - Consistent `.docs/` directory structure
- **Research skill** - Updated to use brainstorm agent
  - Auto-launches brainstorm for unfamiliar features
  - Suggests `/design` after exploration completes

### Removed
- **`/research` command** - Replaced by `/brainstorm` + `/design` workflow
- **`/plan-next-steps` command** - Renamed to `/breakdown`
- **research sub-agent** - Replaced by brainstorm and design agents

### Breaking Changes
- `/plan-next-steps` renamed to `/breakdown`
- `/research` command removed (use `/brainstorm` + `/design`)
- `/plan` behavior completely changed (triage vs batch selection)

## [0.6.1] - 2025-11-04

### Fixed
- Skills installation structure for auto-discovery - Skills are now installed directly under `~/.claude/skills/` instead of `~/.claude/skills/devflow/`, enabling Claude Code to properly discover and auto-activate them
- Uninstall command now correctly removes individual skill directories
- Migration cleanup for users upgrading from nested to flat skill structure

## [0.6.0] - 2025-11-03

### Added

#### Complete PR Workflow Commands
- **`/plan` command** - Interactive planning with design decisions
  - Extracts actionable tasks from discussion
  - Presents tasks to user for selection via interactive UI
  - Saves only chosen tasks to todo list
  - Enables focused, intentional work sessions
- **`/pull-request` command** - Smart PR creation with auto-generated descriptions
  - Analyzes all commits and changes in branch
  - Generates comprehensive PR description automatically
  - Includes summary, key changes, and test plan
  - Supports `--draft` flag and custom base branch
  - Uses new pull-request sub-agent for deep analysis
- **`/resolve-comments` command** - Systematic PR feedback resolution
  - Fetches PR review comments via GitHub CLI
  - Triages comments with user (implement, respond, defer)
  - Implements changes and updates PR
  - Posts replies to reviewers
  - Tracks completion status

#### Enhanced Audit System
- **Three-category reporting** - All 9 review agents refactored for clearer feedback
  - **🔴 Issues in Your Changes** - NEW vulnerabilities/problems introduced (BLOCKING)
  - **⚠️ Issues in Code You Touched** - Problems near your changes (SHOULD FIX)
  - **ℹ️ Pre-existing Issues** - Legacy problems unrelated to PR (INFORMATIONAL)
  - Prevents scope creep in code reviews by clearly separating what you introduced
- **New pull-request sub-agent** - Comprehensive PR analysis specialist
  - Analyzes commit history and code changes
  - Generates structured PR descriptions
  - Identifies breaking changes and migration paths
  - Creates test plans and verification steps

### Changed

#### Code Review Command Rewrite
- **Completely rewritten `/code-review` command** - Better orchestration and synthesis
  - Orchestrates all review sub-agents in parallel for faster execution
  - Synthesizes findings from three-category reports
  - Generates actionable summary with clear priorities
  - Separates blocking issues from informational findings
  - Provides focused feedback on what actually needs fixing

#### Type Safety Improvements
- **Enhanced error handling in CLI** - Proper TypeScript type guards
  - Added `NodeSystemError` interface with proper typing
  - Created `isNodeSystemError()` type guard function
  - Replaced `error: any` with `error: unknown` in init command
  - Safely checks `error.code` property with type guard
  - Maintains runtime behavior while improving type safety

### Fixed

#### Documentation
- **README CLI examples** - Corrected command invocation format
  - Fixed examples to use `npx devflow-kit` instead of `devflow`
  - Ensures users can successfully run installation commands
- **Statusline metrics** - Fixed container-specific resource monitoring
  - Now reads container-specific CPU and memory metrics correctly
  - Removed redundant CPU and memory metrics from statusline implementation
  - Improved accuracy for Docker container environments

---

[0.6.0]: https://github.com/dean0x/devflow/compare/v0.5.0...v0.6.0

## [0.5.0] - 2025-10-24

### Added

#### Installation Scope Support
- **Two-tier installation strategy** - Choose between user-wide and project-specific installation
  - **User scope** (default): Install to `~/.claude/` for all projects
  - **Local scope**: Install to `<git-root>/.claude/` for current project only
  - Interactive prompt with clear descriptions when `--scope` flag not provided
  - CLI flag: `devflow init --scope <user|local>`
  - Automatic .gitignore updates for local scope (excludes `.claude/` and `.devflow/`)
  - Perfect for team projects where Devflow should be project-specific

#### Smart Uninstall with Scope Detection
- **Auto-detection of installed scopes** - Intelligently finds and removes Devflow installations
  - Automatically detects which scopes have Devflow installed (user and/or local)
  - Default behavior: Remove from all detected scopes
  - Manual override: `--scope <user|local>` to target specific scope
  - Clear feedback showing which scopes are being uninstalled
  - Graceful handling when no installation found

### Changed

#### Code Quality Improvements
- **Extracted shared utilities** - Eliminated code duplication between init and uninstall commands
  - Created `src/cli/utils/paths.ts` for path resolution functions
  - Created `src/cli/utils/git.ts` for git repository operations
  - Reduced duplication by ~65 lines
  - Single source of truth for path and git logic

#### Performance Optimizations
- **Eliminated redundant git detection** - Cache git root result for reuse
  - Previously called `git rev-parse` twice during installation
  - Now cached once and reused throughout installation process
  - Faster installation, especially in large repositories

### Fixed

#### CI/CD Compatibility
- **TTY detection for interactive prompts** - Prevents hanging in non-interactive environments
  - Detects when running in CI/CD pipelines, Docker containers, or automated scripts
  - Falls back to default scope (user) when no TTY available
  - Clear messaging when non-interactive environment detected
  - Explicit instructions for CI/CD usage: `devflow init --scope <user|local>`

#### Security Hardening
- **Environment variable path validation** - Prevents malicious path overrides
  - Validates `CLAUDE_CODE_DIR` and `DEVFLOW_DIR` are absolute paths
  - Warns when paths point outside user's home directory
  - Prevents path traversal attacks via environment variables
  - Security-first approach to custom path configuration

### Documentation
- **Installation Scopes section** in README with clear use cases
- **Updated CLI commands table** with scope options for init and uninstall
- **Migration guide** for existing users (scope defaults to user for compatibility)
- **.gitignore patterns** documented for local scope installations

---

## [0.4.0] - 2025-10-21

### Added

#### Skills Infrastructure
- **Auto-activating skills system** - Intelligent context-aware capabilities that activate when relevant
  - Skills replace standalone commands with intelligent activation patterns
  - 7 new skills: research, debug, devlog, test-generation, api-integration, data-migration, refactoring-assistant
  - Skills displayed on devflow init with clear descriptions
  - Installed to `~/.claude/skills/devflow/` directory
  - Automatic activation based on conversation context

#### Smart Interactive Commands
- **/run command** - Orchestrator for guided feature implementation (originally `/implement`)
  - Interactive workflow for planning, research, and execution
  - Integrates with project-state agent for context gathering
  - Guides through research, design, implementation, and testing phases
  - Prevents blind coding by requiring user approval at each stage

#### Command→Agent→Skill Architecture
- **Dual-mode pattern** - Commands for explicit invocation, skills for auto-activation
  - Commands: `/research`, `/debug` for explicit user requests
  - Skills: Auto-activated versions when conversation context matches
  - Clear separation of concerns and activation modes
  - Documented pattern for extending Devflow functionality

#### Enhanced /devlog Command
- **Orchestrator pattern** - Refactored to use project-state agent
  - Delegates project analysis to specialized agent
  - Cleaner separation of orchestration vs analysis logic
  - More maintainable and extensible architecture
  - Comprehensive session documentation with context gathering

### Changed
- **Skills-first approach** - research and debug migrated to dual-mode (command + skill)
  - Commands remain for explicit invocation
  - Skills provide automatic activation based on context
  - No loss of functionality, enhanced discoverability

### Fixed
- **Security vulnerability** - Added input validation for execSync to prevent command injection
  - Validates all user input before shell execution
  - Proper escaping and sanitization
  - Security hardening in CLI commands

- **Uninstall bug** - Fixed cleanup issue and refactored CLI to namespace pattern
  - Proper cleanup of all installed assets
  - Consistent namespace pattern across CLI
  - Improved error handling and user feedback

### Documentation
- **Comprehensive skills guide** - Added to README and CLAUDE.md
  - Detailed explanation of skills infrastructure
  - How to create new skills
  - When to use skills vs commands
  - Auto-activation patterns and best practices

- **Development guide updates** - Enhanced CLAUDE.md for contributors
  - Skills development patterns
  - Command→Agent→Skill architecture explanation
  - Testing guidelines for dual-mode functionality

- **Documentation gap fixes** - Addressed critical gaps from code review
  - Improved clarity and completeness
  - Fixed missing examples and use cases
  - Better organization and navigation

---

## [0.3.3] - 2025-10-19

### Fixed
- **Statusline path resolution** - Use absolute paths instead of tilde (~) for reliable execution
- **Audit report organization** - Formalized structured storage for all review reports
  - Branch-specific directories: `.docs/reviews/<branch-name>/`
  - Timestamped reports for historical tracking
  - Standardized naming: `<review-type>-report.<timestamp>.md`
  - Standalone directory for direct agent invocations
  - Applied consistently across all 9 review agents

### Added
- **Release notes persistence** - Save comprehensive release notes to `.docs/releases/RELEASE_NOTES_v<version>.md`
- **Documentation verification** - Release agent now verifies documentation alignment
  - Checks version references across ROADMAP, READMEs, CHANGELOG
  - Detects monorepo subpackages
  - Provides search-and-replace commands for fixing mismatches
- **Production build standards** - Global CLAUDE.md guidelines for production optimization
  - Never ship test files, debug symbols, or sourcemaps
  - Separate dev/prod build configurations
- **Test suite safety** - Sequential test execution standards to prevent Claude Code crashes
  - Memory limits and resource cleanup requirements
  - Framework-specific configuration flags

---

## [0.3.2] - 2025-10-17

### Changed
- **Simplified init command output** - Reduced installation output from ~60-80 lines to ~10-15 lines
- **Unified review commands** - Consolidated /pre-commit and /pre-pr into single /code-review command
- **Streamlined statusline** - Removed cost/API metrics, added CPU/memory monitoring (28% code reduction)

### Improved
- Replaced /catch-up suggestion with comprehensive commands reference for better initial UX

---

## [0.3.1] - 2025-10-17

### Fixed
- **catch-up agent crashes** - Prevent Claude Code session crashes from expensive operations
  - Replaced full-project filesystem scans with surgical `git diff --name-only HEAD~1`
  - Removed automatic test suite execution (prevents timeout crashes)
  - Removed automatic build execution (prevents resource exhaustion)
  - Scoped TODO/FIXME search to recently modified files only (git-based)
  - Maintains user-preferred 5 status document limit
  - Cleaner code with reduced safety comment overhead
  - Critical fix for large codebases that caused Claude Code to hang/crash

## [0.3.0] - 2025-10-16

### Added

#### Language-Agnostic Global CLAUDE.md
- **Global engineering principles** - Universal CLAUDE.md works across all programming languages
  - Strips language-specific syntax, focuses on concepts (Result types, DI, immutability, pure functions)
  - Critical anti-patterns enforcement (NO FAKE SOLUTIONS, FAIL HONESTLY, BE TRANSPARENT)
  - Code quality enforcement (root cause analysis over workarounds)
  - Architecture documentation standards (document patterns, boundaries, exceptions)
  - Type safety best practices, security requirements, naming conventions
  - Structured as ~330 lines of precise, non-bloated global instructions

#### Smart CLAUDE.md Installation
- **Intelligent mounting logic** - Preserves user's existing global configuration
  - Fresh install: Directly installs CLAUDE.md (no conflicts)
  - Existing CLAUDE.md: Preserves user file, creates CLAUDE.devflow.md with merge instructions
  - `--force` flag: Prompts for confirmation, backs up to .backup before override
  - `-y` flag: Auto-approves prompts for automation/CI/CD workflows
  - Parallel implementation to settings.json (consistent UX across installations)
  - Never overwrites without explicit permission

#### TypeScript Auditor Sub-Agent
- **review-typescript** - Specialized TypeScript code quality and type safety auditor
  - Conditional execution: Runs only if .ts/.tsx files changed OR tsconfig.json exists
  - Built-in detection logic (gracefully skips non-TypeScript projects)
  - Comprehensive reviews: type safety config, `any` usage, type assertions, branded types
  - Advanced patterns: discriminated unions, immutability, Result types
  - Code quality: naming conventions, dependency injection, pure functions
  - Severity-based reporting (CRITICAL/HIGH/MEDIUM/LOW) with file:line references
  - Integrated into `/pre-commit` and `/pre-pr` workflows

#### Release Automation Workflow
- **`/release` command** - Project-agnostic release automation for professional releases
  - Multi-step interactive workflow with user confirmations
  - Preview changes before committing, pushing, or publishing
  - Clear rollback instructions if any step fails
  - Comprehensive final summary with verification links

- **release sub-agent** - Specialized agent for safe, automated release management
  - Universal project detection (10+ ecosystems supported)
  - Intelligent version bumping based on conventional commit analysis
  - Auto-generated changelogs from git history
  - Built-in safety checks (clean directory, builds, tests)
  - Platform integration (creates GitHub/GitLab releases via gh/glab)

#### Supported Release Ecosystems
- Node.js (package.json + npm)
- Rust (Cargo.toml + cargo)
- Python (pyproject.toml/setup.py + pip/twine)
- Go (go.mod + git tags)
- Ruby (gemspec + gem)
- PHP (composer.json + composer)
- Java/Maven (pom.xml + mvn)
- Java/Gradle (build.gradle + gradle)
- Swift (Package.swift + git tags)
- Generic (VERSION file + git tags)

#### Release Workflow Steps
1. Detect project type and configuration
2. Verify clean working directory
3. Analyze commits since last release
4. Generate changelog entry from commit history
5. Update version files (automatic detection)
6. Build and test project
7. Preview changes and await user confirmation
8. Commit version bump
9. Push to remote repository
10. Publish to package registry (npm, crates.io, PyPI, etc.)
11. Create annotated git tag
12. Create platform release (GitHub/GitLab)
13. Provide verification links and next steps

### Changed
- **Pre-commit workflow** - Integrated review-typescript into 5-agent review
  - Conditionally executes for TypeScript projects
  - No manual configuration needed
- **Pre-PR workflow** - Integrated review-typescript into comprehensive review
  - Automatic TypeScript detection and execution
  - Preserves existing review orchestration patterns

### Documentation
- Added `/release` command to README commands table
- Added `release` sub-agent to README sub-agents table
- Added `review-typescript` sub-agent to README sub-agents table
- Created "Creating a Release" workflow section in README
- Documented smart CLAUDE.md installation behavior
- Included release automation in integration examples


## [0.2.0] - 2025-10-16

### Added
- **review-documentation sub-agent** - Ensures documentation stays aligned with code
  - Validates README accuracy (installation, usage, examples)
  - Checks API documentation matches actual function signatures
  - Detects stale code comments and commented-out code
  - Verifies code examples actually work
  - Language-agnostic documentation pattern detection
  - Severity-based reporting (CRITICAL/HIGH/MEDIUM/LOW)
- **Smart settings.json management** - 3-tier backup strategy prevents data loss
  - First install: Direct installation
  - Existing settings: Backup to managed-settings.json
  - Both exist: Save as settings.devflow.json with clear instructions
  - User maintains control of their configuration
- **Surgical test execution** - Prevents Claude Code session crashes
  - Static analysis by default (80% value, 0% crash risk)
  - Smart test selection based on git changes
  - Individual test file execution with 30s timeouts
  - Max 10 test files per run with resource limits
  - Early termination on repeated error patterns
- **Language-agnostic agents** - Works with any programming language
  - Auto-detection for 9+ package managers
  - Universal ORM and database patterns
  - Smart test command detection from manifests
  - Generic file search patterns for all ecosystems

### Changed
- **Pre-commit strategy** - Lightweight 5-agent review for fast feedback
  - Core reviews: Security, Performance, Architecture, Tests, Complexity
  - Typical execution: 30-60 seconds
  - Additional reviews available on explicit request
- **Pre-pr strategy** - Comprehensive 7-8 agent review
  - All core reviews plus Dependencies and Documentation
  - Conditional Database review (only if DB files changed)
  - Typical execution: 2-3 minutes
  - Thorough branch review before PR creation
- **Path handling** - No longer assumes HOME environment variable
  - Uses Node.js homedir() as fallback
  - Environment variable overrides: CLAUDE_CODE_DIR, DEVFLOW_DIR
  - Cross-platform compatibility improvements

### Fixed
- **Git lock file conflicts** - Wait-based prevention instead of deletion
  - Implemented wait_for_lock_release() with 10s timeout
  - Explicit wait commands after each git operation
  - Command substitution patterns for synchronous execution
  - Prevents zombie process lock file issues
  - No more `.git/index.lock` errors
- **Settings overwrite issue** - User settings preserved with backup strategy
- **Hardcoded path assumptions** - Proper fallbacks and environment overrides

### Documentation
- Added review-documentation to sub-agents table in README
- Clarified review strategies for pre-commit vs pre-pr
- Updated workflow examples with refined command usage

## [0.1.2] - 2025-10-05

### Added
- `/research [topic]` - Comprehensive pre-implementation research and planning command
- `research` sub-agent - Specialized agent for systematic implementation research with 10-step workflow
  - Analyzes multiple implementation approaches with pros/cons/trade-offs
  - Studies official documentation and code examples
  - Reviews existing codebase patterns and conventions
  - Designs integration strategy with specific file paths
  - Identifies risks and creates actionable implementation plans
  - Saves research reports to `.docs/research/`

### Documentation
- Updated README.md with `/research` command in workflow examples
- Added research sub-agent to sub-agents table

## [0.1.1] - 2025-10-03

### Changed
- **Simplified Installation**: Single command installation using `npx devflow-kit init` (no global install needed)
- **Improved Documentation**: Commands and sub-agents now displayed in easy-to-scan tables
- **Better Organization**: Separated user documentation (README.md) from developer guide (CLAUDE.md)
- **Reduced Duplication**: Eliminated redundant information throughout README

### Documentation
- Reorganized README.md with table-based layout for commands and sub-agents
- Moved developer/AI agent instructions to CLAUDE.md
- Updated installation to promote npx usage over global install
- Reduced README from 289 lines to 204 lines while preserving all information

## [0.1.0] - 2024-10-03

### 🎉 Initial Release

Devflow is an Agentic Development Toolkit designed to enhance Claude Code with intelligent commands and workflows for AI-assisted development.

### Added

#### Core Commands
- `/catch-up` - Smart summaries for starting new sessions with status validation
- `/devlog` - Development log for comprehensive session documentation (formerly note-to-future-self)
- `/plan-next-steps` - Extract actionable next steps from current discussion
- `/pre-commit` - Review uncommitted changes using specialized sub-agents
- `/pre-pr` - Comprehensive branch review for PR readiness assessment
- `/commit` - Intelligent atomic commit creation with safety checks
- `/debug [issue]` - Systematic debugging with issue-specific investigation

#### Sub-Agents (Audit Specialists)
- `review-security` - Security vulnerability detection and analysis
- `review-performance` - Performance optimization and bottleneck detection
- `review-architecture` - Software architecture and design pattern analysis
- `review-tests` - Test quality and coverage analysis
- `review-dependencies` - Dependency management and security analysis
- `review-complexity` - Code complexity and maintainability assessment
- `review-database` - Database design and optimization review

#### Workflow Sub-Agents
- `catch-up` - Project status and context restoration with validation
- `commit` - Intelligent commit creation with safety checks

#### Features
- **Smart Statusline** - Real-time project context display with git status and cost tracking
- **Security & Optimization** - Automatic `.claudeignore` file creation for token efficiency
- **Parallel Sub-Agent Execution** - Run multiple reviews simultaneously for better performance
- **Git Safety** - Sequential git operations to prevent lock file conflicts
- **Structured Documentation** - Organized tracking in `.docs/` directory

### Technical Details
- Built with TypeScript and Commander.js
- Supports Claude Code on macOS, Linux, and Windows
- Requires Node.js 18.0.0 or higher
- Modular architecture with isolated sub-agents

### Installation
```bash
npm install -g devflow-kit
devflow init
```

### Documentation
- Comprehensive guide in README.md
- Quick reference in README.md
- Self-documenting commands

---

[Unreleased]: https://github.com/dean0x/devflow/compare/v3.40.0...HEAD
[3.40.0]: https://github.com/dean0x/devflow/compare/v3.39.1...v3.40.0
[3.40.0-beta.2]: https://github.com/dean0x/devflow/compare/v3.40.0-beta.1...v3.40.0-beta.2
[3.40.0-beta.1]: https://github.com/dean0x/devflow/compare/v3.39.1...v3.40.0-beta.1
[3.39.1]: https://github.com/dean0x/devflow/compare/v3.39.0...v3.39.1
[3.39.0]: https://github.com/dean0x/devflow/compare/v3.38.0...v3.39.0
[3.38.0]: https://github.com/dean0x/devflow/compare/v3.37.0...v3.38.0
[3.37.0]: https://github.com/dean0x/devflow/compare/v3.36.1...v3.37.0
[3.36.1]: https://github.com/dean0x/devflow/compare/v3.36.0...v3.36.1
[3.36.0]: https://github.com/dean0x/devflow/compare/v3.35.0...v3.36.0
[3.35.0]: https://github.com/dean0x/devflow/compare/v3.34.1...v3.35.0
[3.34.1]: https://github.com/dean0x/devflow/compare/v3.34.0...v3.34.1
[3.34.0]: https://github.com/dean0x/devflow/compare/v3.33.0...v3.34.0
[3.33.0]: https://github.com/dean0x/devflow/compare/v3.32.1...v3.33.0
[3.32.1]: https://github.com/dean0x/devflow/compare/v3.32.0...v3.32.1
[3.32.0]: https://github.com/dean0x/devflow/compare/v3.31.2...v3.32.0
[3.31.2]: https://github.com/dean0x/devflow/compare/v3.31.1...v3.31.2
[3.31.1]: https://github.com/dean0x/devflow/compare/v3.31.0...v3.31.1
[3.31.0]: https://github.com/dean0x/devflow/compare/v3.30.0...v3.31.0
[3.30.0]: https://github.com/dean0x/devflow/compare/v3.29.1...v3.30.0
[3.29.1]: https://github.com/dean0x/devflow/compare/v3.29.0...v3.29.1
[3.29.0]: https://github.com/dean0x/devflow/compare/v3.28.0...v3.29.0
[3.28.0]: https://github.com/dean0x/devflow/compare/v3.27.3...v3.28.0
[3.27.3]: https://github.com/dean0x/devflow/compare/v3.27.2...v3.27.3
[3.27.2]: https://github.com/dean0x/devflow/compare/v3.27.1...v3.27.2
[3.27.1]: https://github.com/dean0x/devflow/compare/v3.27.0...v3.27.1
[3.27.0]: https://github.com/dean0x/devflow/compare/v3.26.0...v3.27.0
[3.26.0]: https://github.com/dean0x/devflow/compare/v3.25.0...v3.26.0
[3.25.0]: https://github.com/dean0x/devflow/compare/v3.24.0...v3.25.0
[3.24.0]: https://github.com/dean0x/devflow/compare/v3.23.1...v3.24.0
[3.23.1]: https://github.com/dean0x/devflow/compare/v3.23.0...v3.23.1
[3.23.0]: https://github.com/dean0x/devflow/compare/v3.22.0...v3.23.0
[3.22.0]: https://github.com/dean0x/devflow/compare/v3.21.2...v3.22.0
[3.21.2]: https://github.com/dean0x/devflow/compare/v3.21.1...v3.21.2
[3.21.1]: https://github.com/dean0x/devflow/compare/v3.21.0...v3.21.1
[3.21.0]: https://github.com/dean0x/devflow/compare/v3.20.0...v3.21.0
[3.20.0]: https://github.com/dean0x/devflow/compare/v3.19.3...v3.20.0
[3.19.3]: https://github.com/dean0x/devflow/compare/v3.19.2...v3.19.3
[3.19.2]: https://github.com/dean0x/devflow/compare/v3.19.1...v3.19.2
[3.19.1]: https://github.com/dean0x/devflow/compare/v3.19.0...v3.19.1
[3.19.0]: https://github.com/dean0x/devflow/compare/v3.18.0...v3.19.0
[3.18.0]: https://github.com/dean0x/devflow/compare/v3.17.0...v3.18.0
[3.17.0]: https://github.com/dean0x/devflow/compare/v3.16.0...v3.17.0
[3.16.0]: https://github.com/dean0x/devflow/compare/v3.15.0...v3.16.0
[3.15.0]: https://github.com/dean0x/devflow/compare/v3.14.0...v3.15.0
[3.14.0]: https://github.com/dean0x/devflow/compare/v3.13.0...v3.14.0
[3.13.0]: https://github.com/dean0x/devflow/compare/v3.12.1...v3.13.0
[3.12.1]: https://github.com/dean0x/devflow/compare/v3.12.0...v3.12.1
[3.12.0]: https://github.com/dean0x/devflow/compare/v3.11.0...v3.12.0
[3.11.0]: https://github.com/dean0x/devflow/compare/v3.10.0...v3.11.0
[3.10.0]: https://github.com/dean0x/devflow/compare/v3.9.0...v3.10.0
[3.9.0]: https://github.com/dean0x/devflow/compare/v3.8.0...v3.9.0
[3.8.0]: https://github.com/dean0x/devflow/compare/v3.7.0...v3.8.0
[3.7.0]: https://github.com/dean0x/devflow/compare/v3.6.0...v3.7.0
[3.6.0]: https://github.com/dean0x/devflow/compare/v3.5.0...v3.6.0
[3.5.0]: https://github.com/dean0x/devflow/compare/v3.4.0...v3.5.0
[3.4.0]: https://github.com/dean0x/devflow/compare/v3.3.0...v3.4.0
[3.3.0]: https://github.com/dean0x/devflow/compare/v3.2.0...v3.3.0
[3.2.0]: https://github.com/dean0x/devflow/compare/v3.1.0...v3.2.0
[3.1.0]: https://github.com/dean0x/devflow/compare/v3.0.1...v3.1.0
[3.0.1]: https://github.com/dean0x/devflow/compare/v3.0.0...v3.0.1
[3.0.0]: https://github.com/dean0x/devflow/compare/v2.5.0...v3.0.0
[2.5.0]: https://github.com/dean0x/devflow/compare/v2.4.0...v2.5.0
[2.4.0]: https://github.com/dean0x/devflow/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/dean0x/devflow/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/dean0x/devflow/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/dean0x/devflow/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/dean0x/devflow/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/dean0x/devflow/compare/v1.8.3...v2.0.0
[1.8.3]: https://github.com/dean0x/devflow/compare/v1.8.2...v1.8.3
[1.8.2]: https://github.com/dean0x/devflow/compare/v1.8.1...v1.8.2
[1.8.1]: https://github.com/dean0x/devflow/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/dean0x/devflow/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/dean0x/devflow/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/dean0x/devflow/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/dean0x/devflow/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/dean0x/devflow/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/dean0x/devflow/compare/v1.3.3...v1.4.0
[1.3.3]: https://github.com/dean0x/devflow/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/dean0x/devflow/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/dean0x/devflow/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/dean0x/devflow/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/dean0x/devflow/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/dean0x/devflow/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/dean0x/devflow/compare/v0.9.0...v1.0.0
[0.9.0]: https://github.com/dean0x/devflow/releases/tag/v0.9.0
[0.8.1]: https://github.com/dean0x/devflow/releases/tag/v0.8.1
[0.8.0]: https://github.com/dean0x/devflow/releases/tag/v0.8.0
[0.7.0]: https://github.com/dean0x/devflow/releases/tag/v0.7.0
[0.6.1]: https://github.com/dean0x/devflow/releases/tag/v0.6.1
[0.6.0]: https://github.com/dean0x/devflow/releases/tag/v0.6.0
[0.5.0]: https://github.com/dean0x/devflow/releases/tag/v0.5.0
[0.4.0]: https://github.com/dean0x/devflow/releases/tag/v0.4.0
[0.3.3]: https://github.com/dean0x/devflow/releases/tag/v0.3.3
[0.3.2]: https://github.com/dean0x/devflow/releases/tag/v0.3.2
[0.3.1]: https://github.com/dean0x/devflow/releases/tag/v0.3.1
[0.3.0]: https://github.com/dean0x/devflow/releases/tag/v0.3.0
[0.2.0]: https://github.com/dean0x/devflow/releases/tag/v0.2.0
[0.1.2]: https://github.com/dean0x/devflow/releases/tag/v0.1.2
[0.1.1]: https://github.com/dean0x/devflow/releases/tag/v0.1.1
[0.1.0]: https://github.com/dean0x/devflow/releases/tag/v0.1.0
