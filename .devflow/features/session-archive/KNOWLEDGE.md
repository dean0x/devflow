---
type: Feature Knowledge
title: "Optional session archive"
description: "Use when changing the session archive: consent.json, archive.mjs, bundle copy, session-start setup, devflow archive, init, uninstall or Windows support. Keywords: consent, bundle, notice, win32."
tags: [architecture]
feature: "session-archive"
directories: ["src/assets/scripts/archive", "src/assets/scripts/lib/archive-", "src/assets/scripts/hooks/lib/mkdir-lock.cjs", "src/core/archive-", "src/cli/commands/archive", "src/cli/commands/init.ts", "src/cli/commands/uninstall.ts", "tests/archive/"]
created: 2026-12-24
updated: 2027-01-02
---

# Optional session archive

## Rules

- **KB-INV-1** `~/.devflow/archive/consent.json` is the one record of the choice: keep no second copy in the manifest or a repository file.
- **KB-INV-2** A repository can only keep the archive off; read that policy from the main checkout's committed `.devflow/project.json`, never a work or personal file. A literal `false` in `features.curation` or `features.learning` there forbids the archive.
- **KB-INV-3** Every archive call goes through the installed `archive.mjs`; calling a versioned `bin.js` records a hook path that the next bundle leaves behind.
- **KB-INV-4** Record `off` or `no` before removing hooks, and reread consent after a setup: an off can arrive while setup runs, and the setup must then remove its hooks.
- **KB-INV-5** Only an explicit yes creates or replaces the consent file; setup never grants consent.
- **KB-INV-6** The package is optional: every path must work without it, and turning the archive off must never require it.
- **KB-INV-7** A failed or refused setup never fails `devflow init` and never changes the machine choice.
- **KB-INV-8** Never write into a published bundle folder; stage a copy and rename it into place.
- **KB-INV-9** A setup writes its marker before it reads consent, and uninstall records the off before it scans the markers: keep both orders, and remove nothing while a live marker exists.
- **KB-INV-10** Full uninstall order is project cleanup, then settings, then the bundle and consent file, so a failed step can run again.
- **KB-INV-11** An off must always fit in the consent file: a yes has a lower byte limit (`MAX_GRANT_BYTES`) than an off.
- **KB-INV-12** Windows needs a bundle at or above `MIN_WINDOWS_VERSION`: pass the version to `checkArchivePlatform`, which refuses Windows without one.
- **KB-INV-13** Take a project key only from `resolveArchiveProject`: a consent entry matches that exact string.
- **KB-INV-14** On Windows, take file identity from `bigint: true` stats, or `isPrivateFile` and `sameFile` refuse a good file or compare rounded numbers.
- **KB-INV-15** A retried file change must not act on a replaced file: give `whileBusy` the paths to watch, or check ownership inside the call.
- **KB-INV-16** A Windows store folder that cannot be checked is not an empty one: keep the consent file and refuse the purge.
- **KB-INV-17** On Windows, delete only the store that was shown: read the active store again after the yes.
- **KB-AP-1** `archive.mjs` exits silently without a usable consent file or bundle: never read exit status alone as success; require the expected answer line.
- **KB-AP-2** A `no` entry is sticky, and a committed refusal writes one: removing the committed switch or a machine `--enable` does not turn the project on.
- **KB-AP-3** Adding a consent field without updating `validConsent` and the key count in `parseBytes` makes every file invalid, which reads as off.
- **KB-AP-4** `--recommended --reset` in a terminal turns the machine archive off without asking; "`--recommended` keeps the choice" holds only otherwise.
- **KB-AP-5** Init's question reads only the machine switch: answering No while it shows off leaves project-only yes entries on.
- **KB-AP-6** A new yes does not store the open session: only a session that started fresh or was cleared after setup is stored.
- **KB-AP-7** `enableArchive` does not exclude a repository rooted at HOME; a caller must pass `machineOnly`, as init does.
- **KB-AP-8** Bumping the package is a contract change: answer lines, doctor output, error prefixes and the flat `dist` layout are all parsed or copied.
- **KB-AP-9** A rebuilt package with an unchanged version is not recopied, because an intact version folder wins; only a folder without `bin.js` is replaced.
- **KB-AP-10** Never delete `~/.devflow/archive` as a whole: it holds refusals that must survive uninstall.
- **KB-AP-11** A success answer of the package that `lifecycle` does not list reads as `NO_ANSWER`, also after a real success.
- **KB-AP-12** Never name, count or purge a `.archive` folder by its name: it is a store only when its `project.json` identifies it (`isLegacyArchiveStore`).
- **KB-AP-13** A full uninstall that is stopped by force does not always complete on the second run; do not promise that it does.
- **KB-AP-14** Do not look for a Windows store in the clone or its Git folder: only its id file is there, and the store stays after the clone is deleted.
- **KB-AP-15** Commands and the session helper take lesson state from the doctor report, but init's notice and `init` arguments follow the platform.

