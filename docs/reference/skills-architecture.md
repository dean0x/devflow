# Skills Architecture

This document covers the full skills system: templates, tier catalog, activation patterns, and creation guide.

## Tiered Skills System

Skills serve as shared knowledge libraries that agents reference via frontmatter. Three tiers eliminate duplication and ensure consistent behavior.

### Tier 1: Foundation Skills

Shared patterns used by multiple agents.

| Skill | Purpose | Used By |
|-------|---------|---------|
| `software-design` | Engineering patterns (Result types, DI, immutability, workaround labeling) | Harden, Polish |
| `review-methodology` | 6-step review process, 3-category issue classification | Review |
| `quality-gates` | 9-pillar self-review framework | Harden |
| `docs-framework` | Documentation conventions (.devflow/docs/ structure, naming, templates) | /plan, /research (at their naming step) — the naming authority |
| `git` | Git safety, atomic commits, PR descriptions, GitHub API patterns | Code, Git |
| `patterns` | CRUD, API endpoints, events, config, logging | None; a model may invoke it by description |
| `qa` | Scenario-based acceptance testing methodology, evidence collection | Test |

### Tier 1b: Pattern Skills

Domain expertise for Review agent focus areas. Loaded dynamically based on review focus parameter.

| Skill | Purpose | Review Focus |
|-------|---------|----------------|
| `security` | Injection, auth, crypto, OWASP vulnerabilities | `security` |
| `architecture` | SOLID violations, coupling, layering, modularity | `architecture` |
| `performance` | Algorithms, N+1, memory, I/O, caching | `performance` |
| `complexity` | Cyclomatic complexity, readability, maintainability | `complexity` |
| `consistency` | Pattern violations, simplification, truncation | `consistency` |
| `testing` | Coverage, quality, brittle tests, mocking, test design | `testing` |
| `database` | Schema, queries, migrations, indexes | `database` |
| `documentation` | Docs quality, alignment, code-comment drift | `documentation` |
| `dependencies` | CVEs, versions, licenses, supply chain | `dependencies` |
| `regression` | Lost functionality, broken behavior, migrations | `regression` |
| `reliability` | Bounded iteration, assertions, allocation discipline, indirection | `reliability` |

### Tier 2: Specialized Skills

Listed in Claude Code's skill catalog. May auto-invoke based on description matching, but primary activation is through agent frontmatter references.

| Skill | Purpose | Agent Refs |
|-------|---------|------------|
| `boundary-validation` | Boundary validation enforcement | None; a model may invoke it by description |
| `gap-analysis` | Gap analysis for design plans — missing flows, edge cases, failure modes | Design |
| `design-review` | Design review patterns — architectural feasibility, tradeoffs, alternatives | Architect |
| `dependency-research` | Research-before-building enforcement | Plan (named in a Must line); a model may invoke it by description |
| `test-driven-development` | RED-GREEN-REFACTOR cycle enforcement | Code |

#### Research Skills (Agent-Loaded)

Domain expertise for Research agent focus areas. Loaded dynamically by Research agent based on RESEARCH_TYPE parameter.

| Skill | Purpose | Trust Tier |
|-------|---------|------------|
| `research-codebase` | Local code patterns, flows, dependencies | Trusted |
| `research-external` | Web docs, articles, community knowledge | Untrusted |
| `research-market` | Market landscape, trends, positioning | Untrusted |
| `research-competitor` | Feature comparison, gap analysis | Mixed |
| `research-technology` | Library/framework evaluation | Mixed |

### Tier 3: Domain-Specific Skills

Language and framework patterns. Referenced by agents via frontmatter and conditionally activated by Review.

| Skill | Purpose | Used When |
|-------|---------|-----------|
| `typescript` | Type safety, generics, utility types, type guards | TypeScript codebases |
| `react` | Components, hooks, state management, performance | React codebases |
| `accessibility` | Keyboard, ARIA, focus, color contrast | Frontend codebases |
| `ui-design` | Typography, color, spacing, visual design | Frontend codebases |
| `go` | Error handling, interfaces, concurrency, package design | Go codebases |
| `python` | Type hints, protocols, dataclasses, async patterns | Python codebases |
| `java` | Records, sealed classes, composition, modern Java | Java codebases |
| `rust` | Ownership, borrowing, error handling, type-driven design | Rust codebases |

