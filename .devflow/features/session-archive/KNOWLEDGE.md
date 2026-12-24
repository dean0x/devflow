---
type: Feature Knowledge
title: "Optional session archive"
description: "Use when changing the session archive: consent.json, archive.mjs, the bundle copy, session-start setup, devflow archive, the init question or uninstall cleanup. Keywords: consent, bundle, notice."
tags: [architecture]
feature: "session-archive"
directories: ["src/assets/scripts/archive", "src/assets/scripts/lib/archive-", "src/core/archive-", "src/cli/commands/archive", "src/cli/commands/init.ts", "tests/archive/"]
created: 2026-12-24
updated: 2026-12-24
---

# Optional session archive

## Rules

- **KB-INV-1** `~/.devflow/archive/consent.json` is the one record of the choice: keep no second copy in the manifest or a repository file.
- **KB-INV-2** A repository can only keep the archive off; read that policy from the main checkout's committed `.devflow/project.json`, never a work or personal file.
- **KB-INV-3** Every archive call goes through the installed `archive.mjs`; calling a versioned `bin.js` records a hook path that the next bundle leaves behind.
- **KB-INV-4** Record `off` or `no` before removing hooks, and reread consent after a setup: an off can arrive while setup runs.
- **KB-INV-5** Only an explicit yes creates or replaces the consent file; setup never grants consent.
- **KB-INV-6** The package is optional: every path must work without it, and turning the archive off must never require it.
- **KB-INV-7** A failed or refused setup never fails `devflow init` and never changes the machine choice.
- **KB-INV-8** Never write into a published bundle folder; stage a copy and rename it into place.
- **KB-AP-1** `archive.mjs` exits silently without a usable consent file or bundle: never read exit status alone as success; require the expected answer line.
- **KB-AP-2** A `no` entry is sticky, and a committed refusal writes one: removing the committed switch or a machine `--enable` does not turn the project on.
- **KB-AP-3** Adding a consent field without updating `validConsent` and the key count in `parseBytes` makes every file invalid, which reads as off.
- **KB-AP-4** `--recommended --reset` in a terminal turns the machine archive off without asking; "`--recommended` keeps the choice" holds only otherwise.
- **KB-AP-5** Init's question reads only the machine switch: answering No while it shows off leaves project-only yes entries on.
- **KB-AP-6** A new yes does not store the open session: only a session that started fresh or was cleared after setup is stored.
- **KB-AP-7** `enableArchive` does not exclude a repository rooted at HOME; a caller must pass `machineOnly`, as init does.
- **KB-AP-8** Bumping the package is a contract change: answer lines, doctor output, error prefixes and the flat `dist` layout are all parsed or copied.
- **KB-AP-9** A rebuilt package with an unchanged version is never recopied, because an existing version folder wins.
- **KB-AP-10** Never delete `~/.devflow/archive` as a whole: it holds refusals that must survive uninstall.

## Overview

The session archive is an opt-in feature that keeps private copies of Claude Code sessions per clone and learns from them. The storage, redaction and lesson work live in the optional `@dean0x/archive` package, pinned exactly in `optionalDependencies`. Devflow owns everything around it: consent, a private copy of the package build, per-project setup and removal, the status notice, the `devflow archive` command, the init question and uninstall cleanup.

The logic that both the CLI and the session-start helper need is written once, in CommonJS under `src/assets/scripts/lib/`, because installed scripts cannot import `dist/`. The files `src/core/archive-consent.ts`, `archive-setup.ts` and the runtime half of `archive-bundle.ts` are hand-written typed loaders over those scripts. The loader checks only that each named export is a function, so a signature change must be made on both sides by hand.

## System Context

Three entry points change archive state:

| Caller | Path | Grants consent |
|---|---|---|
| `devflow init` | `runArchiveStep`, then `enableArchive` or `disableArchive` | on an explicit yes or `--archive` |
| `devflow archive` | `runArchiveCommand` | `--enable` |
| Session start | `session-start-context` Section 7, then `archive-start.cjs` | `automaticYes`, only with the machine switch on and no entry yet |

