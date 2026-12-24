import type { ComponentResult, GatherContext } from '../types.js';
import { dim, white, yellow, green } from '../colors.js';

export default async function gitBranch(
  ctx: GatherContext,
): Promise<ComponentResult | null> {
  if (!ctx.git || ctx.git.branch === null) return null;
  // D-HUD-GIT-UNKNOWN: a bare branch name says that the tree is clean.
  if (ctx.git.dirty === null || ctx.git.staged === null) {
    return { text: white(ctx.git.branch) + dim('?'), raw: `${ctx.git.branch}?` };
  }
  const dirtyMark = ctx.git.dirty ? '*' : '';
  const stagedMark = ctx.git.staged ? '+' : '';
  const indicator = dirtyMark + stagedMark;
  const text =
    white(ctx.git.branch) +
    (dirtyMark ? yellow(dirtyMark) : '') +
    (stagedMark ? green(stagedMark) : '');
  const raw = ctx.git.branch + indicator;
  return { text, raw };
}
