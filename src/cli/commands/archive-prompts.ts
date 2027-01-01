import { resolveArchivePackage, type ArchivePackage } from '../../core/archive-bundle.js';
import { ARCHIVE_NAME, archiveDisclosure } from './archive-copy.js';
import { formatArchiveError, type ArchiveDisableOptions } from './archive.js';
import { formatQuestionBox, shouldRunPromptedWizardStep, type WizardPromptIO } from './prompt-io.js';

const FIRST_SESSION = 'the first session sets it up and the next one is stored.';

export type ArchiveInitChoice =
  | { readonly kind: 'keep' | 'cancel' | 'unavailable' }
  | { readonly kind: 'disable'; readonly offNotice?: ArchiveDisableOptions['offNotice'] }
  | { readonly kind: 'enable'; readonly source: ArchivePackage };

export function archiveSessionMessage(outcome: 'ready' | 'not-ready' | 'no-project'): string {
  if (outcome === 'no-project') return `In each project, ${FIRST_SESSION}`;
  const others = `In each other project, ${FIRST_SESSION}`;
  return outcome === 'ready' ? `This project is set up now, and its next session is stored. ${others}` : others;
}

export async function runArchiveStep(input: {
  readonly mode: 'recommended' | 'advanced';
  readonly modePromptShown: boolean;
  readonly isTTY: boolean;
  readonly current: boolean | undefined;
  readonly hasEnabledProject: boolean;
  readonly nameOff?: boolean;
  readonly reset: boolean;
  readonly override?: boolean;
}, prompts: WizardPromptIO & {
  info(text: string): void;
  warn(text: string): void;
}): Promise<ArchiveInitChoice> {
  const ask = shouldRunPromptedWizardStep({ ...input, hasCliOverride: input.override !== undefined });
  // A non-interactive reset cannot change archive consent without an archive flag.
  if (input.override === false) return { kind: 'disable' };
  const enable = input.override === true;
  const terminalReset = input.isTTY && input.reset && !enable;
  const staysOn = input.current || input.hasEnabledProject;
  if (!ask && !enable && !terminalReset && !staysOn && !(input.isTTY && input.nameOff)) return { kind: 'keep' };

  const source = await resolveArchivePackage();
  if (!source.ok) {
    const reason = formatArchiveError(source.error);
    if (terminalReset) return { kind: 'disable', offNotice: { reason } };
    prompts.warn(staysOn ? `${reason} ${ARCHIVE_NAME} stays on. To turn it off, run devflow init --no-archive.` : reason);
    return { kind: 'unavailable' };
  }
  if (!ask && terminalReset) return { kind: 'disable', offNotice: {} };
  if (!ask && !enable) return { kind: 'keep' };

  const savedValue = input.current ? 'on' : 'off';
  prompts.note(formatQuestionBox({
    text: archiveDisclosure('machine'), current: input.current === undefined ? 'not set' : savedValue,
  }), ARCHIVE_NAME);
  if (ask) {
    const answer = await prompts.select({
      message: `Turn on ${ARCHIVE_NAME}?`,
      options: [{ value: true, label: 'Yes' }, { value: false, label: 'No' }],
      initialValue: input.current === true && !input.reset,
    });
    if (answer.kind === 'cancel') return { kind: 'cancel' };
    if (!answer.value) {
      if (input.current || input.reset) return { kind: 'disable' };
      prompts.info(`${ARCHIVE_NAME} stays off for new projects.`);
      return { kind: 'keep' };
    }
  }
  return { kind: 'enable', source: source.value };
}
