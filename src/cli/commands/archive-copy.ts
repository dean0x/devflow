export const ARCHIVE_NAME = 'Unified long-term memory';
export const ARCHIVE_TAGLINE = 'One memory for all your Claude Code sessions.';

export function archiveDisclosure(scope: 'machine' | 'project' | 'recommended'): string {
  const projectScope = scope === 'project' ? 'this Git project only' : 'eligible Git projects';
  return [
    ARCHIVE_TAGLINE,
    '',
    ...(scope === 'recommended' ? ['Recommended turns this on.'] : []),
    'Keeps private copies of your sessions on this computer',
    `for ${projectScope}. Parts go to Claude to write lessons.`,
    'It removes known secrets. Other secrets can stay.',
    'Cost on your Claude account, per project: at most one call in',
    '30 minutes and ten in 24 hours, about 150,000 tokens a day.',
    ...(scope === 'recommended' ? ['', 'To install without it: npx devflow-kit init --recommended --no-archive'] : []),
  ].join('\n');
}
