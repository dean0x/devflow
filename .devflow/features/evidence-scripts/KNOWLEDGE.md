---
type: Feature Knowledge
feature: evidence-scripts
title: Evidence scripts (test-plan claim and verify)
description: "Use when editing verify-evidence.cjs claim, seed or verify, pr-evidence.cjs ladder, claim causes, stdout gates. Keywords: TP line, ARMS, seed, SEEDED, check tp --section, tp-sha256, settleShape, SCRIPTS_COPIED."
tags: [domain-knowledge]
directories: [src/assets/scripts/verify-evidence.cjs, src/assets/scripts/pr-evidence.cjs, src/assets/scripts/plan-files.cjs, tests/evidence]
created: 2026-11-19
updated: 2026-12-29
---

# Evidence scripts (test-plan claim and verify)

## Rules

- **KB-INV-1** Only `pr-evidence.cjs` and `verify-evidence.cjs verify` assign a TP state. A `claim` line is an input to `verify`, never a state.
- **KB-INV-2** The state ladder is the frozen `ARMS` table in `pr-evidence.cjs`. First match wins. Every arm but the last is a positive match. The last arm is UNVERIFIED. `PRECEDENCE` is derived from `ARMS`.
- **KB-INV-3** A file claim applies only when its expected exit matches the TP. No clause or claim field means 0. A local PASS needs the expected exit. Without a usable exit code (an integer from 0 to 255), it reads UNVERIFIED if no earlier arm applies.
- **KB-INV-4** Any failed run at the claim commit fails a ci TP, so a ci PASS then reads FAILED. No run is matched to one TP.
- **KB-INV-5** Stdout leaves the script only through `settleOutcome` and `settleShape`. A line that is not a closed shape prints nothing and exits 4.
- **KB-INV-6** Every `verify-evidence: claim: <cause>` line goes through `claimCause`. It checks the cause against `CLAIM_CAUSE_RE` at the sink.
- **KB-INV-7** A `claim` writes a line only after the claim parser of `pr-evidence.cjs` accepts it (`claimLine`). A refusal writes nothing.
- **KB-INV-8** Stdout and stderr notes use closed tokens only. No byte of a PR body, comment, run, plan, path, argv, git answer or gh answer reaches them.
- **KB-AP-1** Do not add a state decision to `verify-evidence.cjs`. Add an arm to `ARMS` and let the parity tests catch drift.
- **KB-AP-2** Do not write a `claim: <cause>` line with `io.stderr` directly. The single-writer test fails, and an input byte can reach stderr.
- **KB-AP-3** Do not put an argument, a path, a plan line or a git or gh answer into a cause. Use a template of `CLAIM_CAUSE_TEMPLATES` with digits in its slots.
- **KB-AP-4** Do not let a note change a verdict. `noteVerdict` runs after `classify` and only adds a token.
- **KB-AP-5** Do not add a stdout shape to a subcommand without adding it to `settleShape`. Unlisted output fails closed.
- **KB-AP-6** Do not add a TP-to-job link and do not claim one exists. The TP line has no CI job field (a known limit).
- **KB-AP-7** Do not read a git-tracked evidence or plan file. A tracked path, or a path git cannot answer for, counts as absent.
- **KB-INV-9** `seed` copies TP lines and keeps `## Claims` byte for byte. It assigns no TP state.
- **KB-INV-10** `seed` admits its evidence path before it reads any content: absolute, normalized, shape `<root>/.devflow/docs/evidence-<name>.md`, real folders, root its own git toplevel, and untracked by two git probes (from the root and from the folder). A refusal writes nothing.
- **KB-INV-11** `seed` exit 5 is the fallback signal, not a failure of the destination. It means the plan section is missing, repeated, fenced, unbalanced or invalid, or the `--plan` input is tracked or its tracking state is unknown. A tracked `--tp-file` input exits 2.
- **KB-INV-12** The digest is over the exact stored Test Plan section, heading and line ends included. `seed` prints it. `check tp --sha256` and `claim --tp-sha256` recompute it from the evidence file and need every listed TP id in that section.
- **KB-INV-13** `seed` keeps the expected exit of each TP that already has a claim (`keepClaimedExits` in `pr-evidence.cjs`). When the new method cannot hold a non-zero exit, the run refuses and the file stays as it was.
- **KB-INV-14** `seed` commits through a private sibling file opened with exclusive create. A new file is linked into place, so a file that appeared after admission is never replaced. An existing file is renamed over and keeps its mode. A sibling that already exists stays and the run exits 3.
- **KB-AP-8** Do not add a script that `verify-evidence.cjs` loads without adding it to `SCRIPTS_COPIED` in `tests/evidence/pr-shim.ts`. The PR-side tests then fail with "Cannot find module".
- **KB-AP-9** Do not re-seed without `--exceptions` and expect the old exceptions to stay. `seed` writes the exceptions section only from its flag, so a run without the flag drops it.
- **KB-INV-15** `readiness --open-faults` is the first arm of the readiness ladder: a readable PR reads `NOT_READY (open faults)`, whatever else holds. Without the switch each result is unchanged, and an unreadable PR stays DEGRADED.

