import { loadArchiveRuntime, resolveArchivePackage, type ArchivePackage } from '../../core/archive-bundle.js';
import { formatArchiveError, LESSONS_OFF, OLD_ENTRIES_STAY, WINDOWS_STORE_RETENTION, type ArchiveDisableOptions } from './archive.js';
import { shouldRunPromptedWizardStep, type WizardPromptIO } from './prompt-io.js';

const QUESTION = 'Keep a private copy of your Claude Code sessions on this computer and learn from it? This covers every git project you open, from now on. Known secrets are removed; others can stay. The copies stay until you delete them. If you turned this on before, it can also learn from the copies that are already saved. Parts of them go to Claude to write the lessons.';
const FIRST_SESSION = 'the first session sets it up and the next one is stored.';
// The archive 0.2.5 lesson context allows 4,000 characters of index and 400 of frame.
const COST = 'Cost: one MCP server process per session. Archive hooks add time when they run.\n' +
  'At session start, the archive can load up to 4,400 characters of lesson context and a short recall guide.\n' +
  "Claude Code's own memory does not change.";
const RETENTION = 'The archive keeps its store in the clone. Deletion of the clone deletes it too.';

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
  readonly current: boolean;
  readonly hasEnabledProject: boolean;
  readonly reset: boolean;
  readonly override?: boolean;
}, prompts: WizardPromptIO & {
  info(text: string): void;
  warn(text: string): void;
}): Promise<ArchiveInitChoice> {
  const ask = shouldRunPromptedWizardStep({ ...input, hasCliOverride: input.override !== undefined });
  // A non-interactive reset cannot change archive consent without an archive flag.
  if (input.override === false) return { kind: 'disable' };
  if (!ask && input.isTTY && input.reset && input.override === undefined) {
    return { kind: 'disable', offNotice: {} };
  }
  if (!ask && input.override !== true) return { kind: 'keep' };

  // Adopt the optional archive package for its managed lifecycle and bundled workers.
  const source = await resolveArchivePackage();
  if (!source.ok) {
    const reason = formatArchiveError(source.error);
    if (ask && input.reset) return { kind: 'disable', offNotice: { reason } };
    const staysOn = input.current || input.hasEnabledProject;
    prompts.warn(staysOn ? `${reason} The archive stays on. To turn it off, run devflow init --no-archive.` : reason);
    return { kind: 'unavailable' };
  }

  const runtime = loadArchiveRuntime();
  const windows = runtime.ok && runtime.value.isWindows();
  const question = windows ? `${QUESTION}\n${LESSONS_OFF}` : QUESTION;
  prompts.note(`Current setting: ${input.current ? 'on' : 'off'}\n\n${COST}\n\n${OLD_ENTRIES_STAY}\n${windows ? WINDOWS_STORE_RETENTION : RETENTION}`, 'Session archive');
  if (ask) {
    const turnsOff = input.current || input.reset;
    const answer = await prompts.select({
      message: question,
      options: [
        { value: true, label: 'Yes', hint: 'turn on the archive for this computer' },
        { value: false, label: 'No', hint: turnsOff ? 'turn off the archive for every project and keep the stores' : 'keep the archive off for new projects' },
      ],
      initialValue: input.current && !input.reset,
    });
    if (answer.kind === 'cancel') return { kind: 'cancel' };
    if (!answer.value) {
      if (turnsOff) return { kind: 'disable' };
      prompts.info('The archive stays off for new projects.');
      return { kind: 'keep' };
    }
  } else {
    prompts.info(question);
  }
  return { kind: 'enable', source: source.value };
}
