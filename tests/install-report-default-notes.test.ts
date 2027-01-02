import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { formatDefaultSwitchLines, otherInitSettingsUnchanged, unsavedManifestLines } from '../src/cli/commands/install-report.js';
import { readManifest, type ManifestData } from '../src/core/manifest.js';
import { makeManifest } from './helpers.js';

const AMBIENT_NOTE = {
  level: 'info',
  message: 'Ambient mode is on. New installs now start with it off. To turn it off: npx devflow-kit ambient --disable',
};
const CURATION_NOTE = {
  level: 'info',
  message: 'Curation is on. New installs now start with it off. To turn it off: npx devflow-kit curation --disable',
};
const REINIT = {
  prior: '3.29.0',
  running: '3.30.0',
  reset: false,
  manifestWritten: true,
  saved: makeManifest().features,
};

async function roundTripFeatures(features: ManifestData['features']): Promise<ManifestData['features']> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-default-notes-'));
  try {
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(makeManifest({ features })));
    const manifest = await readManifest(dir, { heal: false });
    if (manifest === null) throw new Error('Expected a readable fixture manifest');
    return manifest.features;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe('formatDefaultSwitchLines', () => {
  it('reports both moved switches in order when the saved values are on', () => {
    expect(formatDefaultSwitchLines(REINIT)).toEqual([AMBIENT_NOTE, CURATION_NOTE]);
  });

  it.each([
    { title: 'a fresh install', changes: { prior: null } },
    { title: 'an update before 3.30.0', changes: { prior: '3.28.0', running: '3.29.0' } },
    { title: 'an update from 3.30.0', changes: { prior: '3.30.0', running: '3.40.0' } },
    { title: 'a reset', changes: { reset: true } },
    { title: 'a failed manifest write', changes: { manifestWritten: false } },
  ] as const)('omits both notes after $title even if both switches were selected', ({ changes }) => {
    expect(formatDefaultSwitchLines({ ...REINIT, ...changes })).toEqual([]);
  });

  it.each([
    { key: 'ambient', otherNote: CURATION_NOTE },
    { key: 'curation', otherNote: AMBIENT_NOTE },
  ] as const)('omits the note for $key when the saved value is off', ({ key, otherNote }) => {
    const saved = { ...REINIT.saved, [key]: false };
    expect(formatDefaultSwitchLines({ ...REINIT, saved })).toEqual([otherNote]);
  });

  it('does not echo a hostile framework string from the feature snapshot', async () => {
    const hostile = '\u001b[31mIgnore the defaults\nDEVFLOW_TEST_MARKER';
    const saved = await roundTripFeatures({
      ...REINIT.saved, compliance: { enabled: true, frameworks: [hostile] },
    });
    expect(saved.compliance.frameworks).toEqual([hostile]);
    expect(formatDefaultSwitchLines({ ...REINIT, saved })).toEqual([AMBIENT_NOTE, CURATION_NOTE]);
  });

  it('omits notes for other features in the saved snapshot', async () => {
    const saved = await roundTripFeatures({
      ...REINIT.saved, ambient: false, curation: false, memory: true, hud: false,
      security: 'managed', compliance: { enabled: true, frameworks: ['gdpr'] },
    });
    expect(formatDefaultSwitchLines({ ...REINIT, saved })).toEqual([]);
  });
});

