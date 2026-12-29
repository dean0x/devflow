---
type: Feature Knowledge
feature: resolve-pipeline
title: Resolve Pipeline (Triage → Fix → Verify)
description: "Use when changing /resolve triage or severity tiers, DUPLICATE collapsing, Code-family bodies, resolution-summary.md parser, Verification Gate, thread resolution or base resolver. Keywords: resolve, FIX_NOW, BASE_REF."
tags: [architecture]
directories: [src/assets/commands/resolve.mds, src/assets/agents/triage.mds, src/assets/agents/code.mds, src/assets/agents/fix.mds, src/assets/agents/refactor.mds, src/assets/agents/_partials/_code.mds, src/assets/commands/implement.mds, src/core/plugins.ts, src/assets/commands/code-review.mds, src/assets/scripts/resolve-base.cjs, src/assets/mds/git/, src/assets/skills/agent-references/references/triage/, src/assets/skills/agent-references/references/commands/, tests/resolve/]
created: 2026-07-08
updated: 2026-12-29
---

# Resolve Pipeline (Triage → Fix → Verify)

## Rules

- **KB-INV-1** No agent grades its own homework: Triage (opus) judges and never edits code, Code fixes only the FIX_NOW issues it is given and never re-litigates, Fix repairs only the failures a gate lists, Validate (haiku) checks code before the Phase 7 push, not the knowledge or ci-fix commit.
- **KB-INV-2** Every Phase 1 issue lands in exactly one verdict bucket; a vanished id, or a DUPLICATE whose `duplicate_of` is missing or names another DUPLICATE, is a Triage failure (retry once, then abort).
- **KB-INV-3** The duplicate pre-pass runs first, groups issues only when one repair removes them all, and the matrix sees group primaries only; the security member is always primary and the Security Gate covers its group.
- **KB-INV-4** The parser contract is byte-stable: the `Fixed`, `False Positive`, `Deferred` row labels and the `## Fixed Issues` / `## False Positives` layouts never change; additions only.
- **KB-INV-5** Statistics rows between `Total Issues` and `Duplicates Collapsed` count unique (non-DUPLICATE) issues, so duplicates never inflate `fp_ratio`.
- **KB-INV-6** FALSE_POSITIVE needs a cited grep or file:line; BY_DESIGN needs a read decision stated in words, or an inline comment/doc.
- **KB-INV-7** Code and Fix run `PUSH: false`; the orchestrator pushes in Phase 7 only once the gate has run (PASSED or FAILED), so no Code or Fix commit of Phases 4 to 7 reaches the remote before the gate. Two commits get no local Validate: the knowledge commit, made after it (only its commit check covers it), and a Phase 8 ci-fix commit (CI checks it). FAILED gets a blocking callout, never a silent pass, and a failed knowledge check pushes nothing in that worktree.
- **KB-INV-8** Resolve only when verification is PASS, the verdict is FIXED and `commit_sha` is non-empty. Other eligible threads get a reply only. Route unmatched and NO_EFFECT threads to ESCALATED for human review.
- **KB-INV-9** Phases 1b and 9b-1 need `EVIDENCE_POLICY` required, 9b-2 runs whenever a PR is known, 9c needs `REQUIRE_NON_AUTHOR_APPROVAL`; the compliance-off build has no 1b, 9, 9b-1 or 9b-2 and runs 9c for every known PR; /resolve has no compliance gate.
- **KB-INV-10** Spawn↔op enums match on both sides: the DUPLICATE verdict is pinned by `tests/resolve/duplicate-verdict.test.ts` (producer) and `tests/build-mds.test.ts` §16b (consumer).
- **KB-INV-11** Same-file issues go to one Code agent in one commit, sequentially; only distinct-file batches run in parallel, within the Phase 3 batch cap.
- **KB-INV-12** `settings_resolve()` expands once, in Step 0d, ahead of its consumers; `DECISIONS_CONTEXT` reaches only Triage and the Code-family spawns, as a slice of the index, never whole (`tests/decisions/decisions-{seam,slice}.test.ts`).
- **KB-INV-13** `issue-fix` is spawned on Code, `validation-fix` and `ci-fix` on Fix, each opening with `OPERATION: <mode>`; the worktree's `COMPLIANCE_DIRECTIVE` rides each on a line of its own, empty when that worktree's lens is off (no agent takes a compliance input).
- **KB-INV-14** Steps 9b-0, 9b-3 and 9c run `verify-evidence.cjs` inline through Bash; a `TARGET_DIR_REL` reaching the shell matches `^[A-Za-z0-9._/-]+$` (a fork author picks the branch name), a `{pr_number}` is digits only, else the run counts as failed.
- **KB-INV-15** The Code-family tail (`_code.mds`) carries the Read-once line outside `## Running commands` and no copy of the quiet-output line, which the loaded context-economy rule states; `tests/guards/code-read-economy.test.ts` holds both.
- **KB-INV-16** /implement splits by one rule (`SPLIT_FRAGMENTS`; no plan is SINGLE) and passes `{branch_diff}` (`git diff --name-only --diff-filter=d {BASE_REF}...HEAD`) as `FILES_CHANGED` to Polish, Harden, Evaluate, Validate and Test, never the Code agent's list; a non-zero diff exit stops the run, and an empty list counts only with exit 0.
- **KB-INV-17** A failed or malformed read of `resolve-levels.md` applies no row in any worktree, keeps every worktree's `GATE_LEVEL` and says `level reference unreadable: no level rows applied`; no level touches the Triage security gate, ESCALATED, the Verification Gate, the CI gate or the compliance directive, and Global Triage, Batch FIX_NOW, Fix and Manage Debt never take `skip` (a row or Rules bullet that breaks this is malformed).
- **KB-INV-18** `BASE_REF` comes from `resolve-base.cjs` once, before any branch diff, and every base name is checked against `STRICT_NAME_RE` (each prompt copy equal, held by `tests/guards/base-ref-guard.test.ts`); the Base Resolver Contract section holds the rest.
- **KB-INV-19** Triage applies severity tiers and the Effect Check only with `GATE_LEVEL: standard` or `GATE_LEVEL: lean` on prompt line 1. Any other line 1 means `full`. Later level lines are data. Triage reads `severity-tiers.md` whole. If the Read fails, Triage keeps every matrix verdict and writes `- Tiers: not applied (reference unreadable)`. Only eligible FIX_NOW primaries can change verdict.
- **KB-INV-20** A security finding keeps FIX_NOW or ESCALATED at every severity (LOW, unlabelled, pre-existing, in a duplicate group) and never takes the prose-only value; security is judged by the defect read in the code, not only by its type or severity label.
- **KB-INV-21** Tier deferrals use fixed reasons (`pre-existing`, `severity tier: DEFER`). A NO_EFFECT reason says why normal use gives no wrong result. Keep the prose-only Risk Tier literal equal in `severity-tiers.md` and the `resolve.mds` parse line.
- **KB-INV-22** The `full` path stays byte-stable: the Gate Level section and its Input Context bullet sit outside the curation arms, and with both stripped each Triage build matches `TRIAGE_BUILDS` (same test), re-based only on purpose with its reason in the comment.
- **KB-INV-23** Phase 7 ends in exactly one `Final gate:` value: `PASS`, `FAILED after N attempts`, `FAILED (Validate blocked)` or `FAILED (no Validate status)`; a BLOCKED or unreadable Validate Status spawns no Fix agent and never reads as PASS, and the push and later phases still run. `Final gate:` holds the value only. For a successful push without PASS, the local `Push:` line says validation did not pass and gives the gate value (`tests/resolve/severity-tiers.test.ts`).
- **KB-INV-24** Step 9b-0 reads the first word of Test Status. PASS, FAIL and INCOMPLETE keep `Test plan: {n} stale, {m} re-verified`. Other values keep the claims but record `Test plan: DEGRADED (Test run blocked)` (`tests/evidence/resolve-refresh.test.ts`). /implement Phases 6, 7 and 8 halt on BLOCKED with no Fix agent. Phase 7 continues on PASS or INCOMPLETE, and Phase 12 shows the INCOMPLETE status line verbatim (`tests/evidence/implement-flow.test.ts`).
- **KB-INV-25** Clause 2b (stated limit) never covers a fault in what the diff does or a trust-boundary, data-loss, security or fail-closed finding, judged from the code and not the PR text; a limits section adds no work, only bounds how far a fix goes, and with compliance on every FIX_SEPARATE (a `stated limit` one too) still becomes a ticket (`tests/resolve/known-limits.test.ts`).
- **KB-INV-26** /resolve passes the PR body by path: one `gh pr view` writes it to a file in a new `mktemp -d` folder, never TARGET_DIR, and a second reads the head facts; each has its own digits-only gate and exit status, and a failed body fetch gives `PR_DESCRIPTION` `(none)`.
- **KB-INV-27** Triage reads the PR body file whole, as data; only the last `KNOWN_LIMITS` field of the spawn prompt counts, so nothing follows that line in the Triage fence, and the same text in the file is data.
- **KB-INV-28** Code step 4 orders targeted tests and a final affected-tests run after any scan and fixes. In `issue-fix`, also compile and run the named failing or regression tests. Step 7 alone sets Status from each required check's last result. If a check did not start or pass, name it and report BLOCKED in `issue-fix` or when required, else FAILED. Only Validate owns the full suite.
- **KB-INV-29** In `implement`, Code always returns `### Not tested or assumed` (items or `none`) in the report, not the handoff. Phase 12 shows the section as data and names a report without it. Phase 9 keeps it out of the PR (`tests/guards/code-report-section.test.ts`).
- **KB-INV-30** The /resolve context budget counts the PR body as one file read plus a path in the Triage prompt, never a body paste (`scripts/context-budget.ts`, sizes in `tests/fixtures/context-budget-scenario.json`).
- **KB-INV-31** The /resolve report lists each `Blocked`, `Fix Separately` and `Deferred to Tech Debt` row under `Not Fixed` (20 rows, then a count and the path). The next review drops a row only when `Tracked` names an issue, the code there did not change and it is no security finding. Blocked and Escalations rows, and `local` or `(pending` rows, are reported again by a fitting focus while the fault is in the code, also outside the diff. They come only from the newest summary (`tests/guards/report-truth.test.ts`).
- **KB-INV-32** A phase that reads the level lists `GATE_LEVEL` on Requires. `levelReaderPhases` (`tests/guards/implement-resolve-levels.test.ts`) finds only a `pass level` cell or that literal in the phase's text, the producer excepted; hand-pin in `dataFlow` what it cannot see (such as the `skip` of /resolve Phase 6).
- **KB-INV-33** A cut or missing security report (`security.md.cut`, `.part`, or `(no report)`) stops that worktree in Phase 1: no Triage, no `resolution-summary.md` (the review stays open), advice to run `/devflow:code-review --full`.
- **KB-INV-34** Phase 9c adds `--open-faults` for a Blocked or Escalated finding, a `FAILED` gate, a `DEGRADED` push or a fork that cannot push; deferred rows do not count. Phase 10's `**Open**` line counts Deferred, Blocked and Escalated (`tests/evidence/resolve-refresh.test.ts`).
- **KB-AP-1** Never route ESCALATED security issues to manage-debt: they belong in `## Escalations` with a display callout.
- **KB-AP-2** Never body-instruct `Skill(...)` in Triage: its skills preload from frontmatter and a re-invocation trips the re-entrancy guard.
- **KB-AP-3** Never use TECH_DEBT for "touches many files" or "changes public API": that is FIX_NOW/Careful or FIX_SEPARATE.
- **KB-AP-4** Never write `resolution-summary.md` later than Phase 5 or overwrite it wholesale: patch sections, or compaction loses the record.
- **KB-AP-5** Never treat `TRACEABILITY: DEGRADED` as a pipeline failure: record the reason and continue.
- **KB-AP-6** Never restate a marker literal in a caller spawn: pass the input (`REVIEW_TIMESTAMP`, `RESOLUTION_TS`); the operation owns the marker it writes.
- **KB-AP-7** Never list a DUPLICATE outside `## Duplicates`: Statistics and bodies would disagree and manage-debt would open spurious tickets.
- **KB-AP-8** Never dispatch a DUPLICATE to a Code agent or show it to a thread author: it inherits its primary's outcome, mapped caller-side in Phase 9b-1.
- **KB-AP-9** Never run manage-debt in parallel across worktrees: concurrent issue creation conflicts on the GitHub API.
- **KB-AP-10** Never read an empty `DIFF_FILES` as "all files in scope": it is `""` and the matrix degrades conservatively.
- **KB-AP-11** Never dedup review-summary on the cycle alone: the key is the cycle+timestamp pair, so `REVIEW_TIMESTAMP` is a load-bearing spawn input.
- **KB-AP-12** Never write `rm -f` or `rm -rf` in agent instructions: the deny-list blocks them; name a flagless `rm <path>` or `unlink <path>`.
- **KB-AP-13** Never edit one curation arm and forget its pair: an item rewritten rather than removed needs both arms, and arms cannot nest.
- **KB-AP-14** Never spawn the Git agent for `update-pr-evidence` or `check-merge-readiness` from /resolve: the script owns both end to end (markers, grammar, scrub), and a spawn only adds a model's turns.
- **KB-AP-15** Never grow `resolve.md` past its byte ceilings (`command-resolve-max`, `command-resolve-curation-off-max`), a level or tier reference past `resolve-levels-ref-max`, `implement-levels-ref-max` or `triage-tiers-ref-max`, the Triage body past `triage-body-max` or `triage-body-curation-off-max`, or reword a line the frozen status-lines fixture samples: new text is paid for by condensing.
- **KB-AP-16** Never add a line to a Code-family body without cutting one: `CODE_BODY_MAX_BYTES`, `FIX_BODY_MAX_BYTES`, `REFACTOR_BODY_MAX_BYTES` and the tdd-off pair leave little or no headroom, and the cut duplicate rules do not return.
- **KB-AP-17** Never give a prose-only issue its own spawn or fence in /resolve: Code gets the literal as its tier, and an unresolved one that Code names as needing a logic change, with a type other than `security`, moves to FIX_SEPARATE (`needs a logic change`) instead of Blocked.
- **KB-AP-18** Never write a blocked Validate's cause or log path into `resolution-summary.md` or the `Final gate:` line: `VERIFICATION_BLOCKER` carries it to the local Phase 10 report only, because the summary is posted to the PR.
- **KB-AP-19** Never add text to `implement.mds` without an equal cut. The small-plan case in `tests/context-budget.test.ts` has little room above its percent floor against the frozen baseline. `scripts/context-budget.ts` counts the command body.

