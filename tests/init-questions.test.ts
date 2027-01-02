import { describe, expect, it, vi } from 'vitest';
import {
  askArchiveQuestion, askDisplayQuestions, askInitQuestions, askPluginQuestion, askRulesQuestion,
  askSafeDeleteQuestion, readSafeDeleteSetup, resolveKnowledgeOverride, resolveRoutingOverride, type InitQuestionPrompts,
} from '../src/cli/commands/init-questions.js';
import type { SafeDeleteState } from '../src/core/safe-delete-install.js';
import { shouldAsk, type PromptOutcome } from '../src/cli/commands/prompt-io.js';

type Input = Parameters<typeof askInitQuestions>[0];
const rawGate = { old: 'level' };
const seed: Input['seed'] = {
  compliance: { enabled: true, frameworks: ['gdpr'] },
  tracker: { provider: 'jira' },
  gateLevel: undefined,
  proxy: true,
};
const input: Input = {
  askSetting: (_key, override, available) => !override && available !== false,
  emitMessages: true, routingAvailable: true, archive: { kind: 'keep' },
  seed, manifest: null, reset: false, storedGate: { origin: 'rejected', value: rawGate }, overrides: {},
};

function fakePrompts() {
  const note = vi.fn();
  const select = vi.fn(async (): Promise<PromptOutcome<boolean>> => ({ kind: 'value', value: false }));
  return {
    compliance: { note, select, multiselect: vi.fn(async (): Promise<PromptOutcome<string[]>> => ({ kind: 'value', value: [] })) },
    tracker: { note, selectProvider: vi.fn(async () => ({ kind: 'value', value: 'linear' }) as const) },
    gateLevel: { note, selectLevel: vi.fn(async () => ({ kind: 'value', value: 'lean' }) as const) },
    routing: { note: vi.fn(), select: vi.fn(async (): Promise<PromptOutcome<boolean>> => ({ kind: 'value', value: false })) },
    info: vi.fn(), success: vi.fn(),
  } satisfies InitQuestionPrompts;
}

async function answerFor(options: Partial<Input>, prompts: InitQuestionPrompts) {
  const outcome = await askInitQuestions({ ...input, ...options }, prompts);
  if (outcome.kind === 'cancelled') throw new Error('The questions did not resolve');
  return outcome.answers;
}

