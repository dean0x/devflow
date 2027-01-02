import { promises as fs } from 'fs';
import * as path from 'path';
import type { SafeDeleteTarget, Shell } from './safe-delete.js';

const START_MARKER = '# >>> Devflow safe-delete >>>';
const END_MARKER = '# <<< Devflow safe-delete <<<';

/** Change only the version of the block that needs an upgrade. */
export function safeDeleteBlockVersion(shell: Shell, platform: NodeJS.Platform): number {
  return shell === 'powershell' && platform === 'win32' ? 4 : 3;
}

/** The safe-delete block in a startup file, compared with the one this CLI writes. */
export type SafeDeleteState = 'current' | 'outdated' | 'missing' | 'unreadable';

/** What a setup did to one startup file. */
export type ProfileChange = SafeDeleteTarget & (
  | { readonly kind: 'installed' | 'upgraded' | 'current' }
  | { readonly kind: 'failed'; readonly reason: string }
);

/** What a removal did to one startup file that holds the block. */
export type ProfileRemoval =
  | { readonly kind: 'removed'; readonly profilePath: string }
  | { readonly kind: 'failed'; readonly profilePath: string; readonly reason: string };

/**
 * Generate the safe-delete shell function block with markers.
 * Returns null for unsupported shells.
 */
export function generateSafeDeleteBlock(
  shell: Shell,
  platform: NodeJS.Platform,
  trashCommand: string | null,
): string | null {
  if (shell === 'unknown') return null;
  const versionLine = `# v${safeDeleteBlockVersion(shell, platform)}`;

  if (shell === 'bash' || shell === 'zsh') {
    const cmd = trashCommand ?? 'trash';
    // The `function` keyword: a user alias for `rm` breaks the parse of `rm() {`.
    return [
      START_MARKER,
      versionLine,
      `function rm {`,
      `  local files=()`,
      `  for arg in "$@"; do`,
      `    [[ "$arg" =~ ^- ]] || files+=("$arg")`,
      `  done`,
      `  local existing=()`,
      `  for f in "\${files[@]}"; do`,
      `    [ -e "$f" ] || [ -L "$f" ] && existing+=("$f")`,
      `  done`,
      `  if (( \${#existing[@]} > 0 )); then`,
      `    ${cmd} "\${existing[@]}"`,
      `  fi`,
      `}`,
      `function command {`,
      `  if [[ "$1" == "rm" ]]; then`,
      `    shift; rm "$@"`,
      `  else`,
      `    builtin command "$@"`,
      `  fi`,
      `}`,
      END_MARKER,
    ].join('\n');
  }

  if (shell === 'fish') {
    const cmd = trashCommand ?? 'trash';
    return [
      START_MARKER,
      versionLine,
      `function rm --description "Safe delete via trash"`,
      `  set -l files`,
      `  for arg in $argv`,
      `    if not string match -q -- '-*' $arg`,
      `      set files $files $arg`,
      `    end`,
      `  end`,
      `  set -l existing`,
      `  for f in $files`,
      `    if test -e $f; or test -L $f`,
      `      set existing $existing $f`,
      `    end`,
      `  end`,
      `  if test (count $existing) -gt 0`,
      `    ${cmd} $existing`,
      `  end`,
      `end`,
      END_MARKER,
    ].join('\n');
  }

  if (shell === 'powershell') {
    if (platform === 'win32') {
      return [
        START_MARKER,
        versionLine,
        `if (Get-Alias rm -ErrorAction SilentlyContinue) {`,
        `  Remove-Alias rm -Force -Scope Global`,
        `}`,
        `function rm {`,
        `  $files = foreach ($arg in $args) {`,
        `    if ($arg -in @('-r', '-f', '-rf', '-fr', '-Recurse', '-Force')) { continue }`,
        `    if ($arg -like '-*') {`,
        `      Write-Warning "safe-delete: unsupported option $arg"`,
        `      return`,
        `    }`,
        `    $arg`,
        `  }`,
        `  if (-not $files) { return }`,
        `  Add-Type -AssemblyName Microsoft.VisualBasic`,
        `  foreach ($f in $files) {`,
        `    $resolved = Resolve-Path -LiteralPath $f -ErrorAction SilentlyContinue`,
        `    if (-not $resolved -and $f -match '[*?]') {`,
        `      $resolved = Resolve-Path -Path $f -ErrorAction SilentlyContinue`,
        `    }`,
        `    foreach ($entry in $resolved) {`,
        `      if ($entry.Provider.Name -ne 'FileSystem') { continue }`,
        `      $p = $entry.ProviderPath`,
        `      if (Test-Path -LiteralPath $p -PathType Container) {`,
        `        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(`,
        `          $p, 'OnlyErrorDialogs', 'SendToRecycleBin')`,
        `      } else {`,
        `        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(`,
        `          $p, 'OnlyErrorDialogs', 'SendToRecycleBin')`,
        `      }`,
        `    }`,
        `  }`,
        `}`,
        END_MARKER,
      ].join('\n');
    }
    // macOS/Linux PowerShell
    const cmd = trashCommand ?? 'trash';
    return [
      START_MARKER,
      versionLine,
      `if (Get-Alias rm -ErrorAction SilentlyContinue) {`,
      `  Remove-Alias rm -Force -Scope Global`,
      `}`,
      `function rm {`,
      `  $files = $args | Where-Object { $_ -notlike '-*' }`,
      `  $existing = $files | Where-Object { Test-Path $_ }`,
      `  if ($existing) { & ${cmd} @existing }`,
      `}`,
      END_MARKER,
    ].join('\n');
  }

  return null;
}