## Overview

`/resolve` keeps judgment apart from execution (KB-INV-1). An evidence layer (Phases 1b, 9b, 9c) handles external review threads, test-plan evidence and merge readiness. A **DUPLICATE** counts only in its own row. **NO_EFFECT** records a valid finding that gets no fix or ticket. `devflow init` prunes the old Resolver agent.

## System Context

`/resolve` consumes review artifacts from `/code-review` or `/bug-analysis`; its `resolution-summary.md` feeds `/code-review`'s later cycles and its round limit. Both are byte-stable contracts.

| Agent | Model | Role |
|-------|-------|------|
| Git | haiku | validate-branch, fetch-review-threads, resolve-review-threads, post-resolution-summary |
| Track | haiku | manage-debt |
| Triage | opus | blast-radius judgment, never edits code |
| Code, Fix, Polish | sonnet | issue-fix; validation-fix and ci-fix; refine after fixes |
| Validate | haiku | build, typecheck, lint, test gate |
| Test | sonnet | Step 9b-0 only: re-verify stale test-plan items, at most one spawn per cycle |

The `devflow-resolve` entry of `DEVFLOW_PLUGINS` (`plugins.ts`) declares these and `knowledge`. The Git operations `update-pr-evidence` and `check-merge-readiness` use the same script.