describe('init question precedence', () => {
  it.each(['compliance', 'tracker'] as const)('asks only the new setting when it is %s', async newSetting => {
    const prompts = fakePrompts();
    const { compliance, tracker } = await answerFor({
      askSetting: (key, hasCliOverride = false, canRunHere = true) =>
        shouldAsk({ ask: 'new', isNew: key === newSetting, hasCliOverride, canRunHere }),
    }, prompts);

    expect(compliance).toMatchObject({ enabled: newSetting !== 'compliance', frameworks: ['gdpr'] });
    expect(tracker).toBe(newSetting === 'tracker' ? 'linear' : 'jira');
  });

  it('uses the compliance flag instead of the answer or saved frameworks', async () => {
    const prompts = fakePrompts();
    const compliance = { enabled: true, frameworks: ['soc2'] };
    expect((await answerFor({ overrides: { compliance } }, prompts)).compliance).toEqual(compliance);
    expect(prompts.compliance.select).not.toHaveBeenCalled();
  });

  it('uses the compliance answer instead of the saved setting', async () => {
    expect((await answerFor({}, fakePrompts())).compliance).toEqual({ enabled: false, frameworks: ['gdpr'] });
  });

  it('keeps saved compliance when init asks nothing', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ askSetting: () => false, emitMessages: false }, prompts)).compliance).toEqual(seed.compliance);
    expect(prompts.compliance.select).not.toHaveBeenCalled();
  });

  it('uses the tracker flag instead of the answer or saved provider', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ overrides: { tracker: { provider: 'github' } } }, prompts)).tracker).toBe('github');
    expect(prompts.tracker.selectProvider).not.toHaveBeenCalled();
  });

  it('uses the tracker answer instead of the saved provider', async () => {
    expect((await answerFor({}, fakePrompts())).tracker).toBe('linear');
  });

  it('keeps the saved tracker when init asks nothing', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ askSetting: () => false, emitMessages: false }, prompts)).tracker).toBe('jira');
    expect(prompts.tracker.selectProvider).not.toHaveBeenCalled();
  });

  it('uses the gate flag instead of the answer or raw saved level', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ overrides: { gateLevel: 'full' } }, prompts)).gateLevel).toMatchObject({ level: 'full', carried: false });
    expect(prompts.gateLevel.selectLevel).not.toHaveBeenCalled();
  });

  it('uses the gate answer instead of the raw saved level', async () => {
    expect((await answerFor({}, fakePrompts())).gateLevel).toMatchObject({ level: 'lean', carried: false });
  });

  it('carries the exact raw gate level and its origin when init asks nothing', async () => {
    const prompts = fakePrompts();
    const { gateLevel } = await answerFor({ askSetting: () => false, emitMessages: false }, prompts);
    expect(gateLevel).toEqual({ level: rawGate, carried: true, origin: 'rejected' });
    expect(gateLevel.level).toBe(rawGate);
    expect(prompts.gateLevel.selectLevel).not.toHaveBeenCalled();
  });

  it('uses the routing flag instead of the answer or saved choice', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ seed: { ...seed, proxy: false }, overrides: { routing: true } }, prompts)).routing)
      .toEqual({ enabled: true, choice: true });
    expect(prompts.routing.select).not.toHaveBeenCalled();
  });

  it('uses the routing answer instead of the saved choice', async () => {
    expect((await answerFor({}, fakePrompts())).routing).toEqual({ enabled: false, choice: false });
  });

  it('keeps the saved routing choice when init asks nothing', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ askSetting: () => false, emitMessages: false }, prompts)).routing).toEqual({ enabled: true, choice: undefined });
    expect(prompts.routing.select).not.toHaveBeenCalled();
  });

  it('forces routing off at the platform limit and warns once for an on flag', async () => {
    const prompts = fakePrompts();
    const warn = vi.fn();
    const routing = resolveRoutingOverride(true, warn, 'Routing cannot run here.');
    expect((await answerFor({ overrides: { routing } }, prompts)).routing).toEqual({ enabled: false, choice: false });
    expect(prompts.routing.select).not.toHaveBeenCalled();
    expect(prompts.routing.note).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([['Routing cannot run here.']]);
  });

  it('does not open the external models box where routing cannot run', async () => {
    const prompts = fakePrompts();
    await answerFor({ routingAvailable: false }, prompts);
    expect(prompts.routing.select).not.toHaveBeenCalled();
    expect(prompts.routing.note).not.toHaveBeenCalled();
  });

  it('prints the compliance and tracker outcomes only on the Advanced path', async () => {
    const recommended = fakePrompts();
    const advanced = fakePrompts();
    await answerFor({ askSetting: () => false, emitMessages: false }, recommended);
    await answerFor({}, advanced);
    expect(recommended.info).not.toHaveBeenCalled();
    expect(recommended.success).not.toHaveBeenCalled();
    expect(advanced.info).toHaveBeenCalledWith('Compliance: disabled — no step that posts is installed; enable later with devflow compliance --enable');
    expect(advanced.success).toHaveBeenCalledWith('Tracker: linear');
  });

  it('prints the tracker flag outcome only on the Advanced path', async () => {
    const overrides = { tracker: { provider: 'github' } } as const;
    const recommended = fakePrompts();
    const advanced = fakePrompts();
    await answerFor({ askSetting: () => false, emitMessages: false, overrides }, recommended);
    await answerFor({ overrides }, advanced);
    expect(recommended.info).not.toHaveBeenCalled();
    expect(recommended.success).not.toHaveBeenCalled();
    expect(advanced.info).toHaveBeenCalledWith('Tracker: github (default)');
  });
});