## Overview

A PR carries a test plan: TP lines in the PR body. A Test or Validate report becomes claim lines in an evidence file. `verify` then turns each claim into one of six states from facts it gathers (SHA ancestry, the diff since the claim, and `gh run view --attempt`). A claim is never trusted on its own.

Two scripts share the work. `pr-evidence.cjs` is pure. It owns every grammar, marker, state rule and rendering. `verify-evidence.cjs` is the I/O half. It runs gh and git through one injected exec, gathers facts, and prints one closed-vocabulary line. The unit tests (`tests/evidence/verify-evidence.test.ts`, `tests/evidence/pr-evidence.test.ts`) call `main()` with a fake exec. `main()` returns `{code, stdout}` and never calls `process.exit`. The one `require.main === module` boundary writes stdout and sets the exit code.

## The TP-line contract

A TP line has this form: `- [ ] TP-<n> (AC-<m>) <scenario> — method:<ci|local|manual>`. It can end with ` [files: <glob>, ...]`, then ` [expect-exit: <k>]`. Each clause is optional. Use `expect-exit` only for a planned local failure, with an integer from 1 to 125 and no leading zeros. The pattern is `TP_LINE_RE` in `pr-evidence.cjs`.

- The scenario reaches the PR body, so the pattern refuses `#`, `@`, `/`, `<`, `>`, a backtick, `[`, `]` and control, bidi and separator characters. Those are the characters an issue reference, a mention, a link, markup or a code span needs.
- TP numbers ascend and are unique. A plan that breaks this gives a parse error code (`order` or `duplicate`).
- `files` globs use `GLOB_RE`. A TP with no files goes STALE as soon as the claim commit is not the head.
- The contract partial (`_plan_contract.mds`) and `TP_LINE_RE` must agree. `tests/evidence/contract-parity.test.ts` compiles the contract shape and runs both over a table. Edit both together. The partial has two defines: `test_plan_entry` (the TP line shape, which /implement expands once) and `test_plan_line` (the entry plus the states, which /plan expands once). The test checks each built command for its own expansion exactly once.
- A claim line has this form: `- TP-<n>[ expect-exit:<1-125>] <PASS|FAIL|SKIP> sha:<40 hex> by:test[ exit:<0-255>]`. The gate line is `- gate:validate PASS sha:<head> by:validate` after a full run, and `- gate:validate scope:changed-only PASS sha:<head> by:validate` after a changed-only run. The pattern is `CLAIM_LINE_RE`. In an evidence file the last valid claim for a TP wins, so a claim file only grows.

## The state ladder

`classify` tries `ARMS` in this order. `tests/evidence/pr-evidence.test.ts` pins the list, and `contract-parity.test.ts` pins the contract prose to `PRECEDENCE`.