## How Skills Activate

Skills activate through three guaranteed mechanisms:

1. **Agent frontmatter `skills:` field** — When an agent runs, all skills listed in its frontmatter are loaded into context. This is the primary activation path.
2. **Review dynamic read** — The Review agent reads the pattern skill file for its assigned focus area from a lookup table (e.g., `focus=testing` → `testing/SKILL.md`).
3. **Directive in the spawn prompt** — A command adds a line to a spawn prompt that tells the agent to load a skill with `Skill(skill="devflow:<name>")`, and only when the line's condition holds. Compliance works this way: when the resolved compliance lens is on (a repository can turn it on while the machine switch is off), the command adds the directive to the Code, Fix, Review and Design spawns. With the lens off the spawn carries nothing about compliance. No agent body names the compliance skill, and no Code variant carries a mode-skill table or picks a skill by language or mode. The Design compliance focus reads `gap-analysis/references/compliance.md` by explicit path.

Skills with `user-invocable: false` also appear in Claude Code's skill catalog with their description. Claude MAY auto-invoke them based on description matching, but this is not guaranteed and should not be relied upon as the sole activation path.

The `activation: file-patterns` frontmatter is metadata for documentation purposes. Claude Code does not currently use glob patterns to trigger skills.

### Frontmatter preload and Skill-tool invocation are mutually exclusive

A skill loaded via `skills:` frontmatter is already active when the agent starts. Invoking that same skill again via the Skill tool hits a re-entrancy guard that returns a string like `devflow:<skill-name> already running`. An agent that mistakes this guard string for a terminal instruction will do zero real work while the orchestrating Workflow reports success — the failure is invisible. **Every agent file must contain no `Skill(skill="devflow:<name>")` call where `<name>` appears in that agent's own frontmatter `skills:` list.**

The `devflow:<skill-name> already running` guard string is the failure signature of this class of bug. If you observe an agent completing in under 5 seconds with no tool calls, re-entrancy is the most likely cause.

### Example: Agent Frontmatter

```yaml
---
name: Code
skills:
  - devflow:git
  - devflow:testing
  - devflow:test-driven-development
  - devflow:worktree-support
  - devflow:apply-feature-knowledge
  - devflow:apply-decisions
---
```

All six listed skills are loaded when the Code agent is spawned. Code ships as three variants built from one shared partial, and each variant fixes its preload at compile time: Code (`implement`, `issue-fix`) preloads the six above; Fix (the four gate-failure fix modes) preloads `git`, `testing`, `worktree-support` and `apply-decisions`; Refactor (`edit`) preloads `git`, `worktree-support` and `apply-decisions`. No variant chooses a skill at run time. `software-design`, `patterns`, `boundary-validation` and `dependency-research` stay available for a model to invoke by their descriptions. `tests/guards/code-preload.test.ts` holds each variant's skill set and a byte ceiling on it.

## Skill File Template

Create in `src/assets/skills/skill-name/SKILL.md` (~120-150 lines):

```markdown
---
name: skill-name
description: "This skill should be used when..." (user-trigger, ≤200 chars) or "Use when..." (agent-internal, ≤90 chars), with concrete trigger words
user-invocable: false
allowed-tools: Read, Grep, Glob, AskUserQuestion
activation:
  file-patterns:
    - "**/*.tsx"
    - "**/*.jsx"
  exclude:
    - "node_modules/**"
    - "**/*.test.*"
---

# Skill Name

## Iron Law

> **[PRINCIPLE NAME]**
>
> [Non-negotiable core principle]

## When This Skill Activates

- Trigger condition 1
- Trigger condition 2

## Pattern Categories

### Category 1
Brief description, 1-2 inline examples

### Category 2
Brief description, 1-2 inline examples

---

## Extended References

For additional examples and detection patterns:
- `references/violations.md` - Extended violation examples
- `references/patterns.md` - Extended correct patterns

---

## Success Criteria

- [ ] Checklist item 1
- [ ] Checklist item 2
```

