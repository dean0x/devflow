import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import { readRegularFileBytes } from '../../core/read-file-bytes.js';
import { DEFAULT_ENTRY_CAP as MAX_ENTRIES, MAX_INSTALL_FILE_BYTES } from './install-backup.js';
import { installedPromptBytes } from './prompt-text.js';

// These bounds cover both source and compiled variant trees, including their deepest references.
const MAX_DEPTH = 16;

export interface FileFailure {
  readonly ok: false;
  readonly path: string;
  readonly code: string;
}

export type PackagedHashesResult =
  | { readonly ok: true; readonly hashes: ReadonlySet<string> }
  | FileFailure;

export function fileFailure(file: string, error: unknown): FileFailure {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return { ok: false, path: file, code: typeof code === 'string' ? code : 'UNKNOWN' };
}

export const hashBytes = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** Collect all packaged bytes, not just the variant or the plugin that this run installs. */
export async function loadPackagedHashes(
  packageRoot: string,
  platform: NodeJS.Platform = process.platform,
): Promise<PackagedHashesResult> {
  const hashes = new Set<string>();
  const skillsDir = path.join(packageRoot, 'src', 'assets', 'skills');
  const templates = path.join(packageRoot, 'src/targets/claude-code/templates');
  const pending = [path.join(packageRoot, 'src/assets'), path.join(packageRoot, 'dist'), templates]
    .map(dir => ({ dir, depth: 0 }));
  let entriesSeen = 0;

  const maxFolders = MAX_ENTRIES + pending.length;
  for (let visit = 0; visit <= maxFolders; visit++) {
    const next = pending.pop();
    if (next === undefined) return { ok: true, hashes };
    let at = next.dir;
    try {
      if (!(await fs.lstat(at)).isDirectory()) return { ok: false, path: at, code: 'ENOTDIR' };
      const dir = await fs.opendir(at);
      try {
        for (; entriesSeen <= MAX_ENTRIES;) {
          at = next.dir;
          const entry = await dir.read();
          if (entry === null) break;
          if (++entriesSeen > MAX_ENTRIES) return { ok: false, path: at, code: 'package-entry-limit' };
          at = path.join(at, entry.name);
          if (entry.isDirectory()) {
            if (next.depth >= MAX_DEPTH) return { ok: false, path: at, code: 'package-depth-limit' };
            pending.push({ dir: at, depth: next.depth + 1 });
          } else if (entry.isFile()) {
            const result = await readRegularFileBytes(at, MAX_INSTALL_FILE_BYTES);
            if (!result.ok) return { ...result, path: at };
            const { bytes } = result;
            hashes.add(hashBytes(bytes));
            if (platform === 'win32') {
              const folder = path.dirname(at);
              const skill = path.dirname(folder) === skillsDir ? path.basename(folder) : undefined;
              const installed = installedPromptBytes(at, bytes, platform, skill);
              if (installed !== bytes) hashes.add(hashBytes(installed));
            }
          }
        }
      } finally {
        await dir.close();
      }
    } catch (error) {
      const failure = fileFailure(at, error);
      if (at === templates && failure.code === 'ENOENT') continue;
      return failure;
    }
  }
  return { ok: false, path: packageRoot, code: 'package-entry-limit' };
}