| Order | State | It matches when |
|---|---|---|
| 1 | UNVERIFIED | no usable claim, a SKIP, a claim SHA outside the PR, a file claim with a different expected exit, or a TP text hash mismatch |
| 2 | INDETERMINATE | the head is unresolved, the claim is not in the PR, a needed diff is missing, or (ci) the runs are missing, too many, at a wrong SHA or not settled |
| 3 | STALE | the claim is at an older commit and the TP has no files or the diff overlaps them |
| 4 | FAILED | a FAIL claim, a local claim with an exit that differs from the expected exit, or (ci) any failed run |
| 5 | VERIFIED-CI | a ci PASS, every latest attempt passing at the verifying SHA and linked under this repository, and at least one successful run with tests |
| 6 | ATTESTED-LOCAL | a local PASS with the expected exit, a manual PASS, or a ci PASS whose SHA has no runs (run label `none`) |
| 7 | UNVERIFIED | the conservative default (always matches) |

Order matters. INDETERMINATE comes before STALE, so a stale ci claim still needs its runs resolved first. UNVERIFIED comes first, so a missing claim or a SKIP reads UNVERIFIED even when the head is unresolved. Passing run conclusions are `success`, `skipped` and `neutral`. Failing ones are `failure`, `timed_out` and `startup_failure`. `cancelled`, `action_required` and `stale` are unsettled, so they give INDETERMINATE.

A run holds tests if a successful job has a successful test step. A test job name can stand for an unnamed test step if useful work succeeded and no named test step failed to succeed. Housekeeping, setup, scans and test-result work do not count.

The rule uses step and job names, not workflow names. It ignores case, splits underscores and camel case, and excludes names longer than 1024 characters. It accepts test words, common test tools and commands such as `npm t`, `./gradlew check` and `mvn -B verify`. It also accepts test commands in a successful `&&` chain.

If your test run uses a name that the rule does not match, put the word `test` in its step or job name.

`verify` gathers facts lazily, in ladder order, and stops at the first arm that can decide (`gatherFacts`). A fact that is absent reads as unresolved, never as a pass. When a ci claim has no runs at its own SHA and the diff does not touch the TP, `classifyTp` asks for the head's runs and re-classifies (`verifyingSha`). The head's answer replaces the first only when the head's runs resolved.

In refresh mode, `verify` reads claims from a trusted record in a PR comment. It never carries the recorded state forward. `classify` derives the state again from current facts, so a record written while CI was pending reads VERIFIED-CI later.

## The readiness switch

The caller passes `--open-faults` when its own run left a fault open (KB-INV-15). `readinessVerdict` tests it before every other arm, and `open faults` is in the closed `NOT_READY_REASON_RE`, so stdout and the `--out` file both carry it. It takes no value: a value or a repeat is a usage error with no gh call and no output. An unreadable PR view or thread count returns DEGRADED before the ladder runs. `tests/evidence/merge-readiness-script.test.ts` pins this.

## Claim: appending claim lines

Form: `claim --evidence <file> --head <sha> [--plan <file>] gate[:changed-only] | TP-<n>=<PASS|FAIL|SKIP>[:<exit>] ...`. Flags come first.