/**
 * Check if the safe-delete block is already installed in a profile file.
 */
export async function isAlreadyInstalled(profilePath: string): Promise<boolean> {
  try {
    const content = await fs.readFile(profilePath, 'utf-8');
    return content.includes(START_MARKER) && content.includes(END_MARKER);
  } catch {
    return false;
  }
}

/**
 * Add the safe-delete block to a profile file, by default at its end.
 * Creates parent directories and the file if they don't exist.
 * Throws, and changes nothing, if the file exists but cannot be read.
 */
export async function installToProfile(
  profilePath: string,
  block: string,
  place: 'start' | 'end' = 'end',
): Promise<void> {
  await fs.mkdir(path.dirname(profilePath), { recursive: true });

  let existing: Buffer = Buffer.alloc(0);
  try {
    existing = await fs.readFile(profilePath);
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }

  if (place === 'start') {
    const separator = existing.length > 0 ? '\n' : '';
    await fs.writeFile(profilePath, Buffer.concat([Buffer.from(block + '\n' + separator), existing]));
    return;
  }

  let separator = '';
  if (existing.length > 0) separator = existing.at(-1) === 0x0a ? '\n' : '\n\n';
  await fs.appendFile(profilePath, separator + block + '\n');
}

/** Only PowerShell can have an active safe-delete profile on Windows. */
export async function readSafeDeleteState(profilePath: string, shell: Shell = 'powershell'): Promise<SafeDeleteState> {
  try {
    await fs.readFile(profilePath);
  } catch (error) {
    return isMissingFile(error) ? 'missing' : 'unreadable';
  }
  const version = await getInstalledVersion(profilePath);
  if (version === 0) return 'missing';
  // A block with no end line needs work too, whatever its version is.
  const complete = await isAlreadyInstalled(profilePath);
  return complete && version === safeDeleteBlockVersion(shell, process.platform) ? 'current' : 'outdated';
}

