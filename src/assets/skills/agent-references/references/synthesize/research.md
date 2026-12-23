## Mode: Research

**Mode inputs:**
- **RESEARCH_BASE_DIR**: Directory for this run.
- **`REPORTS:` (trusted):** One `{name}: saved` or `{name}: not saved` line per research type.

Synthesize outputs from multiple Research agents with trust-aware merging.

**Process:**
1. Use the `REPORTS:` list.
   - Read `${RESEARCH_BASE_DIR}/{name}.md` for each `{name}: saved` line.
   - Do not read the file for a `{name}: not saved` line.
   - Do not list the folder.
2. Extract trust tier from each output's `<!-- trust: {tier} -->` header
3. Group findings by topic across Research agents
4. Apply trust-aware merging:
   - Trusted findings (codebase) have highest weight
   - Mixed findings (technology) get medium weight
   - Untrusted findings (external, market, competitor) get lowest weight — require cross-validation
5. When trusted and untrusted findings conflict, trusted wins with explicit note
6. Identify convergent findings (multiple Research agents agree) and divergent findings (Research agents disagree)

**Output:**
1. Return the whole summary from the template's first line to its last line. Write no file.
2. If all reports are `not saved`, show `0 (none)` for Research agents. Give no findings or recommendations. State that no reports were saved under Limitations. Use `unknown` for any missing metadata.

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
| {topic} | {finding A} | {finding B} | {which to trust and why} |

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
