/**
 * The parts of devflow that do not work on Windows, and the one line that says so.
 *
 * D-WINDOWS-LIMITS: `init` offers none of these parts on Windows, and a command that turns one on
 * prints its line and changes nothing.
 *   - routing: devflow stops a relay only when it can prove that the process is its own, and it has
 *     no such proof on Windows. A relay started there could not be stopped again.
 *   - memory: the background update may write one file, which a permission rule names, and that rule
 *     takes only a path that starts with `/` (`staged_path_safe` in the hook `memory-permission`).
 *   - knowledge: `knowledge-okf.cjs` proves the owner, the mode and the link state of each file that it
 *     reads or writes, and Node gives it none of them on Windows. An agent can still read a knowledge base.
 *   - managed: `getManagedSettingsPath` has no Windows path, so `installManagedSettings` returns false.
 * The session archive has its own check (`checkArchivePlatform`), and `devflow safe-delete` its own line.
 */
const WINDOWS_LIMITS = {
  routing: 'External model routing does not work on Windows. Routing stays off.',
  memory: 'Working memory does not work on Windows. Working memory stays off.',
  knowledge: 'The update of feature knowledge does not work on Windows. Feature knowledge stays off.',
  managed: 'Devflow managed settings do not work on Windows. Use user settings instead.',
} as const;

/** Why `part` can not run on this system, as one line for the user, or null when it can. */
export function limitHere(part: keyof typeof WINDOWS_LIMITS, platform: NodeJS.Platform = process.platform): string | null {
  return platform === 'win32' ? WINDOWS_LIMITS[part] : null;
}

export function useSystemProgramPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): void {
  if (platform !== 'win32') return;
  const name = 'NoDefaultCurrentDirectoryInExePath';
  const key = Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase()) ?? name;
  env[key] = '1';
}
