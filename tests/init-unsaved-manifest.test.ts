import { promises as fs, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  commitInitSettings,
  persistInitManifest,
  settleManifestStep,
  type InitManifestState,
  type ManifestLockResult,
  type ManifestTrackerOutcome,
} from '../src/cli/commands/init.js';
import { atomicTempPath } from '../src/core/fs-atomic.js';
import type { ManifestData } from '../src/core/manifest.js';
import { makeManifest } from './helpers.js';

const PRIOR = makeManifest().features;
const DISABLED = { ...PRIOR, knowledge: false };
const SETTINGS = '{"env":{"USER_OPTION":"on"}}\n';
const RESET_WARNING = 'Settings were not saved, so these keep their old values until devflow init succeeds: ' +
  'Knowledge on.';

type Features = ManifestData['features'];

function settlementIO() {
  return { stopSpinner: vi.fn(), warn: vi.fn(), error: vi.fn(), setExitCode: vi.fn() };
}

function fixture(prior: Features | null, intended: Features = DISABLED) {
  const state: InitManifestState = { intended: prior ?? intended, persisted: false };
  const stillHeld = vi.fn(() => true);
  const io = {
    writeManifest: vi.fn(async () => { throw new Error('write failed'); }),
    convergeArtifacts: vi.fn(async () => ({ converged: true, agent: 'installed' } as const)),
    rearmInference: vi.fn(async () => ({ ok: true, value: undefined } as const)),
    applySentinel: vi.fn(async () => ({ ok: true, value: undefined } as const)),
  };
  const persist = () => persistInitManifest({
    devflowDir: '/devflow', claudeDir: '/claude', manifestData: makeManifest({ features: intended }),
    handle: { stillHeld }, io,
  }, state);
  const log = settlementIO();
  const settle = (lock: ManifestLockResult<ManifestTrackerOutcome>) => settleManifestStep({ lock, state, prior }, log);
  return { state, stillHeld, io, persist, log, settle };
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
      expect(readFileSync(atomicTempPath(settings), 'utf-8')).toBe(SETTINGS);
      return false;
    }).mockReturnValueOnce(true);

    await expect(commitInitSettings(settings, SETTINGS, { stillHeld })).resolves.toBe(false);
    await expect(fs.readFile(settings, 'utf-8')).resolves.toBe('{}');
    await expect(fs.readdir(dir)).resolves.toEqual(['settings.json']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('settleManifestStep', () => {
  it.each([
    ['re-init', { ...DISABLED, hud: false }, RESET_WARNING.replace('Knowledge on.', 'HUD on, Knowledge on.')],
    ['reset', DISABLED, RESET_WARNING],
  ] as const)('keeps the old values after an unsaved %s', async (_name, intended, warning) => {
    const run = fixture(PRIOR, intended);
    const value = await run.persist();
    const step = run.settle({ ok: true, value });
    if (step.kind !== 'continue') throw new Error('Expected a non-fatal manifest write failure');

    expect(run.log.warn.mock.calls).toEqual([[warning]]);
    expect(run.log.setExitCode).not.toHaveBeenCalled();
    expect(step.value.messages).toEqual([
      { level: 'warn', text: 'Failed to write installation manifest: write failed' },
      { level: 'warn', text: 'Tracker selection (github) was not persisted — the sentinel and attempt counters are unchanged. Re-run devflow init, or devflow tracker --set github.' },
    ]);
    expectNoTrackerWork(run);
  });

  it.each([
    ['HUD off', { ...PRIOR, hud: false }, 'so these keep their old values until devflow init succeeds: HUD on.'],
    ['no change', { ...PRIOR }, 'so the saved settings stay as they are until devflow init succeeds.'],
  ] as const)('warns once on an unsaved run with %s', async (_name, intended, warning) => {
    const run = fixture({ ...PRIOR }, intended);
    const step = run.settle({ ok: true, value: await run.persist() });
    if (step.kind !== 'continue') throw new Error('Expected init to continue');
    expect(run.log.warn.mock.calls).toEqual([[`Settings were not saved, ${warning}`]]);
  });

  it('gives no switch warning for an unsaved first install and keeps the exit code', async () => {
    const run = fixture(null);
    const step = run.settle({ ok: true, value: await run.persist() });
    if (step.kind !== 'continue') throw new Error('Expected init to continue');

    expect(run.log.warn).not.toHaveBeenCalled();
    expect(run.log.setExitCode).not.toHaveBeenCalled();
    expectNoTrackerWork(run);
  });

  it('does not try to write when the lock is lost before the manifest write', async () => {
    const run = fixture(PRIOR);
    run.state.intended = DISABLED;
    run.stillHeld.mockReturnValue(false);
    const step = run.settle({ ok: true, value: await run.persist() });

    expect(step.kind).toBe('stop');
    expect(run.io.writeManifest).not.toHaveBeenCalled();
    expect(run.log.warn.mock.calls).toEqual([[RESET_WARNING]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expectNoTrackerWork(run);
  });

  it.each([
    ['the install lock refuses', { ok: false, error: 'busy' }, 'another devflow proxy update is running'],
    ['the lock is lost', { ok: true, value: null }, 'Devflow no longer holds the update lock.'],
  ] as const)('stops with one error and the exit code when %s', async (_name, lock, reason) => {
    const run = fixture(null);
    const step = run.settle(lock);

    expect(step.kind).toBe('stop');
    expect(run.log.error.mock.calls).toEqual([[`${reason}\nDevflow installed files. Run \`devflow init\` again to finish.`]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expect(run.log.warn).not.toHaveBeenCalled();
  });

  it('reports a tracker exception after save without an unsaved warning', async () => {
    const run = fixture(null);
    run.io.writeManifest.mockResolvedValue(undefined);
    run.io.convergeArtifacts.mockImplementation(async () => {
      expect(run.state.persisted).toBe(true);
      throw new Error('tracker failed');
    });
    await expect(run.persist()).rejects.toThrow('tracker failed');
    expect(run.io.writeManifest).toHaveBeenCalledTimes(1);
    const step = run.settle({ ok: false, error: 'work-failed' });

    expect(step.kind).toBe('stop');
    expect(run.log.error.mock.calls).toEqual([[
      'The Devflow proxy update failed.\nDevflow installed files. Run `devflow init` again to finish.',
    ]]);
    expect(run.log.setExitCode.mock.calls).toEqual([[1]]);
    expect(run.log.warn).not.toHaveBeenCalled();
  });

  it('hands on the outcome of a saved manifest and warns of nothing', async () => {
    const run = fixture(PRIOR);
    run.io.writeManifest.mockResolvedValue(undefined);
    const value = await run.persist();
    const step = run.settle({ ok: true, value });

    expect(step).toEqual({ kind: 'continue', value });
    expect(run.log.warn).not.toHaveBeenCalled();
    expect(run.log.setExitCode).not.toHaveBeenCalled();
  });
});
