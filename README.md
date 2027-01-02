# Devflow: the state-of-the-art meta harness for Claude Code

[![npm version](https://img.shields.io/npm/v/devflow-kit)](https://www.npmjs.com/package/devflow-kit)
[![CI](https://github.com/dean0x/devflow/actions/workflows/ci.yml/badge.svg)](https://github.com/dean0x/devflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/dean0x/devflow/blob/main/LICENSE)

**The engine of your enterprise-grade dark factory.**

Any agent can write code. Devflow gets you code you can put your name on, and the longer you build with it, the better it knows your project.

- **Built for the audit.** GDPR, HIPAA, PCI DSS, SOC 2, ISO 27001 and SOX. Turn on the ones you answer to, and a compliance reviewer joins every code review.
- **Proof on the pull request.** With compliance on, test results land there, tied to the exact commit. Set your evidence bar once, and no feature branch can lower it.
- **One teammate learns it, everyone has it.** Devflow shares feature knowledge through git. The next plan can use that knowledge on every supported system.
- **It learns from its mistakes.** On macOS or Linux, turn on Unified long-term memory, and later sessions start with lessons from your corrections.

**More than 600 pull requests merged in three months**, across [six public projects](https://github.com/dean0x?tab=repositories). I build all six with Devflow.

```bash
npx devflow-kit init --recommended
```

On a new install, Recommended adds `/devflow:plan`, `/devflow:implement`, `/devflow:code-review` and `/devflow:resolve`. It turns on feature knowledge and safe-delete where available. It sets the gate level to `lean` unless a HUD-only record already has a level or you set `--gate-level`. In other runs, `standard` applies if you set no level and have no saved choice. The deny list is off on a new install with Recommended. An existing list stays in place. To turn it on, run `npx devflow-kit security --enable`. Unified long-term memory is opt-in only.

If you have an open branch and installed `/devflow:code-review`, run it in a new Claude Code session.

## It catches the bug before you merge it

A real finding, from [a real pull request](https://github.com/dean0x/tokenmeter/pull/46#issuecomment-7932292134):

```text
HIGH   src/collect.ts:1331
       one log file or folder that cannot be read stopped all session tasks
       Fixed in 85f37b8
```

One unreadable file stopped every session task. The same review found 11 more blocking problems, and all 12 were fixed before the merge.

Across the six projects, Devflow has judged **9,721 review findings and fixed 6,733**.

- **Up to 20 reviewers, one job each.** Security, architecture, performance, regressions, tests and more. Each blocking finding comes with a severity, a confidence score and a concrete fix.
- **Agents that fight your code, not rubber-stamp it.** The agent that writes the code never gets the last word. Others harden it, run it, review it and compare it with your request.
- **A judge for the reviewers.** Triage puts every finding on trial, so your time goes to real problems.

## Turn the lights off

**Approve the plan. Come back to a pull request that is ready for production.**

Four commands take one sentence to a finished pull request:

```text
you: /devflow:plan add rate limiting to the /api/upload endpoint

  Explore x2            map the code that matters
  Design x2             hunt for gaps: security, completeness, performance
  Plan, Architect       write the plan, then challenge it
  You                   approve it before a line of code is written

you: /devflow:implement <the plan>

  Code                  writes the feature and its tests
  Harden                fixes weak design, security holes and swallowed errors
  Evaluate              compares the result with what you asked for
  Validate, Test        build, types, lint, tests, then real scenarios
  Git, Fix              opens the pull request, then repairs what CI finds

you: /devflow:code-review

  Review x9             nine of the experts, picked for this change: security, architecture, tests, ...
  Synthesize            one report, worst problem first

you: /devflow:resolve

  Triage                judges every finding: real, false alarm, or by design
  Code x4               fixes the ones that matter, in parallel
  Validate              runs build, types, lint and tests again, then the fixes are pushed
```

## The most complete meta harness for production-grade software

A harness runs one agent. A meta harness runs the whole organization. Devflow covers every stage, from the first question to the release:

| Command | What you get |
|---|---|
| `/devflow:explore` | A clear answer to "how does this part work?" |
| `/devflow:research` | Parallel research on code, the web, a market or a technology |
| `/devflow:plan` | A plan that has survived a gap analysis and a design review |
| `/devflow:implement` | From a plan, an issue or one sentence to an open pull request |
| `/devflow:self-review` | Your latest changes, cleaned up and hardened |
| `/devflow:bug-analysis` | A dedicated bug hunt through every change on your branch |
| `/devflow:code-review` | Your whole review board, in one command |
| `/devflow:resolve` | Every finding judged, the ones that matter fixed, verified and pushed |
| `/devflow:debug` | The root cause, found by three to five competing theories |
| `/devflow:release` | Version, changelog, tag and release, the way your project does it |

See every step in the [command guide](https://github.com/dean0x/devflow/blob/main/docs/commands.md).

## The best model for every job

On macOS or Linux, let Claude plan, Codex review and Kimi test. Choose the provider, the model and the effort for each agent. Claude hits its limit? Your agents move to the fallback you picked and keep working.

Grok, Antigravity, Devin and GLM models work too, with their own CLI or your own key ([setup](https://github.com/dean0x/devflow/blob/main/docs/reference/proxy.md#grok-antigravity-devin-and-glm), experimental).

Sign in to your other providers (`codex login` or `kimi login`). Then turn on the relay, pick a model for each agent, and open a new session:

```bash
npx devflow-kit proxy --enable
npx devflow-kit agents
```

## Built for enterprise requirements

Turn it on once with `npx devflow-kit compliance --enable`, and your factory works to the rules of your industry.

- **Six frameworks.** GDPR, HIPAA, PCI DSS, SOC 2, ISO 27001 and SOX. A compliance reviewer joins every code review, at the cost of one more agent for each review.
- **Evidence on the pull request.** Test results, findings and fixes, tied to the exact commit. In your private repositories, your auditor reads what your team reads.
- **A real definition of ready.** A linked issue, a checked test plan and an approval from someone other than the author.
- **No branch can lower your evidence bar.** Commit your policy, and the one on your default branch decides.
- **It fits your team.** Work from GitHub, [Jira or Linear](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#issue-tracker) issues, with [team settings](https://github.com/dean0x/devflow/blob/main/docs/team-settings.md) in git.

## A factory that learns your code

- **Feature knowledge.** Devflow shares notes about your code with your team through git. On Windows, it can read these notes but does not update them.
- **Unified long-term memory, opt-in.** On macOS or Linux, turn it on, and your sessions become lessons that ten commands search before the real work starts: `npx devflow-kit archive --enable`. [How it works](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#unified-long-term-memory)
- **More than 40 expert skills** that draw on OWASP, Martin Fowler, Kent Beck, Brendan Gregg and 200 more sources, with packs for [TypeScript, React, Go, Python, Java, Rust, accessibility and UI design](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#available-plugins).

## Start the factory

```bash
npx devflow-kit init --recommended
```

It asks no questions and adds the language packs that fit your project. To choose each part yourself, run `npx devflow-kit init`.

To add commands later, name their plugins. For example, run `npx devflow-kit init --plugin=debug,release`.

If you installed `/devflow:plan`, type it in a new Claude Code session. Describe what you want to build.

You need [Claude Code](https://claude.ai/download), Node.js 22.15 or later (not version 23), git and the [`gh`](https://cli.github.com/) command.

On Windows, init and the hooks need Git Bash from [Git for Windows](https://git-scm.com/downloads/win). Some parts do not work there: see [Windows](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md#windows).

## Go deeper

[Commands](https://github.com/dean0x/devflow/blob/main/docs/commands.md) · [CLI reference](https://github.com/dean0x/devflow/blob/main/docs/cli-reference.md) · [What init sets up, your data and uninstall](https://github.com/dean0x/devflow/blob/main/docs/privacy.md) · [Architecture](https://github.com/dean0x/devflow/blob/main/docs/reference/architecture.md) · [Contributing](https://github.com/dean0x/devflow/blob/main/CONTRIBUTING.md) · [Changelog](https://github.com/dean0x/devflow/blob/main/CHANGELOG.md)

Built by [Dean Sharon](https://github.com/dean0x). Works great with [Skim](https://github.com/dean0x/skim), the context optimizer for coding agents. Devflow's commands are written in [MDS](https://github.com/dean0x/markdown-script).

MIT license.
