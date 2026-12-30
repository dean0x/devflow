import { describe, expect, it } from 'vitest';
import { unsavedManifestLines } from '../src/cli/commands/install-report.js';
import { makeManifest } from './helpers.js';

const SAVED = makeManifest().features;

const UNSAVED = { persisted: false, prior: null, intended: SAVED };

describe('unsavedManifestLines', () => {
  it('prints nothing without prior settings to name', () => {
    expect(unsavedManifestLines(UNSAVED)).toEqual([]);
  });

  it('prints nothing once the manifest is saved', () => {
    expect(unsavedManifestLines({ ...UNSAVED, persisted: true, prior: SAVED })).toEqual([]);
  });

  it('names HUD with its old value', () => {
    const prior = { ...SAVED, memory: false };
    expect(unsavedManifestLines({ ...UNSAVED, prior, intended: { ...prior, hud: false } })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so these keep their old values until devflow init succeeds: HUD on.',
    }]);
  });

  it('reports no change', () => {
    const prior = SAVED;
    expect(unsavedManifestLines({ ...UNSAVED, prior, intended: prior })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so the saved settings stay as they are until devflow init succeeds.',
    }]);
  });

  it('names every changed switch but never prints security mode, flags or framework names', () => {
    const prior = { ...SAVED, memory: false, security: 'managed' as const };
    const intended = {
      ...prior, ambient: false, memory: true, hud: false, knowledge: false,
      rules: false, behavior: true, tdd: false, design: true, proxy: true,
      compliance: { enabled: true, frameworks: ['untrusted framework'] }, security: 'none' as const, flags: {},
    };
    expect(unsavedManifestLines({ ...UNSAVED, prior, intended })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so these keep their old values until devflow init succeeds: ' +
        'HUD on, Knowledge on, Rules on, ' +
        'Behavior off, TDD on, Design off, Proxy off, Compliance off.',
    }]);
  });
});
