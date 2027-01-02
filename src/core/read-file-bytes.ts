import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';

export const MAX_PREFLIGHT_FILE_BYTES = 64 * 1024 * 1024;

/** Read one regular file through links. Reject a special file or a file that exceeds the limit. */
export async function readFileBytes(
  filePath: string,
  maxBytes: number,
): Promise<Buffer | 'absent' | 'not-directory' | 'unreadable'> {
  try {
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return 'absent';
      return code === 'ENOTDIR' ? 'not-directory' : 'unreadable';
    }
    if (!stat.isFile() || stat.size > maxBytes) return 'unreadable';

    const result = await readRegularFileBytes(filePath, maxBytes);
    return result.ok ? result.bytes : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** Hash a regular file to EOF with a fixed buffer. */
export async function digestRegularFile(filePath: string) {
  const hash = createHash('sha256');
  const result = await readRegularFileBytes(filePath, MAX_PREFLIGHT_FILE_BYTES, { noFollow: true, onChunk: bytes => hash.update(bytes) });
  return result.ok ? { ok: true, digest: hash.digest('hex') } as const : result;
}

/** Read at most the checked size plus one byte. Refuse growth rather than expand the buffer. */
export async function readRegularFileBytes(
  filePath: string,
  maxBytes: number,
  options?: { readonly noFollow?: boolean; readonly onChunk?: (bytes: Buffer) => void },
): Promise<{ readonly ok: true; readonly bytes: Buffer } | { readonly ok: false; readonly code: string }> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return { ok: false, code: 'EINVAL' };
  try {
    // A pipe substituted after the path check must not block the open.
    const noFollow = options?.noFollow ? (constants.O_NOFOLLOW || 0) : 0;
    if (options?.noFollow && noFollow === 0 && !(await fs.lstat(filePath)).isFile()) return { ok: false, code: 'EINVAL' };
    const file = await fs.open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK || 0) | noFollow);
    try {
      const opened = await file.stat();
      if (!opened.isFile()) return { ok: false, code: 'EINVAL' };
      if (!Number.isSafeInteger(opened.size) || opened.size > maxBytes) return { ok: false, code: 'EFBIG' };
      const limit = opened.size + 1;
      const probe = options?.onChunk !== undefined;
      const bytes = Buffer.alloc(probe ? Math.min(limit, 64 * 1024) : limit);
      let total = 0;
      for (let pass = 0; pass < limit && total < limit; pass++) {
        const offset = probe ? 0 : total;
        const { bytesRead } = await file.read(bytes, offset, Math.min(bytes.length, limit - total), null);
        if (bytesRead === 0) break;
        options?.onChunk?.(bytes.subarray(offset, offset + bytesRead));
        total += bytesRead;
      }
      return total > opened.size ? { ok: false, code: 'EFBIG' } : { ok: true, bytes: bytes.subarray(0, probe ? 0 : total) };
    } finally {
      await file.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return { ok: false, code: typeof code === 'string' ? code : 'UNKNOWN' };
  }
}
