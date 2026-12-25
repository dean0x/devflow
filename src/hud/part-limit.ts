import type { HudPart } from './types.js';

/**
 * The time one part of the line has, in ms.
 *
 * D-HUD-PART-LIMIT: each part has its own limit, so a slow or failed part costs only its own
 * segment and the line shows the rest. The line names a part that is not ready, so the
 * problem is visible. The limit is below the 1 s that the curation lookup gives git, so a
 * slow lookup counts as not ready and does not look like a project with no ledger. The limit
 * can not stop a synchronous part (`config`, `cost`): those read only small local files.
 */
export const PART_LIMIT_MS = 900;

/** The value of one part, or `fallback` with the part added to `notReady` when it fails or is late. */
export async function gatherPart<T>(
  part: HudPart,
  gather: () => T | Promise<T>,
  fallback: T,
  notReady: Set<HudPart>,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${part}: not ready`)), PART_LIMIT_MS);
  });
  try {
    return await Promise.race([Promise.resolve().then(gather), limit]);
  } catch {
    notReady.add(part);
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}
