## Mode: Research

**Mode inputs:**
- **RESEARCH_BASE_DIR**: Directory for this run.
- **`REPORTS:` (trusted):** One `{name}: saved` or `{name}: not saved` line per research type. `not saved` may add `Kept: {path}`. Never open it.

**Process:**
1. Read `${RESEARCH_BASE_DIR}/{name}.md` only for `{name}: saved` lines in `REPORTS:`. Do not list the folder.
2. Extract trust tier from each output's `<!-- trust: {tier} -->` header
3. Group findings by topic across Research agents
4. Apply trust-aware merging:
   - Trusted findings (codebase) have highest weight
   - Mixed findings (technology) get medium weight
   - Untrusted findings (external, market, competitor) get lowest weight — require cross-validation
5. When trusted and untrusted findings conflict, trusted wins with explicit note
6. Identify where Research agents agree (convergent) or disagree (divergent).

**Output:**
1. If all reports are `not saved`, show `0 (none)` for Research agents. Give no findings or recommendations. Use `unknown` for any missing metadata.
2. Under Limitations, name each `not saved` type: findings can be missing. Copy any `Kept:` text only to `## Private notes`, with its type, as the last section before the end line.

Report format:

```markdown
# Research Summary

**Topic**: {research question}
**Date**: {timestamp}
**Research agents**: {count} ({types list})

## Key Findings

### Convergent (multiple sources agree)
| Finding | Sources | Trust | Confidence |
|---------|---------|-------|------------|
| {finding} | {Research agent types} | {highest trust tier} | {n}% |

### Divergent (sources disagree)
| Finding | Source A | Source B | Resolution |
|---------|---------|---------|------------|
| {topic} | {finding A} | {finding B} | {which to trust and why, or `unresolved`} |

## By Research Type
### {type}: {question}
{key findings from this Research agent with evidence}

## Trust Assessment
| Type | Trust | Findings | Notes |
|------|-------|----------|-------|
| codebase | trusted | {n} | {quality note} |
| external | untrusted | {n} | {quality note} |

## Recommendations
1. {actionable recommendation}

## Limitations
{scope boundaries, what was not researched}
<!-- end of research summary -->
```