describe('init plugin choice', () => {
  const seed = { workflowPlugins: ['devflow-implement'], languagePlugins: ['devflow-rust'] };
  const input = { ask: true, seed, hasSavedSeed: true, gitRoot: '/repo' };
  function prompts() {
    return {
      multiselect: vi.fn(async (): Promise<PromptOutcome<string[]>> => ({ kind: 'value', value: ['devflow-explore'] })),
      note: vi.fn<(text: string, title: string) => void>(), info: vi.fn(), warn: vi.fn(),
    };
  }
  const detect = async () => ['devflow-typescript'];

  it('uses the plugin flag instead of the answer or saved choice', async () => {
    const io = prompts();
    const outcome = await askPluginQuestion({ ...input, override: 'ambient' }, io, detect);
    expect(outcome).toEqual({ kind: 'resolved', value: { selected: ['devflow-ambient'], projectLanguages: [] } });
    expect(io.multiselect).not.toHaveBeenCalled();
  });

  it('uses both plugin answers instead of the saved choices', async () => {
    const io = prompts();
    io.multiselect.mockResolvedValueOnce({ kind: 'value', value: ['devflow-explore'] });
    io.multiselect.mockResolvedValueOnce({ kind: 'value', value: ['devflow-react'] });
    expect(await askPluginQuestion(input, io, detect)).toEqual({
      kind: 'resolved', value: { selected: ['devflow-explore', 'devflow-react'], projectLanguages: ['devflow-typescript'] },
    });
    expect(io.multiselect.mock.calls).toEqual([
      [expect.objectContaining({ initialValues: seed.workflowPlugins })],
      [expect.objectContaining({ initialValues: seed.languagePlugins })],
    ]);
    expect(io.note.mock.calls).toEqual([
      [expect.stringContaining('Current setting: implement'), 'Workflow commands'],
      [expect.stringContaining('Current setting: rust'), 'Languages'],
    ]);
  });

  it('keeps the saved plugins when init asks nothing', async () => {
    const io = prompts();
    expect(await askPluginQuestion({ ...input, ask: false }, io, detect)).toEqual({
      kind: 'resolved', value: { selected: ['devflow-implement', 'devflow-rust'], projectLanguages: ['devflow-typescript'] },
    });
    expect(io.multiselect).not.toHaveBeenCalled();
  });

  it('uses detected language plugins when init asks nothing and has no saved choice', async () => {
    const outcome = await askPluginQuestion({ ...input, ask: false, hasSavedSeed: false }, prompts(), detect);
    expect(outcome).toMatchObject({
      kind: 'resolved', value: { selected: expect.arrayContaining(['devflow-implement', 'devflow-typescript']) },
    });
    expect(outcome).not.toMatchObject({ value: { selected: expect.arrayContaining(['devflow-ambient']) } });
    expect(outcome).not.toMatchObject({ value: { selected: expect.arrayContaining(['devflow-rust']) } });
  });

  it.each([1, 2])('returns Cancel from plugin screen %i', async screen => {
    const io = prompts();
    if (screen === 2) io.multiselect.mockResolvedValueOnce({ kind: 'value', value: ['devflow-explore'] });
    io.multiselect.mockResolvedValueOnce({ kind: 'cancel' });
    expect(await askPluginQuestion(input, io, detect)).toEqual({ kind: 'cancelled' });
    expect(io.multiselect).toHaveBeenCalledTimes(screen);
  });

  it('accepts an already saved empty selection on customize', async () => {
    const io = prompts();
    io.multiselect.mockResolvedValue({ kind: 'value', value: [] });
    const saved = { workflowPlugins: [], languagePlugins: [] };
    expect(await askPluginQuestion({ ...input, seed: saved }, io, detect)).toEqual({
      kind: 'resolved', value: { selected: [], projectLanguages: ['devflow-typescript'] },
    });
  });

  it('stops after three empty selections and warns before each retry', async () => {
    const io = prompts();
    io.multiselect.mockResolvedValue({ kind: 'value', value: [] });
    expect(await askPluginQuestion(input, io, detect)).toEqual({ kind: 'no-plugins' });
    expect(io.multiselect).toHaveBeenCalledTimes(6);
    expect(io.note.mock.calls.map(([, title]) => title)).toEqual(['Workflow commands', 'Languages']);
    expect(io.warn.mock.calls).toEqual([['Select at least one plugin.'], ['Select at least one plugin.']]);
  });
});