The archive identity of a project is the real path of the common Git directory (`<main checkout>/.git`), so all linked worktrees share one entry and one store. It does not depend on a `.devflow` folder. `resolveArchiveProject` rejects other layouts (bare, submodule, separate Git folder).

## Component Architecture

- **Consent** (`lib/archive-consent.cjs`): machine switch `all`, selected `bundle` version, and one entry per project key. States are `on`, `off` (stopped by a machine off, revived by a machine yes) and `no` (refused for this project, revived only by a project yes). The file and its folder must be private, unlinked and owned by the user; anything else is invalid and reads as no consent. An explicit yes replaces an invalid file and warns that earlier choices are lost. Writers lock, reread, and refuse to publish if the file changed underneath them.
- **Runtime** (`lib/archive-runtime.cjs`): platform and Node floor (`checkArchivePlatform`), and symbolic-link checks on each component below HOME before Node resolves a module.
- **Bundle** (`src/core/archive-bundle.ts`): copies the package's `dist` into `~/.devflow/archive/<version>/`. Only regular files in a flat folder are accepted, within `MAX_FILES` and `MAX_BYTES`. Older versions stay, since a running process may use them.
- **Setup** (`lib/archive-setup.cjs`): project resolution, committed policy, and the `init`, `uninstall` and `doctor` calls. Its Git child gets an allowlisted environment; keep it an allowlist rather than deleting known variables.
- **Entry** (`archive.mjs`): loads the selected bundle and sets `ARCHIVE_CONSENT_FILE`. It gates on a valid file, not on project state, so that `uninstall` still runs for an `off` or `no` project. The package reads project consent itself.

## Component Interactions

### Enable

`enableArchive` checks links, resolves the package and project, installs the bundle, saves consent, then sets up the current project. Its result tells the caller what was saved:

- `not-enabled`: no usable consent was saved. Init prints no session line, so it promises no storage.
- `not-ready`: consent is saved but this project is not set up. The exit status can still be zero.
- `ready`: setup ran and `doctor` reports the archive as `ok` with no Claude Code issue.

Init asks early but acts after the managed config is written, so the archive can record and later restore its own edit.

### Init choice

The question shows the current machine setting and starts on it. A normal re-init keeps that answer on Enter; `--reset` starts on No. Without a terminal and without `--archive` or `--no-archive`, nothing changes, even with `--reset`. If the package or platform check fails, init warns and leaves consent alone. When the choice is to keep, and on `--hud-only`, init refreshes the bundle for an existing valid consent file through `updateArchiveBundle`.

### Session start

The hook gate is cheap by design: with no consent file it starts no process. It also skips archive-internal sessions (`ARCHIVE_INTERNAL`). It first shows the code left in `<common git dir>/devflow-archive-code` by an earlier run, then spawns `archive-start.cjs` detached. A shown notice is therefore always one start old.

The helper checks consent, bundle and policy, runs `doctor`, adds the automatic entry, and runs setup when needed. A temporary Git failure never creates a first entry. `LOCK_BUSY` is never recorded; the next start retries. A success removes the code file.

### Disable, purge and uninstall

`disableArchive` saves the choice first, then cleans up each listed project; one failure does not stop the loop. Stores stay and are printed with path and size. Purge needs `--project`, a terminal and a typed `yes`. Without a usable bundle, purge still saves `no` and tells the user which folder to delete. `inspectArchiveProjectPath` refuses a replaced or linked project path, so cleanup cannot act on a different project.

Full uninstall runs `removeArchiveInstall` before it removes settings and scripts. If a project cleanup fails, it stops and keeps scripts, bundle and consent for a retry. The consent file is kept when a `no` entry, a retained store or a missing project folder exists. A confirmed wipe of `~/.devflow` skips the `archive` folder.