function isMissingFile(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** One state for all startup files. 'outdated' means that some of them need work. */
export function combineSafeDeleteStates(states: readonly SafeDeleteState[]): SafeDeleteState {
  if (states.every(state => state === 'missing' || state === 'unreadable')) return 'missing';
  return states.every(state => state === 'current') ? 'current' : 'outdated';
}

/**
 * Install or upgrade the block in each target. A file that cannot be changed is
 * reported, and does not stop the others.
 */
export async function setUpSafeDelete(
  targets: readonly SafeDeleteTarget[],
  trashCommand: string | null,
): Promise<ProfileChange[]> {
  const changes: ProfileChange[] = [];
  for (const target of targets) {
    changes.push(await setUpProfile(target, trashCommand));
  }
  return changes;
}

async function setUpProfile(target: SafeDeleteTarget, trashCommand: string | null): Promise<ProfileChange> {
  const { shell, profilePath } = target;
  const block = generateSafeDeleteBlock(shell, process.platform, trashCommand);
  if (block === null) return { ...target, kind: 'failed', reason: `no safe-delete function for ${shell}` };

  try {
    const state = await readSafeDeleteState(profilePath, shell);
    if (state === 'current') return { ...target, kind: 'current' };
    if (state === 'outdated' && !await removeFromProfile(profilePath)) {
      return { ...target, kind: 'failed', reason: 'the safe-delete block in it has no end line' };
    }
    // Debian and Ubuntu start ~/.bashrc with a return for a non-interactive shell, and
    // Claude Code uses such a shell. Only a block above that line reaches it.
    await installToProfile(profilePath, block, shell === 'bash' || shell === 'zsh' ? 'start' : 'end');
    return { ...target, kind: state === 'outdated' ? 'upgraded' : 'installed' };
  } catch (error) {
    return { ...target, kind: 'failed', reason: reasonOf(error) };
  }
}

/** Remove the block from each file that holds it. Files without the block give no entry. */
export async function removeSafeDelete(profilePaths: readonly string[]): Promise<ProfileRemoval[]> {
  const removals: ProfileRemoval[] = [];
  for (const profilePath of profilePaths) {
    try {
      if (await removeFromProfile(profilePath)) removals.push({ kind: 'removed', profilePath });
    } catch (error) {
      removals.push({ kind: 'failed', profilePath, reason: reasonOf(error) });
    }
  }
  return removals;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Extract the installed safe-delete block version from a profile file.
 * Returns 0 (not installed), 1 (legacy block without version stamp), or N (versioned block).
 */
export async function getInstalledVersion(profilePath: string): Promise<number> {
  try {
    const content = await fs.readFile(profilePath, 'utf-8');
    const startIdx = content.indexOf(START_MARKER);
    if (startIdx === -1) return 0;
    const afterMarker = content.slice(startIdx + START_MARKER.length);
    const match = afterMarker.match(/^\n# v(\d+)/);
    return match ? parseInt(match[1], 10) : 1;
  } catch {
    return 0;
  }
}

/**
 * Remove the safe-delete block from a profile file.
 * Returns true if the block was found and removed, false otherwise.
 * Throws, and changes nothing, if the file exists but cannot be read or written.
 * Deletes the file if it becomes empty. A link stays, and its target becomes empty.
 */
export async function removeFromProfile(profilePath: string): Promise<boolean> {
  let content: string;
  try {
    // Map each byte to one code unit. The markers and line breaks use ASCII.
    content = await fs.readFile(profilePath, 'latin1');
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }

  const lines = content.split('\n');
  const start = lines.findIndex(line => line === START_MARKER || line === `${START_MARKER}\r`);
  if (start === -1) return false;
  const end = lines.findIndex((line, index) => index > start && (line === END_MARKER || line === `${END_MARKER}\r`));
  if (end === -1) return false;

  // Remove only blank lines next to the block. Keep CR and spaces on user lines.
  const blank = /^[\t ]*\r?$/;
  let before = start;
  while (before > 0 && blank.test(lines[before - 1])) before--;
  let after = end + 1;
  while (after < lines.length && blank.test(lines[after])) after++;

  if (before === 0 && after === lines.length) {
    const isLink = (await fs.lstat(profilePath)).isSymbolicLink();
    await (isLink ? fs.writeFile(profilePath, '') : fs.unlink(profilePath));
  } else {
    const prefix = before === 0 ? '' : lines.slice(0, before).join('\n') + '\n';
    await fs.writeFile(profilePath, prefix + lines.slice(after).join('\n'), 'latin1');
  }

  return true;
}
