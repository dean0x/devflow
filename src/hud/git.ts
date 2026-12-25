import { execFile } from 'node:child_process';
import { isTrunkBranch } from '../core/git.js';
import type { GitStatus } from './types.js';

/**
 * The time that all git calls of one draw share, in ms. It is below the limit of one part
 * (PART_LIMIT_MS), so a slow call costs only its own value and the other values still show.
 */
export const GIT_BUDGET_MS = 800;
const GIT_MAXBUFFER = 16 * 1024 * 1024; // 16 MiB — covers >500k refs at ~30 B/ref

/**
 * How a call's stdout is cleaned. `both` trims the whole output — right for a
 * single value (a ref, a count, a config answer). `trailing` keeps leading
 * whitespace, for `status --porcelain`, whose first column is data: an unstaged
 * edit prints ` M path`, and a full trim would shift `M` into the index column.
 */
type StdoutTrim = 'both' | 'trailing';

/** How one git call ended. `failed` is an answer (no tag, no such ref); `timed-out` is none. */
type GitAnswer =
  | { readonly kind: 'ok'; readonly stdout: string }
  | { readonly kind: 'failed' }
  | { readonly kind: 'timed-out' };

/** Where the calls of one draw run, and when their shared time ends. */
interface GitScope {
  readonly cwd: string;
  /** Epoch milliseconds. */
  readonly deadline: number;
}

function shellExec(cmd: string, args: readonly string[], scope: GitScope, trim: StdoutTrim = 'both'): Promise<GitAnswer> {
  const timeout = scope.deadline - Date.now();
  if (timeout <= 0) return Promise.resolve({ kind: 'timed-out' });
  return new Promise((resolve) => {
    execFile(cmd, [...args], { cwd: scope.cwd, timeout, maxBuffer: GIT_MAXBUFFER }, (err, stdout) => {
      if (!err) resolve({ kind: 'ok', stdout: trim === 'trailing' ? stdout.trimEnd() : stdout.trim() });
      else resolve({ kind: err.killed === true ? 'timed-out' : 'failed' });
    });
  });
}

/**
 * The override that stops git running a repository's `core.fsmonitor` command.
 *
 * D-NO-FSMONITOR: git runs the command a repository's config names in
 * `core.fsmonitor` whenever it reads the index — code chosen by whatever
 * repository the status line is drawn in, on every prompt. Every HUD git call
 * carries this override (`gitExec`), except the index reads' carve-out below.
 */
const FSMONITOR_OFF: readonly string[] = ['-c', 'core.fsmonitor=false'];

/** `core.fsmonitor` as git itself reads it, without touching the index. */
const FSMONITOR_CONFIG_READ: readonly string[] = ['config', '--type=bool', '--get', 'core.fsmonitor'];

/**
 * Every HUD git call except the index reads: the override first, so no call
 * that never needs fsmonitor can run a repository's hook.
 */
function gitExec(args: readonly string[], scope: GitScope): Promise<GitAnswer> {
  return shellExec('git', ['-c', 'core.fsmonitor=false', ...args], scope);
}

/**
 * D-NO-FSMONITOR carve-out: the override for an index read, given the
 * trimmed stdout of `git config --type=bool --get core.fsmonitor`.
 *
 * `true` is the built-in fsmonitor daemon — git's own code, not a command from
 * the repository — and it is what keeps `status` fast in huge repositories,
 * where the HUD's time for git would otherwise expire. Only
 * that exact answer drops the override. A hook path (which `--type=bool`
 * refuses), any other value, an unset key and a failed read all come back as
 * something else, and keep it: the carve-out fails closed.
 *
 * @param fsmonitorConfig - the config read's trimmed stdout; '' when it failed
 */
export function fsmonitorOverride(fsmonitorConfig: string): readonly string[] {
  return fsmonitorConfig === 'true' ? [] : FSMONITOR_OFF;
}

/**
 * The HUD's index reads (`status`, `diff`): the override unless this refresh's
 * `core.fsmonitor` read named the built-in daemon (`fsmonitorOverride`).
 */