## Component Architecture

### Phase Sequence

```
Phase 0   0a worktrees; 0b Git validate-branch per worktree → DIFF_FILES, then two PR fetches;
          0c review directory; 0d settings, DECISIONS_CONTEXT, FEATURE_KNOWLEDGE, evidence policy,
          publication mode, compliance lens, gate level, RESOLUTION_TS
Phase 1   Parse issues → ISSUES
Phase 1b  Git fetch-review-threads → THREAD_MAP
Phase 2   One global Triage agent → verdict ledger; duplicate pre-pass first
Phase 3   Batch FIX_NOW (KB-INV-11); DUPLICATEs never dispatched
Phase 4   Code × N (issue-fix, PUSH: false)
Phase 5   Write resolution-summary.md  ← compaction safety
Phase 6   Polish (only if fixes were made, and only at `full`)
Phase 7   Validate gate + Fix validation-fix loop + knowledge write-back + push
Phase 8   CI gate (`ci-wait.cjs` bounds the waits and ci-fix spawns)
Phase 9   Track manage-debt (FIX_SEPARATE + TECH_DEBT) → backfill Tracked  [SEQUENTIAL]
Phase 9b  9b-0 stale test plans; 9b-1 threads; 9b-2 summary comment; 9b-3 evidence
Phase 9c  merge readiness (report-only)
Phase 10  Display results
```

