/**
 * Shared hook types and hook-ownership helpers for Claude Code settings.json.
 * Used by every module that registers or removes a devflow hook (ambient.ts,
 * capture.ts, memory.ts, context.ts, proxy.ts, legacy-hooks.ts).
 *
 * The HUD uses the same command ownership check.
 */
import * as path from 'path';
import { getDevFlowDirectory } from './claude-paths.js';

export interface HookEntry {
  type: string;
  command: string;
  timeout?: number;
}

export interface HookMatcher {
  /** Tool-name filter for PostToolUse/PreToolUse hooks (e.g. "AskUserQuestion"). Absent = matches all. */
  matcher?: string;
  hooks: HookEntry[];
}

export interface Settings {
  hooks?: Record<string, HookMatcher[]>;
  [key: string]: unknown;
}

/** A predicate over one hook entry of a matcher group. */
export type HookPredicate = (hook: HookEntry) => boolean;

/** The directory, relative to a devflow root, that holds every hook devflow registers. */
export const HOOKS_DIR_SUFFIX = '/scripts/hooks/';

/** The command ending devflow writes for a `run-hook <marker>` hook. */
export function runHookSuffix(marker: string): string {
  return `${HOOKS_DIR_SUFFIX}run-hook ${marker}`;
}

/**
 * The settings.json command that runs one of devflow's shell scripts.
 *
 * D-WINDOWS-SCRIPT-COMMAND: on Windows, Claude Code gives a command to Git Bash. Git Bash reads a
 * backslash as an escape, splits a path at a space, and starts only a file that begins with `#!`.
 * So the command there names `bash` and holds the path with slashes, in double quotes.
 */
export function scriptCommand(script: string, args = '', platform: NodeJS.Platform = process.platform): string {
  const tail = args === '' ? '' : ` ${args}`;
  if (platform !== 'win32') return `${script}${tail}`;
  return `bash "${script.replaceAll('\\', '/').replace(/[\\"$`]/g, '\\$&')}"${tail}`;
}

/**
 * A hook or status line command as `<path> <args>` with slashes, without the wrapper of {@link scriptCommand}.
 * Devflow writes the wrapper only on Windows, so a command with one is the user's own on other systems.
 */
export function normalizeScriptCommand(command: string, platform: NodeJS.Platform = process.platform): string {
  const bare = platform === 'win32' ? command.trim().replace(/^bash "([^"]*)"/, '$1') : command.trim();
  return bare.replace(/\\/g, '/');
}

/** The command devflow registers for the `run-hook <marker>` hook under `devflowDir`. */
export function runHookCommand(devflowDir: string, marker: string): string {
  return scriptCommand(path.join(devflowDir, 'scripts', 'hooks', 'run-hook'), marker);
}

/**
 * Quoted Windows commands need exact arguments and a script path under this install or a prior `.devflow` root.
 * Older command forms keep their suffix match so uninstall can remove old installs.
 */
export function matchesScriptCommand(
  command: unknown, suffixes: readonly string[], platform = process.platform, devflowDir?: string,
): boolean {
  if (typeof command !== 'string') return false;
  const text = command.trim();
  if (platform === 'win32' && text.startsWith('bash "')) {
    const quoted = /^bash "((?:\\.|[^"\\$`])*)"/.exec(text);
    if (quoted === null) return false;
    const file = quoted[1].replace(/\\(["$`])/g, '$1').replaceAll('\\', '/').toLowerCase();
    const folder = (devflowDir ?? getDevFlowDirectory()).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    const parts = file.split('/');
    if (parts.includes('..')) return false;
    const priorRoot = path.win32.isAbsolute(file) && parts.filter(part => part === '.devflow').length === 1;
    const args = text.slice(quoted[0].length);
    return suffixes.some(suffix => {
      const [script] = suffix.split(' ', 1);
      const relative = script.replace(/^\/\.devflow(?=\/scripts\/)/, '').toLowerCase();
      return args === suffix.slice(script.length) &&
        (file === `${folder}${relative}` || (priorRoot && file.endsWith(`/.devflow${relative}`)));
    });
  }
  const bare = normalizeScriptCommand(text, platform);
  return suffixes.some(suffix => bare.endsWith(suffix));
}

