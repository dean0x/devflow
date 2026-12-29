---
type: Feature Knowledge
feature: compliance-feature-release-trace
title: Release Evidence & Trace Map
description: "Use when changing release evidence: gather-release-evidence, release-trace.cjs, shipped-check, create-release notes and tag gate. Keywords: TRACE_MAP, LAST_TAG, SHIPPED_GRAMMAR, TRACEABILITY_EXCEPTIONS."
tags: [domain-knowledge]
directories:
  - src/assets/scripts/release-trace.cjs
  - src/assets/commands/release.mds
  - src/assets/mds/git
  - tests/tracker
  - tests/evidence
created: 2026-10-10
updated: 2026-12-29
---

# Release Evidence & Trace Map

## Rules

- **KB-AP-1** Never scan `%s` plus `%b` for references: read the whole raw message (`%B`, D-TRACE-FULL-MESSAGE), so `release-trace.cjs` and the gather step trace the same commits; `MESSAGE_LOG_FLAGS` keeps `%s` only for the exempt rules.
- **KB-AP-2** Never test the revert-body patterns against the whole message: only `messageBody(message)` feeds the revert rule, or a body-less commit whose subject quotes `This reverts commit <sha>` passes as exempt (D-TRACE-REVERT-BODY).
- **KB-AP-3** Never find the last release tag with `git describe`, which can return a non-release marker tag: use `release-trace.cjs last-tag` (the gather last-tag step, and `/release`'s `semver-auto` strategy).
- **KB-AP-4** Never accept a trace map unless the command printed `exit=0` and its first line has the pinned `TRACE ...` header shape; anything else is `TRACEABILITY: DEGRADED (trace map unavailable)` with status `INDETERMINATE`.
- **KB-AP-5** Never cut release notes mid-line or drop `TRACEABILITY_EXCEPTIONS`: drop `## Commits` first, then cut only `CHANGELOG_CONTENT` at a line boundary ending `...truncated`; the exceptions stay last.
- **KB-AP-6** Never skip the cap re-check after the scrub in `create-release`'s notes step: redaction can push a body that was exactly at the cap back over it.
- **KB-AP-7** Never let a commit message, author e-mail or path reach `release-trace.cjs` stdout or stderr (closed vocabulary, fixed reasons only), and never write a commit subject into `TRACEABILITY_EXCEPTIONS`.
- **KB-AP-8** Never resolve closing references with one call per commit: one merged-PR listing, mapped locally, with a bounded per-PR fallback.
- **KB-AP-9** Never treat a bare number as a reference under github: a keyword-anchored candidate must carry the `#`.
- **KB-AP-10** Never narrow the closing keyword set or widen the trace set on one side only: `CLOSING_KEYWORD_RE` is byte-for-byte the literal the gather references state and `TRACE_KEYWORD_RE` is that set plus `refs`; a parity test pins both, and narrowing the closing set must not turn `Refs #N` commits into traceability gaps.
- **KB-AP-11** Never let `--from` or `--key` reach git or a pattern unchecked: `--from` must pass its gate (a release tag or commit SHA, never starting with `-`) and `--key` its anchored shape, or the script exits with its input-unusable code.
- **KB-AP-12** Never paste `SHIPPED_SECTION` into release notes unchecked, or admit a line by loose shape: it goes through `release-trace.cjs shipped-check` with an admitted `SHIPPED_GRAMMAR`, and only the lines it prints before its `SHIPPED kept:<n> refused:<n>` status reach the notes.
- **KB-AP-13** Never run `shipped-check` in the same Bash call as the notes step, or read its exit status after the cleanup: it runs alone before the notes step and captures `$?` before `rm`/`rmdir`, or a cleanup success masks a failed check.
- **KB-AP-14** Never use a rendered convention tag unchecked, report its value, or name a provider in the create-release reference: the tag must pass the shape gate and `git check-ref-format`, else the default `v{VERSION}` tag is used with a fixed DEGRADED reason.
- **KB-INV-1** `release-trace.cjs` makes git calls only (argv arrays, no shell, timeouts, buffer caps; `shipped-check` reads only its input file), runs offline, leaves stdout empty on every non-zero exit, and callers treat every non-zero exit as "no trace".
- **KB-INV-2** The `map` header counts must sum (traced + untraced + exempt = scanned); the output gate refuses a composed output that breaks it.
- **KB-INV-3** `create-release`'s primary effects (tag, push, release create) are hard failures; only a refused tag convention and the notes enrichment degrade per D4, and a scrub failure in the notes step fails loudly rather than publish unredacted notes.
- **KB-INV-4** Release evidence and back-links key on `EVIDENCE_POLICY`, never on the compliance lens; `/release` carries no compliance gate.
- **KB-INV-5** Notes body order is `CHANGELOG_CONTENT`, an optional `## Commits` section, an optional checked shipped section, then `TRACEABILITY_EXCEPTIONS` verbatim last.
- **KB-INV-6** `classify()` is first-match-wins in `CLASSES` order and its terminal arm is `untraced`: an input no rule recognises must surface in the release confirm, never pass silently.
- **KB-INV-7** A release tag is the fixed `^v?X.Y.Z$` shape, so a prerelease or a marker tag is never the "last release".
- **KB-INV-8** `shipped-check` admission is strict and fail-closed: a line is kept only if it is blank, the `## Shipped Issues` heading, an `…and <n> more issues` line, or a bullet carrying exactly one reference under the named grammar; everything else is counted as refused, never echoed or repaired. A grammar absent or unlisted at `create-release` omits the section.

## Overview

Release traceability turns "what shipped since the last release" into a closed-vocabulary trace map and a commit and issue list. Three pieces cooperate: the `/release` command (`src/assets/commands/release.mds`) decides whether evidence is gathered and what to do with gaps; the Git agent's `gather-release-evidence` operation (one generated reference per provider under `tracker/{provider}/`) and `create-release` operation (a single provider-neutral reference, `pr/create-release.md`, built from `src/assets/mds/git/_pr.mds` and loaded under every tracker provider; its text names no provider); and `src/assets/scripts/release-trace.cjs`, the offline classifier and line checker both shell out to. Semantics of the surrounding ops (D4, D11, bounds) live in `.devflow/features/compliance-feature-traceability/KNOWLEDGE.md`; the compliance lens and evidence floor live in `.devflow/features/compliance-feature/KNOWLEDGE.md`.

## Release Evidence Flow

`gather-release-evidence` (input `WORKTREE_PATH`; output `COMMIT_LIST`, `SHIPPED_ISSUES`, then under compliance `SHIPPED_GRAMMAR` and `### SHIPPED_SECTION` (references only, from the tracker's step 5a in `src/assets/mds/tracker/_steps.mds`), `### TRACE_MAP`, `### Status: READY | PARTIAL | TRUNCATED | DEGRADED | INDETERMINATE`) runs steps shared by every provider's generated reference (`src/assets/mds/tracker/_common.mds`) around provider-specific resolution:

- **Last release tag** (`last_release_tag_step`, step 1a): from `WORKTREE_PATH` (else cwd) run `release-trace.cjs last-tag`. `LAST_TAG <tag>` is the tag; `LAST_TAG none` falls back to the initial-commit rule; anything else keeps step 1's tag only if it matches `^v?[0-9]+\.[0-9]+\.[0-9]+$` (else the initial-commit rule) and reports `INDETERMINATE (last release tag unresolved)`; step 2 runs `git log --oneline '{last_tag}..HEAD'` only with a tag that passed step 1a. A release tag has the fixed `^v?X.Y.Z$` shape (D-TRACE-LAST-TAG), so a prerelease or a marker tag never matches.
- **Closing references (GitHub, `_github.mds`):** a history grammar of `^#[1-9][0-9]{0,8}$`. With `gh` authenticated and the remote reachable, resolve which issues the range's merged PRs close from **one listing, never one call per commit**: the repo identity once, `TAG_DATE` (UTC, shape-gated) once, then `gh pr list --state merged --search "merged:>=$TAG_DATE" --limit 200 --json number,mergeCommit,closingIssuesReferences`. Map locally: keep a PR whose `mergeCommit.oid` is in `git rev-list '{last_tag}..HEAD'` or whose number a range subject names `(#N)`; keep only references whose repository equals this repo's identity (any other is `TRACEABILITY: DEGRADED (foreign issue reference {ref})`). A range subject carrying a PR marker that no listed PR covers is DEGRADED (listing did not cover the range); a listing that hits its cap is `INDETERMINATE`. If the listing fails (an older `gh` reports `Unknown JSON field`) or `TAG_DATE` fails its gate, fall back to `gh pr view N --json closingIssuesReferences` over the PR numbers in subjects, bounded, reporting the remainder as `THROTTLED ({n} not processed)` and never reporting the enrichment complete while PRs went unresolved. 4xx degrades that item, 5xx retries once, the secondary rate limit stops the enrichment.
- **Trace map** (`trace_map_step`, step 6): run `release-trace.cjs map --from {last_tag} {grammar-args}; echo "exit=$?"` and accept only `exit=0` after a first line `TRACE from:<ref> scanned:<n> traced:<n> untraced:<n> exempt:<n> unmatched:<n> bound:<ok|hit>`. Every line above `exit=0` is copied verbatim under `### TRACE_MAP`. Anything else is `DEGRADED (trace map unavailable)`, `### TRACE_MAP` is `(unavailable)`, status `INDETERMINATE`. `bound:hit` is `INDETERMINATE` (trace scan bound hit). An `INDETERMINATE` status outranks every other.
- **Bounds:** at most 100 commits and 50 issues in the evidence output, with `SCAN_BOUND` traced commits (all pinned in the git-agent tests and the script's `LIMITS`).

## release-trace.cjs

Usage: `release-trace.cjs last-tag` (prints exactly `LAST_TAG <tag>` or `LAST_TAG none`), `release-trace.cjs map --from <ref> --grammar github|jira|linear [--key <KEY>] [--traced-file <file>]` (first-parent commits of `<from>..HEAD`; HEAD and `--from` are resolved to full SHAs once so a commit landing mid-run cannot shift the lists) and `release-trace.cjs shipped-check --file <file> [--grammar github|jira|linear]`. `last-tag` and `map` run git in the process's working directory; `shipped-check` runs no git.

- **shipped-check** (`runShippedCheck`, `isShippedLine`, `checkShippedOutput`) reads the section file through `readBoundedRegularFile` (a regular file, not a symlink, at most `LIMITS.MAX_SHIPPED_BYTES`, with exactly that size admitted; anything else exits 2 with a fixed reason), checks each line, and prints the kept lines unchanged followed by `SHIPPED kept:<n> refused:<n>` (blank and heading lines count as kept). A kept line is a blank line, `## Shipped Issues`, an `…and <n> more issues` line, or a bullet matched by `SHIPPED_BULLET_RE` (charset `[A-Za-z0-9 #_-]`, with at most 60 characters after the `- ` prefix; the limit is in that regex and pinned in `tests/tracker/release-shipped-lines.test.ts`). Splitting the bullet on spaces, exactly one token may be a non-word (the reference) and every other token must be a plain ASCII word of 1-20 letters (`SHIPPED_WORD_RE`). Under `github` a line is exactly `- #N` (one token, matching the github history grammar); under `jira` and `linear` words may sit beside the one reference (`Refs PROJ-1`), and the reference must match that provider's anchored grammar (linear also admits its upper-case internal-id form, and ASCII-uppercases first, jira does not). With no `--grammar` every provider row is tried, so `- Refs #13` is still refused. An unknown `--grammar` is a usage error (exit 1) that does not echo the value. The boundary re-runs the same line check and requires the kept count to equal the printed lines (exit 5 otherwise).

- **Classification** (`classify()`, first match wins, terminal arm `untraced`): `traced` (the SHA is in the `--traced-file` set, or `findReference` finds an issue reference), `exempt:release` (a release-commit subject, or a changelog-only change), `exempt:revert` (a `Revert "..."` subject AND a body naming what was reverted), `exempt:bot` (a `[bot]` author name with a GitHub noreply bot e-mail), else `untraced`, so an unrecognised input surfaces in the confirm instead of passing silently.
- **Keywords** (D-TRACE-KEYWORDS): the closing set (`CLOSING_KEYWORD_RE`, byte-for-byte the literal the gather references state) and the trace set (`TRACE_KEYWORD_RE`, the closing set plus `refs`) are deliberately unequal: `Refs #N` mentions an issue, so the commit is `traced`, but it never reaches `SHIPPED_ISSUES`. Both apply case-insensitively without the `u` flag, so a non-ASCII letter never folds onto an ASCII keyword letter; a parity test pins both.
- **Output** is closed-vocabulary: after the header, per listed class in the order untraced, `exempt:release`, `exempt:revert`, `exempt:bot`, newest first and capped at `LIST_CAP` lines each, `- <sha12> <class> author:<name>` (the name only if it passes `AUTHOR_RE`, else `(unprintable)`), and `- ...and <n> more` after a capped class. Traced commits are counted, never listed. The boundary re-checks every stdout line against these shapes.
- **Exit codes** (a caller treats every non-zero as "no trace"): 0 ok, 1 usage, 2 input unusable (`--from` not a release tag or commit SHA, bad `--key`, bad `--traced-file`, bad `--file`), 3 write failed, 4 git failure (also any internal error), 5 output gate refused.
- **D-TRACE-FULL-MESSAGE.** `findReference` reads `%B`, never `%s` plus `%b`. Git folds a wrapped subject paragraph onto one `%s` line, so a keyword ending the subject's first line and a reference opening its second would read as one line under `%s`+`%b` and as two under a `%B` scan. A commit whose reference only a `%B` scan can see must be traced the same way by this script and by the mechanics step that gathers `COMMIT_LIST`, so both read `%B`. `MESSAGE_LOG_FLAGS` carries `--format=%H%x00%an%x00%ae%x00%s%x00%B%x1e` (`%s` kept alongside `%B` only for the exempt rules, which match the subject as git renders it); `tests/evidence/release-trace-parity.test.ts` pins both sides.
- **D-TRACE-REVERT-BODY.** The revert rule requires the subject AND a body line (`This reverts commit {40-hex-sha}`, or GitHub's `Reverts {owner}/{repo}#{n}`). `messageBody(message)` splits the message the way git splits a revert's generated body (skip leading blank lines, end the subject paragraph at the first blank line, return everything after it, `''` if none) and only the revert rule reads it; `findReference` still scans the full message. A commit whose subject merely quotes the sentence is `untraced`, not `exempt:revert`, by design.

## create-release

Steps 1a-7 are written once (`create_release_steps` in `src/assets/mds/git/_ops_steps.mds`) and expanded into the single `pr/create-release.md` reference by `_pr.mds`; no provider text or provider-specific bullet is in it, and the shipped section arrives as the `SHIPPED_SECTION` and `SHIPPED_GRAMMAR` inputs, which the compliance-off variant drops.

Step 1a stops unless `VERSION` is semver X.Y.Z, then gates the rendered tag before step 3: it must whole-match `^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$`, contain no newline, contain `VERSION`, and pass `git check-ref-format "refs/tags/{tag}"`. If either check fails, the tag is the default `v{VERSION}` and the step reports `TRACEABILITY: DEGRADED (release tag convention refused)`, a fixed reason that never names the refused value. Step 1b reads the `## Version Names` and `## Version PR Titles` sections of `.devflow/conventions.md` when present, for the annotated tag format and release title (defaults when absent: tag and title `v{VERSION}`). Re-learn conventions by deleting the file.

Step 5 composes the notes body: `CHANGELOG_CONTENT` first, then an optional `## Commits` section (first 100 entries, with a final `...and {n} more commits` line when truncated), then, when `SHIPPED_SECTION` is present and not `(none)`, the shipped section, then `TRACEABILITY_EXCEPTIONS` verbatim last. The shipped section is gated: `SHIPPED_GRAMMAR` must equal a `shipped-check` grammar; if admitted, the section is written with the Write tool (never via Bash) to a new file in a `mktemp -d` folder, and `shipped-check` runs in its own Bash call before step 6, shaped `F=...; node release-trace.cjs shipped-check --file "$F" --grammar {admitted}; SHIP_RC=$?; rm -- "$F"; rmdir ...; printf 'exit=%s\n' "$SHIP_RC"`, so the exit status is captured before cleanup. An absent or unlisted grammar, a failed Write, a non-zero exit or a missing `exit=` status omits the section and reports `TRACEABILITY: DEGRADED (shipped issue section unavailable)`. Otherwise only the admitted stdout lines before the `SHIPPED kept:` status are pasted (never the status line), and `refused` above zero adds `TRACEABILITY: DEGRADED (shipped issue line refused)`. `tests/tracker/release-evidence-rules.test.ts` pins this text, including that the raw `SHIPPED_SECTION` appears nowhere else in the reference and that the shipped-check call precedes `gh release create`. The 60000-character cap degrades in two stages, in order: drop `## Commits` and note `Commit list omitted (release notes size limit)`; if still over, cut only `CHANGELOG_CONTENT` **at a line boundary**, ending `...truncated`. A mid-line cut could split a markdown fence or table row and corrupt the rendered release. Step 6 writes the notes to `$DEVFLOW_NOTES_RAW`, applies the D11 scrub to the notes pair (a non-zero exit fails the release loudly: notes with unredacted secrets must not be published), then re-applies step 5's cap, written at step 6 itself beside the scrub call rather than left implicit, before `gh release create {tag} --notes-file "$DEVFLOW_NOTES"`.

Step 6 creates and edits nothing when the release exists, or when a workflow makes it. It waits for a workflow's release in one Bash call with `timeout: 600000`: 17 looks, with `sleep 30` only between them, then `release did not appear`. Step 7 then reads only the known heading lines of the release body and names, under `Not in the release`, each composed part that is missing.

## The /release Phases

- **Phase 1c** resolves the evidence policy once; it decides everything below.
- **Phase 4** determines the version (`semver-auto` uses `last-tag`) and gathers evidence when `EVIDENCE_POLICY` is `required`, or under either policy on a dry run, keeping `COMMIT_LIST`, `SHIPPED_ISSUES`, `### TRACE_MAP` and `### Status:` as `RELEASE_EVIDENCE`. A dry run halts after this phase and writes no checkpoint.
- **Phase 5** (only under `required`) classifies the evidence: coverage unknown (no gather, unparseable output, no `TRACE` line, counts not summing, `bound:hit`, `INDETERMINATE`), untraced commits, partial (warn and continue; a tracker with no closing-reference capability always lands here) or clean. Coverage-unknown or untraced asks once, via AskUserQuestion, to **Record** self-attested exceptions (a reason in the user's words, made inert) or **Halt** before anything is committed, tagged or published. `TRACEABILITY_EXCEPTIONS` is the `## Traceability exceptions` block (`untraced` and `coverage` lines with `@login` and a UTC time, and an `Exempt (not attested)` count line); when the trace lists an exempt commit but nothing needs asking, the block is the heading and the `Exempt` line alone, because an exemption is self-asserted and printed, never hidden.
- **Phase 6** step 4 spawns `create-release`, passing `COMMIT_LIST`, `SHIPPED_ISSUES` and `TRACEABILITY_EXCEPTIONS` only under `required`; step 4b spawns `backlink-shipped-issues` and step 4c `associate-release` (non-empty `SHIPPED_ISSUES`), both degrading per D4 and never blocking the release. When the release did not appear, step 4 stays open and no later step runs. The command shows the parts that are not in the release.
- **Resume** rules live in `src/assets/skills/agent-references/references/commands/release-resume.md`, which `/release` reads only when `.release/.progress.json` exists. The checkpoint holds `VERSION`, is ignored by git before each write, and counts as absent when git tracks it. After a merged release pull request, or a rebased release commit the user confirms, evidence under `required` is gathered again on a detached checkout of `RELEASE_SHA`, because both gather operations end their range at `HEAD`.

## Anti-Patterns

**KB-AP-1, KB-AP-2: reading the wrong slice of the message.** The two rules read different text on purpose: the reference scan reads everything (so the script and the mechanics agree), the revert exemption reads only the body (so a quoted sentence in a subject cannot forge an exemption). Do not unify them in either direction.

**KB-AP-5, KB-AP-6: truncation.** Dropping `## Commits` first and cutting only the changelog at a line boundary keeps the rendered release valid and the attested exceptions intact.

**KB-AP-12, KB-INV-8: the shipped section is a sink.** The section text is derived from tracker data and lands in a public release body, so it is treated as an action sink and gated where it is composed: the strict line grammar keeps free text, links and second references out. A line that is anything but `- #N` (github) or one reference plus short plain words (jira, linear) is refused, not trimmed.

**KB-AP-13: why the call stands alone.** The check's exit status is the only evidence it ran. A status read after the `rm`/`rmdir` cleanup, or after a pipe, would report the cleanup's success, so the shape is `SHIP_RC=$?` first and an explicit `exit=` line; a missing status is treated as failure.

**KB-AP-14: tag gate.** The rendered convention tag is untrusted text from `.devflow/conventions.md`. The shape regex excludes whitespace, control characters, a leading dash or dot and any character outside its set, but it still admits names git refuses (such as `..` runs), which is why `git check-ref-format` is a second required check; either failure falls back to the default tag.

## Gotchas

**KB-INV-8: kept is not "issues".** `SHIPPED kept:<n>` counts every admitted line including the heading and blank lines, so `kept` is not an issue count. A grammar-less call still runs the github row with its single-token rule.

**KB-AP-2: untraced is correct for a forged revert.** A subject-only `This reverts commit <sha>` is `untraced`; this is the design, not a gap.

**KB-AP-4: INDETERMINATE outranks everything.** A hit scan bound, an unresolved last tag, or an unavailable map each force `INDETERMINATE`, which the `/release` confirm treats as coverage unknown.

**KB-AP-6: exactly at the cap before the scrub is not safe.** A body sized at the cap pre-scrub can be trimmed again post-redaction.

## Key Files

- `src/assets/scripts/release-trace.cjs` - the pure git-history classifier: `classify`, `messageBody` (D-TRACE-REVERT-BODY), `findReference` (D-TRACE-FULL-MESSAGE), `MESSAGE_LOG_FLAGS`, `LIMITS`
- `src/assets/mds/tracker/_common.mds` - `last_release_tag_step`, `trace_map_step`, shared by every provider's generated gather reference
- `src/assets/mds/tracker/_github.mds` - GitHub's gather mechanics (listing, local mapping, fallback)
- `src/assets/mds/git/_ops.mds` - the `gather-release-evidence`, `create-release`, `backlink-shipped-issues` and `associate-release` contracts; `_ops_steps.mds` holds `create-release` steps 1a-7 (`create_release_steps`: tag gate, shipped-check call, notes cap); `_pr.mds` expands it into `pr/create-release.md`
- `src/assets/mds/tracker/_steps.mds` - step 5a, which returns `SHIPPED_SECTION` and `SHIPPED_GRAMMAR`
- `tests/tracker/release-shipped-lines.test.ts` - the `shipped-check` process tests (line forms, per-grammar strictness, size and length limits, closed refusals)
- `tests/tracker/release-evidence-rules.test.ts` - the create-release text pins (tag gate, gated shipped section, no raw use) and the gather rules
- `tests/evidence/release-trace.test.ts` - the script's subprocess, usage and output-gate tests, `shipped-check` included
- `src/assets/agents/git.mds` - the shared D4 block and D11 scrub these operations follow, and the loading table
- `src/assets/commands/release.mds` - Phases 1c, 4, 5, 6 and the traceability exceptions block
- `tests/evidence/release-trace-parity.test.ts` - pins the script and the mechanics step in agreement on `%B`
- `tests/git-agent.test.ts` - the per-op caps and bounds

## Related

- `.devflow/features/compliance-feature-traceability/KNOWLEDGE.md` - D4, D11, comment caps and bounds, the conventions authority
- `.devflow/features/compliance-feature/KNOWLEDGE.md` - the compliance feature and the evidence-policy floor
- `.devflow/features/tracker-references/KNOWLEDGE.md` - how the gather reference is generated per provider
- `src/assets/scripts/release-trace.cjs`, `src/assets/commands/release.mds` - the code this KB describes
