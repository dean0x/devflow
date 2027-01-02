import { Command } from 'commander';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { getClaudeDirectory, getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { readSettingsForUpdate, readSettingsFile, writeSettingsFileAtomic } from '../../core/fs-atomic.js';
import { discoverProjectGitRoots } from '../../targets/claude-code/post-install.js';
import { getGitRoot } from '../../core/git.js';
import { firstSymbolicLink } from '../../core/linked-path.js';
import { pooled } from '../../core/pool.js';
import {
  getMemoryDir,
  getPendingTurnsPath,
  getPendingTurnsProcessingPath,
} from '../../core/project-paths.js';
import { drainQueueFiles, formatRefusedDrain, type QueueDrain } from '../../core/queue-drain.js';
import { AREA_PAUSE_NOTICE, type PauseReason } from '../../core/area-pause-notice.js';
import { probeTrackedArea } from '../../core/tracked-areas.js';
import {
  HOOKS_DIR_SUFFIX,
  devflowHookOwner,
  endsWithAny,
  ensureHook,
  hasHook,
  removeHooks,
  runHookCommand,
  runHookSuffix,
  type HookPredicate,
  type Settings,
} from '../../targets/claude-code/hooks.js';
import { damagedManifestWarning, readMachineFeature, writeMachineFeature } from '../../core/feature-switch.js';
import { limitHere } from '../../core/windows-limits.js';
import { loadSettingsModule, narrowedSwitchLabel, personalConfigTrackedWarning } from '../../core/evidence-policy.js';

/**
 * Map of hook event type → filename marker for the memory hooks.
 * Three hooks total: Stop, SessionStart, PreCompact.
 *
 * UserPromptSubmit and SessionEnd are not memory.ts's concern: prompt/turn capture
 * lives in capture.ts (capture-prompt, capture-turn — always-on, not feature-gated
 * at the hook-registration level), and decisions detection is a SessionStart-spawned
 * detached worker rather than a SessionEnd hook (see legacy-hooks.ts).
 *
 * Stop-event concurrency: Claude Code runs one event's hooks in parallel, so
 * memory-worker can spawn background-memory-update before capture-turn has
 * appended this turn's assistant row. The worker tolerates that — a queue that
 * holds only user rows is left in place and the LLM run skipped
 * (D-QUEUE-NO-ORPHAN-DELETE) — so nothing here depends on hook order.
 */
const MEMORY_HOOK_CONFIG: Record<string, string> = {
  Stop: 'memory-worker',
  SessionStart: 'session-start-memory',
  PreCompact: 'pre-compact-memory',
};

/**
 * The command endings of the memory-era hooks earlier releases registered, per
 * event. Removed by removeMemoryHooks so an upgrade leaves no hook pointing at a
 * script that no longer exists; never counted as a current memory hook.
 *
 * D-EXACT-HOOK-OWNER (hooks.ts): matched as command ENDINGS under any directory —
 * the v1 (≤ v1.2) direct `.sh` scripts, then the retired `run-hook` markers of the
 * prompt-capture, curation, decisions, knowledge-refresh, sidecar and dream
 * pipelines — never as substrings, so a user's hook that mentions one is theirs.
 */
const LEGACY_HOOK_SUFFIXES: Record<string, readonly string[]> = {
  UserPromptSubmit: ['prompt-capture-memory', 'sidecar-dispatch', 'dream-dispatch'].map(runHookSuffix),
  Stop: [
    `${HOOKS_DIR_SUFFIX}stop-update-memory.sh`,
    ...['stop-update-memory', 'stop-update-learning', 'sidecar-capture', 'dream-capture'].map(runHookSuffix),
  ],
  SessionStart: [`${HOOKS_DIR_SUFFIX}session-start-memory.sh`],
  PreCompact: [`${HOOKS_DIR_SUFFIX}pre-compact-memory.sh`],
  SessionEnd: [
    'session-end-learning', 'session-end-decisions', 'session-end-knowledge-refresh',
    'sidecar-evaluate', 'dream-evaluate',
  ].map(runHookSuffix),
};

/**
 * The lowest Claude Code the memory worker runs on: the lowest version on which the
 * worker's write was measured to be limited to its staged file (2026-10-15,
 * docs/reference/platform-assumptions.md). Below it the worker does not run and logs one
 * line. `background-memory-update` holds the same value as MEMORY_MIN_PERMISSION_VERSION;
 * a test holds the two equal.
 */
export const MEMORY_MIN_PERMISSION_VERSION = '2.1.269';

/** D-EXACT-HOOK-OWNER: the current memory hook for `marker` (hooks.ts). */
function isMemoryHook(marker: string): HookPredicate {
  return devflowHookOwner([marker]);
}

/**
 * Add all 3 memory hooks (Stop, SessionStart, PreCompact) to settings JSON.
 * Idempotent — skips hooks that already exist. Returns unchanged JSON if all 3 present.
 */
export function addMemoryHooks(settingsJson: string, devflowDir: string): string {
  const settings: Settings = JSON.parse(settingsJson);

  if (hasMemoryHooks(settings)) {
    return settingsJson;
  }

  for (const [hookType, marker] of Object.entries(MEMORY_HOOK_CONFIG)) {
    ensureHook(settings, hookType, isMemoryHook(marker), {
      hooks: [{ type: 'command', command: runHookCommand(devflowDir, marker), timeout: 10 }],
    });
  }

  return JSON.stringify(settings, null, 2) + '\n';
}

/**
 * Remove all memory hooks (UserPromptSubmit, Stop, SessionEnd, SessionStart, PreCompact) from settings JSON.
 * Accepts either a JSON string or a parsed Settings object (consistent with hasMemoryHooks/countMemoryHooks).
 * Idempotent — returns unchanged JSON if no memory hooks present.
 * Preserves non-memory hooks. Cleans empty arrays/objects.
 */
export function removeMemoryHooks(input: string | Settings): string {
  const settingsJson = typeof input === 'string' ? input : JSON.stringify(input);
  const settings: Settings = typeof input === 'string' ? JSON.parse(input) : structuredClone(input);

  // Evaluate every removal into a local — never short-circuit.
  let changed = false;
  for (const [hookType, marker] of Object.entries(MEMORY_HOOK_CONFIG)) {
    const removed = removeHooks(settings, hookType, isMemoryHook(marker));
    changed = changed || removed;
  }
  // Remove the memory-era hooks of earlier releases from upgrading users
  for (const [hookType, suffixes] of Object.entries(LEGACY_HOOK_SUFFIXES)) {
    const removed = removeHooks(settings, hookType, endsWithAny(suffixes));
    changed = changed || removed;
  }

  if (!changed) {
    return settingsJson;
  }

  return JSON.stringify(settings, null, 2) + '\n';
}

/**
 * Check if ALL 3 memory hooks are registered in settings JSON or parsed Settings object.
 */
export function hasMemoryHooks(input: string | Settings): boolean {
  return countMemoryHooks(input) === Object.keys(MEMORY_HOOK_CONFIG).length;
}

/**
 * Count how many of the 3 memory hooks are present (0-3).
 * Accepts either a JSON string or a parsed Settings object.
 */
export function countMemoryHooks(input: string | Settings): number {
  const settings: Settings = typeof input === 'string' ? JSON.parse(input) : input;

  let count = 0;
  for (const [hookType, marker] of Object.entries(MEMORY_HOOK_CONFIG)) {
    if (hasHook(settings, hookType, isMemoryHook(marker))) count++;
  }

  return count;
}

/**
 * Converge the memory hooks in a settings JSON string to `enabled`. Pure.
 *
 * D-FEATURES-NARROW-ONLY: the ONE settings transform for the memory feature,
 * shared by `devflow init` (inside its single settings read-modify-write pass)
 * and `devflow memory --enable/--disable`, so the two controls of the same
 * machine-wide switch leave settings.json byte-for-byte alike. Always
 * remove-then-add, which also upgrades an older hook format (e.g. `.sh` →
 * `run-hook`) in place.
 *
 * Stop-array position (AC-C2): memory-worker is appended after whatever the
 * Stop array already holds, so it lands after capture-turn — init registers the
 * capture hooks earlier in the same pass, and on a standalone toggle they are
 * already present. The position keeps settings.json identical across init and
 * the toggle; it sequences nothing at run time, where the Stop hooks run in
 * parallel.
 */
export function convergeMemoryHooks(settingsJson: string, enabled: boolean, devflowDir: string): string {
  const cleaned = removeMemoryHooks(settingsJson);
  return enabled ? addMemoryHooks(cleaned, devflowDir) : cleaned;
}

/** A drain that deleted nothing because git tracks files in the memory folder (`tracked`) or did not answer (`unknown`). */
export interface SkippedMemoryDrain {
  readonly drained: false;
  readonly skipped: PauseReason;
}

/** What {@link drainMemoryQueue} did: a {@link QueueDrain}, or a {@link SkippedMemoryDrain}. */
export type MemoryQueueDrain = QueueDrain | SkippedMemoryDrain;

/**
 * Why the memory area at `projectRoot` is paused, or null when git tracks nothing in the
 * memory folder there. The area is paused when git tracks files in the memory folder, or
 * a `.git` entry stands and git did not answer (`unknown`); a root with no `.git` entry
 * makes no git call. The root is the checkout's toplevel, where the memory hooks work.
 */
async function memoryPauseReason(projectRoot: string): Promise<PauseReason | null> {
  const { answer } = await probeTrackedArea(projectRoot, 'memory');
  return answer === 'untracked' ? null : answer;
}

/**
 * Drain a project's pending memory queue (and a claimed batch) so stale turns
 * are not processed when memory is next switched on. Shared by `devflow init
 * --no-memory` and `devflow memory --disable`. Deletes nothing, and answers
 * `skipped`, when git tracks files in the memory folder or a `.git` entry stands and
 * git does not answer: a folder that git tracks is the repository's content. Refused,
 * deleting nothing, when `.devflow` or `.devflow/memory` under `projectRoot` is a
 * symbolic link (D-CLI-NO-SYMLINK). ENOENT-tolerant; any other error propagates to the
 * command boundary, like drainCurationQueue.
 */
export async function drainMemoryQueue(projectRoot: string): Promise<MemoryQueueDrain> {
  const skipped = await memoryPauseReason(projectRoot);
  if (skipped !== null) return { drained: false, skipped };
  const memoryDir = getMemoryDir(projectRoot);
  return drainQueueFiles([path.dirname(memoryDir), memoryDir], [
    getPendingTurnsPath(projectRoot),
    getPendingTurnsProcessingPath(projectRoot),
  ]);
}

/** The line a caller prints for a memory drain that deleted nothing: the fixed notice of a paused area, or the refusal at a link. */
export function formatMemoryNotDrained(drain: Exclude<MemoryQueueDrain, { readonly drained: true }>): string {
  if (!('skipped' in drain)) return formatRefusedDrain('memory', drain.linkedFolder);
  return `The memory queue was not drained. ${AREA_PAUSE_NOTICE.memory[drain.skipped]}`;
}

interface MemoryOptions {
  enable?: boolean;
  disable?: boolean;
  status?: boolean;
  clear?: boolean;
}

/**
 * Returns true if the given project root contains a `.devflow/memory/` directory.
 * Treats unexpected errors (e.g. EACCES) as absent to avoid false positives.
 */
export async function hasMemoryDir(root: string): Promise<boolean> {
  try {
    await fs.access(getMemoryDir(root));
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    // Unexpected error (e.g. EACCES) — log and treat as absent to avoid false positives
    console.warn(`[memory] Unexpected error checking .devflow/memory/ in ${root}: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Filters the provided git root paths to those that contain a `.devflow/memory/` directory.
 */
export async function filterProjectsWithMemory(gitRoots: string[]): Promise<string[]> {
  const checks = await Promise.all(gitRoots.map(async (root) => ({ root, has: await hasMemoryDir(root) })));
  return checks.filter((c) => c.has).map((c) => c.root);
}

/** At most this many projects are checked and cleaned at once, so `memory --clear` starts few git processes. */
export const CLEAN_QUEUE_POOL_LIMIT = 8;

/**
 * Clean up memory queue files from the given project paths.
 * Skips projects where the background updater lock is held to avoid data loss,
 * leaves a project whose memory area is paused alone (git tracks files in the memory
 * folder, or a `.git` entry stands and git did not answer; `paused` names each such
 * project with the reason), and refuses, deleting nothing there, a project whose
 * `.devflow` or `.devflow/memory` is a symbolic link (D-CLI-NO-SYMLINK); `refused` names
 * each such link. At most {@link CLEAN_QUEUE_POOL_LIMIT} projects are handled at once.
 * Returns the count of projects from which at least one file was removed.
 */
export async function cleanQueueFiles(
  projectPaths: string[],
): Promise<{ cleaned: number; projects: string[]; refused: string[]; paused: Array<{ project: string; reason: PauseReason }> }> {
  const settled = await pooled(
    projectPaths,
    CLEAN_QUEUE_POOL_LIMIT,
    async (project): Promise<{ cleaned: string } | { refused: string } | { paused: PauseReason; project: string } | null> => {
      const reason = await memoryPauseReason(project);
      if (reason !== null) return { paused: reason, project };
      const memDir = getMemoryDir(project);
      let linkedFolder: string | null;
      try {
        linkedFolder = await firstSymbolicLink([path.dirname(memDir), memDir]);
      } catch {
        // The folders cannot be checked: delete nothing there, and go on to the others.
        return null;
      }
      if (linkedFolder !== null) return { refused: linkedFolder };
      const lockDir = path.join(memDir, '.working-memory.lock');
      try {
        await fs.access(lockDir);
        // Lock directory exists — background updater is active; skip to avoid data loss
        return null;
      } catch {
        // No lock — safe to proceed
      }
      const [q, pr] = await Promise.all([
        fs.unlink(getPendingTurnsPath(project)).then(() => true).catch(() => false),
        fs.unlink(getPendingTurnsProcessingPath(project)).then(() => true).catch(() => false),
      ]);
      return (q || pr) ? { cleaned: project } : null;
    },
  );
  const results = settled.map((entry) => {
    if (entry.status === 'rejected') throw entry.reason;
    return entry.value;
  });
  const cleanedProjects = results.flatMap((r) => (r !== null && 'cleaned' in r ? [r.cleaned] : []));
  const refused = results.flatMap((r) => (r !== null && 'refused' in r ? [r.refused] : []));
  const paused = results.flatMap((r) => (r !== null && 'paused' in r ? [{ project: r.project, reason: r.paused }] : []));
  return { cleaned: cleanedProjects.length, projects: cleanedProjects, refused, paused };
}

export const memoryCommand = new Command('memory')
  .description('Enable, disable, or clean up working memory (session context preservation)')
  .option('--enable', 'Enable working memory in every project (a repository can opt out; not available on Windows)')
  .option('--disable', 'Disable working memory in every project')
  .option('--status', 'Show current state')
  .option('--clear', 'Clean up queue files from projects')
  .action(async (options: MemoryOptions) => {
    const hasFlag = options.enable || options.disable || options.status || options.clear;
    if (!hasFlag) {
      p.intro(color.bgCyan(color.white(' Working Memory ')));
      p.note(
        `${color.cyan('devflow memory --enable')}   Enable working memory (every project; a repository can opt out; not on Windows)\n` +
        `${color.cyan('devflow memory --disable')}  Disable working memory (every project)\n` +
        `${color.cyan('devflow memory --status')}   Check current state\n` +
        `${color.cyan('devflow memory --clear')}    Clean up queue files`,
        'Usage',
      );
      p.outro(color.dim('Memory hooks provide automatic session context preservation'));
      return;
    }

    if (options.clear) {
      p.intro(color.bgCyan(color.white(' Memory Cleanup ')));

      // Discover current project and all known projects in parallel
      const [gitRoots, gitRoot] = await Promise.all([discoverProjectGitRoots(getClaudeDirectory()), getGitRoot()]);
      const [projectsWithMemory, currentProjectHasMem] = await Promise.all([
        filterProjectsWithMemory(gitRoots),
        gitRoot ? hasMemoryDir(gitRoot) : Promise.resolve(false),
      ]);

      const currentProject = gitRoot && currentProjectHasMem ? gitRoot : null;

      // Add current project if not already in list
      const allProjects = currentProject && !projectsWithMemory.includes(currentProject)
        ? [currentProject, ...projectsWithMemory]
        : projectsWithMemory;

      if (allProjects.length === 0) {
        p.log.info('No projects with .devflow/memory/ found');
        return;
      }

      let targets: string[];
      if (!process.stdin.isTTY) {
        // Non-interactive: clean all projects without prompting
        p.log.info('Non-interactive mode detected, cleaning all projects');
        targets = allProjects;
      } else {
        const scope = await p.select({
          message: 'Clean up queue files from:',
          options: [
            ...(currentProject ? [{ value: 'local' as const, label: `Current project (${currentProject})` }] : []),
            {
              value: 'all' as const,
              label: `All projects (${allProjects.length} found)`,
              hint: allProjects.map(proj => path.basename(proj)).join(', '),
            },
          ],
        });

        if (p.isCancel(scope)) {
          p.cancel('Cancelled');
          return;
        }

        targets = scope === 'local' && currentProject ? [currentProject] : allProjects;
      }

      const { cleaned, projects: cleanedProjects, refused, paused } = await cleanQueueFiles(targets);
      for (const project of cleanedProjects) {
        p.log.info(color.dim(`Cleaned: ${project}`));
      }
      for (const { project, reason } of paused) {
        p.log.warn(`The memory queue of ${project} was not cleaned. ${AREA_PAUSE_NOTICE.memory[reason]}`);
      }
      for (const linkedFolder of refused) {
        p.log.warn(formatRefusedDrain('memory', linkedFolder));
      }
      p.log.success(cleaned > 0
        ? `Cleaned queue files from ${cleaned} project${cleaned > 1 ? 's' : ''}`
        : 'No queue files found to clean');
      return;
    }

    const settingsPath = path.join(getClaudeDirectory(), 'settings.json');
    const devflowDir = getDevFlowDirectory();

    let settingsContent: string;
    if (options.status) {
      settingsContent = await readSettingsFile(settingsPath).catch(() => '{}');
    } else {
      const checkedSettings = await readSettingsForUpdate(settingsPath, { beforeChanges: true });
      if (!checkedSettings.ok) {
        p.log.error(checkedSettings.error);
        process.exitCode = 1;
        return;
      }
      settingsContent = checkedSettings.text ?? '{}';
    }

    const limit = limitHere('memory');

    if (options.status) {
      if (limit !== null) p.log.info(limit);
      // D-FEATURES-NARROW-ONLY: Report the machine switch and hook count only where memory can run.
      const machine = await readMachineFeature(devflowDir, 'memory');
      const enabled = limit === null && machine.enabled;
      if (limit === null) {
        const count = countMemoryHooks(settingsContent);
        const total = Object.keys(MEMORY_HOOK_CONFIG).length;
        if (enabled && count === total) {
          p.log.info(`Working memory: ${color.green('enabled')} (${total}/${total} hooks)`);
        } else if (!enabled) {
          p.log.info(`Working memory: ${color.dim('disabled')}`);
        } else {
          p.log.info(
            `Working memory: ${color.yellow(`enabled, but ${count}/${total} hooks registered`)} — ` +
            `run ${color.cyan('devflow memory --enable')} to fix`,
          );
        }
        if (machine.damaged) {
          p.log.warn(damagedManifestWarning(devflowDir, 'The hooks save nothing for working memory.'));
        }
      }
      const settingsModule = loadSettingsModule();
      const narrowed = enabled ? narrowedSwitchLabel(settingsModule, { dir: process.cwd() }, 'memory') : null;
      if (narrowed !== null) p.log.info(`Effective here: ${color.yellow(narrowed)}`);
      // A paused memory area (git tracks files in the memory folder, or did not answer):
      // the fixed notice, from the checkout's toplevel, where the memory hooks work. The
      // current directory stands in outside a git work tree, as it does for the settings line.
      const paused = await memoryPauseReason((await getGitRoot()) ?? process.cwd());
      if (paused !== null) p.log.info(AREA_PAUSE_NOTICE.memory[paused]);
      const trackedWarning = personalConfigTrackedWarning(settingsModule, { dir: process.cwd() });
      if (trackedWarning !== null) p.log.warn(trackedWarning);
      return;
    }

    // --enable / --disable: the machine-wide switch, converged exactly as
    // `devflow init --memory / --no-memory` converges it (D-FEATURES-NARROW-ONLY).
    // The settings transform runs FIRST: it is the step that can reject its
    // input (malformed JSON), and the switch must not be recorded unless the
    // hooks that enact it can follow.
    const enabled = options.enable === true;
    if (enabled && limit !== null) {
      p.log.error(limit);
      process.exitCode = 1;
      return;
    }
    let converged: string;
    try {
      converged = convergeMemoryHooks(settingsContent, enabled, devflowDir);
    } catch (err) {
      p.log.error(`Could not update ${settingsPath}: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
      return;
    }

    const recorded = await writeMachineFeature(devflowDir, 'memory', enabled);
    if (!recorded.ok) {
      p.log.error(`Devflow is not installed on this machine — run ${color.cyan('devflow init')} first`);
      process.exitCode = 1;
      return;
    }

    if (converged !== settingsContent) {
      await writeSettingsFileAtomic(settingsPath, converged);
    }

    if (enabled) {
      p.log.success('Working memory enabled in every project (a repository can opt out)');
      p.note(
        'Preserves session context across /clear, restarts, and context\n' +
        'compaction. Clear your session at any point and resume right\n' +
        'where you left off.\n\n' +
        'Runs a background agent on session stop that consumes additional\n' +
        'tokens. Consider skipping if token usage is a concern.\n' +
        'Note limit: 8 KB (8,192 bytes). Use one worktree for each parallel session.\n' +
        `Needs Claude Code ${MEMORY_MIN_PERMISSION_VERSION} or newer.\n` +
        'Applies to every project.\n\n' +
        'Working memory does not fit a session that runs other sessions.',
        'Working Memory',
      );
      return;
    }

    // Drain the current project's queue, as init does. Outside a git project
    // there is no project queue to drain, and the switch itself still applies.
    const gitRoot = await getGitRoot();
    if (gitRoot) {
      const drain = await drainMemoryQueue(gitRoot);
      if (!drain.drained) p.log.warn(formatMemoryNotDrained(drain));
    }
    p.log.success('Working memory disabled in every project');
  });
