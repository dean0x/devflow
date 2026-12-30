import { rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  devflowHookOwner,
  HOOKS_DIR_SUFFIX,
  hasHook,
  removeHooks,
  type Settings,
} from '../../targets/claude-code/hooks.js';
import { firstSymbolicLink } from '../../core/linked-path.js';

// ─── Dream worker hook cleanup ──────────────────────────────────────────────
//
// The spawn-dream-worker SessionStart hook belonged to the retired detached
// dream worker. Decisions processing runs as the directive-spawned Curate agent
// (session-start-context Section 2), which needs no hook registration of its
// own. remove/has exist for upgrade cleanup: init and uninstall strip any
// stale entry left in settings.json by a prior install.

const SPAWN_DREAM_WORKER_MARKER = 'spawn-dream-worker';

/**
 * D-EXACT-HOOK-OWNER: the dream-worker hook is devflow's only when its command
 * ends in `/scripts/hooks/run-hook spawn-dream-worker` (hooks.ts), under any
 * directory — the one form it was ever registered in.
 */
const isDreamHook = devflowHookOwner([SPAWN_DREAM_WORKER_MARKER]);

/**
 * Remove the spawn-dream-worker hook from settings JSON.
 * Idempotent — returns unchanged JSON if hook not present.
 * Removes the single hook, so the other hooks of its matcher group and every
 * other SessionStart group stay in place.
 */
export function removeDreamHook(settingsJson: string): string {
  const settings: Settings = JSON.parse(settingsJson);
  if (!removeHooks(settings, 'SessionStart', isDreamHook)) {
    return settingsJson;
  }
  return JSON.stringify(settings, null, 2) + '\n';
}

/**
 * Check if the spawn-dream-worker hook is present in settings JSON.
 * Accepts either a JSON string or a parsed Settings object.
 */
export function hasDreamHook(input: string | Settings): boolean {
  const settings: Settings = typeof input === 'string' ? JSON.parse(input) : input;
  return hasHook(settings, 'SessionStart', isDreamHook);
}

const RETIRED_HOOK_OWNERS = {
  UserPromptSubmit: devflowHookOwner(['capture-prompt', 'prompt-capture-memory', 'sidecar-dispatch', 'dream-dispatch', 'preamble', 'ambient-prompt'], [
    `${HOOKS_DIR_SUFFIX}ambient-prompt.sh`,
    `${HOOKS_DIR_SUFFIX}prompt-capture-memory.sh`,
  ]),
  Stop: devflowHookOwner(['capture-turn', 'memory-worker', 'stop-update-memory', 'stop-update-learning', 'sidecar-capture', 'dream-capture'], [
    `${HOOKS_DIR_SUFFIX}stop-update-memory.sh`,
  ]),
  PostToolUse: devflowHookOwner(['capture-question']),
  SessionStart: devflowHookOwner(['session-start-memory', 'session-start-orchestrator', 'session-start-classification'], [`${HOOKS_DIR_SUFFIX}session-start-memory.sh`]),
  PreCompact: devflowHookOwner(['pre-compact-memory'], [`${HOOKS_DIR_SUFFIX}pre-compact-memory.sh`]),
  SessionEnd: devflowHookOwner(['session-end-learning', 'session-end-decisions', 'session-end-knowledge-refresh', 'sidecar-evaluate', 'dream-evaluate']),
} as const;

/** Remove exact Devflow hook registrations. Keep other hooks in the same matcher. */
export function removeRetiredHooks(settingsJson: string): string {
  const settings: Settings = JSON.parse(settingsJson);
  let changed = false;
  for (const [event, ownsHook] of Object.entries(RETIRED_HOOK_OWNERS)) {
    if (removeHooks(settings, event, ownsHook)) changed = true;
  }
  return changed ? JSON.stringify(settings, null, 2) + '\n' : settingsJson;
}

/** Remove the exact files from the install scope the caller owns. */
export async function removeRetiredAmbientFiles(
  claudeDir: string,
  devflowDir: string,
  remove: (file: string) => Promise<unknown>,
): Promise<void> {
  const hooksDir = join(devflowDir, 'scripts', 'hooks');
  for (const file of [
    'preamble', 'session-start-orchestrator', 'ambient-prompt', 'ambient-prompt.sh',
    'session-start-classification', 'assets/orchestrator-charter.md', 'assets/implement-installed',
  ]) {
    await remove(join(hooksDir, file));
  }
  await remove(join(claudeDir, 'rules', 'devflow', 'commands.md'));
}

const LEGACY_HOOK_FILES = [
  'background-memory-update',
  'background-memory-update.sh',
  'stop-update-memory.sh',
  'session-start-memory.sh',
  'pre-compact-memory.sh',
  'ensure-memory-gitignore',
  'ensure-memory-gitignore.sh',
  'memory-worker',
  'memory-permission',
  'pre-compact-memory',
  'session-start-memory',
  'is-hex-sha',
  'session-end-kb-refresh',
  'background-kb-refresh',
  'lib/feature-kb.cjs',
  'background-learning',
  'prompt-capture-memory',
  'stop-update-memory',
  'stop-update-learning',
  'session-end-learning',
  'session-end-decisions',
  'session-end-knowledge-refresh',
  'background-knowledge-refresh',
  'eval-learning',
  'eval-reinforce',
  'dream-capture',
  'dream-dispatch',
  'dream-evaluate',
  'eval-helpers',
  'eval-decisions',
  'eval-curation',
  'dream-collect-tasks',
  'dream-recover',
  'lib/transcript-filter.cjs',
  'lib/dream-ops.cjs',
  'spawn-dream-worker',
  'background-dream-update',
  'dream-procedure.md',
  'lib/staleness.cjs',
  'dream-lock',
  'decisions-usage-scan.cjs',
  'learning-lock',
  'lib/learning-store.cjs',
  'capture-prompt',
  'capture-turn',
  'capture-question',
] as const;

/** Sweep exact hook scripts and libraries that the additive script copy leaves in place. */
export async function removeLegacyHookFiles(
  devflowDir: string,
  remove: (file: string) => Promise<unknown>,
): Promise<void> {
  const hooksDir = join(devflowDir, 'scripts', 'hooks');
  for (const file of LEGACY_HOOK_FILES) {
    await remove(join(hooksDir, file));
  }
  // The retired ambient files were the only ones in this folder. A folder with a user's file stays.
  const assets = join(hooksDir, 'assets');
  if (await firstSymbolicLink([devflowDir, join(devflowDir, 'scripts'), hooksDir, assets]).catch(() => assets) === null) {
    await rmdir(assets).catch(() => undefined);
  }
}
