import type { ArchivePackage } from '../../core/archive-bundle.js';
import type { ArchiveConsentSnapshot } from '../../core/archive-consent.js';
import { ARCHIVE_NAME, archiveDisclosure } from './archive-copy.js';
import { resolveArchiveInitAction } from './init-seed.js';
import { formatQuestionBox, type WizardPromptIO } from './prompt-io.js';

export type ArchiveInitChoice =
  | { readonly kind: 'keep' | 'cancel' | 'unavailable' | 'disable' }
  | { readonly kind: 'enable'; readonly source: ArchivePackage; readonly expectedConsent?: ArchiveConsentSnapshot };

export async function runArchiveStep(input: Omit<Parameters<typeof resolveArchiveInitAction>[0], 'available'> & {
  readonly source: ArchivePackage | undefined;
  readonly current: boolean | undefined;
}, prompts: WizardPromptIO): Promise<ArchiveInitChoice> {
  const action = resolveArchiveInitAction({ ...input, available: input.source !== undefined });
  if (action === 'off') return { kind: 'disable' };
  if (action === 'keep' || action === 'unavailable') return { kind: action };
  if (input.source === undefined) return { kind: 'unavailable' };
  if (action === 'recommended-yes') {
    if (input.recommendation === null) return { kind: 'unavailable' };
    return { kind: 'enable', source: input.source, expectedConsent: input.recommendation.expected };
  }
  const current = input.current === undefined ? 'not set' : input.current ? 'on' : 'off';
  prompts.note(formatQuestionBox({ text: archiveDisclosure('machine'), current }), ARCHIVE_NAME);
  if (action === 'explicit-yes') return { kind: 'enable', source: input.source };
  const answer = await prompts.select({
    message: `Turn on ${ARCHIVE_NAME}?`,
    options: [{ value: true, label: 'Yes' }, { value: false, label: 'No' }],
    initialValue: input.current === true && !input.reset,
  });
  if (answer.kind === 'cancel') return { kind: 'cancel' };
  if (answer.value) return { kind: 'enable', source: input.source };
  return { kind: input.current === true || input.reset ? 'disable' : 'keep' };
}