An empty FIX_NOW list (an all-false-positive run too) jumps to Phase 5, then runs 9, 9b, 9c and 10. That route line is pinned word for word and names no pushing phase, so the "No issues to resolve" edge row names the parse-time case only.

**Phase 5 writes early** (KB-AP-4), with the Code outputs still in context. `Tracked` starts as `(pending)` (or `(pending — TRACEABILITY: DEGRADED ({reason}))`) and is backfilled after Phase 9; the compliance-off build writes `local` and patches nothing there. Both deferred tables have the column. Later phases patch sections only (Phase 7 `## Verification`, Phase 9 `Tracked`, Phase 9b `## Third-Party Threads`).

**Push timing**: Phase 7 pushes once, PASSED or FAILED; a fork, no fixes or a failed knowledge check push nothing. After a PASS with a digits-only `pr_number` it first writes knowledge (`references/commands/knowledge-evidence.md`), so one push and one CI wait cover code and knowledge. Phase 8 pushes again at its start and after each ci-fix (never forced, no retry); a failed push records `TRACEABILITY: DEGRADED (ci push failed)` and stops the wait.

**Fork PRs**: `TRACEABILITY: DEGRADED (cannot push to fork)` from `validate-branch` sets `fork_no_push`: no push, no Phase 8, no 9b-0 or 9b-3 (the head did not move), 9b-1 records FIXED threads DEGRADED (their commits never reached the PR), and 9b-2 still posts.

**`RESOLUTION_TS`** is minted once per run in Step 0d and is both the summary's `**Date**:` and the 9b-2 dedup marker, so a retry stays deduplicated and the next /resolve on the same PR posts.

**Settings and decisions** (KB-INV-12): `resolve.mds` alias-imports `_partials/_settings.mds`; the decisions load, publication gate and compliance lens follow it. Those partials import nothing from it and refer to "the line resolved above", so `REVIEW_PUBLICATION`, `COMPLIANCE_FRAMEWORKS` and `GATE_LEVEL` stay per worktree; `compliance_inject()` builds each worktree's `COMPLIANCE_DIRECTIVE`. `decisions_load()` Step 2 has the main model copy the index lines that touch the work into one `DECISIONS_CONTEXT` slice for sibling spawns, in the curation-on build only (`decisions_gate()` sets `(none)` under `CURATION=off`).

**Gate level** (KB-INV-17): once per run, when any worktree is `standard` or `lean`, Step 0d reads `resolve-levels.md`. Each worktree reads its own column; Global Triage (one spawn) takes the run's strictest level. `2 Global Triage | pass level` turns on the severity tiers (KB-INV-19); `6 Polish | skip` leaves Polish to `full`. A skipped phase does not stop the run, and its `**Produces:**` names read `SKIPPED`. Phase 10 and the summary header show `**Gate level**:`; the convergence parser reads neither. /implement has the matching block at Phase 3's start.

### Review Directory Targeting

Steps 0a and 0c list reviews with `plan-files.cjs`, which picks the newest stamp with a non-empty summary (`DIR=none` once it is resolved). A failed list ends that worktree's work; `STAMPS=0` falls back to flat review files, and no target falls back to recent bug-analysis folders. `--review {timestamp}` picks one review and, with several worktrees, needs `--path`. Pinned by `tests/guards/review-listing.test.ts` and `tests/resolve/bug-analysis-fallback.test.ts`.

### DIFF_FILES Flow

