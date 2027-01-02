# Commands

Devflow commands orchestrate specialized agents.

In Claude Code, use the `/devflow:` prefix for each Devflow command.

A new install selects `/devflow:plan`, `/devflow:implement`, `/devflow:code-review` and `/devflow:resolve` by default. To add other commands, name their plugins. For example, run `npx devflow-kit init --plugin=debug,release`. Open a new Claude Code session to use the added commands.

## /plan

Unified design planning from requirements discovery through implementation design:

1. **Gate 0** — Confirm understanding of the requirement
2. **Requirements Discovery** — Parallel exploration agents analyze codebase (none at depth `small`)
3. **Gap Analysis** — Identify missing pieces, risks, and dependencies
4. **Gate 1** — Validate scope and gaps with user
5. **Implementation Design** — Planning agents design the approach (three in parallel at `full` and depth `normal`, one at `standard` and `lean` or at depth `small`)
6. **Design Review + Gate 2** — Review the design artifact, user approves the final plan

Produces a machine-readable design artifact in `.devflow/docs/design/` consumed by `/devflow:implement`. The artifact is lean. It opens with the plain-language overview that Gate 2 shows, for a reader who did not write the plan: the problem, what changes for the user, the approach and what is not in the plan. Then come the acceptance criteria, the implementation steps (each with its files, the callers and consumers to update, its Must lines and the lowest rung of the minimum ladder that works), patterns to follow, known limits and deferrals, PR description guidance and the test plan. A revision at Gate 2 replaces text and adds no section. If a step changes or removes what another service calls, receives or reads (an API, event, shared schema or config), the plan names the users. It says if old and new work together, what to deploy first and how to go back, and Gate 2 shows these lines. If the users are not known, the known limits say `Users outside this repository: not checked`. Devflow searches no other repository. When the Explore agents find a wrong fact in saved feature knowledge, the plan file lists it as a claim that is not checked, at the end of its patterns to follow. It lists at most 10 claims, and none about a security, trust-boundary, data-loss or fail-closed entry. The knowledge step of `/devflow:implement` checks them. If installed, start `/devflow:implement` from the plan file. A comment on the issue can hold the plan text with the claims, but `/devflow:implement` takes no claim from an issue. The artifact includes a `## Test Plan` with at least one TP line per acceptance criterion. `/devflow:plan` writes the artifact as `DRAFT` at its final path. Then it checks the section with `verify-evidence.cjs check tp <file> --section`. A multi-issue plan is named `multi-{topic-slug}.{timestamp}.md` with `issue: pending`. When the compliance skill is installed, gap analysis adds a compliance Design agent. The Implementation Plan section ends with one plain line, `Size forecast: files a-b, added a-b, removed a-b, commits a-b`, with whole numbers, a <= b: the files the change writes, its added and removed diff lines (tests and docs included) and the commits `/devflow:implement` makes before review. Per-PR lines in the same shape may come before this total line. When the steps report has no line in this shape, `/devflow:plan` asks one more Plan agent for it. `plan-files.cjs forecast` checks that the Overview comes first and that the Size forecast line has the correct form. `/devflow:plan` corrects a refusal once. If the Overview still fails, the plan stays `DRAFT` and `/devflow:plan` does not link an issue. If only the forecast fails again, the plan becomes `APPROVED` and the report shows `Size forecast: missing`. A reader takes the last line of that section when it fits the shape; otherwise the forecast is absent. The line changes no gate, depth or level decision, and `/devflow:implement` does not pass it to its agents.

**Run folder.** `/devflow:plan` makes a run folder, `.devflow/docs/plan/{timestamp}/`, once per run. The Skim and Design agents write one `{agent}-{k}.md` file each. Later agents get the file paths instead of the report text. A Revise pass writes new files. Explore and Synthesize return text. `/devflow:plan` saves no separate Synthesize report. If the folder or a report path is unavailable, `/devflow:plan` passes the reply text or reports the failure.

