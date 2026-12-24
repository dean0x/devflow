import { promises as fs } from 'fs';
import * as path from 'path';
import type { Shell } from './safe-delete.js';

const START_MARKER = '# >>> Devflow safe-delete >>>';
const END_MARKER = '# <<< Devflow safe-delete <<<';

/** Bump this when the safe-delete block changes. */
export const SAFE_DELETE_BLOCK_VERSION = 2;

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

  if (shell === 'bash' || shell === 'zsh') {
    const cmd = trashCommand ?? 'trash';
    return [
      START_MARKER,
      `# v${SAFE_DELETE_BLOCK_VERSION}`,
      `rm() {`,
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
      `command() {`,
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
      `# v${SAFE_DELETE_BLOCK_VERSION}`,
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
        `# v${SAFE_DELETE_BLOCK_VERSION}`,
        `if (Get-Alias rm -ErrorAction SilentlyContinue) {`,
        `  Remove-Alias rm -Force -Scope Global`,
        `}`,
        `function rm {`,
        `  $files = $args | Where-Object { $_ -notlike '-*' }`,
        `  if ($files) {`,
        `    Add-Type -AssemblyName Microsoft.VisualBasic`,
        `    foreach ($f in $files) {`,
        `      $p = Resolve-Path $f -ErrorAction SilentlyContinue`,
        `      if ($p) {`,
        `        if (Test-Path $p -PathType Container) {`,
        `          [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(`,
        `            $p, 'OnlyErrorDialogs', 'SendToRecycleBin')`,
        `        } else {`,
        `          [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(`,
        `            $p, 'OnlyErrorDialogs', 'SendToRecycleBin')`,
        `        }`,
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
      `# v${SAFE_DELETE_BLOCK_VERSION}`,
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
 * Append the safe-delete block to a profile file.
 * Creates parent directories and the file if they don't exist.
 */
export async function installToProfile(profilePath: string, block: string): Promise<void> {
  await fs.mkdir(path.dirname(profilePath), { recursive: true });

  let existing: Buffer = Buffer.alloc(0);
  try {
    existing = await fs.readFile(profilePath);
  } catch {
    // Create the file if it does not exist.
  }

  let separator = '';
  if (existing.length > 0) separator = existing.at(-1) === 0x0a ? '\n' : '\n\n';
  await fs.writeFile(profilePath, Buffer.concat([existing, Buffer.from(separator + block + '\n')]));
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
 * For fish function files, deletes the file if it becomes empty.
 */
export async function removeFromProfile(profilePath: string): Promise<boolean> {
  let content: string;
  try {
    // Map each byte to one code unit. The markers and line breaks use ASCII.
    content = await fs.readFile(profilePath, 'latin1');
  } catch {
    return false;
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
    await fs.unlink(profilePath);
  } else {
    const prefix = before === 0 ? '' : lines.slice(0, before).join('\n') + '\n';
    await fs.writeFile(profilePath, prefix + lines.slice(after).join('\n'), 'latin1');
  }

  return true;
}