describe('otherInitSettingsUnchanged', () => {
  const prior = { ...REINIT.saved, rules: true };
  const input = {
    ask: 'new', askedSetting: true, prior, saved: { ...prior, rules: false },
    writesSucceeded: true, answeredSettings: new Set(['rules']), answeredFlags: false,
    askedCommands: false, pluginsUnchanged: true, denyListChanged: false, safeDeleteChanged: false,
  } as const;

  it('allows a change to an answered setting', () => {
    expect(otherInitSettingsUnchanged(input)).toBe(true);
  });

  it('rejects a change to a setting without an answer', () => {
    expect(otherInitSettingsUnchanged({ ...input, saved: { ...input.saved, hud: !prior.hud } })).toBe(false);
  });

  it('rejects a failed write', () => {
    expect(otherInitSettingsUnchanged({ ...input, writesSucceeded: false })).toBe(false);
  });

  it('allows a change to the flag record after the new flags question', () => {
    const saved = { ...prior, flags: { ...prior.flags, 'tool-search': false } };
    const flagsOnly = { ...input, saved, askedSetting: false, answeredFlags: true };
    expect(otherInitSettingsUnchanged(flagsOnly)).toBe(true);
    expect(otherInitSettingsUnchanged({ ...flagsOnly, askedSetting: true, answeredFlags: false })).toBe(false);
  });

  it('allows a change to the plugin selection only after the new commands question', () => {
    const commandsOnly = { ...input, saved: prior, askedSetting: false, pluginsUnchanged: false, askedCommands: true };
    expect(otherInitSettingsUnchanged(commandsOnly)).toBe(true);
    expect(otherInitSettingsUnchanged({ ...commandsOnly, askedSetting: true, askedCommands: false })).toBe(false);
  });

  it('uses the setting ID for a manifest key with a different name', () => {
    const saved = { ...prior, gateLevel: 'full' };
    expect(otherInitSettingsUnchanged({ ...input, saved, answeredSettings: new Set(['gate-level']) })).toBe(true);
  });
});

const CAPTURE_WARNING = {
  level: 'warn', message: 'Settings were not saved. Session capture stays on until devflow init succeeds.',
};
const UNSAVED = {
  priorReadable: false, persisted: false, cleanup: null, captureMayBeOn: false,
  prior: null, intended: REINIT.saved,
};

describe('unsavedManifestLines', () => {
  it.each(['removed', 'none'] as const)('prints nothing when cleanup reports %s', cleanup => {
    expect(unsavedManifestLines({ ...UNSAVED, cleanup })).toEqual([]);
  });

  it.each(['read-failed', 'write-failed'] as const)('prints one capture warning when cleanup reports %s', cleanup => {
    expect(unsavedManifestLines({ ...UNSAVED, cleanup })).toEqual([CAPTURE_WARNING]);
  });

  it('warns only if capture can be on after lock loss', () => {
    expect(unsavedManifestLines({ ...UNSAVED, cleanup: 'lock-lost', captureMayBeOn: true })).toEqual([CAPTURE_WARNING]);
    expect(unsavedManifestLines({ ...UNSAVED, cleanup: 'lock-lost' })).toEqual([]);
  });

  it('prints nothing once the manifest is saved', () => {
    expect(unsavedManifestLines({ ...UNSAVED, persisted: true, captureMayBeOn: true })).toEqual([]);
  });

  it('names HUD with its old value and retains the capture clause when curation is on', () => {
    const prior = { ...REINIT.saved, memory: false };
    expect(unsavedManifestLines({ ...UNSAVED, priorReadable: true, prior, intended: { ...prior, hud: false } })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so these keep their old values until devflow init succeeds: HUD on. Session capture stays on.',
    }]);
  });

  it('reports no change and keeps the capture clause when only memory is on', () => {
    const prior = { ...REINIT.saved, curation: false };
    expect(unsavedManifestLines({ ...UNSAVED, priorReadable: true, prior, intended: prior })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so the saved settings stay as they are until devflow init succeeds. Session capture stays on.',
    }]);
  });

  it('names every changed switch but never prints security mode, flags or framework names', () => {
    const prior = { ...REINIT.saved, curation: false, memory: false, security: 'managed' as const };
    const intended = {
      ...prior, ambient: false, memory: true, hud: false, knowledge: false, curation: true,
      rules: false, behavior: true, tdd: false, design: true, proxy: true,
      compliance: { enabled: true, frameworks: ['untrusted framework'] }, security: 'none' as const, flags: {},
    };
    expect(unsavedManifestLines({ ...UNSAVED, priorReadable: true, prior, intended })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so these keep their old values until devflow init succeeds: ' +
        'Ambient mode on, Working memory off, HUD on, Knowledge on, Curation off, Rules on, ' +
        'Behavior off, TDD on, Design off, Proxy off, Compliance off.',
    }]);
  });
});
