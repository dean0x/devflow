import { execFileSync } from 'node:child_process';
import * as path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
let packFilesCache: readonly string[] | undefined;

function hasPath(entry: unknown): entry is { path: string } {
  return typeof entry === 'object' && entry !== null && 'path' in entry && typeof entry.path === 'string';
}

/** File paths from the real tarball dry run, cached for all checks in one test file. */
export function getPackFiles(): readonly string[] {
  if (packFilesCache !== undefined) return packFilesCache;
  const raw = execFileSync('npm', ['pack', '--dry-run', '--offline', '--ignore-scripts', '--json'], {
    cwd: ROOT,
    timeout: 30_000,
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const parsed: unknown = JSON.parse(raw);
  const pack: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  if (typeof pack !== 'object' || pack === null || !('files' in pack) || !Array.isArray(pack.files)) {
    throw new Error('npm pack --dry-run --json did not report a file list');
  }
  const files: unknown[] = pack.files;
  if (!files.every(hasPath)) throw new Error('npm pack --dry-run --json reported an invalid file path');
  packFilesCache = files.map(file => file.path);
  return packFilesCache;
}