const booleanPrompts = (value = false) => ({
  note: vi.fn<(message: string, title: string) => void>(),
  select: vi.fn<(options: { message: string; initialValue: boolean }) => Promise<PromptOutcome<boolean>>>()
    .mockResolvedValue({ kind: 'value', value }),
});

const displaySeed = { hud: true, knowledge: true };
const askToggle = {
  hud: async (ask: boolean, override: boolean | undefined, prompts: ReturnType<typeof booleanPrompts>) => {
    const step = await askDisplayQuestions({ hud: ask, knowledge: ask }, displaySeed, { hud: override, knowledge: true }, displaySeed, prompts);
    return step.kind === 'resolved' ? { kind: 'resolved', value: step.value.hud } : step;
  },
  knowledge: async (ask: boolean, override: boolean | undefined, prompts: ReturnType<typeof booleanPrompts>) => {
    const step = await askDisplayQuestions({ hud: ask, knowledge: ask }, displaySeed, { hud: true, knowledge: override }, displaySeed, prompts);
    return step.kind === 'resolved' ? { kind: 'resolved', value: step.value.knowledge } : step;
  },
  rules: (ask: boolean, override: boolean | undefined, prompts: ReturnType<typeof booleanPrompts>) =>
    askRulesQuestion(ask, true, override, true, prompts),
};

describe.each(['hud', 'knowledge', 'rules'] as const)('init %s choice', setting => {
  it('uses the flag instead of the answer or saved value', async () => {
    const io = booleanPrompts(true);
    expect(await askToggle[setting](true, false, io)).toEqual({ kind: 'resolved', value: false });
    expect(io.select).not.toHaveBeenCalled();
  });

  it('uses the answer instead of the saved value', async () => {
    const io = booleanPrompts(false);
    expect(await askToggle[setting](true, undefined, io)).toEqual({ kind: 'resolved', value: false });
    expect(io.select).toHaveBeenCalledWith(expect.objectContaining({ initialValue: true }));
  });

  it('keeps the saved value when init asks nothing', async () => {
    const io = booleanPrompts();
    expect(await askToggle[setting](false, undefined, io)).toEqual({ kind: 'resolved', value: true });
    expect(io.select).not.toHaveBeenCalled();
  });

  it('returns Cancel', async () => {
    const io = booleanPrompts();
    io.select.mockResolvedValue({ kind: 'cancel' });
    expect(await askToggle[setting](true, undefined, io)).toEqual({ kind: 'cancelled' });
  });
});

it.each([true, false, undefined])('forces knowledge off at its platform limit with flag %s', async flag => {
  const warn = vi.fn();
  const io = booleanPrompts(true);
  const knowledge = resolveKnowledgeOverride(flag, warn, 'Knowledge cannot run here.');
  expect(await askDisplayQuestions({ hud: true, knowledge: true }, displaySeed, { hud: true, knowledge }, displaySeed, io))
    .toEqual({ kind: 'resolved', value: { hud: true, knowledge: false } });
  expect(io.select).not.toHaveBeenCalled();
  expect(io.note).not.toHaveBeenCalled();
  expect(warn.mock.calls).toEqual(flag === true ? [['Knowledge cannot run here.']] : []);
});