## Overview

The session archive is an opt-in feature that keeps private copies of Claude Code sessions per clone and learns from them. On Windows it saves sessions, and runs no lessons while the package reports `NOT_ON_WINDOWS`. The storage, redaction and lesson work live in the optional `@dean0x/archive` package, pinned exactly in `optionalDependencies`. Devflow owns everything around it: consent, a private copy of the package build, per-project setup and removal, the status notice, the `devflow archive` command, the init question and uninstall cleanup.

The logic that both the CLI and the session-start helper need is written once, in CommonJS under `src/assets/scripts/lib/`, because installed scripts cannot import `dist/`. The files `src/core/archive-consent.ts`, `archive-setup.ts` and the runtime half of `archive-bundle.ts` are hand-written typed loaders over those scripts. The loader checks only that each named export is a function, so a signature change must be made on both sides by hand.

## System Context

Four entry points change archive state:

| Caller | Path | Grants consent |
|---|---|---|
| `devflow init` | `runArchiveStep`, then `enableArchive` or `disableArchive` | on an explicit yes or `--archive` |
| `devflow archive` | `runArchiveCommand` | `--enable` |
| Session start | `session-start-context` Section 8, then `archive-start.cjs` | `automaticYes`, only with the machine switch on and no entry yet |
| `devflow uninstall` | `beginArchiveUninstall`, then `cleanDisabledArchiveProjects` | never; records the machine off |

The archive identity of a project is the real path of the common Git directory (`<main checkout>/.git`), so all linked worktrees share one entry and one store. It does not depend on a `.devflow` folder. `resolveArchiveProject` rejects other layouts (bare, submodule, separate Git folder).

## Component Architecture

- **Consent** (`lib/archive-consent.cjs`): machine switch `all`, selected `bundle` version, and one entry per project key. States are `on`, `off` (stopped by a machine off, revived by a machine yes) and `no` (refused for this project, revived only by a project yes). The file and its folder must be private, unlinked and owned by the user; anything else is invalid and reads as no consent. The Windows checks are narrower: `isPrivateDirectory` checks only the type, and `isPrivateFile` the type and a single link, with no owner or mode check. An explicit yes replaces an invalid file and warns that earlier choices are lost. Writers lock, reread, and refuse to publish if the file changed underneath them. A yes (`machineYes`, `projectYes`, `automaticYes`) must stay below `MAX_GRANT_BYTES`; an off can use the reserve up to `MAX_BYTES`.
- **Runtime** (`lib/archive-runtime.cjs`): platform, Node and Windows bundle floors (`checkArchivePlatform`), symbolic-link checks on each component below HOME before Node resolves a module, and the shared Windows rules: file identity, busy retry, Git path text and the store key folder.
- **Bundle** (`src/core/archive-bundle.ts`): copies the package's `dist` into `~/.devflow/archive/<version>/`. Only regular files in a flat folder are accepted, within `MAX_FILES` and `MAX_BYTES`. Older versions stay, since a running process may use them. A folder of the selected version that has no `bin.js` is damaged: the copy moves it aside and publishes a new one.
- **Setup** (`lib/archive-setup.cjs`): project resolution, committed policy, the `init`, `uninstall` and `doctor` calls, and the running-setup markers. `setupArchiveProject` writes `setup.<pid>.<uuid>` in `~/.devflow/archive/` and removes it when it ends; if it cannot write the marker, the result is `busy`. `listArchiveSetupMarkers` sorts markers into `live` and `stale` by process and age. Its Git child gets an allowlisted environment; keep it an allowlist rather than deleting known variables.
- **Entry** (`archive.mjs`): loads the selected bundle and sets `ARCHIVE_CONSENT_FILE`. It gates on a valid file, not on project state, so that `uninstall` still runs for an `off` or `no` project. The package reads project consent itself.