## Description Rules

Skill descriptions appear in Claude Code's skill catalog and influence when Claude auto-invokes skills. Poorly written descriptions can cause Claude to treat the description itself as instructions, bypassing the actual SKILL.md flowchart.

**Format**: A user-trigger skill description MUST start with `"This skill should be used when..."`. An agent-internal skill description MUST start with `"Use when..."`: the model loads it by name, so the short form keeps the trigger shape in fewer bytes. The reference-only skill is exempt, because the catalog never lists it.

**Include**: Concrete trigger words -- tool names, error types, user phrases, file types, or review focus areas that signal when the skill is relevant.

**Length**: A description rides in the skill catalog of every session, so it is capped by who reads it. An agent-internal skill, loaded by name, takes at most 90 characters. A user-trigger skill, matched against what a person asks for, takes at most 200 and keeps three or four of its strongest trigger phrases. `tests/guards/skill-description-caps.test.ts` names both sets and measures the parsed value; a new skill is added to one of them.

**Never**: Describe the skill's internal process, steps, methodology, or output format in the description. That information belongs in the SKILL.md body, not the frontmatter.

### Examples

| Bad (process summary) | Good (trigger-only) |
|---|---|
| "Standard review methodology providing the 6-step process and 3-category issue classification used by all review agents." | "Use when performing a code review (the 6-step process)." |
| "Security vulnerability analysis patterns for code review. Detects injection flaws, authentication bypasses, insecure cryptography." | "Use when reviewing code for injection, auth or secrets flaws." |
| "Enforce RED-GREEN-REFACTOR cycle during implementation. Write failing tests before production code." | "This skill should be used when implementing new features, fixing bugs, or writing new code. Enforces RED-GREEN-REFACTOR." |

## Progressive Disclosure Structure

```
src/assets/skills/skill-name/
├── SKILL.md              # Essential content (~120-150 lines)
└── references/           # Extended material (loaded on demand)
    ├── violations.md     # Extended code violations
    ├── patterns.md       # Extended correct patterns
    ├── detection.md      # Grep/regex patterns for finding issues
    └── [topic].md        # Additional topic-specific references
```

**What stays in SKILL.md** (always loaded):
- Frontmatter (name, description, allowed-tools, activation)
- Iron Law (non-negotiable principle)
- Trigger conditions in the description; a When This Skill Activates section only where the description cannot hold them
- Core categories with brief descriptions
- One rule line per case; a short example only where a rule line cannot name the case
- Severity guidelines table
- Pointer to references/

**What goes in references/** (loaded on demand):
- Code examples of violations
- Extended correct patterns
- Language-specific variations
- Detection grep/regex patterns
- Full report templates, checklists, edge cases

**Target metrics**: no fixed size. Cut by the rules of [Lean Prompts](lean-prompts.md): a skill that an agent preloads, or loads for each spawn, holds rules, not examples.

**Generated references.** A skill's `references/` directory can also receive files the build emits. `devflow:git` is the one skill that does: `npm run build:mds` compiles the `.mds` reference modules in `src/assets/mds/` into `dist/skills/git/references/**`, and `devflow init` overlays that tree onto the installed skill directory. Generated files are never written into `src/`, and the overlay converges rather than merges — a file under `references/tracker/**` or `references/pr/**` that the build manifest does not name is moved to the install backup folder and named on the next install, so a shadowed skill cannot substitute its own mechanics. `references/pr/` (the eight PR-host operation bodies) converges the same way `references/tracker/` does. A Git or Track spawn starts with one operation reference. Each reference holds its inputs, output and steps. A step can name another operation to run in the same spawn. `setup-task.md` holds branch setup. It calls `tracker/{provider}/prepare-task-issue.md` for issue facts. Every install carries the whole manifest of its compliance switch — every provider's `references/tracker/**` and `references/pr/**` — whatever the machine's provider, because a repository can select any provider. With compliance off, the manifest omits the 13 operation files of the posting operations, and the overlay prunes them from `pr/` and `tracker/`. The build puts `decision-markers.md`, `learn-conventions.md`, `setup-task.md`, `publication-gate.md` and `trust-rule.md` in the references root. With compliance off, `publication-gate.md` is not among them. That root is overlaid but never pruned: the overlay leaves the hand-authored files that devflow ships beside the generated ones (`github-api.md`, `patterns.md`, …) as they are, and a retired cross-cutting document keeps its installed copy until the skill directory is replaced. A file that devflow did not ship is not left in place. An install moves it to `~/.devflow/install-backups/` and names it in the output. Three files are the exception: a compliance-off install removes `publication-gate.md`, `github-posting.md` (hand-authored, the GitHub posting recipes, installed with compliance on only) and `implement-evidence-asks.md` (in `devflow:agent-references`) by exact name.

## Glob Pattern Activation Schema

Skills can declare file patterns for context-aware activation:

```yaml
activation:
  file-patterns:
    - "**/*.tsx"
  exclude:
    - "node_modules/**"
