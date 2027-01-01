import { describe, expect, it, vi } from 'vitest';
import { askArchiveQuestion, askInitQuestions, resolveRoutingOverride, type InitQuestionPrompts } from '../src/cli/commands/init-questions.js';
import * as archiveBundle from '../src/core/archive-bundle.js';
import type { ArchiveConsentRead } from '../src/core/archive-consent.js';
import type { PromptOutcome } from '../src/cli/commands/prompt-io.js';

type Input = Parameters<typeof askInitQuestions>[0];
const rawGate = { old: 'level' };
const seed: Input['seed'] = {
  compliance: { enabled: true, frameworks: ['gdpr'] },
  tracker: { provider: 'jira' },
  gateLevel: undefined,
  proxy: true,
};
const input: Input = {
  mode: 'advanced', modePromptShown: false, isTTY: true, archive: { kind: 'keep' },
  seed, manifest: null, reset: false, storedGate: { origin: 'rejected', value: rawGate }, overrides: {},
};

function fakePrompts() {
  const note = vi.fn();
  const select = vi.fn(async (): Promise<PromptOutcome<boolean>> => ({ kind: 'value', value: false }));
  return {
    compliance: { note, select, multiselect: vi.fn(async (): Promise<PromptOutcome<string[]>> => ({ kind: 'value', value: [] })) },
    tracker: { note, select, selectProvider: vi.fn(async () => ({ kind: 'value', value: 'linear' }) as const) },
    gateLevel: { note, select, selectLevel: vi.fn(async () => ({ kind: 'value', value: 'lean' }) as const) },
    routing: { note, confirm: vi.fn(async (): Promise<PromptOutcome<boolean>> => ({ kind: 'value', value: false })) },
    info: vi.fn(), success: vi.fn(),
  } satisfies InitQuestionPrompts;
}

async function answerFor(options: Partial<Input>, prompts: InitQuestionPrompts) {
  const outcome = await askInitQuestions({ ...input, ...options }, prompts);
  if (outcome.kind === 'cancelled') throw new Error('The questions did not resolve');
  return outcome.answers;
}

describe('init question precedence', () => {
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
    expect((await answerFor({ mode: 'recommended' }, prompts)).compliance).toEqual(seed.compliance);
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
    expect((await answerFor({ mode: 'recommended' }, prompts)).tracker).toBe('jira');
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
    const { gateLevel } = await answerFor({ mode: 'recommended' }, prompts);
    expect(gateLevel).toEqual({ level: rawGate, carried: true, origin: 'rejected' });
    expect(gateLevel.level).toBe(rawGate);
    expect(prompts.gateLevel.selectLevel).not.toHaveBeenCalled();
  });

  it('uses the routing flag instead of the answer or saved choice', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ seed: { ...seed, proxy: false }, overrides: { routing: true } }, prompts)).routing)
      .toEqual({ enabled: true, choice: true });
    expect(prompts.routing.confirm).not.toHaveBeenCalled();
  });

  it('uses the routing answer instead of the saved choice', async () => {
    expect((await answerFor({}, fakePrompts())).routing).toEqual({ enabled: false, choice: false });
  });

  it('keeps the saved routing choice when init asks nothing', async () => {
    const prompts = fakePrompts();
    expect((await answerFor({ mode: 'recommended' }, prompts)).routing).toEqual({ enabled: true, choice: undefined });
    expect(prompts.routing.confirm).not.toHaveBeenCalled();
  });

  it('forces routing off at the platform limit and warns once for an on flag', async () => {
    const prompts = fakePrompts();
    const warn = vi.fn();
    const routing = resolveRoutingOverride(true, warn, 'Routing cannot run here.');
    expect((await answerFor({ overrides: { routing } }, prompts)).routing).toEqual({ enabled: false, choice: false });
    expect(prompts.routing.confirm).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([['Routing cannot run here.']]);
  });

  it('emits the tracker step outcome only on the Advanced path', async () => {
    const recommended = fakePrompts();
    const advanced = fakePrompts();
    await answerFor({ mode: 'recommended', modePromptShown: true }, recommended);
    await answerFor({}, advanced);
    expect(recommended.success).not.toHaveBeenCalled();
    expect(advanced.success).toHaveBeenCalledWith('Tracker: linear');
  });
});

describe('init archive question precedence', () => {
  const source = { version: '0.2.5', binPath: '/test/archive/dist/bin.js' };
  const saved = (all: boolean): ArchiveConsentRead => ({
    ok: true, value: { kind: 'valid', consent: { v: 1, all, bundle: source.version, projects: {} } },
  });
  const options = { mode: 'advanced', modePromptShown: false, isTTY: true, reset: false, devflowDir: '/test/.devflow' } as const;
  const archivePrompts = (value: boolean) => ({ note: vi.fn(), info: vi.fn(), warn: vi.fn(),
    select: vi.fn(async (): Promise<PromptOutcome<boolean>> => ({ kind: 'value', value })),
  });

  it('uses the archive flag instead of the answer or saved consent', async () => {
    const prompts = archivePrompts(true);
    expect(await askArchiveQuestion({ ...options, override: false }, prompts, () => saved(true))).toEqual({ kind: 'disable' });
    expect(prompts.select).not.toHaveBeenCalled();
  });

  it('uses the archive answer instead of saved consent', async () => {
    const resolver = vi.spyOn(archiveBundle, 'resolveArchivePackage').mockResolvedValue({ ok: true, value: source });
    try {
      expect(await askArchiveQuestion(options, archivePrompts(true), () => saved(false))).toEqual({ kind: 'enable', source });
    } finally {
      resolver.mockRestore();
    }
  });

  it('keeps saved archive consent when init asks nothing', async () => {
    const prompts = archivePrompts(false);
    expect(await askArchiveQuestion({ ...options, mode: 'recommended' }, prompts, () => saved(true))).toEqual({ kind: 'keep' });
    expect(prompts.select).not.toHaveBeenCalled();
  });
});
