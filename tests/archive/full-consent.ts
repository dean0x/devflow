import { join } from 'node:path';
import type { ArchiveConsentModule } from '../../src/core/archive-consent.js';

/** Fill the file with the real writer. Use short keys last so little space is left. */
export function fillArchiveConsent(api: ArchiveConsentModule, dir: string, parent: string): string {
  const segment = 'x'.repeat(180);
  for (let i = 0; i < 512; i++) {
    const key = join(parent, 'gone', segment, segment, segment, String(i), '.git');
    const change = api.automaticYes(dir, key);
    if (change.ok && change.value.changed) continue;
    if (!change.ok && change.error === 'INVALID_CHANGE') break;
    throw new Error('The consent writer did not add a project.');
  }
  for (let i = 0; i < 16; i++) {
    const key = join(parent, 'gone', String(i), '.git');
    const change = api.automaticYes(dir, key);
    if (change.ok && change.value.changed) continue;
    if (!change.ok && change.error === 'INVALID_CHANGE') return key;
    throw new Error('The consent writer did not add a project.');
  }
  throw new Error('The consent writer did not reach its limit.');
}
