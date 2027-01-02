import { constants, promises as fs } from 'fs';
import * as path from 'path';
import { writeFileAtomicExclusive } from './fs-atomic.js';
import { readRegularFileBytes } from './read-file-bytes.js';
import type { SafeDeleteTarget, Shell } from './safe-delete.js';

const START_MARKER = '# >>> Devflow safe-delete >>>';
const END_MARKER = '# <<< Devflow safe-delete <<<';
const MAX_PROFILE_BYTES = 16 * 1024 * 1024;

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
  return (await readProfileBlock(profilePath))?.withoutBlock !== undefined;
}

interface Profile {
  readonly file: string;
  readonly content: string;
  readonly metadata?: { readonly mode: number; readonly uid: number; readonly gid: number };
}

async function readProfile(profilePath: string): Promise<Profile> {
  let file = profilePath;
  for (let links = 0; links <= 40; links++) {
    const stat = await fs.lstat(file).catch((error: unknown) => {
      if (!isMissingFile(error)) throw error;
      return undefined;
    });
    if (stat === undefined) return { file, content: '' };
    if (!stat.isSymbolicLink()) {
      if (!stat.isFile()) throw new Error('not a regular file');
      const result = await readRegularFileBytes(file, MAX_PROFILE_BYTES);
      if (!result.ok) throw new Error(result.code === 'EFBIG' ? 'profile exceeds 16 MiB' : `cannot read profile (${result.code})`);
      // Map each byte to one code unit. The markers and line breaks use ASCII.
      return { file, content: result.bytes.toString('latin1'), metadata: { mode: stat.mode & 0o7777, uid: stat.uid, gid: stat.gid } };
    }
    file = await fs.realpath(file).catch(async (error: unknown) => {
      if (!isMissingFile(error)) throw error;
      return path.resolve(await fs.realpath(path.dirname(file)), await fs.readlink(file));
    });
  }
  throw new Error('too many symbolic links');
}

async function writeProfile(profilePath: string, profile: Profile, content: string): Promise<void> {
  const { metadata } = profile;
  // Devflow could not read a larger file again to remove the block. Each code unit is one byte.
  if (content.length > MAX_PROFILE_BYTES) throw new Error('profile exceeds 16 MiB');
  if (metadata === undefined) await fs.mkdir(path.dirname(profilePath), { recursive: true });
  // A rename needs directory access, but must not override a read-only profile.
  else await fs.access(profile.file, constants.W_OK);
  const mode = metadata === undefined ? undefined : { exactMode: metadata.mode, owner: metadata };
  await writeFileAtomicExclusive(profile.file, Buffer.from(content, 'latin1'), mode);
}

function addBlock(content: string, block: string, place: 'start' | 'end'): string {
  const encoded = Buffer.from(block, 'utf8').toString('latin1');
  if (place === 'start') return `${encoded}\n${content}`;
  const separator = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
  return `${content}${separator}${encoded}\n`;
}

interface StoredBlock {
  readonly version: number;
  readonly withoutBlock?: string;
}

function findBlock(content: string): StoredBlock | undefined {
  const lines = content.split('\n');
  const isMarker = (line: string, marker: string) => line === marker || line === `${marker}\r`;
  const start = lines.findIndex(line => isMarker(line, START_MARKER));
  if (start === -1) return undefined;
  const version = Number(/^# v(\d+)\r?$/.exec(lines[start + 1] ?? '')?.[1] ?? 1);
  const end = lines.findIndex((line, index) => index > start &&
    (isMarker(line, END_MARKER) || isMarker(line, START_MARKER)));
  if (end === -1 || isMarker(lines[end], START_MARKER)) return { version };
  const prefix = start === 0 ? '' : `${lines.slice(0, start).join('\n')}\n`;
  return { version, withoutBlock: prefix + lines.slice(end + 1).join('\n') };
}

async function readProfileBlock(profilePath: string): Promise<StoredBlock | undefined> {
  try {
    return findBlock((await readProfile(profilePath)).content);
  } catch {
    return undefined;
  }
}

/** Only PowerShell can have an active safe-delete profile on Windows. */
export async function readSafeDeleteState(profilePath: string, shell: Shell = 'powershell'): Promise<SafeDeleteState> {
  try {
    const block = findBlock((await readProfile(profilePath)).content);
    if (block === undefined) return 'missing';
    return block.withoutBlock !== undefined && block.version === safeDeleteBlockVersion(shell, process.platform)
      ? 'current' : 'outdated';
  } catch {
    return 'unreadable';
  }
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
  action: 'install' | 'upgrade' = 'install',
): Promise<ProfileChange[]> {
  const changes: ProfileChange[] = [];
  for (const target of targets) {
    const change = await setUpProfile(target, trashCommand, action);
    if (change !== null) changes.push(change);
  }
  return changes;
}

async function setUpProfile(
  target: SafeDeleteTarget, trashCommand: string | null, action: 'install' | 'upgrade',
): Promise<ProfileChange | null> {
  const { shell, profilePath } = target;
  const block = generateSafeDeleteBlock(shell, process.platform, trashCommand);
  if (block === null) return { ...target, kind: 'failed', reason: `no safe-delete function for ${shell}` };

  try {
    const profile = await readProfile(profilePath);
    const old = findBlock(profile.content);
    if (old === undefined && action === 'upgrade') return null;
    if (old !== undefined && old.withoutBlock === undefined) {
      return { ...target, kind: 'failed', reason: 'the safe-delete block in it has no end line' };
    }
    if (old?.version === safeDeleteBlockVersion(shell, process.platform)) return { ...target, kind: 'current' };
    // Put the block before any early return in a non-interactive shell.
    const place = shell === 'bash' || shell === 'zsh' ? 'start' : 'end';
    await writeProfile(profilePath, profile, addBlock(old?.withoutBlock ?? profile.content, block, place));
    return { ...target, kind: old === undefined ? 'installed' : 'upgraded' };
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
 * Remove the safe-delete block from a profile file.
 * Returns true if the block was found and removed, false otherwise.
 * Throws, and changes nothing, if the file exists but cannot be read or written.
 * Deletes the file if it becomes empty. A link stays, and its target becomes empty.
 */
export async function removeFromProfile(profilePath: string): Promise<boolean> {
  const profile = await readProfile(profilePath);
  const block = findBlock(profile.content);
  if (block === undefined) return false;
  if (block.withoutBlock === undefined) throw new Error('the safe-delete block in it has no end line');
  if (block.withoutBlock === '' && profile.file === profilePath) await fs.unlink(profilePath);
  else await writeProfile(profilePath, profile, block.withoutBlock);
  return true;
}