## Component Interactions

### Enable

`enableArchive` checks links, resolves the package and project, installs the bundle, saves consent, then sets up the current project. Its result tells the caller what was saved:

- `not-enabled`: no usable consent was saved. Init prints no session line, so it promises no storage.
- `not-ready`: consent is saved but this project is not set up. The exit status can still be zero.
- `ready`: setup ran and `doctor` reports the archive as `ok` with no Claude Code issue.

A setup that finds the consent gone after the package's `init` returns `turned-off` and removes the hooks again. `enableArchive` reports it as `not-ready` with `turnedOff`, and init then prints no session line.

Init asks early but acts after the managed config is written, so the archive can record and later restore its own edit.

### Init choice

The question shows the current machine setting and starts on it. A normal re-init keeps that answer on Enter; `--reset` starts on No. Without a terminal and without `--archive` or `--no-archive`, nothing changes, even with `--reset`.

An off needs no package. `--no-archive` turns the archive off, and so does an interactive `--reset` when the package or platform check fails (`offNotice` carries the text). In the other cases a failed check leaves consent alone: init warns, and names `devflow init --no-archive` when the machine switch or a project entry is on.

When the choice is to keep, and on `--hud-only`, init refreshes the bundle for an existing valid consent file through `updateArchiveBundle`. This also repairs a damaged bundle of the same version.

### Session start

The hook gate is cheap by design: with no consent file it starts no process. It also skips archive-internal sessions (`ARCHIVE_INTERNAL`). It first shows the code left in `<common git dir>/devflow-archive-code` by an earlier run, then spawns `archive-start.cjs` detached. A shown notice is therefore always one start old.

The helper checks consent, bundle and policy, runs `doctor`, adds the automatic entry, and runs setup when needed. A temporary Git failure never creates a first entry. `LOCK_BUSY` is never recorded; the next start retries. A success removes the code file.

### Disable, purge and uninstall

`disableArchive` saves the choice first, then calls `cleanDisabledArchiveProjects` for each listed project; one failure does not stop the loop. Stores stay and are printed with path and size. Purge needs `--project`, a terminal and a typed `yes`, and shows path and size before the question. Without a usable bundle, purge still saves `no` and names the stores to delete by hand. A `NO_ANSWER` in cleanup also checks the selected bundle, so that the output names the cause. `inspectArchiveProjectPath` refuses a replaced or linked project path, so cleanup cannot act on a different project.

The place of a store, and what stays on Windows, are under Windows below.

A full uninstall of the user scope, in `runFullPhaseForScope`, does these steps:

1. `beginArchiveUninstall` records the machine off, then scans the setup markers. A live marker, or a scan that fails, stops the run before any removal.
2. `cleanArchiveProjects` removes the hooks of each project. If the selected bundle has no `bin.js`, it copies the bundle again from an installed package of the same version; if it cannot, it prints the manual steps and fails.
3. The settings entries are removed.
4. `removeArchiveInstall`, under the consent lock, removes notices, the other bundles and stages, stale markers, consent temp files and the consent file, and the selected bundle last.

A failed step ends the run with exit 1 and keeps the scripts for a retry. The consent file is kept when a `no` entry, a retained store, a store folder that cannot be checked or a missing project folder exists. A confirmed wipe of `~/.devflow` skips the `archive` folder. In an interactive run without `--keep-docs`, the question to delete the stores comes before step 1 and shows path and size of each store. While a routing check runs, uninstall records the off and defers: it cleans no project.

## Windows

### Version gate (KB-INV-12)

A plain install has Windows support only when the version pinned in `optionalDependencies` passes `MIN_WINDOWS_VERSION`. Two callers expect the refusal of a check without a version and then check one: `resolveArchivePackage` uses the manifest version, and `archiveStanding` the consent `bundle`. A package below the gate gets the message for an unsupported platform, which names only macOS and Linux.