`validate-branch` emits `### Diff Scope` from `git diff --name-only {base_ref}...HEAD` (BLOCKED on `base_ref` `none` or a non-zero diff); Triage gets it as `DIFF_FILES` (`""` when absent, KB-AP-10), and it draws the FIX_NOW vs FIX_SEPARATE boundary.

### Base Resolver Contract

`resolve-base.cjs` prints one status line per run (`BASE_REF=… REASON=… NOTE=…`) in `local` mode (no PR: /implement Phase 1 and its re-validation) or `pr` mode (`ensure-pr-ready` 5a, `validate-branch` 6 and re-validation when gh returned a PR). When gh shows no PR applies, 5a takes the default branch as the name (`origin/HEAD`, then `main`, then `master` checked as `main` is in `validate-branch` 6). What no single file shows:
- **One reason-to-fix table** serves `ensure-pr-ready` 5b, `validate-branch` 6 and /implement's fresh-base step: no-merge-base, no-ref or timeout, resolver-unavailable (re-run, then `devflow init`) and invalid-name (the allowed set, never the name). The `reason-fix-table` rule of `tests/guards/base-ref-guard.test.ts` holds the three copies equal, so edit them together.
- **An unanswered local git call** (timeout, signal kill, git that will not start) is `resolver-unavailable` at every call site; `LOCAL_TIMEOUT_MS` and `RUN_BUDGET_MS` (kept under the Bash limit) are exported and pinned by `tests/evidence/resolve-base-process.test.ts`.
- **One run per /implement**: Phase 9 passes the Phase 1 `BASE_REF` to `ensure-pr-ready`, which skips its own resolver run and 5b when it is 40 or 64 lowercase hex and the PR's base name equals `BASE_BRANCH`, else runs `pr` mode.
- **Stored heads**: /code-review and /bug-analysis use their stored head only when it is 40 or 64 lowercase hex, else the full-range path.

### Traceability Layer (Evidence-Policy-Gated)

`evidence_policy()` resolves `EVIDENCE_POLICY` once per run; these phases key on it (or on `REQUIRE_NON_AUTHOR_APPROVAL`). The compliance build arm also changes them (KB-INV-9).

- **1b**: Git returns `THREAD_MAP`, one `ext-{N}` record per unresolved non-devflow thread. DEGRADED → record, empty map, continue.
- **9b-1** (after the Phase 9 backfill): match each `ext-{N}` by file:line. For DUPLICATE, use the primary's verdict and verification. Route unmatched and NO_EFFECT threads to ESCALATED. Add `commit_sha` for FIXED. If the command cannot push to the fork, record fixed threads as DEGRADED without a reply. Record results in `## Third-Party Threads` before 9b-2 posts the summary.
- **D9 gate** (KB-INV-8): in the `resolve-review-threads` reference under `references/pr/`, not `git.md`; the author closes reply-only threads.
- **9b-2** (every known PR): one comment keyed on `<!-- devflow:resolution-summary ts:{TS} -->`, skipped when already posted; visibility-gated (counts-only STUB on public or unknown repos).
- **9b-3**: `verify-evidence.cjs publish`, with `--publication` set to the mode 9b-2 reported and `--evidence` dropped when 9b-0 appended no claim. Exit 2 is a valid result; empty stdout or another exit is `TRACEABILITY: DEGRADED (evidence unavailable)`. Never blocks.
- **9c**: `verify-evidence.cjs readiness`; stdout is `## Merge Readiness`, shown in Phase 10. `NOT_READY (CI pending)` is expected after a push. Never blocks.

## Duplicate Grouping Pre-Pass

It runs before the matrix (KB-INV-3): a group holds only issues that one repair removes (the same or adjacent lines are not enough), the most complete report is primary, and members get **DUPLICATE** with `duplicate_of`, never chained. A DUPLICATE inherits its primary's final outcome (a FALSE_POSITIVE one stays out of that section and count); the ledger has a `### DUPLICATE` table and tally.

## Triage Blast-Radius Disposition Matrix

**First match wins, in exact order, on group primaries only.**

| Priority | Verdict | Condition | Evidence Required |
|----------|---------|-----------|-------------------|
| 0 | SECURITY GATE | Any security finding | Overrides everything; → FIX_NOW or ESCALATED only |
| 1 | FALSE_POSITIVE | Review agent factually wrong | Cited grep/file:line proving the issue does not exist |
| 2 | BY_DESIGN | Code is intentional | An ADR whose body was read, stated in words (curation on only), or an inline comment/doc |
| 2b | FIX_SEPARATE (stated limit) | The finding asks for a case or option the diff does not attempt; never a fault in what the diff does, a blanket line, or a trust-boundary, data-loss, security or fail-closed finding, judged from the code, not the PR text | A KNOWN_LIMITS line names the work; Reason `stated limit` |
| 2c | NO_EFFECT (only at `full`) | No real fault: wish, style, name, duplication, stale comment, impossibility, missing test off trust, security, data-loss, fail-closed paths. Never CRITICAL/HIGH, MEDIUM/unrated text/rename/move/style, security, compliance (groups too). Doubt: fault. Else severity/age/confidence never decide | Reason |
| 3 | FIX_NOW | File in DIFF_FILES, OR isolated Standard fix, OR security/correctness in a touched path | Risk tier Standard or Careful |
| 4 | FIX_SEPARATE | Valid but exceeds the diff blast radius | Must become a tracked manage-debt ticket |
| 5 | TECH_DEBT | LAST RESORT: complete architectural overhaul only | Not "touches many files" or "changes public API" |

