---
description: 'Use when Tanner says "merge and clean up", "merge it in" or "land it", or to clean up after a merged PR. Confirms CI, squash-merges, updates the base branch, saves stray files, removes the worktree and local branch.'
argument-hint: '[PR number]'
---

# Merge a PR and clean up after it (any repo)

PR, if given: $ARGUMENTS

The repo's CLAUDE.md wins where it differs from this file, merge style included. Write literal quoted absolute paths in
every command. Never use `--admin`, `--auto`, `--delete-branch` or `git worktree remove --force`.

1. **Find the PR.** The number given, else the current branch's PR, else ask. Never guess another open PR.
   - `gh auth status`, then `gh pr view <N> --json number,title,state,isDraft,mergeable,mergeStateStatus,baseRefName,headRefName,headRefOid,mergeCommit`.
     `UNKNOWN` mergeability means GitHub is still computing: ask again in a few seconds.
   - `git worktree list`: the first entry is the main checkout; find the one holding the head branch, if any.
   - Already merged: skip to step 4. Closed without merging: stop and say so.

2. **Confirm it is ready.**
   - Stop on a draft, a conflict, uncommitted changes to tracked files, or a local branch tip that differs from
     `headRefOid` (unpushed work would not land). Note any untracked files for step 5.
   - `gh pr checks <N>`: every check must pass or be skipped. Failing: stop and name it. Pending: name the run and wait
     on it. "No checks reported" is not green: run the repo's documented checks, scoped to the diff, stop if they fail,
     and put "no CI ran" in the report.
   - Read `.github/workflows/` for a deploy triggered by a push to the base branch. If there is one, say what will
     deploy and wait for a yes, unless the request already mentioned deploying or releasing.

3. **Merge,** from the main checkout: `gh pr merge <N> --squash --match-head-commit <headRefOid>`. On an error or
   timeout, check `gh pr view <N> --json state,mergeCommit` before any retry. Go on only once it reads `MERGED`, and
   keep the squash commit for the report.

4. **Update the base branch.** `git fetch --prune`. Base checked out in some worktree: `git pull --ff-only` there. Not
   checked out: `git fetch origin <base>:<base>`. If local changes block it or it has diverged, leave it and report it.

5. **Save files from the worktree.** `git worktree remove` deletes ignored files without asking, so first run
   `git -C "<worktree>" status --ignored -s`. Skip what can be regenerated (`node_modules`, build output, caches). For
   the rest (`.env` files, notes, local data):
   - Missing from the main checkout: copy to the same path there and compare with `cmp`.
   - There but different: don't overwrite. Name the file, print no secrets, and ask.
   - Untracked and unclear: ask before removing anything.

6. **Remove.** Only when the PR reads `MERGED` and the local branch tip equals its `headRefOid`; otherwise the branch
   has work that didn't land, so stop and show it.
   - `git worktree remove "<worktree>"`. If untracked files block it, delete only ones already saved or that Tanner said
     to drop, then retry.
   - `git branch -D <branch>` (`-d` refuses after a squash). Keep the branch if the main checkout has it checked out or
     it is the base of another open PR (`gh pr list --base <branch>`).
   - If this session was in that worktree, its directory is gone: use `git -C "<main checkout>"` from here on.

7. **Report** three short lists:
   - **Merged:** PR, squash commit, base branch.
   - **Removed:** worktree and local branch, plus any files saved and where.
   - **Unverified or left:** no CI, a deploy still running (name the run), a base not updated, a branch kept, a remote
     branch still there.