describe('init safe-delete choice', () => {
  const input = { ask: true, installByDefault: false, newInstall: true, paths: ['/home/u/.bashrc'], info: { command: 'trash' } } as const;

  it.each([true, false])('uses the answer %s when the block is missing', async value => {
    const io = booleanPrompts(value);
    expect(await askSafeDeleteQuestion({ ...input, state: 'missing' }, io)).toEqual({ kind: 'resolved', value: value ? 'install' : 'skip' });
    expect(io.select).toHaveBeenCalledWith(expect.objectContaining({ message: 'Turn on safe-delete?', initialValue: true }));
  });

  it.each([
    ['missing', true, 'install'], ['missing', false, 'skip'], ['current', false, 'skip'],
    ['outdated', false, 'upgrade'], [null, true, 'skip'], ['unreadable', true, 'skip'],
  ] as const)('does not ask when the block is %s and automatic install is %s', async (state, installByDefault, action) => {
    const io = booleanPrompts(false);
    expect(await askSafeDeleteQuestion({ ...input, ask: false, installByDefault, state }, io)).toEqual({ kind: 'resolved', value: action });
    expect(io.select).not.toHaveBeenCalled();
  });

  it.each(['current', 'outdated', 'missing'] as const)('starts at the saved disk state when it is %s', async state => {
    const io = booleanPrompts(false);
    expect(await askSafeDeleteQuestion({ ...input, newInstall: false, state }, io)).toEqual({
      kind: 'resolved', value: state === 'missing' ? 'skip' : 'remove',
    });
    expect(io.select).toHaveBeenCalledWith(expect.objectContaining({ message: 'Turn on safe-delete?', initialValue: state !== 'missing' }));
    expect(io.note).toHaveBeenCalledWith(expect.stringContaining('/home/u/.bashrc'), 'Safe-delete');
  });

  it('cancels init at safe-delete', async () => {
    const io = booleanPrompts();
    io.select.mockResolvedValue({ kind: 'cancel' });
    expect(await askSafeDeleteQuestion({ ...input, state: 'missing' }, io)).toEqual({ kind: 'cancelled' });
  });

  it('does not offer safe-delete on Windows even if its command is available', async () => {
    const hasSafeDelete = vi.fn(() => true);
    const readState = vi.fn(async (): Promise<SafeDeleteState> => 'missing');
    const targets = () => [{ shell: 'bash', profilePath: '/home/u/.bashrc', terminal: true, claudeCode: true }] as const;
    const setup = await readSafeDeleteSetup('windows', { hasSafeDelete, targets, readState });
    const io = booleanPrompts(true);
    expect(await askSafeDeleteQuestion({ ...input, ...setup }, io)).toEqual({ kind: 'resolved', value: 'skip' });
    expect(hasSafeDelete).not.toHaveBeenCalled();
    expect(readState).not.toHaveBeenCalled();
    expect(io.select).not.toHaveBeenCalled();
    expect(io.note).not.toHaveBeenCalled();
  });

  it('names both profiles in 80 columns even with a long path', async () => {
    const io = booleanPrompts(true);
    const longPath = `/home/${'long-directory/'.repeat(18)}.zshrc`;
    await askSafeDeleteQuestion({ ...input, paths: [...input.paths, longPath], state: 'missing' }, io);
    const box = io.note.mock.calls[0]?.[0] ?? '';
    expect(box).toContain('in your terminal and in Claude Code.');
    expect(box.replaceAll('\n', '')).toContain(longPath);
    expect(box).toContain(input.paths[0]);
    expect(box).toContain('Current setting: not set');
    expect(box.split('\n').every(line => line.length + 6 <= 80)).toBe(true);
  });
});

describe('init archive question precedence', () => {
  const source = { version: '0.2.5', binPath: '/test/archive/dist/bin.js' };
  const options = { source, current: true, ask: true, isTTY: true, recommendation: null, hasConsent: true } as const;
  const archivePrompts = (value: boolean) => ({ note: vi.fn(),
    select: vi.fn(async (): Promise<PromptOutcome<boolean>> => ({ kind: 'value', value })),
  });

  it('uses the archive flag instead of the answer or saved consent', async () => {
    const prompts = archivePrompts(true);
    expect(await askArchiveQuestion({ ...options, source: undefined, override: false }, prompts)).toEqual({ kind: 'disable' });
    expect(prompts.select).not.toHaveBeenCalled();
  });

  it('uses the archive answer instead of saved consent', async () => {
    expect(await askArchiveQuestion({ ...options, current: false }, archivePrompts(true))).toEqual({ kind: 'enable', source });
  });

  it('keeps saved archive consent when init asks nothing', async () => {
    const prompts = archivePrompts(false);
    expect(await askArchiveQuestion({ ...options, ask: false }, prompts)).toEqual({ kind: 'keep' });
    expect(prompts.select).not.toHaveBeenCalled();
  });
});
