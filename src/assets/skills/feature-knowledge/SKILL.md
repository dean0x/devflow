---
name: feature-knowledge
description: Use when building a feature knowledge base.
user-invocable: false
allowed-tools:
  - Read
  - Grep
  - Glob
  - Write
---

# Feature Knowledge Base Creation

## Iron Law

> **Capture the institutional knowledge that lives in developers' heads — the things
> obvious to them but invisible to newcomers.**
>
> A feature knowledge entry exists to save the NEXT agent from rediscovering patterns that span multiple files,
> modules, or layers. If it's obvious from a single file read, don't capture it.

---

## The Four Phases

Follow these four phases in order.

### Phase 1: Scan

Map where the code of this area lives and how it is structured: directories, languages and frameworks, entry points, configuration and existing documentation.

For `ok (new)`, run `d="${CLAUDE_CONFIG_DIR:-}"; case "$d" in /*) ;; *) d="$HOME/.claude" ;; esac; printf '%s\n' "$d"` in Bash.
**New KB only** (`ok (new)`): Read `<that directory>/skills/devflow:feature-knowledge/references/new-kb.md` once. If the Read fails, choose a category from the list below and add sections that fit it.

### Phase 2: Extract

Read the key files and trace how data moves through the area. Find ALL instances of similar things and see what they share: naming, structure, error handling, and the implicit rules the team follows but never wrote down. For a complex domain, also map the core entities, the decision points, the state transitions and the edge cases.

### Phase 3: Distill

Keep a finding only if it is specific to THIS codebase, true of the code NOW, actionable for a developer, and preferably cross-cutting rather than obvious from one file.

### Phase 4: Forge

Write the knowledge file. Follow the output format exactly.

---

## Output Format

### KNOWLEDGE.md Structure

```markdown
---
type: Feature Knowledge
title: "{human-readable name}"
description: "Use when [specific scenarios]. Keywords: [relevant terms]."
tags: [{category}]
feature: "{slug}"
directories: [{dir prefixes}]
created: {ISO date}
updated: {ISO date}
---

# {Feature Area Name}

## Rules
- **KB-AP-1** [one-line anti-pattern or gotcha: what to avoid, and the consequence]
- **KB-INV-1** [one-line invariant that must hold]

## Overview
[1-2 paragraphs: what this knowledge covers and why it matters for this codebase]

## [Main Sections — vary by category]

## Anti-Patterns
[The longer explanation of each anti-pattern, headed by its ID — never a restatement of the Rules bullet]

## Gotchas
[Non-obvious behaviors, edge cases, things that break silently — headed by the ID of the Rules bullet each explains]

## Key Files
[Most important files with one-line descriptions]

## Related
[Links to other feature knowledge entries and key source files — never an ADR/PF ID]
```

Choose one category: `architecture`, `conventions`, `component-patterns`, `domain-knowledge` or `lessons-learned`. Use YAML string values for the title, slug and directory prefixes.

### Rules Section

`## Rules` comes first, after the title: the anti-patterns, gotchas and invariants of the feature area as one-line bullets, in about 3–5K characters. A bullet fits one line and never starts with `## `.

- **IDs**: anti-pattern and gotcha bullets take `KB-AP-n`; invariant bullets take `KB-INV-n`. Numbers are unique within a KB. A bullet keeps its ID across rewrites; a removed bullet's ID is retired and never reused. A citation names the slug and the ID together, as `{slug} KB-AP-n`; a bare ID is never cited.
- **Explanations**: `## Anti-Patterns` and `## Gotchas` stay below Rules as the longer explanations, each headed by the IDs it explains.
- **No volatile numbers**: a volatile number is a count, size, line number, version or threshold that changes when the code changes. Where a value matters, name the test or constant that pins it. Bullet IDs are not volatile numbers.
- **Legacy KBs**: a KB without `## Rules` is valid until curated. Readers take one to three entries from its Anti-Patterns or Gotchas, cited by section name, with the KB path and heading index.

### Size Budget

Per KB: target 30,000 characters, ceiling 40,000. A new or changed index line is at most 300 characters. A byte-identical line is exempt. A description is at most 220 characters. **Curate, never truncate**: reword or consolidate. Split into focused sub-knowledge bases (one entry each) only when curation cannot bring a KB under the ceiling.

### Refreshing an Existing KB

When `EXISTING_KB` is provided, change only the sections the new work touches, and add or update Rules bullets for what changed. Never renumber, and never rewrite untouched sections to meet the budget. A KB still above the ceiling after a refresh is written as it stands, and the final message says so.

### Description Field

Start `description` with "Use when". Name the specific scenarios and the keywords a developer can search for.

### Cross-References

In **Related**, link to related KBs and key source files.

A decision or pitfall from DECISIONS_CONTEXT that shapes this area is stated in words in the section it governs, never by its ADR/PF ID: KNOWLEDGE.md is git-tracked and shared with every clone, and ledger IDs resolve only on the machine that recorded them.

---

## Rules for Code Examples

Include a code example only when it adds significant unique value beyond a sentence, and only for a codebase-specific pattern, never a generic language feature. Every example has a description before it (what it shows and why), inline comments on the important lines, and takeaways after it.

---

## Quality Self-Checks

Run through this before writing. If any check fails, go back and fix it.

**Content:**
- [ ] Record relevant business context and domain constraints.
- [ ] Cover one topic. Add test patterns only on request.

**Examples:**
- [ ] Every code example has description before, inline comments, and takeaways after
- [ ] Each example adds significant unique value beyond descriptive text alone
- [ ] Anti-patterns documented with explanation of consequences

**Structure:**
- [ ] Category is correct; a new KB follows its category template, and a refresh keeps the existing sections
- [ ] `## Rules` comes first: one-line bullets with `KB-AP-n` / `KB-INV-n` IDs, about 3–5K characters, no volatile numbers.

**Connections:**
- [ ] Cross-references to related feature knowledge entries in Related section; decisions and pitfalls stated in words, with no ADR/PF ID anywhere in the file
- [ ] Key source files listed in Key Files section

---

## Index Registration

Register `KNOWLEDGE.md` in `{worktree}/.devflow/features/index.md`:

```
* [{areas}]({slug}/KNOWLEDGE.md) - {description}
```

Use the checked slug, a comma-separated summary of `directories` without brackets, and the `description` value. Match the exact link target or legacy `- **{slug}** — ` prefix only at the start of an entry. Replace the first match. Delete later matches. If none match, append. Apply the Size Budget only to a new or changed line.

To create the index, write `---`, `okf_version: "0.3"`, `---`, a blank line, `# Feature Knowledge`, a blank line, then the entry. For a root-only index with no heading, put the heading and a blank line before the first entry. Keep the existing root block byte-identical. The KB frontmatter is the authority. The index is a cache.

---

## Scope and Limitations

Only document what you can verify in the codebase. Where knowledge lies outside it, or needs context you do not have, say so and focus on what IS extractable. Never fill gaps with generic knowledge or speculation.
