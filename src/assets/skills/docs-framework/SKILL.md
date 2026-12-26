---
name: docs-framework
description: Use when creating files in the .devflow/docs/ directory.
user-invocable: false
allowed-tools: Read, Bash, Glob
---

# Documentation Framework

The canonical source for what Devflow names under `.devflow/docs/`. A command that writes or looks up a doc path follows it, and the one place a command differs is stated here as an exception, never left implicit.

## Iron Law

> **ALL ARTIFACTS FOLLOW NAMING CONVENTIONS**
>
> A run directory is `YYYY-MM-DD_HHMM` in local time; a second run in the same minute takes
> seconds (`YYYY-MM-DD_HHMMSS`). Branch slugs replace `/` with `-`. Topic slugs are lowercase
> alphanumeric with single dashes, at most 50 characters. The exceptions are the ones listed
> under Naming Conventions, and no others. Follow the pattern or fix the pattern for everyone.

## Directory Structure

All generated documentation lives under `.devflow/docs/` at the checkout's toplevel:

```
.devflow/docs/
├── reviews/{branch-slug}/              # /code-review, per branch
│   └── {timestamp}/                   # one directory per review
│       ├── {focus}.md                 # Review agent report (security.md, architecture.md, ...)
│       ├── review-summary.md          # Synthesize agent output
│       ├── {pr-description,prior-resolutions}.txt  # /code-review: passed to agents by path
│       ├── resolution-summary.md      # /resolve
│       ├── evidence.md                # /resolve: appended test-plan claims
│       └── stale-plan.md              # /resolve: stale test-plan lines
├── bug-analysis/{branch-slug}/         # /bug-analysis, per branch
│   └── {timestamp}/
│       ├── pr-description.txt         # PR body for Debug, passed by path
│       ├── {focus}.md                 # Debug agent report
│       ├── static-findings.md         # Top 50 static findings and the status of each tool
│       ├── {tool}.sarif               # Scanner SARIF file (semgrep, snyk, codeql); snyk-all.json is Snyk before its scope filter, changed.z the changed names for that filter
│       ├── codeql.log                 # CodeQL output, kept out of the call output
│       ├── findings.tsv               # Every static finding, one row each; findings-{tool}.tsv holds one tool's rows, findings-top.tsv the top 50
│       ├── bug-analysis-summary.md    # Synthesize agent output
│       └── resolution-summary.md      # /resolve (evidence.md and stale-plan.md as in reviews)
├── research/{topic-slug}/{timestamp}/  # /research
│   ├── {type}.md                      # Research agent output (codebase.md, external.md, ...)
│   └── research-summary.md            # Synthesize agent output
├── plan/{timestamp}/                   # /plan, from plan-files.cjs claim
├── design/
│   ├── {ISSUE_ID}-{topic-slug}.{timestamp}.md  # /plan, one issue
│   ├── multi-{topic-slug}.{timestamp}.md       # /plan, several issues (frontmatter issue: pending)
│   └── {topic-slug}.{timestamp}.md             # /plan, no issue
├── handoff-{branch-slug}.md            # Code agent phase handoff; deleted once the PR exists
└── evidence-{branch-slug}.md           # /implement test plan and claims; stays after the PR

.devflow/memory/
├── WORKING-MEMORY.md                   # Note when working memory is on
└── backup.json                         # Pre-compact git state snapshot

.devflow/curation/
├── decisions.md                        # Architectural decisions (ADR-NNN format)
└── pitfalls.md                         # Known pitfalls (PF-NNN format)
```

Track returns the file-safe `{ISSUE_ID}` as `- **Issue ID**:` under `### Handoff Values`. A batch fetch returns none; use `multi-` for that variant. Example: `42-jwt-auth.2026-04-07_1430.md`.

The head markers for incremental runs are not part of this tree. `/code-review` and `/bug-analysis` keep each one under the git directory of the worktree, at `<git dir>/devflow/reviews/{branch-slug}/.last-review-head` and `<git dir>/devflow/bug-analysis/{branch-slug}/.last-analysis-head`. `<git dir>` is the path that `git rev-parse --absolute-git-dir` prints, so each worktree has its own markers.

