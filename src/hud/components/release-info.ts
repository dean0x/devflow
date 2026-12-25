import type { ComponentResult, GatherContext } from '../types.js';
import { dim } from '../colors.js';

export default async function releaseInfo(
  ctx: GatherContext,
): Promise<ComponentResult | null> {
  if (!ctx.git?.lastTag) return null;
  const { lastTag, commitsSinceTag } = ctx.git;
  // D-HUD-GIT-UNKNOWN: a bare tag says that no commit follows it.
  const since = commitsSinceTag ?? '?';
  const raw = since === 0 ? lastTag : `${lastTag} +${since}`;
  return { text: dim(raw), raw };
}
