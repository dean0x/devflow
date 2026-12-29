# Release Resume

`/devflow:release` reads this file when `.release/.progress.json`, the checkpoint, exists. After a refused push it follows only **Refused push**.

## Find and offer

Run `git ls-files -- .release/.progress.json`. If it prints the path, Git tracks the file and the checkpoint counts as absent: tell the user this, and that `git rm --cached .release/.progress.json` stops the tracking. Go on with no checkpoint.

Else a release was interrupted. Offer the user, with AskUserQuestion:
- **Resume**: go on with the release by the rules below.
- **Restart**: delete the checkpoint and begin from Phase 1.

## Check the values

On Resume, check each value of the checkpoint before a command uses it:
- `VERSION` is there and matches `^[0-9]+\.[0-9]+\.[0-9]+$`. If not, stop and offer only **Restart**.
- `RELEASE_SHA`, when saved, matches `^([0-9a-f]{40}|[0-9a-f]{64})$`.
- The PR number, when saved, holds digits only.
- `PR_BASE`, when saved, matches `^[A-Za-z0-9._][A-Za-z0-9._/-]*$`.

If a value fails its check, stop and name it.

Use the saved `VERSION` in all phases. Never compute it again.

## Start point

Run Phases 1, 1b and 1c as usual. Never run Phases 2 and 3. Never run a step that the checkpoint marks done.
- Phase 5 marked done: do not run Phases 2 to 5 again. Build RELEASE_PLAN from RELEASE_CONFIG with no question, and start at the first Phase 6 step not done.
- Phase 5 not done: run Phases 4 and 5, then Phase 6.

In both cases, first run the clean-tree check of Phase 4. While step 3 is not done, it allows the version files and the changelog that RELEASE-FLOW.md names. Any other listed path stops Resume.

A saved PR number means that step 3b is done: go to **After a pull request**.

Load `devflow:git` with the Skill tool before your first git write.

## Step 3 again

If `git rev-parse -q --verify refs/heads/chore/release-v{VERSION}` passes, the release branch exists: run `git switch chore/release-v{VERSION}`, not `git switch -c`. If `git log -1 --format=%s` prints exactly `chore(release): v{VERSION}` and no `RELEASE_SHA` is saved, do not commit again: save the SHA of HEAD as `RELEASE_SHA`.

## After a pull request

When a PR number is saved and step 4 is not done, run `gh pr view {n} --json state,mergeCommit,baseRefName`. `OPEN` or `CLOSED` is not a merge: stop and say so. `MERGED`:
1. `baseRefName` must match `^[A-Za-z0-9._][A-Za-z0-9._/-]*$`. If not, stop.
2. `git switch {baseRefName}`, then `git pull --ff-only`.
3. Save `mergeCommit.oid` as `RELEASE_SHA`, when it has the `RELEASE_SHA` form above. Else stop.
4. Follow **Evidence** below, then go to step 4.

## Refused push

Step 3b sends you here when `git push` fails, also with no checkpoint to resume. Show the message of git. Use the first case that fits it:
- It says `fetch first` or `non-fast-forward`: the remote branch has commits that this branch does not have. Tell the user to merge the remote branch (do not rebase), then run `/devflow:release` again. **Stop**.
- It says that the branch is protected, or that a change needs a pull request or a merge request, and the current branch is not `chore/release-v{VERSION}`: a merge does not help. Ask, with AskUserQuestion: "{branch} takes changes only by pull request. Ship v{VERSION} by pull request?" On no, stop. On yes, save the name of the current branch as `PR_BASE` and follow **Change to a pull request**.
- Any other message: tell the user to repair the cause that git names, then run `/devflow:release` again. Do not advise a merge. **Stop**.

## Change to a pull request

A saved `PR_BASE` means that this release ships by pull request, also when RELEASE-FLOW.md does not say so. While no PR number is saved, do these steps in place of step 3b:
1. `git switch -c chore/release-v{VERSION}`. If that branch exists, `git switch` to it.
2. `git branch -f {PR_BASE} '{PR_BASE}@{u}'`. The release commit stays on the release branch, and the base branch can take the merge later. If this fails, say so and go on.
3. Do step 3b on the release branch, by pull request, with `BASE_BRANCH: {PR_BASE}`.

## Ancestor check

Run `git merge-base --is-ancestor {RELEASE_SHA} HEAD` before step 3b, and again before step 4. If it fails, run `git log --format='%H %s' '@{u}..HEAD'` and take the lines whose subject is exactly `chore(release): v{VERSION}`.
- Exactly one: show it and ask the user, with AskUserQuestion, to confirm it. On yes, save its SHA as `RELEASE_SHA` and gather the evidence again: follow **Evidence**.
- Zero, more than one, a failed command or a no: stop.

Never force.

## Evidence

Come here only from **After a pull request** or **Ancestor check**, or when RELEASE_EVIDENCE is missing (last paragraph). In every other Resume, keep the saved RELEASE_EVIDENCE: after the tag exists, a new gather finds no commits.

When `EVIDENCE_POLICY` is `required` and the checkpoint `EVIDENCE_SHA` is not `RELEASE_SHA`, do these steps before step 4:
1. Drop the saved RELEASE_EVIDENCE and everything that Phase 5 saved from it.
2. `git switch --detach {RELEASE_SHA}`. The gather range ends at `HEAD`, so it now ends at the release commit.
3. Gather as Phase 4 states.
4. `git switch` back to the branch you left.
5. If Phase 5 has a **Traceability** paragraph, do it again.
6. Save the new RELEASE_EVIDENCE, and `EVIDENCE_SHA` with the value of `RELEASE_SHA`.

If a switch fails, stop and say why.

A checkpoint without the RELEASE_EVIDENCE that Phase 4 calls for: before step 4, gather it (with `RELEASE_SHA` saved, by the steps above); after step 4, report `evidence lost on resume` and continue. Never block.
