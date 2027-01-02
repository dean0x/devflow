import { execSync } from 'child_process';
import { accessSync, constants, statSync } from 'fs';
import { homedir } from 'os';
import * as path from 'path';

export type Platform = 'macos' | 'linux' | 'windows';
export type Shell = 'zsh' | 'bash' | 'fish' | 'powershell' | 'unknown';

/** The shells that Claude Code can run its Bash tool in. */
export type ClaudeCodeShell = 'zsh' | 'bash';

/** One startup file that gets the safe-delete function, and who reads it. */
export interface SafeDeleteTarget {
  readonly shell: Exclude<Shell, 'unknown'>;
  readonly profilePath: string;
  /** The user's own shell reads this file. */
  readonly terminal: boolean;
  /** Claude Code reads this file for its Bash tool. */
  readonly claudeCode: boolean;
}

export interface SafeDeleteInfo {
  command: string | null;
  installHint: string | null;
}

export function detectPlatform(): Platform {
  switch (process.platform) {
    case 'darwin': return 'macos';
    case 'win32': return 'windows';
    default: return 'linux';
  }
}

export function detectShell(): Shell {
  // PowerShell detection via PSModulePath (set in all PowerShell sessions)
  if (process.env.PSModulePath) {
    return 'powershell';
  }
  if (process.platform === 'win32') return 'unknown';

  const shellPath = process.env.SHELL;
  if (!shellPath) return 'unknown';

  const shellName = path.basename(shellPath);
  switch (shellName) {
    case 'zsh': return 'zsh';
    case 'bash': return 'bash';
    case 'fish': return 'fish';
    default: return 'unknown';
  }
}

/** Where Claude Code looks for a shell after PATH. */
const STANDARD_SHELL_DIRS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'];

function claudeCodeShellOf(shellPath: string | undefined): ClaudeCodeShell | null {
  const name = path.basename(shellPath ?? '');
  return name === 'zsh' || name === 'bash' ? name : null;
}

function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * D-SAFE-DELETE-CLAUDE-SHELL: The shell of the Claude Code Bash tool. It is zsh or
 * bash, whatever the login shell is: CLAUDE_CODE_SHELL, then $SHELL, then the first
 * zsh or bash on the machine (https://code.claude.com/docs/en/env-vars).
 *
 * Null on Windows: the Bash tool runs in Git Bash, which has no trash command, and
 * the PowerShell tool loads no profile.
 */
export function detectClaudeCodeShell(): ClaudeCodeShell | null {
  if (process.platform === 'win32') return null;

  const configured = process.env.CLAUDE_CODE_SHELL;
  if (configured && isExecutableFile(configured)) {
    const shell = claudeCodeShellOf(configured);
    if (shell) return shell;
  }

  const login = claudeCodeShellOf(process.env.SHELL);
  if (login) return login;

  const dirs = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), ...STANDARD_SHELL_DIRS];
  return (['zsh', 'bash'] as const).find(name => dirs.some(dir => isExecutableFile(path.join(dir, name)))) ?? null;
}

/**
 * The startup files that get the safe-delete function: the one of the user's own
 * shell first, then the one that Claude Code reads. One entry when both are the same.
 */
export function safeDeleteTargets(): SafeDeleteTarget[] {
  const own = detectShell();
  const claude = detectClaudeCodeShell();
  const targets: SafeDeleteTarget[] = [];
  for (const shell of new Set([own, claude])) {
    if (shell === null || shell === 'unknown') continue;
    const profilePath = getProfilePath(shell);
    if (profilePath === null) continue;
    targets.push({ shell, profilePath, terminal: shell === own, claudeCode: shell === claude });
  }
  return targets;
}

/** Every startup file that can hold the function, also from an earlier login shell. */
export function allProfilePaths(): string[] {
  const shells: readonly Shell[] = ['zsh', 'bash', 'fish', 'powershell'];
  return shells.map(getProfilePath).filter(profilePath => profilePath !== null);
}

export function getProfilePath(shell: Shell): string | null {
  const home = process.env.HOME || homedir();

  switch (shell) {
    case 'zsh':
      return path.join(home, '.zshrc');
    case 'bash':
      return path.join(home, '.bashrc');
    case 'fish':
      return path.join(home, '.config', 'fish', 'functions', 'rm.fish');
    case 'powershell': {
      // PowerShell profile path varies by platform
      if (process.platform === 'win32') {
        const docs = process.env.USERPROFILE
          ? path.join(process.env.USERPROFILE, 'Documents')
          : path.join(home, 'Documents');
        return path.join(docs, 'PowerShell', 'Microsoft.PowerShell_profile.ps1');
      }
      return path.join(home, '.config', 'powershell', 'Microsoft.PowerShell_profile.ps1');
    }
    case 'unknown':
      return null;
  }
}

export function getSafeDeleteInfo(platform: Platform): SafeDeleteInfo {
  switch (platform) {
    case 'macos':
      return {
        command: 'trash',
        installHint: 'brew install trash-cli',
      };
    case 'linux':
      return {
        command: 'trash-put',
        installHint: 'sudo apt install trash-cli  # or: npm install -g trash-cli',
      };
    case 'windows':
      return {
        command: null,
        installHint: null,
      };
  }
}

export function hasSafeDelete(platform: Platform): boolean {
  if (platform === 'windows') return true; // Windows has recycle bin via .NET
  const info = getSafeDeleteInfo(platform);
  if (!info.command) return false;
  try {
    execSync(`which ${info.command}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
