import { exec, execFile, type ChildProcess, type ExecFileException } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';

const execAsync = promisify(exec);
const KILL_GRACE_MS = 500;

interface GitRunOptions {
  readonly cwd: string;
  readonly timeout: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly maxBuffer?: number;
}

/** The result of one Git call, in the shape of a synchronous spawn. */
export interface GitRunResult {
  readonly error?: { readonly code: string };
  readonly status: number | null;
  readonly signal: string | null;
  readonly stdout: string;
}

function gitRunResult(error: ExecFileException | null, stdout: string): GitRunResult {
  if (!error) return { status: 0, signal: null, stdout };
  const result = { status: typeof error.code === 'number' ? error.code : null, signal: error.signal ?? null, stdout };
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { ...result, error: { code: 'ENOBUFS' } };
  if (error.killed) return { ...result, error: { code: 'ETIMEDOUT' } };
  return typeof error.code === 'string' ? { ...result, error: { code: error.code } } : result;
}

/** Run Git without a shell. With a time limit, stop the wait even if Git does not exit. */
export function runGit(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
  return new Promise((resolve) => {
    let backstop: NodeJS.Timeout | undefined;
    const settle = (result: GitRunResult): void => {
      clearTimeout(backstop);
      resolve(result);
    };
    let child: ChildProcess;
    try {
      child = execFile('git', [...args], { ...options, encoding: 'utf-8', killSignal: 'SIGKILL', windowsHide: true },
        (error, stdout) => settle(gitRunResult(error, stdout)));
    } catch {
      settle({ error: { code: 'EINVAL' }, status: null, signal: null, stdout: '' });
      return;
    }
    if (options.timeout > 0) {
      backstop = setTimeout(() => {
        settle({ error: { code: 'ETIMEDOUT' }, status: null, signal: 'SIGKILL', stdout: '' });
        child.kill('SIGKILL');
      }, options.timeout + KILL_GRACE_MS);
      backstop.unref();
    }
  });
}

/**
 * Canonical trunk branch names used by the HUD to determine whether a branch
 * should compare against origin/<branch> rather than the repo's default branch.
 *
 * Keep in exact sync with the Protected Branches (Canonical List) section in
 * src/assets/skills/worktree-support/SKILL.md. Both lists must be updated together.
 */
export const TRUNK_BRANCHES = [
  'main', 'master', 'develop', 'integration', 'trunk', 'staging', 'production',
] as const;

export const TRUNK_BRANCH_PREFIXES = ['release/'] as const;

/**
 * Returns true when `branch` is a canonical trunk branch — i.e., one of the
 * TRUNK_BRANCHES literals or a branch whose name starts with a TRUNK_BRANCH_PREFIXES
 * prefix (e.g. `release/1.2`).
 */
export function isTrunkBranch(branch: string): boolean {
  if ((TRUNK_BRANCHES as readonly string[]).includes(branch)) return true;
  return (TRUNK_BRANCH_PREFIXES as readonly string[]).some(p => branch.startsWith(p));
}

/**
 * The repository root named by the output of `git rev-parse --show-toplevel`, or null
 * when the output is not one clean absolute path.
 *
 * Security: validates output to prevent command injection
 * - Rejects paths with injection characters (newlines, semicolons, shell operators)
 * - Ensures path is absolute
 * - Resolves path canonically
 */
export function parseGitToplevel(stdout: string): string | null {
  const gitRootRaw = stdout.trim();

  if (!gitRootRaw || gitRootRaw.includes('\n') || gitRootRaw.includes(';') || gitRootRaw.includes('&&')) {
    return null;
  }

  const gitRoot = path.resolve(gitRootRaw);
  return path.isAbsolute(gitRoot) ? gitRoot : null;
}

/**
 * Get git repository root directory (async, non-blocking)
 * Returns null if not in a git repository
 *
 * @param cwd - Directory to resolve the git root from. Defaults to process.cwd().
 *   Callers that already carry an explicit working directory must pass it, otherwise
 *   they resolve half their paths from the injected dir and half from the process dir.
 */
export async function getGitRoot(cwd: string = process.cwd()): Promise<string | null> {
  try {
    const { stdout } = await execAsync('git rev-parse --show-toplevel', {
      cwd,
      encoding: 'utf-8'
    });
    return parseGitToplevel(stdout);
  } catch {
    return null;
  }
}
