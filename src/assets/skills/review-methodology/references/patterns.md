# Review Methodology Patterns

Correct patterns for effective code reviews.

---

## Diff Analysis Commands

### Getting the Diff

```bash
# Get the base branch
BASE_BRANCH=""
for branch in main master develop integration trunk; do
  if git show-ref --verify --quiet refs/heads/$branch; then
    BASE_BRANCH=$branch
    break
  fi
done

# Get changed files
git diff --name-only $BASE_BRANCH...HEAD > /tmp/changed_files.txt

# Get detailed diff with line numbers
git diff $BASE_BRANCH...HEAD > /tmp/full_diff.txt

# Extract exact line numbers that changed
git diff $BASE_BRANCH...HEAD --unified=0 | grep -E '^@@' > /tmp/changed_lines.txt

# Get diff statistics
git diff $BASE_BRANCH...HEAD --stat > /tmp/diff_stats.txt

echo "Changed files: $(wc -l < /tmp/changed_files.txt)"
echo "Base branch: $BASE_BRANCH"
echo "Current branch: $(git branch --show-current)"
```

### Useful Git Commands

| Command | Purpose |
|---------|---------|
| `git diff --name-only BASE...HEAD` | List changed files |
| `git diff BASE...HEAD --stat` | Summary of changes |
| `git diff BASE...HEAD --unified=0` | Only changed lines (no context) |
| `git diff BASE...HEAD -- path/` | Diff for specific directory |
| `git log BASE..HEAD --oneline` | Commits in this branch |
| `git show --stat HEAD` | Last commit details |

### Branch Detection

```bash
# Detect base branch (in priority order)
for branch in main master develop integration trunk; do
  if git show-ref --verify --quiet refs/heads/$branch; then
    BASE_BRANCH=$branch
    break
  fi
done

# Get current branch
CURRENT_BRANCH=$(git branch --show-current)

# Get branch slug for filenames
BRANCH_SLUG=$(echo "$CURRENT_BRANCH" | sed 's/\//-/g')
```

---

## PR Comment Integration

A review writes findings into its report. Publishing them is the Git agent's
`post-review-summary` operation, which is where the repo-visibility gate (D10) and
the comment-sink scrub (D11) live.

Keep the report complete enough to publish from: file, line, severity and a
suggested fix per finding. Blocking findings (Category 1) are what reaches a PR
comment; Category 2 and 3 stay in the summary.