function gitIndexRead(
  args: readonly string[],
  scope: GitScope,
  fsmonitorConfig: string,
  trim: StdoutTrim = 'both',
): Promise<GitAnswer> {
  return shellExec('git', [...fsmonitorOverride(fsmonitorConfig), ...args], scope, trim);
}

type TreeState = Pick<GitStatus, 'dirty' | 'staged'>;
type BranchDistance = Pick<GitStatus, 'ahead' | 'behind' | 'filesChanged' | 'additions' | 'deletions'>;
type ReleaseState = Pick<GitStatus, 'lastTag' | 'commitsSinceTag'>;

/** One group of values, and whether a call for it got no answer in time. */
interface Gathered<T> {
  readonly value: T;
  readonly timedOut: boolean;
}

const UNKNOWN_TREE: TreeState = { dirty: null, staged: null };
const UNKNOWN_DISTANCE: BranchDistance = { ahead: null, behind: null, filesChanged: null, additions: null, deletions: null };
const UNKNOWN_STATUS: GitStatus = {
  branch: null,
  ...UNKNOWN_TREE,
  ...UNKNOWN_DISTANCE,
  lastTag: null,
  commitsSinceTag: null,
  worktreeCount: null,
  timedOut: true,
};
/** Nothing to compare against: the line shows no counter. */
const NO_DISTANCE: BranchDistance = { ahead: 0, behind: 0, filesChanged: 0, additions: 0, deletions: 0 };

function anyTimedOut(...answers: readonly GitAnswer[]): boolean {
  return answers.some((answer) => answer.kind === 'timed-out');
}

/** Dirty check — porcelain v1: two-char XY status prefix per path. */
async function gatherTreeState(scope: GitScope, fsmonitorConfig: string): Promise<Gathered<TreeState>> {
  // --no-optional-locks is a git-level option and MUST precede the subcommand:
  // `git status --no-optional-locks` is rejected as an unknown option. The flag
  // stops the HUD from writing .git/index on every prompt.
  const answer = await gitIndexRead(['--no-optional-locks', 'status', '--porcelain'], scope, fsmonitorConfig, 'trailing');
  if (answer.kind !== 'ok') return { value: UNKNOWN_TREE, timedOut: anyTimedOut(answer) };

  let dirty = false;
  let staged = false;
  for (const line of answer.stdout.split('\n')) {
    if (line.length < 2) continue;
    const index = line[0];
    const worktree = line[1];
    // Index column: staged change (A/M/D/R/C)
    if (index !== ' ' && index !== '?') staged = true;
    // Worktree column: unstaged change (M/D), or untracked (??)
    if (worktree !== ' ' || index === '?') dirty = true;
  }
  return { value: { dirty, staged }, timedOut: false };
}

/** Ahead and behind counts, and the diff size, against the base branch. */
async function gatherBranchDistance(
  branch: string,
  scope: GitScope,
  fsmonitorConfig: string,
): Promise<Gathered<BranchDistance>> {
  // Detached HEAD ('HEAD') has no branch reference to compare against.
  if (branch === 'HEAD') return { value: NO_DISTANCE, timedOut: false };
  const base = await detectBaseBranch(branch, scope);
  if (base.kind === 'unknown') return { value: UNKNOWN_DISTANCE, timedOut: base.timedOut };
  if (base.ref === null) return { value: NO_DISTANCE, timedOut: false };

  // rev-list and merge-base are independent — run in parallel.
  // Ahead/behind: three-dot range is merge-base-equivalent (commit count only, no working tree).
  const [revList, mergeBase] = await Promise.all([
    gitExec(['rev-list', '--left-right', '--count', `${base.ref}...HEAD`], scope),
    gitExec(['merge-base', base.ref, 'HEAD'], scope),
  ]);
  const counts = revList.kind === 'ok' ? /^(\d+)\s+(\d+)$/.exec(revList.stdout) : null;

  // Diff stats: resolve the explicit merge base so the diff covers only this branch's changes
  // relative to the default branch. git diff --shortstat <mergeBase> compares the working tree
  // against the merge base, intentionally including uncommitted working-tree changes in the figure.
  // NOTE: diff includes the working tree; ahead/behind counts commits only. This asymmetry is
  // deliberate — both reference the same merge base but differ in working-tree inclusion.
  const diff: GitAnswer = mergeBase.kind === 'ok'
    ? await gitIndexRead(['diff', '--shortstat', mergeBase.stdout], scope, fsmonitorConfig)
    : mergeBase;
  const diffCount = (pattern: RegExp): number | null =>
    diff.kind === 'ok' ? Number(pattern.exec(diff.stdout)?.[1] ?? 0) : null;

  return {
    value: {
      behind: counts === null ? null : Number(counts[1]),
      ahead: counts === null ? null : Number(counts[2]),
      filesChanged: diffCount(/(\d+)\s+file/),
      additions: diffCount(/(\d+)\s+insertion/),
      deletions: diffCount(/(\d+)\s+deletion/),
    },
    timedOut: anyTimedOut(revList, diff),
  };
}

