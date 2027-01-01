import * as fs from 'node:fs';
import { dirname, isAbsolute, normalize } from 'node:path';

export interface OwnFilePolicy {
  readonly maxBytes: number;
  readonly mode: 'exact-0600' | 'private' | 'any';
}

export type OwnFileRead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'rejected'; readonly reason: 'link' | 'not-file' | 'owner' | 'mode' | 'size' | 'platform' | 'io' }
  | { readonly kind: 'ok'; readonly bytes: Buffer; readonly identity: Pick<fs.Stats, 'dev' | 'ino' | 'size' | 'mtimeMs'> };

type PathStat = Pick<fs.Stats, 'uid' | 'mode' | 'isFile' | 'isDirectory'>;
export interface TrustedPathDeps {
  readonly lstat?: (path: string) => PathStat;
}

/**
 * True on a system where Node reports no owner and no permission bits for a file.
 *
 * D-WINDOWS-FILE-TRUST: on Windows, `stat` gives uid 0 and a mode made from the read-only flag, so
 * neither proves anything. The access list that a folder takes from the user profile protects the
 * files there. The link, type and identity checks stay on every system.
 */
export const HAS_NO_FILE_OWNER = process.platform === 'win32';

/** @D-OWN-FILE-READ Prove the opened entry before a bounded read. Never follow a final link. */
export function readOwnFileSync(file: string, policy: OwnFilePolicy): OwnFileRead {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const uid = process.getuid?.();
  if (!HAS_NO_FILE_OWNER && (uid === undefined || !O_NOFOLLOW || !O_NONBLOCK)) return { kind: 'rejected', reason: 'platform' };
  if (!Number.isSafeInteger(policy.maxBytes) || policy.maxBytes < 0) return { kind: 'rejected', reason: 'size' };

  let fd: number;
  let named: fs.Stats | null = null;
  try {
    // Windows has no O_NOFOLLOW: the entry with the name must be the file that opens.
    if (HAS_NO_FILE_OWNER) {
      named = fs.lstatSync(file);
      if (named.isSymbolicLink()) return { kind: 'rejected', reason: 'link' };
    }
    fd = fs.openSync(file, HAS_NO_FILE_OWNER ? O_RDONLY : O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'rejected', reason: code === 'ELOOP' ? 'link' : 'io' };
  }

  try {
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return { kind: 'rejected', reason: 'not-file' };
      if (named !== null && (named.dev !== stat.dev || named.ino !== stat.ino)) return { kind: 'rejected', reason: 'link' };
      if (!HAS_NO_FILE_OWNER && stat.uid !== uid) return { kind: 'rejected', reason: 'owner' };
      if (!HAS_NO_FILE_OWNER && ((policy.mode === 'exact-0600' && (stat.mode & 0o777) !== 0o600) ||
          (policy.mode === 'private' && (stat.mode & 0o077) !== 0))) return { kind: 'rejected', reason: 'mode' };
      if (stat.size > policy.maxBytes) return { kind: 'rejected', reason: 'size' };

      // The extra byte detects growth after fstat.
      const bytes = Buffer.alloc(policy.maxBytes + 1);
      let length = 0;
      for (let pass = 0; pass < bytes.length; pass++) {
        const count = fs.readSync(fd, bytes, length, bytes.length - length, length);
        if (count === 0) break;
        length += count;
        if (length > policy.maxBytes) return { kind: 'rejected', reason: 'size' };
      }
      const { dev, ino, size, mtimeMs } = stat;
      return { kind: 'ok', bytes: bytes.subarray(0, length), identity: { dev, ino, size, mtimeMs } };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { kind: 'rejected', reason: 'io' };
  }
}

/** @D-TRUSTED-PATH Refuse unchecked paths. Each listed entry must be a trusted file or folder. */
export function checkTrustedPath(file: string, dirs: Iterable<string> | null, deps: TrustedPathDeps = {}): boolean {
  const uid = process.getuid?.();
  if (uid === undefined || dirs === null) return false;
  const lstat = deps.lstat ?? fs.lstatSync;
  const isTrusted = (stat: PathStat): boolean => (stat.uid === uid || stat.uid === 0) && (stat.mode & 0o022) === 0;
  try {
    for (const dir of dirs) {
      const stat = lstat(dir);
      if (!stat.isDirectory() || !isTrusted(stat)) return false;
    }
    const stat = lstat(file);
    return stat.isFile() && isTrusted(stat);
  } catch {
    return false;
  }
}

/** @D-TRUSTED-PATH Return every ancestor through the root, or null if the proof would be incomplete. */
export function ancestorDirs(file: string): readonly string[] | null {
  if (!isAbsolute(file) || normalize(file) !== file) return null;
  const dirs: string[] = [];
  let dir = dirname(file);
  for (let pass = 0; pass < 64; pass++) {
    dirs.push(dir);
    const parent = dirname(dir);
    if (parent === dir) return dirs;
    dir = parent;
  }
  return null;
}