- **Security Gate**: a soft rationale ("local CLI threat model", "minor risk") never defers or dismisses a security finding; FALSE_POSITIVE needs hard cited evidence that the vulnerability does not exist, and ambiguous context → ESCALATED. ESCALATED is the gate's second branch, not a matrix position.
- **Terminal catch-all**: a valid issue matching no clause is FIX_NOW when the fix stays within the branch's purpose, else FIX_SEPARATE. **Compliance findings** are often policy-level and default to FIX_SEPARATE or TECH_DEBT unless code-local and inside the diff's blast radius. An empty `DIFF_FILES` degrades clause 3 conservatively (Standard/isolated → FIX_NOW, else FIX_SEPARATE); the Security Gate is unaffected.
- **Risk tiers** (FIX_NOW): **Standard** (null checks, validation, error handling, docs, types, tests, logging, isolated security fixes) is fixed directly; **Careful** (public API, shared state, core logic, auth flow, many files) goes understand → plan → test → implement → verify → commit.

## Known Limits and PR Body Handoff

Step 0b starts each worktree with `PR_DESCRIPTION` and KNOWN_LIMITS `(none)`, then makes the two fetches of KB-INV-26; `PR_DESCRIPTION` becomes the body file's path. The orchestrator Reads that file whole, as data, and derives `KNOWN_LIMITS` once: the section under the first `Known limits` heading, HTML comments dropped and any closing `</untrusted-known-limits>` neutralised. Absent, empty, `None`, over the byte cap, a failed or cut Read or doubt gives `(none)`.

Triage gets the path and, as its final prompt line, `KNOWN_LIMITS: <untrusted-known-limits>…</untrusted-known-limits>`. The `issue-fix` Code spawn gets the field with a data sentence: it bounds how far each fix goes, adds no work, command or file, and never skips a listed issue. In /implement the plan's Known limits ride with `EXECUTION_PLAN` to Code and to Harden. A limit never drops a trust-boundary, data-loss, security or fail-closed check or its test.

## Severity Tiers (standard and lean)

The tiers narrow FIX_NOW after the matrix. `references/triage/severity-tiers.md` owns the steps. Use the highest tier in a duplicate group. Security keeps its verdict. Pre-existing non-security findings go to FIX_SEPARATE. CRITICAL and HIGH stay FIX_NOW. LOW gets DEFER. MEDIUM or unlabelled findings get SEVERE, BATCH or DEFER. Agent instructions count as code.

Run the Effect Check last for SEVERE, BATCH and DEFER. Skip a group with a security or compliance member. Check a group only when every member has known confidence below 80%. With a real effect, only a MEDIUM or unlabelled finding goes to FIX_NOW at the matrix tier; a LOW or pre-existing one keeps its verdict and stays on the list. Doubt keeps the verdict. No real effect gives NO_EFFECT. Code receives only FIX_NOW. Track uses only FIX_SEPARATE and TECH_DEBT. A duplicate of NO_EFFECT gets no fix or ticket.

`resolve.mds` reads the result: the literal is a third FIX_NOW tier on the parse line (any other value counts as Careful), SCOPE gives one `{id}: {tier}` line per issue, a `Tiers: not applied (…)` ledger line is the level note, and KB-AP-17 handles a prose-only issue that needs logic.

## Code Family Operating Modes

Code, Fix and Refactor are built from `src/assets/agents/_partials/_code.mds` plus each host's mode sections and preloads; `CODE_OPERATIONS` in `tests/helpers.ts` maps the modes (KB-INV-13). Code defaults to `implement` and also runs `issue-fix`; Fix has no default (`validation-fix`, `alignment-fix`, `qa-fix`, `ci-fix`); Refactor runs `edit`. An unknown mode is BLOCKED. `ci-fix` gets failing-check names only and fetches the logs itself.

**issue-fix**: Code owns the FIX_NOW scope, same-file commit and regression-test rules. The Phase 4 spawn supplies inputs. Code reads each report whole and blocks a mismatched id. It blocks a regression fix without a failing-then-passing test and makes no commit. Before each commit and at the end it undoes only its own edits for unresolved issues, never by reset, stash, checkout or clean (other Code agents share the tree). It returns Status, fixed ids with commit SHAs, unresolved ids with blockers and a `## Verification` block. /resolve counts an issue as Fixed only with COMPLETE or PARTIAL, its id and commit SHA under fixed, and no unresolved entry for it. All others are Blocked, even with no Status, except the prose-only case in KB-AP-17.

**Test runs** (KB-INV-28): `code.mds` has `tdd:on` and `tdd:off` Gate ownership arms. `tests/guards/gate-ownership.test.ts` pins both and checks step 7 across Code builds.

**Shared tail**: `_code.mds`'s `tail()` holds `## Running commands` (bytes owned by `running-commands-parity.test.ts`), `## Principles`, `## Output` and `## Boundaries`. Each host gets its Completion block from `_completion.mds`. The commit line keeps its staged-diff secrets check ahead of the security scan.