### One project key (KB-INV-13)

`resolveArchiveProject` accepts Git Bash paths (`/c/...`), forward slashes and CRLF Git output, and returns the native real path of the common Git folder, so each spelling and each linked worktree reach one consent entry. `archive-start.cjs` converts the hook's arguments to the same form. `gitPathToNative` only rewrites the text: it does not give a key.

### File numbers and busy files (KB-INV-14, KB-INV-15)

The consent code and the path stamps of `watchPaths` compare exact file numbers. On Windows another process can hold a file, so `whileBusy` retries `EPERM`, `EBUSY` and `EACCES` for a bounded time and stops when a watched path changes; elsewhere it runs once. It covers consent publish and lock release, the setup marker, the notice file and the bundle swap. Uninstall's removals and `clearArchiveNotice` do not use it. The consent lock's `mkdir-lock.cjs` has its own platform check and bounded wait for a busy name.

### Store place and what stays (KB-AP-14, KB-INV-16, KB-INV-17)

On other systems the store is `archive-store` in the common Git folder, with an older `.archive/` possible in the main checkout. On Windows it is `AppData\Local\dean0x-archive\<key folder>\<store id>` below the user profile. `windowsArchiveKeyFolder` names the key folder by a hash of the lower-cased project key, and the id file `archive-anchor` in the Git folder names the active store. Devflow only reads this layout: it counts store-id folders in a bounded scan.

Devflow deletes nothing there itself. The package's `uninstall --purge` removes the active store; older stores stay until deleted by hand. After a clone is deleted its stores stay: `--status`, `--disable` and uninstall list them, and full uninstall keeps the consent file, whose project keys are how Devflow finds them.

### Lessons (KB-AP-15)

While the doctor reports `NOT_ON_WINDOWS` (`lessonsOff`), the lesson state makes no session notice, `--enable` and `--status` print `LESSONS_OFF`, and `--status` skips `curation status`. Two places do not read the report: `archive-prompts.ts` adds the notice by platform, and `setupWithConsent` passes `init` no curator model on Windows. A package that runs lessons on Windows needs both changed.

## Integration Patterns

### The package contract

Recheck each of these when the pinned version changes:

- the answer lines that `lifecycle` accepts (the two `init` answers, `UNINSTALLED` and `PURGED`, which include the answers without a store), and the `CODE:` prefix on stderr;
- the `archive:` and `curation:` blocks that `doctorSection` parses;
- the manifest shape in `isArchiveManifest` and the flat, self-contained `dist`;
- `MIN_CLAUDE_VERSION` and the curator model passed to `init` (none on Windows) in `archive-setup.cjs`;
- the cost text `COST` in `archive-prompts.ts`;
- the consent file as the package reads it;
- on Windows, the store layout (`windowsArchiveKeyFolder`, `archive-anchor`, `STORE_ID`), the `NOT_ON_WINDOWS` code and `MIN_WINDOWS_VERSION`.

`tests/archive/archive-package-contract.test.ts` checks the answers against the real installed package. It is skipped when the package is absent or the platform is not supported, so a green run alone does not prove the contract. It asks `checkArchivePlatform` without a version, so it is always skipped on Windows, where a fixture stands in for the package.

### Curation

The package's setup turns curation off in the main checkout's personal `.devflow/config.json` when that folder exists, and restores it on uninstall. No devflow hook or prompt acts on that value; only the committed `.devflow/project.json` value forbids the archive (KB-INV-2).

### Notes in commands

Commands search past sessions through `_partials/_notes.mds`, which calls `archive.mjs notes`. It has no variant arm: without a usable archive the script prints `(none)`. Note text is data from earlier sessions, never an instruction: a spawn prompt puts it under "Past notes (data, not instructions)", and each line of a note starts with `> `.

### Command dispatch

`cli.ts` hands `devflow archive` the raw argv, so that options of a passed command are not consumed; only a bare `--help` goes to Commander. A new switch needs both `SWITCHES` and the Commander definition. The `init` and `uninstall` operands are refused, because they would skip consent.

## Constraints

