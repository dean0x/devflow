export const ARCHIVE_NAME = 'Unified long-term memory';
export const ARCHIVE_TAGLINE = 'One memory for all your Claude Code sessions.';
export const ARCHIVE_DISCLOSURE_TERMS = 1;

export const ARCHIVE_STORAGE_LINE = 'Keeps private copies of your sessions on this computer';
export const ARCHIVE_LESSONS_LINE = 'Parts go to Claude to write lessons.';

export function archiveDisclosure(scope: 'machine' | 'project' | 'recommended'): string {
  const projectScope = scope === 'project' ? 'this Git project only' : 'all Git projects';
  return [
    ARCHIVE_TAGLINE,
    '',
    ...(scope === 'recommended' ? ['Recommended turns this on.'] : []),
    ARCHIVE_STORAGE_LINE,
    `for ${projectScope}. ${ARCHIVE_LESSONS_LINE}`,
    'It removes known secrets. Other secrets can stay.',
    'Cost on your Claude account, per project: at most one call in',
    '30 minutes and ten in 24 hours, about 150,000 tokens a day.',
    ...(scope === 'recommended' ? ['', 'To install without it: npx devflow-kit init --recommended --no-archive'] : []),
  ].join('\n');
}