export function endsWithAny(suffixes: readonly string[], platform = process.platform, devflowDir?: string): HookPredicate {
  return hook => matchesScriptCommand(hook.command, suffixes, platform, devflowDir);
}

/**
 * The ownership predicate for devflow's `run-hook <marker>` hooks.
 *
 * D-EXACT-HOOK-OWNER: a hook is devflow's when its command ENDS in
 * `/scripts/hooks/run-hook <marker>` for one of `markers`, or in one of the
 * module's named `legacySuffixes` (such as `/scripts/hooks/session-start-memory.sh`).
 * The quoted Windows form uses the path and argument checks above. A command is never
 * devflow's because it merely CONTAINS a marker word: a user's `~/bin/memory-worker`,
 * `echo capture-turn` or `/opt/tools/run-hook preamble` is theirs
 * (remove only what devflow can prove it wrote). Removal goes through `removeHooks`,
 * one hook at a time. Every hook module builds its predicates here;
 * D-AMBIENT-EXACT-HOOK is the ambient instance of this rule.
 */
export function devflowHookOwner(
  markers: readonly string[],
  legacySuffixes: readonly string[] = [],
  platform = process.platform,
  devflowDir?: string,
): HookPredicate {
  return endsWithAny([...markers.map(runHookSuffix), ...legacySuffixes], platform, devflowDir);
}

/** A matcher group's hooks, or an empty list for a hand-edited group of another shape. */
export function hooksOf(matcher: HookMatcher): readonly HookEntry[] {
  return Array.isArray(matcher?.hooks) ? matcher.hooks : [];
}

/**
 * Remove every hook matching `shouldRemove` from one event's matcher groups.
 * Mutates `settings` (callers pass their own parsed copy). Returns true if any hook
 * was removed.
 *
 * D-EXACT-HOOK-OWNER: removal is per HOOK, not per matcher group — a group keeps
 * the user's sibling hooks, in their order, and is dropped only when nothing is left
 * in it. A group whose `hooks` is not an array is kept as is. Empty event arrays and
 * an empty `hooks` object are cleaned up.
 */
export function removeHooks(
  settings: Settings,
  eventName: string,
  shouldRemove: HookPredicate,
): boolean {
  const matchers = settings.hooks?.[eventName];
  if (!settings.hooks || !Array.isArray(matchers)) return false;

  let removed = false;
  const kept: HookMatcher[] = [];
  for (const matcher of matchers) {
    const hooks = hooksOf(matcher);
    const remaining = hooks.filter((hook) => !shouldRemove(hook));
    if (remaining.length === hooks.length) {
      kept.push(matcher);
      continue;
    }
    removed = true;
    if (remaining.length > 0) kept.push({ ...matcher, hooks: remaining });
  }
  if (!removed) return false;

  if (kept.length === 0) {
    delete settings.hooks[eventName];
  } else {
    settings.hooks[eventName] = kept;
  }
  if (Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }
  return true;
}

/** Whether any hook registered for `eventName` matches `isOurs`. */
export function hasHook(settings: Settings, eventName: string, isOurs: HookPredicate): boolean {
  const matchers = settings.hooks?.[eventName];
  return Array.isArray(matchers) && matchers.some((m) => hooksOf(m).some(isOurs));
}

/**
 * Append `entry` as a new matcher group for `eventName` unless a hook matching
 * `isOurs` is already registered there. Mutates `settings`. Returns true when the
 * entry was added.
 */
export function ensureHook(settings: Settings, eventName: string, isOurs: HookPredicate, entry: HookMatcher): boolean {
  if (hasHook(settings, eventName, isOurs)) {
    return false;
  }
  settings.hooks ??= {};
  settings.hooks[eventName] ??= [];
  settings.hooks[eventName].push(entry);
  return true;
}