- **Usage errors (exit 1).** `parseClaimArgs` returns a usage result with a `cause`. `main` writes the cause through `claimCause`, then the usage text. Stdout stays empty. The causes are checked in a fixed order. The first one found wins: flags absent, repeated or bad; no claim; more than the TP cap of arguments; `gate` with a plan or another claim; argument k is a flag after the claims, holds two TP claims, or is not one TP claim; a TP given twice. The number k counts from 1 at the first claim argument.
- **Refusals (exit 2).** `claimRefusalReason` checks in this order: `head not one sha`; the evidence path shape or its folder (`evidence file unusable`); the plan path shape; the evidence file tracked (`evidence file tracked`); the plan file tracked (`plan file unusable`). After that, `runClaim` can refuse with `evidence file unusable` or `plan file unusable` for a file that does not read or parse. A refusal writes nothing.
- **Folder.** A missing folder below the working directory is made (`ensureClaimFolder`). `main` removes each folder it made when the run leaves no file in it (`removeMadeFolders`). A link out of the working directory makes nothing.
- **Write.** One append of every line. When `## Claims` is not the last section, `claimInsertText` puts the lines at its end, and one whole-file replace writes the result through a sibling temporary file that keeps the mode. `claimInserted` must confirm that only the Claims section grew. A failed write exits 3, and the file stays as it was.
- **Plan scope.** A TP the plan does not list gets no line and counts in `skipped`. A run that writes no line changes no file.
- **Expected exit.** Use `--plan` if given, or the plan in the evidence file. If the TP has an expected-exit clause, `claim` saves its value as `expect-exit:<k>`. A claim without this field applies only to a TP without the clause.
- **Exit field.** `claim` keeps `exit:` only if the parser accepts a number from 0 to 255.
- **Success.** One line, exit 0: `CLAIM appended:<n> PASS:<n> FAIL:<n> SKIP:<n> skipped:<n>`.

## Seed: copying the plan into the evidence file

Form: `seed --evidence <abs> (--plan <abs> | --tp-file <abs> | --no-plan) [--exceptions <abs>]`. Give exactly one source. Every path is absolute, normalized and free of quotes and control characters (`seedPathOk`).

- **Result file.** The new text is the Test Plan section, then the exceptions section (only when `--exceptions` is given), then the raw Claims section (or an empty `## Claims` when none stood). `parseEvidenceText` must accept the whole text before any write. `--no-plan` writes no Test Plan section.
- **Section lookup.** `findTestPlanSection` wants exactly one unfenced `## Test Plan` or `## <n>. Test Plan` heading. Fence state comes from `maskFences` of `plan-files.cjs`, the same toggle the plan forecast uses. An unbalanced fence gives no section. The stored heading is normalized to `PE.PLAN_HEADING`, the line ends follow the source heading, and a final line break is added if it is missing. `--tp-file` also takes bare TP lines, or lines under a leading Test Plan heading.
- **Admission order (`admitSeed`).** (1) Evidence path shape and folder chain (`checkFolderChain`: `.devflow` and `docs` are real folders, the root is its own git toplevel, so a nested repository is refused). (2) Two tracked probes of the evidence path: one from the root (`trackedStateOf` with a root), one from its folder. A tracked or unknown answer refuses with exit 2. A nested repository inside `.devflow` can hide a tracked path from the folder probe, so the root probe is required. (3) Exceptions path shape and untracked state. (4) The source: a tracked or unknown plan gives exit 5 for `--plan` and exit 2 for `--tp-file`. (5) A target that changed after the checks gives exit 3.
- **Exit codes.** 0 gives `SEEDED tp:<n> sha256:<64 hex|none>` (`none` for `--no-plan`). 2 is an unusable path, a tracked destination, a bad exceptions file or an expected exit that cannot be kept. 3 is a write failure. 5 is the fallback for a plan section that is missing or fails the grammar. The fallback exit leaves the evidence file as it was.
- **Claimed exits.** For each TP that already has a claim, `keepClaimedExits` puts the old expected exit back on the new TP line, also when the new copy differs. It keeps CRLF. It refuses a non-zero exit on a method other than local, and it refuses claims or an old plan that do not parse.
- **Mode.** A new file gets mode 0600. A replaced file keeps its own mode. A copy-and-rename takes the umask mode unless the code sets the mode, so the code sets it.

## Bound checks: section, digest and claim

