# Evidence

The evidence policy says how much proof a change must carry. The test-plan evidence is that proof on the pull request.

## Evidence policy

How much evidence a change must carry is a team decision, so it lives in the file the team commits, read from the repository's default branch: the `evidence` key of [`.devflow/project.json`](team-settings.md).

```json
{"version":1,"evidence":"required"}
```

`evidence` is `required` or `standard`. A malformed or duplicated value, or a `project.json` that is not a JSON object, resolves to `required`.

**`.devflow/policy.json` is retired.** devflow never reads it. Where `project.json` has no `evidence` key, a committed `policy.json` holds the repository at `required` whatever it says, with an `invalid-file` warning. To migrate, add its value to `.devflow/project.json` — `{"version":1,"evidencePolicy":"standard"}` becomes `{"version":1,"evidence":"standard"}` — and keep `policy.json` until every teammate runs devflow 3.0 or later. It is harmless on 3.0, which never looks at it once `project.json` has `evidence`, while an older devflow reads only `policy.json`; delete it after that. `devflow compliance --status` prints the same hint while the file is there.

| | `standard` | `required` |
|---|---|---|
| Tracker issue | optional — `/devflow:plan` offers to create one | mandatory — `/devflow:plan` creates or enriches one; `/devflow:implement` without one records a self-attested exception or stops |
| Test plan | written and shown on the PR when there is one; a missing plan is only reported | mandatory — `/devflow:implement` without one records a self-attested exception or stops |
| Naming conventions | not learned, not applied | learned once into `.devflow/conventions.md`, then applied to branch names and PR titles |
| External review threads | left alone | `/devflow:resolve` replies to them and resolves the ones it verifiably fixed |
| Merge readiness | not checked by `/devflow:resolve` | `/devflow:resolve` checks it, and READY needs a trusted non-author approval |
| Releases | no trace gate (`--dry-run` still shows the trace) | `/devflow:release` maps every commit since the last release to its issue; untraced commits are attested or the release halts; shipped issues are back-linked and added to the release marker |
| `reviewPublication: off` | no PR comment | the counts-only stub still posts, unless no public text remains |

**Defaults.** With no committed `evidence` and no `policy.json` the policy is `standard`, unless compliance is enabled on the machine running devflow — at any framework count — which makes it `required` there, or the repository's `project.json` carries a `compliance` key — on the default branch, its tracking copy or the working tree, whatever its value — which makes it `required` everywhere.

**The stricter value wins.** The default branch's copy is the authority, so a feature branch that commits a weaker policy is still judged by the default branch's; the difference shows as a `pr-changes-policy` warning. Local sources can raise the policy but never lower it: enabled compliance raises a committed `standard` to `required` on that machine. Every failure — git not answering, an invalid file, a resolver that cannot run — resolves to `required`. Offline, devflow takes the default branch's name from your clone's `origin/HEAD` and reads that branch's local tracking copy instead, so a branch still cannot lower the policy, and flags the result `remote-unavailable`. A clone that never recorded `origin/HEAD` has only the working tree to go on, which then decides; `git remote set-head origin --auto` records it.

**Commit it yourself.** The CLI never writes `project.json` or `policy.json`. `devflow compliance --enable` and `--set` print the keys to add to `.devflow/project.json` — merged into the file when it already exists, never replacing it — and `devflow compliance --status` shows the policy resolved for the current repository and where it came from. The `.gitignore` block above keeps `project.json` shareable. Guard it like any other policy file, for example with a CODEOWNERS entry:

```text
/.devflow/project.json @your-org/maintainers
```

## Test-plan evidence

A PR carries a test plan: one TP line per acceptance criterion, in one fixed shape.

```text
- [ ] TP-1 (AC-1) rejects an upload over the size limit — method:ci [files: src/upload/**]
```

`method` is how the line is verified: `ci` (the CI suite covers it), `local` (a command whose exit code the Test agent reads) or `manual` (agent-driven steps, observed). `files:` lists the globs the line covers, so a later change elsewhere does not make it stale. A scenario is plain words — no `#`, `@`, `/`, `<`, `>`, brackets or backticks — because it lands in the PR body, where a closing keyword or a mention would act.

A TP that checks this branch's PR title, body or labels runs after the PR opens. Use `method:ci` for a TP about CI checks.

For a planned local failure, append ` [expect-exit: <k>]` (1 to 125) and claim `TP-<n>=PASS:<k>` with the true exit; the script reads only the exit.

`/devflow:plan` writes the lines, and `/devflow:implement` checks them before any code is written. The PR body carries them as a test-plan block between `<!-- devflow:test-plan -->` markers. The Test agent records a claim per line — `PASS`, `FAIL` or `SKIP` at a commit — and the evidence scripts, never a prompt, turn each claim into one of six states:

| State | Meaning |
|---|---|
| `VERIFIED-CI` | a `ci` pass with passing runs at the verifying commit, at least one of which ran tests |
| `ATTESTED-LOCAL` | a `local` pass with the expected exit code (0 by default), a `manual` pass, or a `ci` pass at a commit that has no CI runs |
| `UNVERIFIED` | no usable claim: none, a skip, a commit outside the PR, a line whose text changed, or a `ci` pass with CI runs but none that ran tests |
| `STALE` | claimed at an older commit, and the change since may touch the line's files |
| `FAILED` | a fail, a local exit code that differs from the expected exit, or a failed CI run |
| `INDETERMINATE` | something the verdict needs could not be resolved, such as a CI run still in progress or expired |

If CI runs tests under another name, start the step name with `test` when you see `no-test-run`, for example `Test: install and check`.

Only the first two count as verified, and the block ticks exactly those lines. `update-pr-evidence` re-derives every state at the PR's head, updates the block — reduced to one counts line when the lines would push the body past its size limit — and edits the evidence comment your login posted so it names the new head. It posts a new comment only when your login has none, or when a newer evidence comment from another user follows it. `/devflow:implement` and `/devflow:resolve` both refresh it.

If a blocking scenario is skipped and none fail or are blocked, the Test agent reports the status `INCOMPLETE`, not a pass.

The evidence comment is a counts-only **STUB** unless `reviewPublication` is `full`. **FULL** adds the scenario table, with links to the CI runs, and the reasons for any self-attested exception, and falls back to the STUB above 55,000 characters. `off` posts no evidence comment, except under a `required` policy, where it becomes the STUB. A self-attested exception — no tracker issue, or no test plan — is recorded in the PR body under `## Evidence Exceptions`, with who attested it and when.

