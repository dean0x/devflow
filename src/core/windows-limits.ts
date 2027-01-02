/**
 * The parts of devflow that do not work on Windows, and the one line that says so.
 *
 * D-WINDOWS-LIMITS: the Windows wizard omits these choices. An explicit request gets the same limit notice.
 * Routing needs a process check that is not available on Windows. The memory worker needs
 * a write rule for a staged path and does not accept Windows drive paths.
 * The knowledge helper needs file owner and mode checks. Agents can still read knowledge.
 * Devflow has no Windows managed settings path; init uses user settings instead.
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