- `check tp <file> --section` checks only the Test Plan section of a larger file (the /plan artifact), by the same lookup as seed. Zero or several unfenced sections, or an unbalanced fence, give exit 5. Error line numbers add the heading row, so they count from the first line of the file. A bare TP file is not accepted in this mode. The file may come before or after the flags.
- `check tp <file> --sha256 <hex> [--ids TP-1,TP-2]` reads the file without following a final link, cuts the raw Test Plan section (`evidenceSections` with `raw`), and needs the same digest and every listed id (`boundTestPlan`). A mismatch gives exit 5 with a closed stderr line. Duplicate or malformed ids are a usage error (exit 1).
- A tracked file, a link to a tracked file, or a file git cannot answer for gives exit 2 for `--section` and `--sha256`. The plain `check tp` is unchanged.
- `claim --tp-sha256 <hex>` replaces `--plan`: the two cannot go together, and `gate` takes neither. It runs `boundTestPlan` over the evidence file with the claimed TP ids. A mismatch refuses with `plan file unusable` (exit 2), and a cause line `the test plan digest or TP ids do not match`. This path takes the seed destination shape too, and it never makes a folder.

## The stdout gates

`settleShape` is the one place that decides what may print. It runs for every subcommand. The checks run in this order:

0. A line that starts with `SEEDED` prints only with exit 0 and only if it matches `SEED_LINE_RE` whole. Anything else gives exit 4 and empty stdout.
1. A non-object, an unknown exit code, or a line with no final newline gives exit 4 and empty stdout. A usage exit or an empty stdout prints nothing.
2. A `## PR Evidence` block prints only on exit 0 and only if `parsePublishBlock` parses it back. The three `TRACEABILITY: DEGRADED` lines print only with exit 2. A `## Merge Readiness` block must parse. Its exit is 2 when the status is DEGRADED, else 0.
3. `SPLICE` and `READBACK` lines match `SPLICE_LINE_RE` and `READBACK_LINE_RE`. Only `ok` and `resplice` pair with exit 0. Other outcomes pair with exit 5.
4. `CLAIM_REFUSAL_RE` accepts only four closed reasons and only with exit 2.
5. `CLAIM_APPENDED_RE` accepts the shape only with exit 0. The settle step then checks that `appended` equals PASS + FAIL + SKIP and that neither `appended` nor `skipped` exceeds the TP cap.
6. Anything else must have exit 0 and be a valid EVIDENCE line, or a test-plan block with no ticked line and no CR.

`publish` never settles to empty stdout. `settleOutcome` replaces it with the evidence unavailable line and exit 2.

The EVIDENCE line has a second gate where it is built. `gateEvidenceLine` formats the fields, parses the line again, and accepts it only when the parsed total equals the TP count. A failed gate is an output-gate refusal (exit 5).

Why so strict: every field pasted into a PR body is an action sink. The script gates it at the place it builds it, with a closed grammar, and never echoes a gh, git or PR byte.

## The stderr cause sink

D-CLAIM-CAUSE: stdout names the closed reason. Stderr names the cause that the reason hides.

- `claimCause(io, text)` writes `verify-evidence: claim: <cause>`. `CLAIM_CAUSE_RE` is built from the closed list `CLAIM_CAUSE_TEMPLATES`. A cause passes only when it is one template exactly, with digits in its slots, and has 1 to 2000 characters. A `<n>` slot holds 1 to 10 digits. A `<tps>` slot holds 2 to 200 TP ids, joined by `, `. Any other cause becomes `CLAIM_CAUSE_FALLBACK`. A new cause needs a new template row. The cause-gate tests call the exported `claimCause` with bad input and expect the fallback line. A test (`one helper writes every claim cause line…`) counts exactly one source line that holds the prefix, and checks that the helper calls `CLAIM_CAUSE_RE.test(`.
- Causes for a plan or evidence file come from `planCause` and `evidenceCause`. They name an unreadable file, a heading the file does not allow or repeats, or the rule that line k breaks. Line k counts from line 1 of the whole file. A plan read from the `## Test Plan` section (`PE.PLAN_HEADING`) adds the heading's row offset. Any other parser error code gives a fixed phrase. A file over the size cap never reaches these helpers, because `readTextFile` refuses it first.
- An insert that `claimInserted` refuses gives `the claim lines do not fit the Claims section`.
- A `claimRefusal` with a null cause writes nothing on stderr. Head, tracked evidence file and evidence path refusals use null, because the stdout reason is enough.
- A run that writes a method:local PASS line with no exit (none given, or one outside 0 to 255) adds a cause that names those TPs (`localNoExitCause`). The exit stays 0. The cause lists TP numbers as digits.

