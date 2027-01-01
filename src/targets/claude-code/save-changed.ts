import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import { isContainedIn } from '../../core/paths.js';
import { readRegularFileBytes } from '../../core/read-file-bytes.js';
import { MAX_INSTALL_COPY_BYTES, MAX_INSTALL_FILE_BYTES } from './install-backup.js';
import { fileFailure, hashBytes, type FileFailure } from './packaged-hashes.js';

const MAX_PATHS = 100_000;
const MAX_PARTS = 32;
const INSTALL_PARENTS: ReadonlySet<string> = new Set(['agents', 'commands', 'rules', 'skills']);

type SaveResult = { readonly ok: true } | FileFailure;
type ProbeResult = { readonly ok: true; readonly bytes: Buffer | null } | FileFailure;
type SaveChangedResult = { readonly ok: true } | (FileFailure & { readonly source?: string });

interface SaveChangedOptions {
  readonly claudeDir: string;
  /** Exact paths relative to the Claude directory, in POSIX form. */
  readonly files: Iterable<string>;
  readonly hashes: ReadonlySet<string>;
  readonly save: (file: string, bytes: Buffer) => Promise<SaveResult>;
}

/** Start at the folder devflow owns. Its shared parent may be a link. */
async function readListedFile(root: string, parts: readonly string[]): Promise<ProbeResult> {
  let at = path.join(root, parts[0]);
  try {
    for (const [index, part] of parts.entries()) {
      if (index === 0) continue;
      at = path.join(at, part);
      const stat = await fs.lstat(at);
      if (index < parts.length - 1) {
        if (!stat.isDirectory()) return { ok: true, bytes: null };
      } else if (!stat.isFile()) {
        return { ok: true, bytes: null };
      }
    }
  } catch (error) {
    const failure = fileFailure(at, error);
    if (failure.code === 'ENOENT' || failure.code === 'ENOTDIR') return { ok: true, bytes: null };
    return failure;
  }
  const result = await readRegularFileBytes(at, MAX_INSTALL_FILE_BYTES);
  return result.ok ? result : { ...result, path: at };
}

/** Save different contents before a caller makes changes. The listed files stay in place. */
export async function saveChangedFiles(options: SaveChangedOptions): Promise<SaveChangedResult> {
  if (!path.isAbsolute(options.claudeDir)) return { ok: false, path: options.claudeDir, code: 'invalid-claude-path' };
  let seen = 0;
  let copiedBytes = 0;
  for (const relative of options.files) {
    if (++seen > MAX_PATHS) return { ok: false, path: options.claudeDir, code: 'listed-file-limit' };
    const parts = relative.split('/');
    if (parts.length < 3 || parts.length > MAX_PARTS || !INSTALL_PARENTS.has(parts[0]) ||
        parts.some(part => part === '' || part === '.' || part === '..' ||
          (path.sep === '\\' && (part.includes('\\') || part.includes(':'))))) {
      return { ok: false, path: relative, code: 'invalid-listed-path' };
    }
    const file = path.join(options.claudeDir, ...parts);
    if (!isContainedIn(options.claudeDir, file)) return { ok: false, path: file, code: 'invalid-listed-path' };
    const probe = await readListedFile(options.claudeDir, parts);
    if (!probe.ok) return probe;
    if (probe.bytes === null || options.hashes.has(hashBytes(probe.bytes))) continue;
    copiedBytes += probe.bytes.length;
    if (copiedBytes > MAX_INSTALL_COPY_BYTES) return { ok: false, path: file, code: 'copy-byte-limit' };
    const copied = await options.save(file, probe.bytes);
    if (!copied.ok) return { ...copied, source: file };
  }
  return { ok: true };
}