async function gatherReleaseState(scope: GitScope): Promise<Gathered<ReleaseState>> {
  const tag = await gitExec(['describe', '--tags', '--abbrev=0'], scope);
  if (tag.kind !== 'ok') return { value: { lastTag: null, commitsSinceTag: null }, timedOut: anyTimedOut(tag) };
  const count = await gitExec(['rev-list', `${tag.stdout}..HEAD`, '--count'], scope);
  return {
    value: { lastTag: tag.stdout, commitsSinceTag: count.kind === 'ok' ? Number(count.stdout) : null },
    timedOut: anyTimedOut(count),
  };
}

/**
 * Gather git status for the given working directory. Null outside a git work tree. The
 * groups run in parallel, so a slow `status` in a large repository leaves the others whole.
 */
export async function gatherGitStatus(cwd: string): Promise<GitStatus | null> {
  const scope: GitScope = { cwd, deadline: Date.now() + GIT_BUDGET_MS };
  const topLevel = await gitExec(['rev-parse', '--show-toplevel'], scope);
  if (topLevel.kind === 'timed-out') return UNKNOWN_STATUS;
  if (topLevel.kind === 'failed' || topLevel.stdout === '') return null;

  // Branch name — 'HEAD' means detached HEAD state. core.fsmonitor is read once
  // per refresh, never cached (the setting can change between prompts), and
  // without the override, which would answer for it.
  const [branch, fsmonitorAnswer] = await Promise.all([
    gitExec(['rev-parse', '--abbrev-ref', 'HEAD'], scope),
    shellExec('git', FSMONITOR_CONFIG_READ, scope),
  ]);
  if (branch.kind === 'timed-out') return UNKNOWN_STATUS;
  if (branch.kind === 'failed' || branch.stdout === '') return null;
  const fsmonitorConfig = fsmonitorAnswer.kind === 'ok' ? fsmonitorAnswer.stdout : '';

  const [tree, distance, release, worktrees] = await Promise.all([
    gatherTreeState(scope, fsmonitorConfig),
    gatherBranchDistance(branch.stdout, scope, fsmonitorConfig),
    gatherReleaseState(scope),
    gitExec(['worktree', 'list'], scope),
  ]);

  return {
    branch: branch.stdout,
    ...tree.value,
    ...distance.value,
    ...release.value,
    worktreeCount: worktrees.kind === 'ok'
      ? worktrees.stdout.split('\n').filter(l => l.trim().length > 0).length
      : null,
    timedOut: tree.timedOut || distance.timedOut || release.timedOut || anyTimedOut(worktrees),
  };
}

/**
 * Resolve the comparison ref for a given branch, using a pre-built Set of known refs.
 *
 * CONTRACT: when the current branch IS the repo's default branch, or is any
 * canonical trunk branch (per isTrunkBranch), and origin/<branch> exists as a
 * remote ref, compare against origin/<branch> so the status line shows unpushed
 * commits rather than a zero diff.
 *
 * Do NOT use @{upstream} for all branches — pushed feature branches would
 * self-compare (rev-list A...A = 0 ahead/behind) and the HUD would render nothing
 * useful. The trunk-name predicate is the correct discriminant: feature branches
 * compare against the repo default; trunk branches compare against themselves.
 *
 * This function is pure/sync — the refs Set answers existence without spawning.
 * Called from remote detection layers (a) and (b); layer (c) (local-only fallback)
 * returns a local branch name directly and does not self-compare against origin/.
 */