## The closed notes

`main` ends with one stderr line, `verify-evidence: notes: <tokens>`. It sorts the `io.notes` tokens and joins them with commas. These notes do not change a state.

- `evidence-ignored`: `admitPaths` dropped a tracked `--evidence` file, or one git cannot answer for, so the run went on as if the flag was absent. A tracked output path is a write failure (exit 3) and the file stays untouched.
- `local-no-exit`: the final state is UNVERIFIED, the TP is a local PASS with no exit, the claim is in the PR, and the TP text matches. The note follows the final state, so STALE, INDETERMINATE and other UNVERIFIED causes get none.
- `run-failed`: a ci PASS reads FAILED and the verdict names a failed run. A FAIL claim gets no note.
- `no-test-run`: a ci PASS reads UNVERIFIED. The script found runs at the verifying SHA, but none succeeded and held tests.
- `run-view-buffer`: a `gh run view` reply exceeds 1 MiB. The run stays unresolved and the ci claim reads INDETERMINATE if the verdict needs that run.

`tests/evidence/verify-evidence.test.ts`, in the describe block for these notes, holds a quiet-rows table. Each row names a verdict that must give no `local-no-exit` note. Add a row there when you add a state path.

## Fail-closed rules

- A local PASS needs the exit code its TP line expects. A different exit reads FAILED if no earlier arm applies. See KB-INV-3.
- Any failed run at the claim commit fails a ci TP. There is no TP-to-job link, so one unrelated failed job fails every ci TP at that commit. This is deliberate.
- A ci PASS needs at least one successful run with tests. Every run must be settled, pass, match the verifying SHA and link under this repository's HTML URL.
- A bad jobs or steps shape leaves the run unresolved. A scan-only set of successful runs gives UNVERIFIED and `no-test-run`. A Maven or Gradle command that turns its tests off is not a test step.
- An unlisted or malformed fact reads as unresolved. `classify` is total: a bad TP gives `NO_VERDICT` (UNVERIFIED), and a malformed claim becomes no claim.
- A run that cannot read a needed record (rate limit) gives INDETERMINATE with `sha:none` (`forceIndeterminate`).
- A closed vocabulary sends every unlisted input to the conservative verdict. Never add a default that verifies.

## Anti-Patterns

**KB-AP-1.** The ladder lives in one table so the contract prose, the code and the tests share one order. A second place that decides a state can disagree with the table, and nothing then pins them together.

**KB-AP-2 and KB-AP-3.** A cause line is read by the agent that ran `claim`. An argument or file line in it is an injection path. The sink accepts only a listed template with digits in its slots, so no caller can add its own text, a new caller included. The digits can still be wrong, so a caller must build each number from parsed values.

**KB-AP-8.** `verify-evidence.cjs` requires `plan-files.cjs` (for `checkFolderChain` and `maskFences`) and `hooks/lib/tracked-areas.cjs` (for `gitEnvWithoutRedirects`). Those load `resolve-settings.cjs`, `lib/project-config.cjs` and `hooks/lib/project-paths.cjs`. The shim copies scripts into a scratch folder by name, so `SCRIPTS_COPIED` must list every one of them, with its sub-folder. The source guard in `verify-evidence.test.ts` lists the direct requires, so a new require shows there first.

**KB-AP-9.** The exceptions section has one writer, the `--exceptions` flag. A caller that seeds again, for instance after it records an exception, passes the updated headed exceptions file in the same call. The /implement test-plan step does this with `--no-plan` when it adds an exception.

**KB-AP-6.** A ci TP does not name its own CI job, so the script cannot tell which run belongs to which TP. The fail-closed rule (any failed run fails the TP) is the cost of that. A per-TP job link needs a new field in `TP_LINE_RE`, the contract partial, the claim line and `verify`. Do not fake it with a name match on the scenario text.