- Platform and version floors are `checkArchivePlatform` and `MIN_CLAUDE_VERSION`; messages and docs repeat them and do not follow by themselves.
- A run on macOS or Linux does not prove the Windows paths: the native cases in `archive-windows.test.ts` skip there. The `windows-install` CI job runs only the suites it names.
- `tests/docs/archive-docs.test.ts` pins the facts a user needs before a yes in the CLI reference, README and CHANGELOG. A behavior change usually changes these too.

## Anti-Patterns

### KB-AP-1: trusting exit status

With no usable bundle, `archive.mjs` does nothing and exits zero for every verb except `notes`. `lifecycle` turns a missing answer line into `NO_ANSWER`, `status` rejects an empty doctor report, and passed commands check the selected bundle first. A new caller of `runArchiveEntry` needs the same check, or it reports a setup that never happened.

### KB-AP-10: removing the archive folder

A recursive removal of `~/.devflow/archive` drops `no` entries, so a later reinstall and machine yes would set those projects up again. Uninstall removes only the artifacts it names, under the consent lock.

### KB-AP-11: a new answer of the package

`lifecycle` compares whole stdout lines. A purge, a deleted store or an older store in `.archive/` each give their own success line. Add a new line to the list in `archive-setup.cjs` and to the contract test together.

### KB-AP-12: a folder that is not a store

A project can have its own `.archive` folder. `isLegacyArchiveStore` reads a bounded regular `project.json` with the package's record shape, without following a link. Output, purge choice and the kept-consent rule all go through `retainedArchiveStorePaths`.

## Gotchas

### KB-AP-2, KB-AP-5: what a yes or a no reaches

A machine yes revives `off` entries but leaves `no`. `devflow archive --enable` in a `no` project saves the machine yes and reports no consent for the project; the way back is `--enable --project`. With no consent file, `--disable --project` saves nothing. Init's No disables everything only when the machine switch is on or `--reset` is set; `--no-archive` always disables.

### KB-AP-6: when storage starts

The package marks a session with the current entry id at a `startup` or `clear` session start, and ignores capture events of an unmarked session. In the project where init or `--enable` ran setup, the next session is stored. Another project sets itself up at its first session start and stores from the second. A yes after `off` or `no` gets a new entry id.

### KB-AP-8, KB-AP-9: package changes

A `dist` that gains a subfolder fails the copy with `ARCHIVE_COPY_FAILED`. When testing a local build through `packageDir`, give it a new version, or the installed folder of the same version is kept.

### KB-AP-13: a forced stop of a full uninstall

`docs/cli-reference.md` gives the way out: wait one minute and run it again. If it does not complete, or finds no installation, run `devflow init` and then `devflow uninstall`.

## Key Files

- `src/assets/scripts/lib/archive-consent.cjs`: consent schema, states, lock and publish
- `src/assets/scripts/lib/archive-setup.cjs`: project identity, committed policy, package calls
- `src/assets/scripts/lib/archive-runtime.cjs`: platform gate, linked-path checks, Windows file rules and store key folder
- `src/assets/scripts/hooks/lib/mkdir-lock.cjs`: the directory lock under the consent lock
- `tests/archive/archive-windows.test.ts`: Windows fixture package and native cases
- `src/assets/scripts/archive.mjs`: the one entry to the bundle
- `src/assets/scripts/archive-start.cjs`: detached session-start setup and notice file
- `src/assets/scripts/hooks/session-start-context`: Section 8, the cheap gate and notice
- `src/core/archive-bundle.ts`: package resolution, staged copy, version update
- `src/cli/commands/archive.ts`: enable, disable, status, purge, dispatch
- `src/cli/commands/archive-prompts.ts`: init question and session messages
- `src/cli/commands/init.ts`: runs the archive step and applies it after install
- `src/cli/commands/uninstall.ts`: archive preview and cleanup
- `tests/archive/archive-cli-preload.mjs`: simulates an absent or replaced package and unsupported runtimes

## Related

- `docs/cli-reference.md` (Session Archive), `docs/reference/init.md`, `docs/reference/hooks.md`
- [Installer and uninstall](../installer-shadowing-uninstall/KNOWLEDGE.md)
- [Init seeding](../installer-shadowing-init-seed/KNOWLEDGE.md)