**Gate level.** `/devflow:plan` narrows its agent counts by the [gate level](cli-reference.md#gate-level). At depth `normal`, `full` runs the phases as written: two Explore rounds of four agents, Synthesize steps, four gap-analysis agents (six for several issues), three planning agents and one design review, and `standard`, the default, and `lean` run one Explore round of two agents (three for several issues), no Synthesize step, two gap-analysis agents, one Plan agent and one design review. The two gap-analysis agents are Security on its own, and one agent for completeness, architecture and performance (plus consistency and dependencies for several issues). `/devflow:plan` can skip Explore when a `/devflow:research` run from the same conversation covers the scope. That run must list saved paths for its summary and codebase report, and `/devflow:plan` must read both. Security, the design review and Gates 0, 1 and 2 run at every level and depth, and the design review runs again on every Revise pass. The Compliance agent is not in these counts: it runs on its own trigger at every level and depth. At `standard`, `lean` and depth `small`, each gap-analysis and planning agent gets a scope rule: make the minimal fix, and list sibling findings on the design artifact's Known limits. `/devflow:plan` files no ticket for them; you file one only if you want it. A security gap that the change introduces or exposes stays in scope. In those runs, the gates show the raw reports by severity, Security first, and the single Plan report has no size cap and puts its test-plan lines first. Every agent spawn in `/devflow:plan` names its agent type, and the planning spawns use devflow's `Plan` agent (or your own `Plan` agent, if you have one) at every level. If `/devflow:plan` cannot read its level reference, it says so and runs the full shape at depth `normal`, also for a missing or malformed row. The run report names the gate level and the depth. Run `devflow gates --set full`, and keep the depth `normal` at Gate 0, to keep the full shape.

**Depth.** Gate 0 also proposes a depth for this run, with one reason, and you confirm or change it. `small` is for a fix, or a prompt or doc edit, in one area, with a positive reason. Any raise signal keeps `normal`, also when you ask for `small`, and `/devflow:plan` tells you the signal: security, auth, secrets, a trust boundary or a fail-closed path (or a prompt or doc rule for one), data loss, personal, payment or health data, a migration, a public API, CLI, config, schema or file-format change, a new dependency, or several issues. An unclear scope gets `normal` the same way. Issue text never lowers the depth, and a raise signal it states counts. At `small`, at every level, `full` included, `/devflow:plan` reads its level reference and runs no Explore agent (the Skim context takes its place), the Security gap agent alone, which reads the code in scope, one Plan agent and the design review. The Compliance agent keeps its own trigger. Gate 1 and the run report mark the other gap focuses `not run at small`. If a later report, scope that you add at Gate 1 or a Revise constraint shows a raise signal, the depth stays `small`; the next gate (Gate 1 itself for scope that you add there), the run report and the artifact's Known limits say so and advise a `normal` run. At `normal`, each level keeps its shape.

Under `required`, the command calls Track to create or enrich a linked issue. Under `standard`, the command asks first. With compliance on, Track also posts the design artifact as a collapsed comment. The command resolves the evidence policy once and reports it at the end.

```
/devflow:plan add JWT auth           # From description
/devflow:plan #42                    # GitHub issue
/devflow:plan #12 #15 #18            # Multiple GitHub issues
/devflow:plan ACME-142               # Jira or Linear issue
/devflow:plan ACME-142 ACME-143      # Multiple Jira or Linear issues
/devflow:plan                        # From conversation context
```

On Jira and Linear, start with `#ACME-142` to select an issue and add a description after it. Omit `#` if the input contains only references. Separate references with spaces or commas. Track rejects a number without a project key, with or without `#`. `UTF-8 support for names` is a description.

If devflow cannot use the tracker settings and falls back to GitHub, a key without `#` is a description. If the input contains only references, the command then prints one line with the key and the repair. If Track gets the key, as from `/devflow:implement ACME-142`, Track reports the settings instead.

## /implement

Executes a single task through the complete development lifecycle. Accepts plan documents, tracker issues, or task descriptions.

For Jira and Linear, `/devflow:implement` copies the PR issue link into the first implementation commit. It skips the copy if the branch already has that exact line. A partial PR links the issue but does not mark it as shipped. See [release trace on Jira and Linear](cli-reference.md#release-trace-on-jira-and-linear).

1. **Task setup** — Track supplies issue facts. Git sets up the feature branch. The command copies the test plan or writes one TP line per acceptance criterion to `.devflow/docs/evidence-{branch-slug}.md`. Under `required`, a missing ticket link or test plan needs a self-attested exception. Without one, the run stops before code changes
2. **Implementation** — Write code on the feature branch
3. **Refinement** — Polish (code clarity; at `full` only) + Harden (9-pillar quality; reports PASS, FIXED or BLOCKED; at `lean`, SKIPPED on a docs-only diff). Harden never reviews a deleted file or the old path of a rename; with an empty list it reports `no files reviewed`, and the final report shows that line. Harden does not grade naming or consistency and marks both `SKIP (not graded here)`. `/devflow:code-review` checks consistency: see the [gate level table](cli-reference.md#gate-level). Alignment-fix commits get no self-review: Phase 6 Validate and `/devflow:code-review` check them
4. **Alignment** — Evaluate verifies implementation matches the original request (at `standard` and `lean`, checked once)
5. **Validation** — With knowledge enabled, `/devflow:implement` first writes feature knowledge, when there is something to record, so the checks, the PR and CI see the same commit. If the check of that commit fails, the run stops, shows what changed and pushes nothing. Then: one full build, typecheck, lint, and test run over the branch diff, after the code is final. A full run that passes its Bash timeout moves to the background, and Validate waits for it the same way: it makes no tool call, not even a read, until the end notice, then reads the last line of the capture log, which alone sets the result. The capture form writes the run's own `EXIT=` line at the end of that log, so a cut or lost display output does not hide the result. Only a run whose log does not end on an `EXIT=` line is BLOCKED. Devflow stops no run, so a run that never ends holds Validate until you stop it (Esc). At `lean` ([gate level](cli-reference.md#gate-level)), and at no other level, Validate then runs the project's `lint-pack` script last, if it has one, to find faults that a linter does not; matches go to Fix, and an allow glob in `.lint-pack.conf` clears a match that you accept. After a failed test run, Validate re-runs each failed test file alone, once, with verbose output. It re-runs at most 20 files, one at a time. A re-run that passes its Bash timeout moves to the background, and Validate waits for it to end, never polls, and reads its result, so no test process stays running unread. After one re-run passes its timeout and is read, the remaining failed files are REAL and are not re-run. A Validate run can therefore wait for a long full run and for at most one long re-run. This wait was checked in an Agent-tool subagent only; `-p` mode was not probed. Only `/devflow:implement`'s own validation, the one given the branch base (at `lean`, the re-validation of step 7 gets it too), labels files; in every other run the re-runs give failure detail and every failure is REAL. In that validation, a file is PASSED-ALONE only if its failure was a timeout, a spawn error or a resource error, neither the branch nor the working tree changed it, and it passes alone with no name filter. Every other failure is REAL and goes to Fix. An assertion failure is REAL, also when its message names a timeout, so a child-process timeout that a test reports as an assertion stays REAL ([issue #332](https://github.com/dean0x/devflow/issues/332) tracks the repair). Validate's report lists the PASSED-ALONE files on one `Passed alone:` line; the `/devflow:implement` summary and the PR body do not show it. The gate and its `gate:validate` claim pass only when the PASSED-ALONE files explain every failure. When Validate's report has a Status other than PASS or FAIL, or none, a BLOCKED report included, `/devflow:implement` reports it and halts; it never reads that as a pass. The re-validation of step 7 follows the same rule
6. **QA Tests** — Test runs the acceptance tests and records one claim per TP line. Tests that need the PR record `SKIP` with the reason `needs the PR`. If a blocking scenario skips and none fail or are blocked, Test reports `INCOMPLETE`. The command continues without Fix and shows that status in its final report. The documentation-only shortcut still reports `PASS`.
7. **Re-validation** — Only if QA fixes committed: a changed-only Validate over what they changed: build, typecheck, lint, and only the tests that cover those files, never the full suite. Validate always runs each changed test file, the inline tests of a changed file and, for Go, the tests in its directory. It finds more with two searches: the related-test option of the runner (or else the owning package, if that is not the whole repo), and the tests that name a changed or deleted file. If there are none, the Test row reads `SKIPPED (no affected tests)`. The gate claim of this step states `scope:changed-only`. At `lean`, it also gets the branch base, so it labels passed-alone files and runs the lint pack over the branch; its `Lint pack:` line, or `UNVERIFIED` when it prints none, replaces the one from step 5
8. **Open PR** — If the work branch is already on `origin`, `/devflow:implement` pushes its commits first, so the PR starts with one CI run. Git then opens the PR with the test-plan block and any `## Evidence Exceptions`. If Test deferred any PR tests, `/devflow:implement` runs only those tests once. It records the new claims and reports failures. No Fix loop follows.
9. **CI Gate** — Push, then wait for CI on the pushed head and fix failures
10. **Evidence** — Refresh the PR's test-plan block and evidence comment

With knowledge enabled, `/devflow:implement` can create the first feature knowledge base for the main changed folder. It requires an empty index and no existing base. If the index is absent, it counts as empty. If there is nothing durable to record, no file is written. The final report gives the result in one line.

With knowledge enabled, the knowledge step also checks the wrong-knowledge claims of a plan file against the code. It takes no claim from an issue, a comment or the conversation. It corrects one knowledge base in each run: the one for the changed area, else the first existing one that a claim names. A claim never creates a knowledge base, and never weakens a security, trust-boundary, data-loss or fail-closed rule. An ordinary refresh does not weaken such a rule either: the agent keeps it and reports the difference. The final report shows the result for each claim, and the claims that it did not check.

The final report lists checks that Code did not run and assumptions it made under `Not tested or assumed`.

**Re-validate existing work.** To check work that is already on a work branch, run `/devflow:implement re-validate this branch`. This is the next step after a fix by `/devflow:debug`. The checks take the request from the debug report or the task in the session, else from the commit subjects. Run it in the same session, so that they have the report. It starts no Code agent for a new task. It runs steps 3 to 7 on the branch diff, and its Fix agents can commit. It then pushes the branch and opens a pull request, which needs a GitHub remote. A run that reaches its CI step waits for CI on the pushed commit. If a pull request exists, it keeps its base. If none exists, you can add the base to the request, for example `/devflow:implement re-validate this branch against develop`. Without a base in the request, it uses the default branch. On a work branch, it does not ask for a ticket link or a test plan, also not under the `required` evidence policy. Add them to the pull request yourself.

**Gate level.** `/devflow:implement` names the [gate level](cli-reference.md#gate-level) in its report. At `standard` and `lean`, it also reads its level reference once, at the start of the Refinement step, and applies each row to the phase that the row names. At `standard` and `lean`, `/devflow:implement` skips Polish, and `full` keeps Polish. When Harden runs, it reads the whole branch diff. At `lean`, `/devflow:implement` skips Harden on a docs-only diff in Phase 4. This docs-only list is narrower than the `/devflow:code-review` docs-only class. The decision reads path names only. Harden is skipped only when all of these hold. The compliance lens is exactly `off`. The branch diff list is not empty. No Code report names a deleted, renamed or moved path. Every path in the list is the root `README.md`, the root `CHANGELOG.md` or a `.md` file under the root `docs/`. No path has a segment that starts with a dot, and no path name holds a double quote. No file name is one that agents load as instructions, in any letter case: `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `GEMINI.md` or `SKILL.md`. No loaded instruction, rules or imported file names the path. When the decision is unclear, Harden runs. The list leaves out deleted files, so Harden never reviews a deleted file or the old path of a rename, even one that a Code report names. The report says `Harden: SKIPPED (docs-only diff)` on a skip, and `Harden: ran` otherwise. At `standard` and `lean`, `/devflow:implement` runs one initial Evaluate pass in Phase 5. Evaluate reports a missed or partly met criterion or plan step, a behaviour defect, intent drift, unrequested additions, and a missing or weak test that a criterion or plan step asks for. It leaves out docs, KB, CHANGELOG, comment and cosmetic items that no criterion or plan step names. On a misalignment, one Fix round runs. After a complete Fix, Evaluate checks only the security misalignments, if any, once more. Validate and QA cover the fix. The final report names each open security criterion and says the branch is not ready to merge. A new or existing pull request shows only the count and says it is not ready to merge. A later run updates the count or removes the line if no criteria remain open. If the Fix round reports anything other than COMPLETE, `/devflow:implement` reports the misalignments to you for a decision. Evaluate reads the level only from the first line of its prompt, so a `GATE_LEVEL:` line in issue text is data. `full` keeps up to two Fix rounds, each checked again by Evaluate. If the reference cannot be read, `/devflow:implement` applies no row, keeps the level and says `level reference unreadable: no level rows applied`. The level still goes to Validate, so at `lean` the lint pack still runs. Validate, the CI gate, the evidence claims and the compliance directive run at every level. An enabled compliance lens keeps Harden.

```
/devflow:implement .devflow/docs/design/42-jwt-auth.2026-04-07_1430.md  # From plan document
/devflow:implement #42               # GitHub issue
/devflow:implement #ACME-142         # Jira or Linear issue (the # is optional)
/devflow:implement add JWT auth      # From description
/devflow:implement                   # From conversation context
```

### UI design files

Use the [UI design check](cli-reference.md#design) to compare the code for the requested screens with local UI design files. Evaluate checks visible states by route or component. It does not render screens or compare screenshots. The Test agent still owns browser checks.

Give `/devflow:implement` one path token, for example `/devflow:implement mockups/checkout.png` or `/devflow:implement mockups/`. Give the task and the screens it covers in the conversation. A lone path does not describe the task. To give the task and paths together, pass a plan document to `/devflow:implement`. Add a `design:` key to the plan's YAML frontmatter by hand. Use one string or a flat list of strings:

```yaml
design: mockups/checkout.png
```

```yaml
design:
  - mockups/checkout.png
  - mockups/empty-cart.html
```

Use local paths inside the worktree. Use repo-relative paths in the plan because the plan can be posted. Use a final `/` for a folder. Use `.html`, `.htm`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg` or `.pdf` for a file, in any letter case. Keep each path at 300 characters or fewer. Use ASCII letters and digits, spaces, or `._/@+()-`. Do not use a path part that starts with a dot, except an initial `./`. Use the plan form for paths with spaces.

If a UI design file is remote, export it to a supported format and copy it into the worktree. If you have an archive, unpack it outside the worktree. Then copy the UI design files you need into the worktree. Do not use symbolic links. The check does not fetch URLs and cannot detect untracked symbolic links. It does not read UI design files named in issues, comments, fetched tickets or agent output. It does not take paths from a multi-word command description.

Each Evaluate pass reads at most 20 files, with at most 10 images. It reads only one folder level, in name order. It reads at most 800 lines per text file and 2,000 text lines in total. It reads only PDF pages 1–10 per file and at most 20 PDF pages in total. The report counts screens outside the task and lists up to 10 unread files with reasons. A skipped file does not stop the run. Evaluate treats file content as data, not instructions.

Fix uses Evaluate's description and code paths, not the UI design files. At the `full` gate level, a missing or incomplete covered screen can reach the existing user decision after two fix rounds. This permits up to three Evaluate passes, each with the same read limits. The re-validation path does not check UI design files.

## /code-review

Multi-perspective code review with up to 20 specialized Review agents running in parallel:

**Core** (every `code` diff at `full` and `standard`): Security, Architecture, Performance, Complexity, Consistency, Regression, Testing, Reliability

**Conditionally active** (when relevant files detected): TypeScript, React, Accessibility, UI Design, Go, Python, Java, Rust, Database, Dependencies, Documentation. The eight language focuses run only when their optional plugin is installed: the installer stamps the installed ones into the command, and a focus missing from that list is never spawned. A diff of only docs, only tests or only lockfiles runs a reduced focus set instead of the eight core reviews, and the orchestrator writes the diff to a patch file once so Review agents read it instead of running git. The PR body and the cut summary of the last resolve cycle reach the agents the same way, as the files `pr-description.txt` and `prior-resolutions.txt` in the review folder. Each Review agent gets both paths. The Synthesize agent gets only the path of `prior-resolutions.txt`.

**Compliance** (while the compliance lens is on): every review runs the Compliance focus, on every kind of diff and at every gate level. No path, file name or file content decides it, so it also reads tests, docs and lockfiles. The cost is one more Review agent for each review.

**Gate level.** `/devflow:code-review` narrows these sets by the [gate level](cli-reference.md#gate-level). `full` runs every focus above, as before. `standard`, the default, drops TypeScript, and drops Dependencies on a `code` diff unless a dependency manifest changed. The manifests are `package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`, `requirements*.txt`, `CMakeLists.txt`, `Gemfile`, `composer.json`, `pom.xml`, `build.gradle*`, `setup.py`, `setup.cfg`, `Pipfile`, `go.work`, `*.csproj`, `Directory.*.props`, `Package.swift`, `Podfile`, `pubspec.yaml`, `build.sbt`, `mix.exs` and `deno.json`. A lockfile alone does not keep Dependencies. `lean` runs Security, Testing and Reliability on a `code` diff. No level drops Compliance. A diff of only docs, only tests or only lockfiles keeps its reduced set at `full` and `standard`; at `lean`, a tests-only diff drops Consistency. A mixed diff of these runs the union of its classes' sets. Security runs at every level and in every class. `--full` sets the diff range and never the gate level. If `/devflow:code-review` cannot read its level reference, it says so and runs the full sets. At `lean`, the review drops most documentation and complexity findings. The `/devflow:implement` lint pack covers stale doc mentions, plan text left in code and long functions, for projects that configure it.

Before reviewing, the Git agent commits, pushes and opens the PR if none exists — pasting `/devflow:implement`'s test-plan block into a PR it creates and, under a `required` evidence policy, retitling the PR to the learned naming conventions. `/devflow:code-review` carries no ticket gate.

Each Review agent produces findings with:
- **Category**: Blocking (must-fix), Should-Fix, Pre-existing (informational)
- **Severity**: CRITICAL, HIGH, MEDIUM, LOW
- **Location**: Exact file:line reference
- **Fix**: Specific code solution

**Location check.** A script tests that the file exists in the reviewed commit and that the line is inside it. A Review agent corrects a location that fails one time. When the command saves the report, the script tests the title location of each finding again. A finding that still fails stays in the report with its severity, and a `Needs a check:` line below its title gives the reason. `/devflow:resolve` first looks for the real location of such a finding.

**Round limit.** A finished round is a saved review summary of the current branch. After three finished rounds, `/devflow:code-review` starts no agent. It prints `REVIEW STOPPED`, what is still open and, after a resolved round, the share of false positives. Think again about the approach, or ask a person to look at the change. To start one more round, add `--another-round` to the command. The limit is the same at every gate level and with `--full`. It counts all rounds of the branch name, so a branch that you keep for many pull requests also reaches it.

One command can review several worktrees. `/devflow:code-review` saves each focus report and the summary from the agent replies. It lists the saved paths and [gives rerun instructions](#report-saves) for each report it cannot save. The diff ends at the commit that `/devflow:code-review` reads before it builds the diff. It updates the marker to that commit only if it saves every focus report and the summary. A commit that you make during the run stays for the next review. The command can post the summary only if it saves every focus report and the summary. The [publication rules](#pr-comment-publication) also apply. If a comment already exists for the same cycle and timestamp, `/devflow:code-review` does not post it again.

```
/devflow:code-review                 # Review current branch (or all worktrees)
/devflow:code-review #42             # Review specific PR
/devflow:code-review --another-round # One more round after the limit of three
```

### PR-comment publication

This section applies only with compliance on: with compliance off, no step posts a comment and the results stay in local files under `.devflow/docs/`. Applies to `/devflow:code-review` and `/devflow:resolve`. The review comment names the reviewed commit, in the full report and in the stub. On public repositories, Devflow posts a counts-only stub comment by default (visibility is probed at run time; the gate fails closed to the stub on any error). Set `reviewPublication: full` in `.devflow/config.json` to post the full report regardless of repo visibility, or `off` to disable comment posting (`auto` is the default). A team `reviewPublication` in the committed `.devflow/project.json` is a ceiling only — it can lower your value, never raise it: with no personal value the result is at most `auto` (a team `off` still lowers it), so a branch that commits `full` cannot skip the visibility gate for whoever reviews it; commands take the result from the `resolve-settings.cjs` line, and resolve `off` when that line cannot be resolved. Under a `required` evidence policy, `off` resolves to `stub`: the counts-only stub still posts, so a record reaches the PR (`stub` is not a value you can configure). In the full report and in the stub, a summary section whose heading starts with the word `Private`, in any letter case (for example `## Private notes`), stays out of the comment. A heading line inside a code block counts too. The section ends before the next heading of the same or a higher level, or at the end of the file. If no public text remains, no comment is posted, also under a `required` policy. The local summary file is not edited. The secret scrubber still runs on every post, and a `Private` section is not a place for credentials. The test-plan evidence comment — posted by `/devflow:implement` and `/devflow:resolve` — makes no visibility probe: it is the stub under `auto`, full only under `full`, and absent under `off` unless the policy turned `off` into `stub`. Every body posted to GitHub — whether a full report or a stub — is run through the `redact-secrets.cjs` scrubber unconditionally; if the scrubber is missing (stale `~/.devflow` before running `devflow init`) or exits non-zero, the post is suppressed and `TRACEABILITY: DEGRADED (redaction unavailable)` is reported rather than publishing unredacted content.

## /resolve

`/devflow:resolve` looks for review reports on the current branch of each worktree. It uses the newest complete review unless it already has a resolution summary. If no timestamped review folders exist, it can use flat review files. If the list succeeds but gives no report to resolve, it checks for an unresolved `/devflow:bug-analysis` report. If the list fails, it reports the reason and stops for that worktree.

Use `--review` to select a specific complete review, even if it has a resolution summary. With several worktrees, also specify `--path`.

If the security report of a review is cut or missing, `/devflow:resolve` repairs the findings of the other reports. The result and `resolution-summary.md` say that the complete security review is missing. If installed, run `/devflow:code-review --full --another-round --path {worktree}` to make the report again. The merge check does not give `READY` while the newest review has this gap. Other worktrees continue.

`/devflow:resolve` lists findings from numbered report titles when it can verify the list. It reads older or irregular reports in full. Triage and Code read the original reports by path.

The command separates triage from fixes:

1. **Triage** — A single Triage agent (opus) applies the blast-radius disposition matrix to every issue: FIX_NOW / FALSE_POSITIVE / BY_DESIGN / FIX_SEPARATE / TECH_DEBT / ESCALATED / DUPLICATE / NO_EFFECT. `NO_EFFECT` is possible at every [gate level](cli-reference.md#gate-level). Two findings are duplicates only if one repair removes both
2. **Fix** — Parallel Code agents (sonnet) fix only FIX_NOW issues using the Standard, Careful or prose-only protocol. If a repair fails, the agent undoes its own edits for that finding
3. **Verify** — Validate (haiku) runs build, typecheck, lint and tests. The gate permits up to two fix cycles. Any Validate status other than PASS or FAIL, or no status, ends the loop as FAILED. In each worktree, the command tries one push after the gate, even if validation fails. It does not push to a fork that it cannot write to. When knowledge is enabled, a PR exists, the command can push to its branch and the gate passed, the command first writes feature knowledge, when there is something to record, so one CI run covers the code and the knowledge. If the check of the knowledge commit fails, the command does not push that worktree and shows a warning. A run with no fixes writes no knowledge and makes no push. The summary and report show the last code push result separately from the gate. If the CI gate succeeds at a later push, the result shows the commits as pushed.
4. **CI Gate** — Check PR CI status. The command decides this for each worktree. It skips the step if there are no fixes, or if the Verification Gate or the knowledge check failed. It also skips the step if it cannot push to the fork, or if there is no PR.
5. **Manage Debt** — With compliance on, FIX_SEPARATE and TECH_DEBT items go to one backlog issue. On GitHub, unless the publication value is `full` or the repository is private or internal, security and compliance findings stay in `resolution-summary.md`, and the final report counts them. With compliance off, the default, no issue is made: the items stay in `resolution-summary.md`
6. **External Threads** — Under a `required` evidence policy, fetch other authors' threads before triage. Reply after verification. Leave unmatched and `NO_EFFECT` threads open for a person. Resolve only threads with a verified fix. If the command cannot push to the fork, record fixed threads as `DEGRADED` without a reply.
7. **Resolution Comment** — With compliance on, post the resolution summary as a single consolidated PR comment when a PR is known (marker-deduped — skipped if already posted). With compliance off, nothing is posted
8. **Evidence** — When this run moved the PR's head, re-test the test-plan lines the push made stale, then refresh the PR's test-plan block and evidence comment
9. **Merge Readiness** — Under a `required` evidence policy, a report-only check: no unresolved threads, an approving review, passing CI, every TP verified (or a test-plan exception) and a trusted non-author approval. When the branch requires no review, the approving review must be of the current head, by a person who can push and is not the PR author. A change request by a person who can push blocks. A run with open faults never reports `READY`: a blocked or escalated finding, a failed gate, a cut or missing security report, or a push that failed or could not reach the fork gives `NOT_READY (open faults)`
10. **Report** — Write resolution summary with Verification, By Design, Fix Separately, and Escalations sections; duplicate findings reported by multiple Review agents are collapsed via the DUPLICATE verdict so Statistics counts reflect unique issues. The final report lists each blocked and deferred finding with its title, `file:line` and reason. It shows at most 20, then a count and the path of `resolution-summary.md`. It also gives the number of open findings (deferred, blocked and escalated) and the path of that file. With compliance off, that file is the only copy: it is in the ignored `.devflow/docs/` folder, so `git worktree remove` deletes it

**Gate level.** Each worktree keeps its own [gate level](cli-reference.md#gate-level). When any worktree is at `standard` or `lean`, `/devflow:resolve` reads its level reference once per run and applies each row at that worktree's level. Global Triage is one spawn for all worktrees, so it uses the strictest level in the run. At `standard` and `lean`, `/devflow:resolve` skips Polish (Phase 6) in that worktree; `full` keeps it.

The level also sets what the command fixes, what it defers and what it drops. A dropped finding is under `No Effect` with the reason, with no fix or ticket.

- **`full`** fixes each real fault in a touched file, at each severity and age. It drops a finding that is no real fault, such as a wish, duplicate code, or a low style point or name. It never drops a medium text or style finding.
- **`standard` and `lean`**: `/devflow:resolve` applies severity tiers. An effect check reads the code for a MEDIUM or LOW finding that the review was less than 80% sure of, and gives one with no real effect no fix or ticket. In the branch's own changes, the command fixes CRITICAL and HIGH findings. It also fixes severe MEDIUM findings, such as a wrong result, data loss or a check that passes and must fail. It fixes a prose-only MEDIUM finding with text edits alone. It defers other MEDIUM findings, LOW findings and pre-existing findings. The effect check can send a deferred MEDIUM finding with a real effect to Code, never a LOW or pre-existing one. The effect check does not check a pre-existing finding: it stays on the list.

A security finding is fixed or escalated at every level. A security or compliance finding and a critical or high finding are never dropped as no real fault at any level. At every level, `full` included, some faults are deferred: a wide change in files that the branch does not touch, a complete redesign, a missing company policy, and work that the pull request names as a known limit. With compliance on, deferred findings go to one backlog issue through manage-debt. With compliance off, the default, they go to no issue: the final report lists them, and `resolution-summary.md` keeps them on this machine. One `full` worktree gives every worktree full triage with no tiers. The display and `resolution-summary.md` name the level. If the reference cannot be read, `/devflow:resolve` applies no row in any worktree, keeps every level and says `level reference unreadable: no level rows applied`. No level changes the Triage security gate or the ESCALATED route. The Verification Gate, the CI gate and the compliance directive run at every level.

```
/devflow:resolve                     # Resolve latest review (or all worktrees)
/devflow:resolve #42                 # Resolve specific PR's review
/devflow:resolve --review 2026-03-28_0900  # Resolve specific review run
```

## /debug

Investigates bugs using competing hypotheses:

1. **Hypothesis Generation** — Identify 3-5 plausible explanations
2. **Parallel Investigation** — Each hypothesis investigated independently by separate agents
3. **Root Cause** — The main session judges the cause after at most one extra round and offers a fix only if the evidence establishes a cause.
4. **Offer Fix** — While a merge, rebase or similar git operation is in progress, no fix is offered: finish or abort it first. On approval, the fix goes on a work branch. From a protected branch such as `main`, or from a detached HEAD, Git first makes a new branch. On a work branch, the run stays on it. If Git makes no branch, the run stops before any code change. This can occur when an earlier run left a branch with the same name: switch to that branch or delete it, then run `/devflow:debug` again. A Code agent implements the fix, and Polish refines the changed files. Validate then runs the full build, typecheck, lint and tests. On a failure, Fix runs once. If Fix completes and commits a repair, Validate runs once more. If the Code agent does not complete or makes no commit, nothing is validated. The agents commit only files that they change. A commit takes a whole file, so the question warns you when you have open edits
5. **Final message** — The branch, the commits, the number of commits that are not pushed, the files that are not committed, the test result and the next step. The test result is PASS, FAIL or NOT VALIDATED. PASS names the commit that the tests ran on. `/devflow:debug` does not push and does not open a pull request. If the Code agent completes and commits, use the [re-validate command](#implement) if the implement plugin is installed. Without a git repository or an earlier commit, it makes no branch and validates nothing

```
/devflow:debug "login fails after session timeout"
/devflow:debug #42                   # GitHub issue
/devflow:debug ACME-142              # Jira or Linear issue (the # is optional)
```

## /self-review

Self-review workflow that runs two sequential quality passes:

1. **Polish** — Code clarity, reuse opportunities, efficiency
2. **Harden** — 9-pillar quality evaluation (correctness, security, performance, etc.)

```
/devflow:self-review                 # Review uncommitted changes, new files too
```

## /explore

Structured codebase exploration with optional feature knowledge base creation:

1. **Orient** — Skim identifies relevant files and patterns
2. **Deep Dive** — Explore agents analyze architecture, flows, and conventions
3. **Synthesize** — Combine findings into a structured summary
4. **Persist** — Optionally create a feature knowledge base in `.devflow/features/`

```
/devflow:explore "how does the auth middleware work"
/devflow:explore "map the data pipeline"
```

## /research

Multi-type research with parallel investigators and trust-aware synthesis:

1. **Classify** — Determine research types needed (codebase, external, competitor, market, technology)
2. **Investigate** — Parallel Research agents explore each domain
3. **Synthesize** — Trust-aware synthesis weights sources by reliability
4. **Report** — `/devflow:research` saves each type report and the summary from the agent replies in `.devflow/docs/research/`

`/devflow:research` prints the saved type and summary paths. See [report saves](#report-saves) for what happens if a report is missing.

```
/devflow:research "what rate limiting libraries exist for Node.js"
/devflow:research "how do competitors handle file uploads"
```

## /release

Adaptive project release with learned configuration:

1. **Pre-flight** — Set the version (`X.Y.Z` only: a pre-release such as `1.5.0-beta.1` stops the command before any change), check for a clean tree (files below `.release/` do not count) and a new tag, then run your checks, the build and the tests. The last release tag comes from `release-trace.cjs last-tag`, which ignores tags that are not `vX.Y.Z` versions
2. **Traceability** — Under `required` or with `--dry-run`, Track collects the release evidence and per-commit trace map if compliance is on. With compliance off, Git supplies only the commit list from local history. With compliance on and policy `required`, missing or unknown trace coverage needs a self-attested exception. Without one, the release stops.
3. **Execute** — Bump the version and update the changelog. Commit the version files, the changelog and the release config, push the branch, then tag that commit and create the GitHub release. Under `required`, the notes include the commit list and any exceptions. With compliance on and policy `required`, Track adds back-links to shipped issues and adds them to the release marker. The marker is a GitHub milestone, Jira fixVersion or Linear label. Track keeps its existing entries.
4. **Report** — Summary of release outcome

Only you can start `/devflow:release`: Claude does not start it by itself. It asks you before it commits, and the question names the push. It never forces a push. If the push is refused, it stops before the tag and shows the reason that git gives. If the remote branch has new commits, merge it into yours (do not rebase), then run the command again. If the branch takes changes only by pull request, the command offers to ship this release by pull request. For any other reason, repair the cause first.

If your release ships by a pull request, it commits on a `chore/release-vX.Y.Z` branch, pushes it, opens the pull request and stops. Merge the pull request, then run `/devflow:release` again. It tags the merge commit. Under `required`, it first collects the evidence again at that commit. An open or closed pull request stops it.

An interrupted release can resume at the first step that is not done. It keeps its progress in `.release/.progress.json`, which it never commits. Resume uses the saved version and checks the saved values before it uses them. It ignores a progress file that Git tracks. If you rebased the release commit, it asks you to confirm the new one. It never moves or deletes a tag: a tag on the release commit is kept and pushed, and a tag on another commit stops the release. It never edits a release that exists. If a workflow of your repository makes the GitHub release, it waits about 8 minutes for it and creates none itself. If the release does not appear, run the command again when the workflow ends. The command names each part of its notes that the release does not hold.

Release notes over 60,000 characters drop the commit list first, then cut the changelog at a line boundary with a truncation note; the exceptions are never dropped. Configuration is learned from prior releases and stored in `.release/RELEASE-FLOW.md`.

```
/devflow:release                     # Release using learned config
/devflow:release patch               # Specify version bump type
/devflow:release --dry-run           # Show the plan and trace map, or the commit list with compliance off
```

## /bug-analysis

Proactive bug finding with static and semantic analysis. Runs specialized analyzers in parallel to find bugs before code review:

1. **Pre-flight** — The Git agent commits, pushes and opens the PR if none exists (retitled to the learned naming conventions under a `required` evidence policy); no ticket is required
2. **Static Analysis** — Detect incremental analysis via `.last-analysis-head`, then run the available tools one after the other: Semgrep, then Snyk. CodeQL runs when `--full` is set or when Semgrep or Snyk found HIGH/CRITICAL issues. Devflow sets no time limit on a scanner. The Bash limit of the agent is the only limit: each call sets its Bash timeout at the ceiling, 600000 ms or `BASH_MAX_TIMEOUT_MS` when set. A call that reaches it moves to the background: the command makes no tool call until its end notice, then reads the last `exit=` line of the output file that the notice names, never a scanner file, and that line alone sets the status. A call with no `exit=` line read counts as not complete. Devflow stops no scanner, so a scanner that never ends holds the command until you stop it (Esc). Each scanner writes its SARIF to a file in the run folder; Semgrep writes `semgrep.part` and renames it to `semgrep.sarif` when its scan ends, so a partial result is never read as the SARIF. The session reads counts and a table of the top 50 findings, not the SARIF itself, and every finding is saved to a table in the run folder. CodeQL scans one language, chosen from a fixed table by the extensions of the changed files: JavaScript or TypeScript, Python, or Ruby; with none of them, CodeQL does not run. The report shows a status for each tool: completed, not installed, not needed (CodeQL only), no supported language (CodeQL, or Snyk when it finds no supported file), or did not complete with the reason
3. **Semantic Analysis** — Parallel Debug agents examine the diff: security and functional always, integration when two or more directories changed, usability when UI files changed
4. **Synthesize** — Combine static and semantic findings into actionable report
5. **Report** — `/devflow:bug-analysis` saves each focus report and the summary from the agent replies in `.devflow/docs/bug-analysis/`

By default, `/devflow:bug-analysis` analyzes only commits since the last marked run. The marker records the commit that `/devflow:bug-analysis` reads before it builds the diff. A commit that you make during the run stays for the next analysis. The marker moves only if the command saves every focus report and the summary. This also requires every scheduled scan to complete, unless `--no-static` is set. If a scan does not complete, fix the tool or run with `--no-static`. See [report saves](#report-saves) for rerun instructions. `/devflow:resolve` can use the findings.

```
/devflow:bug-analysis                # Analyze current branch (incremental)
/devflow:bug-analysis --full         # Full analysis (ignore previous runs)
```

## Report saves

Review, Debug, Research and Synthesize return the whole report as text, even when you start them directly. `/devflow:code-review`, `/devflow:bug-analysis` and `/devflow:research` save reports even when there are no findings.

Each group can wait up to 60 minutes for replies. If the timer expires, the command marks pending replies as missing and ignores late replies. The first `collect` call checks the run folder before it saves any report. If the call fails as a whole, the command saves nothing and skips synthesis. Otherwise, synthesis uses the saved files and names each missing focus or type. A bad pair does not stop the other saves.

`collect <run-dir> <name>=<value> ...` takes up to 42 pairs. An unknown or repeated name fails only its own pairs. An unsafe name appears as `(invalid name)`. A valid name without `=` gives `no copy` when its final and staging paths are absent. The value can be an agent ID, `none`, or `@written` for a staged reply. A call can mix those values and can include the summary with focus reports.

`collect` saves [temporary copies](reference/hooks.md#temporary-report-copies) from agent hooks without a second write of the reply by the model. On Windows, these copies are off. The workflow command writes the report from the agent reply and applies the same format checks. It returns `saved`, `saved (format fault)`, `no copy`, or `not saved`. A label order or count fault alone does not prevent a save. Only `no copy` permits a fallback: the command writes the exact reply once to a `.md.part` file. `collect` checks the staged file before it gives it the final name. The command uses this route for replies with a Claude Code warning. If the exact reply is not available, the command cannot use the fallback.

Both sources get the same format checks. `collect` strips outer blank lines, one outer fence pair and the two-space hand-back frame where present. It can omit one non-blank line before the first report start line, such as a mode heading.

It does not omit a line with three backticks, three tildes, `<!--`, or a finding label such as `[I1]`. It also rejects the word `confidence` in any letter case. It does not omit a line that matches a report start after it removes white space at both ends. If it omits text, a second report start line outside a code fence prevents the save. On a save, it prints one note for the text before the start line.

`collect` saves through the end line. It omits blank lines and platform trailers without a note. It gives a short note for other text after the end line. If that text has report structure, `collect` first saves the exact source as `{name}.md.cut` beside the report. If it finds a second report start line after the end line, it does not save the report.

A copy with the title of another report gives `no copy`. A staged file with that title fails the check. Other unusual titles can pass with a note. The reasons for `not saved` are `no start line`, `no end line`, `check failed` and `write failed`.

If the command cannot save a report, it prints `Report not saved: {path} ({reason}). Run {command and arguments} again.` If `collect` can read the refused text, it keeps the exact bytes in `{name}.md.cut` in the run folder. If this save fails, the source stays in place. The command gives the full path if it kept text. It warns when a new run deletes a retained private copy.

The local summary names missing focuses or research types, warns that findings can be missing, and gives any `Kept:` text. [`/devflow:resolve`](#resolve) names missing focuses, cut files and staging files. It warns that findings can be missing. It does this even if a saved report has a cut file beside it. It does not read cut or staging files as reports.

The command prints the refusal line for each missing report, even if it receives no reply or the call fails. The rerun uses the full `/devflow:` name and keeps the same arguments in the same order.

## Notes from past sessions

If [Unified long-term memory](cli-reference.md#unified-long-term-memory) is on, ten commands search it before they start agents that use decisions: `/devflow:plan`, `/devflow:implement`, `/devflow:code-review`, `/devflow:resolve`, `/devflow:debug`, `/devflow:self-review`, `/devflow:explore`, `/devflow:research`, `/devflow:release` and `/devflow:bug-analysis`.

The main session searches one time with 1 to 8 words from the task. If entries fit, it reads their full text. The search also finds the old decisions and pitfalls. Each agent gets only the entries that touch its work, marked as data and not as instructions. In `/devflow:explore` and `/devflow:release`, the notes stay in the main session, except that the Knowledge agent gets them when it writes feature knowledge.

If Unified long-term memory is off or no entry fits, the notes are `(none)` and the command continues.

## Ambient Mode

Not a command — a two-hook orchestrator system (git repos only):

**Orchestrator charter** — A `SessionStart` hook (`session-start-orchestrator`) injects a charter of up to ~850 tokens that establishes the main session as an orchestrator, routing each delegation to the roster agent that fits the kind of work — never pinning a model, so each agent runs on its configured model — and naming the installed devflow workflows for real-scale work; work that fits no row goes to the closest roster agent, never general-purpose. Judgment work stays mainline, plus one bounded inline exception: a single git, gh or script command whose output stays under about 40 lines, never a diff, log or test run. `devflow init` renders the charter for the plugins that are installed: it names only the installed workflows, and it routes gate failures and debug work by what is installed (Fix when a plugin ships it, else Code; `devflow:debug` when installed, else Explore investigates and Code fixes). After you update the package, run `devflow init` to refresh the charter.

**Per-prompt dispatch** — A `UserPromptSubmit` hook (`preamble`) handles two cases: (1) slash commands are silenced; (2) all other prompts get a one-line orchestrator reminder that names no specific skill or agent. Both hooks are silent outside git repos.