## Gotchas

**KB-INV-3 and `local-no-exit`.** A user who passes `TP-1=PASS` for a local TP gets exit 0 and `CLAIM appended:1 …`. The TP still reads UNVERIFIED later. The only warning is the stderr cause. Read stderr.

**Local command output.** The script reads only the exit. It cannot detect a crash that returns the expected exit and prints plausible failure output. The Test agent checks the output.

**File and refresh modes.** When the plan comes from the file, a claim binds to the TP number and expected exit. For a TP with a clause, the claim line stores the expected exit as `expect-exit:<k>`. If the saved expected exit differs from the TP's expected exit, the ladder gets no claim and the TP reads UNVERIFIED. In refresh mode, a clause edit changes the PR body line's hash, so the claim does not apply.

**KB-INV-4.** A CI run that fails for an unrelated reason still fails each ci TP. The `run-failed` note says so. Fix or re-run the job, then run `verify` again.

**KB-AP-7.** Tracked-file checks ask git before any read or write. A repository where git gives no answer gives `evidence file tracked` for `claim`, and `evidence-ignored` for `verify`. The same rule serves both.

**KB-INV-11 and plan tracking.** A tracked plan file is not an error for `seed --plan`. Exit 5 tells the caller to fall back to the other ways of getting a plan. Only the destination and a `--tp-file` input are hard refusals (exit 2). `tests/evidence/verify-evidence-seed.test.ts` pins both, with a linked plan too.

**KB-INV-12 and a subset run.** `--ids` lets a deferred Test run bind to part of the plan. The digest still covers the whole section, so any edit of the section, even a blank line, breaks every later `check` and `claim` that carries the old digest.

**Claims section not last.** The append path is cheap and safe. The insert path replaces the whole file, so it is held to `claimInserted`. If you change the section parser, run both paths in the tests (the claim describe block has CRLF and blank-line rows).

**Header comment is the contract.** The comment at the top of `verify-evidence.cjs` states the stdout shapes, causes, notes and exit codes. A test checks that it documents every exit code and that each design marker appears at its code site. Update the header when you change a shape or a cause.

## Key Files

- `src/assets/scripts/pr-evidence.cjs` — grammars (`TP_LINE_RE`, `CLAIM_LINE_RE`, `EVIDENCE_LINE_RE`), `ARMS`, `PRECEDENCE`, `classify`, `tally`
- `src/assets/scripts/verify-evidence.cjs` — subcommands, fact gathering (`gatherFacts`, `runsAt`), `classifyTp`, `noteVerdict`, `runClaim`, `claimCause`, `settleShape`
- `src/assets/scripts/plan-files.cjs` — shares `checkFolderChain` and `maskFences` with `verify-evidence.cjs`
- `tests/evidence/verify-evidence-seed.test.ts` — seed, digest bound check and claim, and the `SEEDED` settle gate, run through the real CLI
- `tests/evidence/pr-shim.ts` — the fake `gh` and the script runner; `SCRIPTS_COPIED` is its copy list
- `tests/evidence/verify-evidence.test.ts` — claim, cause, notes and settle tests; `check tp --section`; source-shape guards
- `tests/evidence/pr-evidence.test.ts` — pins the exports, `PRECEDENCE` and the bounds
- `tests/evidence/contract-parity.test.ts` — the contract prose against the script's grammar and precedence
- `CHANGELOG.md` — the user-facing record of the claim cause and note changes

## Related

- `.devflow/features/test-harness-prompt-install/KNOWLEDGE.md` — the harness that holds `tests/evidence` and its prompt guards
- `.devflow/features/compliance-feature-release-trace/KNOWLEDGE.md` — release evidence that reads the same evidence scripts
- `src/assets/scripts/ci-wait.cjs` — the CI wait helper that `verify-evidence.cjs` requires
- `src/assets/commands/_partials/_plan_contract.mds` — the TP-line contract, with its two defines