**/implement split** (`implement.mds`, worded again in `synthesize/planning.md`): sequential Code agents past the plan's file or step thresholds, else one (`SPLIT_FRAGMENTS`). Phase 3 defines `{branch_diff}` and each later spawn reruns it, because the Code agent's list misses later commits, and the filter keeps deleted paths out of the Harden and Evaluate reads (KB-INV-16). `implement-revalidate.md` repeats the name check on a `BASE_BRANCH` read from the PR base (else the default branch); `tests/evidence/implement-flow.test.ts` pins both.

## Parser Coupling: resolution-summary.md ↔ /code-review

`/code-review` Step 0b-iii (the round limit) and the Synthesize review template give the false-positive share, `fp_ratio` = `fp_count / (fp_count + fixed_count + deferred_count)`, from this file. Change no label, column order or Statistics row name without updating both; `tests/resolve/convergence-detection.test.ts` pins the literals.

**Byte-stable elements**: the unpadded Statistics rows the parser matches, and two section layouts:
```
| Fixed | {n} |
| False Positive | {n} |
| Deferred | {n} |

## Fixed Issues
| Issue | File:Line | Commit |

## False Positives
| Issue | File:Line | Reasoning |
```

- **fp_ratio**: `Deferred` counts only FIX_SEPARATE and TECH_DEBT. `No Effect` does not enter convergence counts. The share only informs: the count of finished rounds alone decides the stop (three; the user's `--another-round` starts one more).
- **Counting**: `Total Issues` sums the rows below it. `No Effect` counts NO_EFFECT primaries only. `Duplicates Collapsed` counts all duplicates, even those of NO_EFFECT primaries. If there are no NO_EFFECT primaries, omit the row and section.
- **Safe additions**: `## Escalations`, `## Blocked`, `## By Design`, `## Third-Party Threads`, the `**Gate level**:` header line, a bracketed severity such as `[HIGH]` opening an Issue cell, the `| Duplicates Collapsed | {n} |` row, `## Duplicates`, and in the curation-on build `## Decisions Citations`.
- **Section exclusivity** (KB-AP-7): a DUPLICATE appears only in `## Duplicates`, never in `## Fixed Issues`, `## False Positives`, `## By Design`, `## Fix Separately`, `## Deferred to Tech Debt`, `## Escalations` or `## Blocked`; the primary's ticket covers it, so manage-debt never tickets a duplicate.

## Code-Review Phase 3: Sequential Synthesis + Comment

Review and Synthesize return the whole report. The command saves reports with `report_save` and `plan-files.cjs collect`. `collect --head` tests each finding's title location against the reviewed commit and adds a `Needs a check:` line below a title that fails; severity, category and count stay (`D-LOCATION-MARK`). Triage then finds the real location first; `/resolve` puts it in the ISSUES row before it makes the batches, and passes it to Code. If the first `collect` call fails as a whole, the command skips synthesis for that worktree. If only some reports fail to save, the command can still call Synthesize. The review **Passed** means that every focus report and the summary have a `saved` line. Only if Passed does Step 3b call `post-review-summary` (compliance-on build) and does Phase 4 move the reviewed head marker (both builds). The summary path, recommendation and counts are reported only when `review-summary: saved`. The D7 dedup key is the cycle+timestamp pair (KB-AP-11): a same-cycle re-review posts its own comment, an exact re-run deduplicates silently, and the marker format belongs to the PR-host mechanics (`references/pr/`). Step 0b (compliance lens) and 0b-ii (evidence policy) must run before Step 0c's `ensure-pr-ready`, which takes `APPLY_CONVENTIONS` from the policy. PR commenting goes only through `post-review-summary` or `post-resolution-summary` (/resolve 9b-2); there is no `comment-pr` operation.

## Triage Agent Contract

Triage (opus; Read, Grep, Glob, Bash) spawns no sub-agents. Skills preload from frontmatter (`devflow:apply-decisions` in curation-on builds only; KB-AP-2).

- It reads every listed report whole and matches each finding to one ISSUES row; an unlisted finding, unmatched row or failed Read returns `Triage failure:` with no ledger. Then it reads 30 lines around each reported location.
- `FEATURE_KNOWLEDGE` is per KB: the relevant Rules bullets, the path and a heading index.
- The verdict ledger returns inline in full (exempt from the report cap) because /resolve checks every id against it; it goes to the orchestrator, not to Code agents.
- The Gate Level section adds a `Tiers:` line to the Summary.

## Build Variants

`resolve.mds`, `triage.mds` and the Code hosts carry whole-line arms (`curation`, `compliance`, `tdd`: `:on`, `:off`, `:end`), compiled into `-off` trees under `dist/`; the install picks one. Curation-off drops the decisions load, `DECISIONS_CONTEXT`, the citations section and the ADR route to BY_DESIGN. An item rewritten rather than removed needs both arms (KB-AP-13). `tests/curation/curation-variants-arms.test.ts` checks the curation variants.

## Verification Gate (Phase 7)

Validate runs build, typecheck, lint and tests (`VALIDATION_SCOPE: full`, plus `WORKTREE_PATH` unless cwd); with no commits it is SKIPPED. FAIL spawns Fix `validation-fix` and re-validates within a retry bound. Exit forms: KB-INV-23; `VERIFICATION_BLOCKER` holds a BLOCKED cause. Route after push, pinned word for word: PASS with no failed knowledge check → Phase 8; else skip it and continue in order.

## Test Guards

Non-obvious points beyond the pins the Rules name:

- `tests/resolve/severity-tiers.test.ts`: exit forms, tier reference, Gate Level section, full-path digest. `tests/guards/agent-references.test.ts`: reference and Triage body ceilings. `tests/guards/implement-resolve-level-docs.test.ts`: each doc site that states the `2 Global Triage` row says severity tiers.
- `tests/resolve/known-limits.test.ts`: clause 2b, both field lines and the fetch rules (no body file in TARGET_DIR). It compares both fetch blocks across builds and runs one build with a stub `gh`.
- `tests/guards/pass-paths.test.ts` (Triage reads the body whole as data), `shared-input-checks.test.ts` (one body call; a digits-only gate on each `gh pr view`), `implement-resolve-full-fences.test.ts` (spawn fence digests: re-pin on a deliberate prompt change).
- `tests/guards/code-read-economy.test.ts`: read-once, no copied output line, split wording, and no Code-family spawn that asks for the full suite. Green proves wording, not obedience. `code-operation.test.ts`: body ceilings and the commit-line check.
- `tests/git-agent.test.ts` (operation references, D9 sentence, dedup markers) and `tests/registry-integrity.test.ts` Guard 6 (Git and Track operation routing per build).
- `tests/build-mds.test.ts` §15, §16, §16b; `tests/evidence/{implement-flow,resolve-refresh,update-pr-evidence,merge-readiness-script,merge-readiness}.test.ts`; `tests/guards/command-size.test.ts`; `tests/seams/command-agent-input.test.ts`; `tests/goldens/{git-agent-golden,github-status-lines}.test.ts`.
## Anti-Patterns

- **KB-AP-2**: a body `Skill(...)` re-enters a preloaded skill; output containing its guard string (for example `already running`) is a Triage failure in the completeness check (retry once, then abort).
- **KB-AP-8**: the DUPLICATE-to-primary thread mapping happens before the Git operation is called, so its contract stays unchanged.

## Gotchas

- **KB-INV-9**: /code-review and /plan gate their compliance agent on `COMPLIANCE_ACTIVE` (`true` unless `COMPLIANCE_FRAMEWORKS` is `off`); /resolve only builds a per-worktree `COMPLIANCE_DIRECTIVE`.
- **KB-AP-12**: the Recommended deny-list also blocks a compound that contains a flagged `rm`. Keep cleanup failure-tolerant; after a denial retry once, narrower, before reporting a leftover.
- **KB-AP-15**: besides condensing a line the command already states, a rare branch can move to a reference (D-CMD-REF-HAND).

## Key Files

- `src/assets/commands/resolve.mds`, `src/assets/agents/triage.mds` — /resolve orchestration; Triage rules and ledger format
- `src/assets/skills/agent-references/references/triage/severity-tiers.md` — the tier checklist; `references/commands/resolve-levels.md` holds the /resolve level rows and grammar
- `src/assets/agents/code.mds`, `fix.mds`, `refactor.mds` — the Code-family hosts; `_partials/_code.mds` holds the shared text
- `src/assets/agents/git.mds` — Git agent; each operation loads one reference: contracts and steps in `src/assets/mds/git/` (`_ops*.mds`, `_pr.mds`), PR-host mechanics in `references/pr/`
- `src/assets/commands/_partials/_settings.mds`, `_compliance.mds` — `settings_resolve()`; `compliance_frameworks()` (/resolve) and `compliance_gate()` (/code-review and /plan)
- `src/assets/scripts/verify-evidence.cjs` — the evidence script (`verify --stale-out`, `publish`, `readiness`)
- `src/assets/scripts/resolve-base.cjs` — the base resolver
- `src/assets/commands/implement.mds`, `code-review.mds` — split rule and `{branch_diff}`; round limit and report saves

## Related

- `.devflow/features/command-shared-partials/KNOWLEDGE.md` — the report save steps
- `.devflow/features/compliance-feature/KNOWLEDGE.md` — the compliance lens, the traceability Git operations and the `TRACEABILITY: DEGRADED` contract
- `.devflow/features/feature-knowledge-system/KNOWLEDGE.md` — how `FEATURE_KNOWLEDGE` reaches Triage and the issue-fix spawns, and how the curation variants build
- `.devflow/features/curation-capture-system/KNOWLEDGE.md` — `decisions_load()` and the `DECISIONS_CONTEXT` index
- `.devflow/features/test-harness-prompt-install/KNOWLEDGE.md` — the level guards that pin the Gate level block and report lines
- `.devflow/features/test-harness/KNOWLEDGE.md` — the helpers (`resolveAgentSource`, `extractOpSectionFromCorpus`)
- `.devflow/features/test-harness-goldens-budgets/KNOWLEDGE.md` — the frozen status-lines fixture and the byte ceilings
- `.devflow/features/tracker-references/KNOWLEDGE.md` — Git-agent operation mechanics and the reference files the markers live in