## Naming Conventions

### Timestamps

`YYYY-MM-DD_HHMM`, local time (sortable, readable), computed once per run and reused for every path of that run.
- **Same-minute collision.** `/code-review`, `/bug-analysis`, `/research` and `/plan` create their run directory with `plan-files.cjs claim`: when it already exists, the second run appends seconds (`2025-12-26_143005`). It sorts after its minute, so newest-first listings stay correct.
- A design document's timestamp is the suffix before `.md`, so a listing sorts by that suffix, not by the leading `{ISSUE_ID}`.

### Branch Slugs

The branch name with every `/` replaced by `-`; case, dots and underscores are kept. A detached HEAD has no name and uses `standalone`.
A slug builds a path or reaches a shell only when it matches `^[A-Za-z0-9._-]{1,200}$` and, where it names a folder, is neither `.` nor `..`. Every command derives `{branch_slug}` (the underscore spelling in `handoff-*` and `evidence-*`) this way, from the branch the work is on.

### Topic Slugs

One rule for every topic `{slug}`: lowercase; each run of characters outside `a-z0-9` becomes one `-`; leading and trailing `-` are trimmed; at most 50 characters (trim again after the cut); `untitled` when nothing is left. A command makes the slug in prose; no shell call takes the topic. It uses the slug only when it matches `^[a-z0-9-]{1,50}$`, else `untitled`. `/plan` and `/research` take `{topic-slug}` from it.

## Helper Functions

Define these inline, in the Bash call that needs them, for consistent naming. `.devflow/docs/` lives at the checkout's toplevel, never under a subdirectory the session started in:

```bash
get_timestamp() { date +%Y-%m-%d_%H%M; }
get_branch_slug() { local b; b=$(git branch --show-current 2>/dev/null); echo "${b:-standalone}" | sed 's/\//-/g'; }
```

Make a run directory, or the `design/` folder, only with `node "$HOME/.devflow/scripts/plan-files.cjs" claim`, never with `mkdir -p`: the script applies the shared folder checks.

## Agent Persistence Rules

### Who Writes What

`/code-review`, `/bug-analysis` and `/research` use `collect` to check the run folder and save reports and summaries.

- **Reviews**: `/code-review` saves them in `reviews/{branch-slug}/{timestamp}/`. It writes the reviewed SHA to `.last-review-head` in the git directory only when all are saved. `/resolve` adds `resolution-summary.md` in Phase 5.
- **Bug analysis**: `/bug-analysis` saves them in `bug-analysis/{branch-slug}/{timestamp}/`. Scanner calls write the SARIF files, Snyk changed-name list and CodeQL log there. The counts step writes the findings tables there. The command writes the scanned SHA to `.last-analysis-head` in the git directory only when all reports and the summary are saved. Every tool due to run must also complete, unless `--no-static` is set.
- **Research**: `/research` saves `{type}.md` and `research-summary.md` in `research/{topic-slug}/{timestamp}/`.
- **Design**: `/plan` writes the design document. Its Skim and Design agents write `plan/{timestamp}/{agent}-{k}.md`.
- **Handoff and evidence**: `/implement` writes `evidence-{branch-slug}.md`, which stays after the PR, and the handoff file, to which each Code agent appends one phase section and which is deleted once the PR exists.
- **Memory and curation**: The worker updates `WORKING-MEMORY.md` when working memory is on (`devflow memory --enable`). `decisions.md` and `pitfalls.md` come from `decisions-ledger.jsonl` (full active entries; Inactive table).

### Agents That Don't Persist

- Track (`fetch-issue`: read-only); Git (`post-review-summary`: one consolidated PR comment)
- Code agent (commits to git; its only file is the handoff section it appends when `HANDOFF_FILE` is given)
- Review, Debug, Research, Synthesize (agent hooks keep copies)

## Implementation Checklist

When creating or modifying persisting agents or commands:

- [ ] If you write a file, give its location in your final message.
- [ ] Update relevant index files

## Extended References

- **[patterns.md](./references/patterns.md)** - Full templates, helper functions, naming examples, edge cases
- **[violations.md](./references/violations.md)** - Common violations with detection patterns and fixes
