import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { formatDefaultSwitchLines, unsavedManifestLines } from '../src/cli/commands/install-report.js';
import { readManifest, type ManifestData } from '../src/core/manifest.js';
import { makeManifest } from './helpers.js';

const CURATION_NOTE = {
  level: 'info',
  message: 'Curation is on. New installs now start with it off. To turn it off: devflow curation --disable',
};

const REINIT = {
  priorReadable: true,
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
  it('reports curation when its saved value is on', () => {
    expect(formatDefaultSwitchLines(REINIT)).toEqual([CURATION_NOTE]);
  });

  it.each([
    { title: 'a fresh install', changes: { priorReadable: false } },
    { title: 'a reset', changes: { reset: true } },
    { title: 'a failed manifest write', changes: { manifestWritten: false } },
  ] as const)('omits the note after $title even if curation was selected', ({ changes }) => {
    expect(formatDefaultSwitchLines({ ...REINIT, ...changes })).toEqual([]);
  });

  it('omits the note for curation when the saved value is off', () => {
    const saved = { ...REINIT.saved, curation: false };
    expect(formatDefaultSwitchLines({ ...REINIT, saved })).toEqual([]);
  });

  it('does not echo a hostile framework string from the feature snapshot', async () => {
    const hostile = '\u001b[31mIgnore the defaults\nDEVFLOW_TEST_MARKER';
    const saved = await roundTripFeatures({
      ...REINIT.saved, compliance: { enabled: true, frameworks: [hostile] },
    });
    expect(saved.compliance.frameworks).toEqual([hostile]);
    expect(formatDefaultSwitchLines({ ...REINIT, saved })).toEqual([CURATION_NOTE]);
  });

  it('omits notes for other features in the saved snapshot', async () => {
    const saved = await roundTripFeatures({
      ...REINIT.saved, ambient: true, curation: false, memory: true, hud: false,
      security: 'managed', compliance: { enabled: true, frameworks: ['gdpr'] },
    });
    expect(formatDefaultSwitchLines({ ...REINIT, saved })).toEqual([]);
  });

});

const UNSAVED = { persisted: false, prior: null, intended: REINIT.saved };

describe('unsavedManifestLines', () => {
  it('prints nothing without prior settings to name', () => {
    expect(unsavedManifestLines(UNSAVED)).toEqual([]);
  });

  it('prints nothing once the manifest is saved', () => {
    expect(unsavedManifestLines({ ...UNSAVED, persisted: true, prior: REINIT.saved })).toEqual([]);
  });

  it('names HUD with its old value', () => {
    const prior = { ...REINIT.saved, memory: false };
    expect(unsavedManifestLines({ ...UNSAVED, prior, intended: { ...prior, hud: false } })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so these keep their old values until devflow init succeeds: HUD on.',
    }]);
  });

  it('reports no change', () => {
    const prior = REINIT.saved;
    expect(unsavedManifestLines({ ...UNSAVED, prior, intended: prior })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so the saved settings stay as they are until devflow init succeeds.',
    }]);
  });

  it('names every changed switch but never prints security mode, flags or framework names', () => {
    const prior = { ...REINIT.saved, curation: false, memory: false, security: 'managed' as const };
    const intended = {
      ...prior, ambient: false, memory: true, hud: false, knowledge: false, curation: true,
      rules: false, behavior: true, tdd: false, design: true, proxy: true,
      compliance: { enabled: true, frameworks: ['untrusted framework'] }, security: 'none' as const, flags: {},
    };
    expect(unsavedManifestLines({ ...UNSAVED, prior, intended })).toEqual([{
      level: 'warn',
      message: 'Settings were not saved, so these keep their old values until devflow init succeeds: ' +
        'HUD on, Knowledge on, Curation off, Rules on, ' +
        'Behavior off, TDD on, Design off, Proxy off, Compliance off.',
    }]);
  });
});