```

| Skill | file-patterns | exclude |
|-------|---------------|---------|
| `react` | `**/*.tsx`, `**/*.jsx` | `node_modules/**`, `**/*.test.*` |
| `typescript` | `**/*.ts`, `**/*.tsx` | `node_modules/**`, `**/*.d.ts` |
| `accessibility` | `**/*.tsx`, `**/*.jsx`, `**/*.css` | `node_modules/**` |
| `ui-design` | `**/*.tsx`, `**/*.jsx`, `**/*.css`, `**/*.scss` | `node_modules/**` |
| `go` | `**/*.go` | `vendor/**` |
| `python` | `**/*.py` | `venv/**`, `.venv/**`, `**/__pycache__/**` |
| `java` | `**/*.java` | `**/build/**`, `**/target/**` |
| `rust` | `**/*.rs` | `**/target/**` |
| `testing` | `**/*.test.*`, `**/*.spec.*`, `**/test/**` | `node_modules/**` |

**Note:** Glob patterns are metadata hints for documentation. Claude Code does not currently read glob patterns to trigger skills — activation happens through agent frontmatter and Review dynamic read (see "How Skills Activate" above).

## Skill vs Command Decision

**Use a Skill when:**
- Should activate automatically based on context
- Enforces patterns/quality (proactive)
- Detects violations during implementation
- Read-only analysis and reporting

**Use a Command when:**
- Requires explicit user decision
- Performs state changes (commits, releases)
- User controls timing and sequencing
- Orchestrates complex workflows

## Creating New Skills

All skills live in `src/assets/skills/` (single source of truth). No build step required — edits take effect on the next `node dist/cli.js init`.

### Foundation Skill (Tier 1)

If multiple agents need the same knowledge:
1. Create in `src/assets/skills/{name}/SKILL.md`
2. Create `references/` subdirectory with extended examples
3. Document which agents should use it
4. Add skill name to the `skills` array of relevant plugin entries in DEVFLOW_PLUGINS (`src/core/plugins.ts`)
5. Run `node dist/cli.js init` to install

### Specialized Skill (Tier 2)

If user-facing with context triggers:
1. Create in `src/assets/skills/{name}/SKILL.md`
2. Create `references/` subdirectory
3. Focus on clear trigger conditions in description
4. Add to the `devflow-core-skills` entry's `skills` array in DEVFLOW_PLUGINS
5. Run `node dist/cli.js init` to install
6. Test auto-activation in various contexts

### Domain-Specific Skill (Tier 3)

For language/framework patterns:
1. Create in `src/assets/skills/{language|framework}/SKILL.md`
2. Create `references/` subdirectory
3. Focus on idioms, patterns, and best practices
4. Add to relevant plugin entries in DEVFLOW_PLUGINS
5. Run `node dist/cli.js init` to install