function resolveComparisonRef(
  branch: string,
  defaultRef: string,
  refs: Set<string>,
): string {
  const defaultShort = defaultRef.replace(/^origin\//, '');
  if ((branch === defaultShort || isTrunkBranch(branch)) && refs.has(`origin/${branch}`)) {
    return `origin/${branch}`;
  }
  return defaultRef;
}

type BaseBranch =
  | { readonly kind: 'known'; readonly ref: string | null }
  | { readonly kind: 'unknown'; readonly timedOut: boolean };

/**
 * Detect the base (default) branch for this repository using exactly two git spawns.
 *
 * Resolution order:
 *   (a) git symbolic-ref --short refs/remotes/origin/HEAD — authoritative when set by
 *       `git clone` or `git remote set-head`. Absence is common (only set by those two
 *       operations) and is treated as a normal fallback, not an error.
 *   (b) First of origin/main, origin/master, origin/develop, origin/trunk that exists
 *       as a ref in the fetched Set.
 *   (c) No remote configured — first of main, master, develop, trunk that exists
 *       locally (in the fetched Set). Never compare a branch against itself.
 *   (d) Nothing resolves — the ref is null; caller renders the counter absent rather than
 *       wrong. Rendering nothing is strictly better than a confidently wrong number.
 *
 * When git does not say which refs exist, the base is `unknown`: a fallback chosen
 * without that answer could name the wrong branch.
 *
 * Both spawns run in parallel:
 *   1. git symbolic-ref --short refs/remotes/origin/HEAD
 *   2. git for-each-ref --format=%(refname:short) refs/heads/ refs/remotes/origin/
 *      → builds a Set<string> of all known local and remote branch names.
 *
 * The Set answers all existence queries (layers a–c) without additional spawns.
 *
 * resolveComparisonRef is called from remote layers (a) and (b) so that any canonical
 * trunk branch (develop, staging, production, release/*) self-compares against
 * origin/<branch> when that ref exists, not just the detected default branch.
 * Layer (c) (no remote configured) returns a local branch name without calling this.
 *
 * Note on tag-DWIM: for-each-ref limits scope to refs/heads/ and refs/remotes/origin/,
 * so tag objects never appear in the Set — a name that happens to match a tag is not
 * mistaken for a branch.
 */
async function detectBaseBranch(branch: string, scope: GitScope): Promise<BaseBranch> {
  const [originHead, refsOutput] = await Promise.all([
    gitExec(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], scope),
    gitExec(
      ['for-each-ref', '--format=%(refname:short)', 'refs/heads/', 'refs/remotes/origin/'],
      scope,
    ),
  ]);
  if (originHead.kind === 'timed-out' || refsOutput.kind !== 'ok') {
    return { kind: 'unknown', timedOut: anyTimedOut(originHead, refsOutput) };
  }

  const refs = new Set(refsOutput.stdout.split('\n').filter(Boolean));

  // (a) Authoritative when present: set by git clone or git remote set-head.
  //     Absence is common — do not treat as exceptional, just fall through.
  if (originHead.kind === 'ok' && refs.has(originHead.stdout)) {
    return { kind: 'known', ref: resolveComparisonRef(branch, originHead.stdout, refs) };
  }

  // (b) Scan common remote branch names when origin/HEAD is absent.
  for (const candidate of ['origin/main', 'origin/master', 'origin/develop', 'origin/trunk']) {
    if (refs.has(candidate)) {
      return { kind: 'known', ref: resolveComparisonRef(branch, candidate, refs) };
    }
  }

  // (c) No remote configured — fall back to local default branches.
  for (const candidate of ['main', 'master', 'develop', 'trunk']) {
    if (candidate === branch) continue; // Never compare a branch against itself
    if (refs.has(candidate)) {
      return { kind: 'known', ref: candidate };
    }
  }

  // (d) Cannot determine base — degrade gracefully; caller renders counter as absent.
  return { kind: 'known', ref: null };
}
