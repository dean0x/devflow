import { promises as fs, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { addCaptureHooks } from '../src/cli/commands/capture.js';
import {
  commitInitSettings,
  persistManifestFailClosed,
  settleManifestStep,
  type InitManifestState,
  type ManifestLockResult,
  type ManifestTrackerOutcome,
} from '../src/cli/commands/init.js';
import { atomicTempPath } from '../src/core/fs-atomic.js';
import type { ManifestData } from '../src/core/manifest.js';
import { getDevFlowDirectory } from '../src/targets/claude-code/claude-paths.js';
import { makeManifest } from './helpers.js';

const PRIOR = makeManifest().features;
const DISABLED = { ...PRIOR, ambient: false, memory: false, curation: false };
const CAPTURE = addCaptureHooks('{}', getDevFlowDirectory());
const CAPTURE_WARNING = 'Settings were not saved. Session capture stays on until devflow init succeeds.';
const RESET_WARNING = 'Settings were not saved, so these keep their old values until devflow init succeeds: ' +
  'Ambient mode on, Working memory on, Curation on. Session capture stays on.';
const SETTINGS_PATH = '/claude/settings.json';
const GIT_ROOT = '/repo-worktree';
const LEDGER_ROOT = '/repo';

type Features = ManifestData['features'];

function settlementIO(settings = CAPTURE) {
  return {
    stopSpinner: vi.fn(), warn: vi.fn(), error: vi.fn(), setExitCode: vi.fn(),
    readSettings: vi.fn(async () => settings),
    lookupDrainLedgerRoot: vi.fn(async () => ({ ledgerRoot: LEDGER_ROOT, warning: null })),
    drain: {
      drainMemoryQueue: vi.fn(async () => ({ drained: true } as const)),
      drainCurationQueue: vi.fn(async () => ({ drained: true } as const)),
    },
  };
}

function fixture(prior: Features | null, intended: Features = DISABLED, initialSettings = CAPTURE) {
  const state: InitManifestState = { intended: prior ?? intended, cleanup: null, persisted: false };
  const stillHeld = vi.fn(() => true);
  const io = {
    writeManifest: vi.fn(async () => { throw new Error('write failed'); }),
    convergeArtifacts: vi.fn(async () => ({ converged: true, agent: 'installed' } as const)),
    rearmInference: vi.fn(async () => ({ ok: true, value: undefined } as const)),
    applySentinel: vi.fn(async () => ({ ok: true, value: undefined } as const)),
  };
  let settings = initialSettings;
  const captureIO = {
    readFile: vi.fn(async () => settings),
    writeSettings: vi.fn(async (_path: string, updated: string, canCommit: () => boolean) => {
      if (!canCommit()) return false;
      settings = updated;
      return true;
    }),
  };
  const persist = (tmpdirEdit?: { written: string; previous: string | undefined }) => {
    const options = {
      devflowDir: '/devflow', claudeDir: '/claude', manifestData: makeManifest({ features: intended }),
      priorReadable: prior !== null, settingsPath: SETTINGS_PATH, handle: { stillHeld }, io, captureIO, tmpdirEdit,
    };
    return persistManifestFailClosed(options, state);
  };
  const log = settlementIO();
  const settle = (lock: ManifestLockResult<ManifestTrackerOutcome>) => settleManifestStep({
    lock, state, priorReadable: prior !== null, prior, settingsPath: SETTINGS_PATH,
    gitRoot: GIT_ROOT, memoryEnabled: intended.memory, curationEnabled: intended.curation,
    curationMove: { leftAlone: [] },
  }, log);
  return { state, stillHeld, io, captureIO, settings: () => settings, persist, log, settle };
}

it.each([
  ['/c/new', undefined, undefined],
  ['/c/new', '/c/old', '/c/old'],
  ['/c/user', '/c/old', '/c/user'],
] as const)('keeps the right temporary folder after the manifest write fails (%s, %s)', async (current, previous, expected) => {
  const run = fixture(previous === undefined ? null : PRIOR, DISABLED, JSON.stringify({ env: { TMPDIR: current, OTHER: 'keep' } }));
  await run.persist({ written: '/c/new', previous });
  expect(JSON.parse(run.settings()).env).toEqual({ OTHER: 'keep', ...(expected === undefined ? {} : { TMPDIR: expected }) });
});

function expectNoDrain({ drain }: ReturnType<typeof settlementIO>): void {
  expect(drain.drainMemoryQueue).not.toHaveBeenCalled();
  expect(drain.drainCurationQueue).not.toHaveBeenCalled();
}

function expectNoTrackerWork({ io }: ReturnType<typeof fixture>): void {
  expect(io.convergeArtifacts).not.toHaveBeenCalled();
  expect(io.rearmInference).not.toHaveBeenCalled();
  expect(io.applySentinel).not.toHaveBeenCalled();
}

it('does not replace settings when the install lock is lost at the rename', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-init-commit-'));
  try {
    const settings = path.join(dir, 'settings.json');
    await fs.writeFile(settings, '{}');
    const stillHeld = vi.fn(() => {
      expect(readFileSync(atomicTempPath(settings), 'utf-8')).toBe(CAPTURE);
      return false;
    }).mockReturnValueOnce(true);

    await expect(commitInitSettings(settings, CAPTURE, { stillHeld })).resolves.toBe(false);
    await expect(fs.readFile(settings, 'utf-8')).resolves.toBe('{}');
    await expect(fs.readdir(dir)).resolves.toEqual(['settings.json']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('settleManifestStep', () => {
  it.each([
    ['re-init', { ...DISABLED, hud: false }, RESET_WARNING.replace('Curation on.', 'HUD on, Curation on.')],
    ['reset', DISABLED, RESET_WARNING],
  ] as const)('keeps the old values after an unsaved %s and makes no queue call', async (_name, intended, warning) => {
    const run = fixture(PRIOR, intended);
    const value = await run.persist();
    const step = await run.settle({ ok: true, value });
    if (step.kind !== 'continue') throw new Error('Expected a non-fatal manifest write failure');
    await step.runDrain();

    expect(run.log.warn.mock.calls).toEqual([[warning]]);
    expect(run.log.setExitCode).not.toHaveBeenCalled();
    expect(step.value.messages).toEqual([
      { level: 'warn', text: 'Failed to write installation manifest (install succeeded): write failed' },
      { level: 'warn', text: 'Tracker selection (github) was not persisted — the sentinel and attempt counters are unchanged. Re-run devflow init, or devflow tracker --set github.' },
    ]);
    expect(run.captureIO.writeSettings).not.toHaveBeenCalled();
    expectNoTrackerWork(run);
    expectNoDrain(run.log);
  });

  it.each([
    ['HUD off', { ...PRIOR, memory: false, hud: false }, 'so these keep their old values until devflow init succeeds: HUD on.'],
    ['no change', { ...PRIOR, memory: false }, 'so the saved settings stay as they are until devflow init succeeds.'],
  ] as const)('warns once and retains the capture clause on an unsaved run with %s', async (_name, intended, warning) => {
    const run = fixture({ ...PRIOR, memory: false }, intended);
    const step = await run.settle({ ok: true, value: await run.persist() });
    if (step.kind !== 'continue') throw new Error('Expected init to continue');
    await step.runDrain();
    expect(run.log.warn.mock.calls).toEqual([[`Settings were not saved, ${warning} Session capture stays on.`]]);
    expectNoDrain(run.log);
  });

  it.each(['readFile', 'writeSettings'] as const)('warns once when %s fails during cleanup and keeps the exit code', async failed => {
    const run = fixture(null);
    run.captureIO[failed].mockRejectedValue(new Error('settings I/O failed'));
    const step = await run.settle({ ok: true, value: await run.persist() });
    if (step.kind !== 'continue') throw new Error('Expected init to continue');
    await step.runDrain();

    expect(run.settings()).toBe(CAPTURE);
    expect(run.log.warn.mock.calls).toEqual([[CAPTURE_WARNING]]);
    expect(run.log.setExitCode).not.toHaveBeenCalled();
    expectNoTrackerWork(run);
    expectNoDrain(run.log);
  });

  it.each([
    ['before cleanup', 1, 0],
    ['after its read', 2, 0],
    ['at its commit', 3, 1],
  ] as const)('stops without replacing settings when the lock is lost %s', async (_name, heldChecks, writeAttempts) => {
    const run = fixture(null);
    let checks = 0;
    run.stillHeld.mockImplementation(() => ++checks <= heldChecks);
    const step = await run.settle({ ok: true, value: await run.persist() });

    expect(step.kind).toBe('stop');
    expect(run.state.cleanup).toBe('lock-lost');
    expect(run.captureIO.writeSettings).toHaveBeenCalledTimes(writeAttempts);
    expect(run.settings()).toBe(CAPTURE);
    expect(run.log.warn.mock.calls).toEqual([[CAPTURE_WARNING]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expectNoDrain(run.log);
  });

  it('does not try to write when the lock is lost before the manifest write', async () => {
    const run = fixture(PRIOR);
    run.state.intended = DISABLED;
    run.stillHeld.mockReturnValue(false);
    const step = await run.settle({ ok: true, value: await run.persist() });

    expect(step.kind).toBe('stop');
    expect(run.io.writeManifest).not.toHaveBeenCalled();
    expect(run.captureIO.writeSettings).not.toHaveBeenCalled();
    expect(run.log.warn.mock.calls).toEqual([[RESET_WARNING]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expectNoTrackerWork(run);
    expectNoDrain(run.log);
  });

  it.each([
    ['all capture hooks', CAPTURE],
    ['one capture hook', '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/devflow/scripts/hooks/run-hook capture-turn"}]}]}}'],
    ['invalid JSON', '{invalid json'],
    ['a failed settings read', null],
  ])('warns once and stops after lock loss with %s', async (_name, text) => {
    const run = fixture(null);
    if (text === null) run.log.readSettings.mockRejectedValue(new Error('unreadable'));
    else run.log.readSettings.mockResolvedValue(text);
    const step = await run.settle({ ok: true, value: null });

    expect(step.kind).toBe('stop');
    expect(run.log.warn.mock.calls).toEqual([[CAPTURE_WARNING]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expectNoDrain(run.log);
  });

  it('reports lock loss without a capture warning when the settings file is absent', async () => {
    const run = fixture(null);
    run.log.readSettings.mockRejectedValue(Object.assign(new Error('no such file or directory'), { code: 'ENOENT' }));
    const step = await run.settle({ ok: true, value: null });

    expect(step.kind).toBe('stop');
    expect(run.log.error.mock.calls).toEqual([[
      'Devflow no longer holds the update lock.\nDevflow installed files. Run `devflow init` again to finish.',
    ]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expect(run.log.warn).not.toHaveBeenCalled();
    expectNoDrain(run.log);
  });

  it('keeps the lock refusal error without adding a capture warning when there are no hooks', async () => {
    const run = fixture(null);
    run.log.readSettings.mockResolvedValue('{}');
    const step = await run.settle({ ok: false, error: 'busy' });

    expect(step.kind).toBe('stop');
    expect(run.log.error.mock.calls).toEqual([[
      'another devflow proxy update is running\nDevflow installed files. Run `devflow init` again to finish.',
    ]]);
    expect(run.log.warn).not.toHaveBeenCalled();
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expectNoDrain(run.log);
  });

  it('reports a tracker exception after save without an unsaved warning or a drain', async () => {
    const run = fixture(null);
    run.io.writeManifest.mockResolvedValue(undefined);
    run.io.convergeArtifacts.mockImplementation(async () => {
      expect(run.state.persisted).toBe(true);
      throw new Error('tracker failed');
    });
    await expect(run.persist()).rejects.toThrow('tracker failed');
    expect(run.io.writeManifest).toHaveBeenCalledTimes(1);
    const step = await run.settle({ ok: false, error: 'work-failed' });

    expect(step.kind).toBe('stop');
    expect(run.log.error.mock.calls).toEqual([[
      'The Devflow proxy update failed.\nDevflow installed files. Run `devflow init` again to finish.',
    ]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expect(run.log.warn).not.toHaveBeenCalled();
    expect(run.log.readSettings).not.toHaveBeenCalled();
    expectNoDrain(run.log);
  });

  it('drains both queues exactly once after a saved manifest', async () => {
    const run = fixture(PRIOR);
    run.io.writeManifest.mockResolvedValue(undefined);
    const step = await run.settle({ ok: true, value: await run.persist() });
    if (step.kind !== 'continue') throw new Error('Expected init to continue');
    await step.runDrain();

    expect(run.log.drain.drainMemoryQueue.mock.calls).toEqual([[GIT_ROOT]]);
    expect(run.log.drain.drainCurationQueue.mock.calls).toEqual([[LEDGER_ROOT]]);
    expect(run.log.warn).not.toHaveBeenCalled();
    expect(run.log.setExitCode).not.toHaveBeenCalled();
  });
});