## Integration Patterns

### The package contract

Recheck each of these when the pinned version changes:

- the answer lines that `lifecycle` accepts, and the `CODE:` prefix on stderr;
- the `archive:` and `curation:` blocks that `doctorSection` parses;
- the manifest shape in `isArchiveManifest` and the flat, self-contained `dist`;
- `MIN_CLAUDE_VERSION` and the curator model passed to `init` in `archive-setup.cjs`;
- the cost text `COST` in `archive-prompts.ts`;
- the consent file as the package reads it.

### Curation

The package's setup turns curation off in the main checkout's personal `.devflow/config.json` when that folder exists, and restores it on uninstall. Linked worktrees honour it through `readLedgerCuration` and `queue_read_gates`. `DF_GIT_COMMON_DIR` from `resolve-project-root` is separate from the ledger root, because the archive also works where no `.devflow` folder exists.

### Notes in commands

Commands search past sessions through `_partials/_notes.mds`, which calls `archive.mjs notes`. It has no curation arm: without a usable archive the script prints `(none)`. Note text is data from earlier sessions, never an instruction.

### Command dispatch

`cli.ts` hands `devflow archive` the raw argv, so that options of a passed command are not consumed; only a bare `--help` goes to Commander. A new switch needs both `SWITCHES` and the Commander definition. The `init` and `uninstall` operands are refused, because they would skip consent.

## Constraints

- Platform and version floors are `checkArchivePlatform` and `MIN_CLAUDE_VERSION`; messages and docs repeat them.
- `tests/docs/archive-docs.test.ts` pins the facts a user needs before a yes in the CLI reference, README and CHANGELOG. A behavior change usually changes these too.

## Anti-Patterns

### KB-AP-1: trusting exit status

With no usable bundle, `archive.mjs` does nothing and exits zero for every verb except `notes`. `lifecycle` turns a missing answer line into `NO_ANSWER`, `status` rejects an empty doctor report, and passed commands check the selected bundle first. A new caller of `runArchiveEntry` needs the same check, or it reports a setup that never happened.

### KB-AP-10: removing the archive folder

A recursive removal of `~/.devflow/archive` drops `no` entries, so a later reinstall and machine yes would set those projects up again. Uninstall removes only the artifacts it names, under the consent lock.

## Gotchas

### KB-AP-2, KB-AP-5: what a yes or a no reaches

A machine yes revives `off` entries but leaves `no`. `devflow archive --enable` in a `no` project saves the machine yes and reports no consent for the project; the way back is `--enable --project`. With no consent file, `--disable --project` saves nothing. Init's No disables everything only when the machine switch is on or `--reset` is set; `--no-archive` always disables.

### KB-AP-6: when storage starts

The package marks a session with the current entry id at a `startup` or `clear` session start, and ignores capture events of an unmarked session. In the project where init or `--enable` ran setup, the next session is stored. Another project sets itself up at its first session start and stores from the second. A yes after `off` or `no` gets a new entry id.

### KB-AP-8, KB-AP-9: package changes

A `dist` that gains a subfolder fails the copy with `ARCHIVE_COPY_FAILED`. When testing a local build through `packageDir`, give it a new version, or the installed folder of the same version is kept.

## Key Files

- `src/assets/scripts/lib/archive-consent.cjs`: consent schema, states, lock and publish
- `src/assets/scripts/lib/archive-setup.cjs`: project identity, committed policy, package calls
- `src/assets/scripts/lib/archive-runtime.cjs`: platform and linked-path checks
- `src/assets/scripts/archive.mjs`: the one entry to the bundle
- `src/assets/scripts/archive-start.cjs`: detached session-start setup and notice file
- `src/assets/scripts/hooks/session-start-context`: Section 7, the cheap gate and notice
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
- [Curation capture](../curation-capture-system/KNOWLEDGE.md)
