import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { readManifest, readManifestPlugins, writeManifest, mergeManifestPlugins, resolvePluginList, detectUpgrade, syncManifestFeature, withoutManifestPlugins, removeManifestPlugins, type ManifestData } from '../src/core/manifest.js';
import { writeMachineFeature } from '../src/core/feature-switch.js';
import { readGateManifest } from '../src/core/gate-level.js';
import { getManifestLockPath } from '../src/core/manifest-lock.js';
import { makeManifest } from './helpers.js';

describe('readManifest', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it.each([
    ['an array', '["3.33.0"]'],
    ['null', 'null'],
    ['an oversized object', JSON.stringify(Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`setting-${i}`, '1.0.0'])))],
  ])('treats %s as a present record with no known settings', async (_label, knownSettings) => {
    const file = path.join(tmpDir, 'manifest.json');
    const body = JSON.stringify(makeManifest());
    await fs.writeFile(file, `${body.slice(0, -1)},"knownSettings":${knownSettings}}`);

    expect(await readManifest(tmpDir)).toMatchObject({ knownSettings: {} });
  });

  it('keeps valid versions through a heal and a feature update', async () => {
    const file = path.join(tmpDir, 'manifest.json');
    const body = JSON.stringify(makeManifest());
    await fs.writeFile(file, `${body.slice(0, -1)},"knownSettings":{"hud":"1.8.0","later-setting":"9.0.0",` +
      `"__proto__":"1.0.0","constructor":"1.0.0","prototype":"1.0.0","${'x'.repeat(51)}":"1.0.0",` +
      '"proxy":"2.0.0-rc.1","behavior":"3.5.0\\n","rules":"99999999999999999999.0.0","archive":null}}');

    expect((await readManifest(tmpDir))?.knownSettings).toEqual({ hud: '1.8.0', 'later-setting': '9.0.0' });
    expect(JSON.parse(await fs.readFile(file, 'utf-8')).knownSettings).toEqual({ hud: '1.8.0', 'later-setting': '9.0.0' });
    await syncManifestFeature(tmpDir, 'hud', false);
    expect(JSON.parse(await fs.readFile(file, 'utf-8')).knownSettings).toEqual({ hud: '1.8.0', 'later-setting': '9.0.0' });
  });

  it('leaves the known settings key absent in a legacy manifest', async () => {
    await writeManifest(tmpDir, makeManifest());
    expect(await readManifest(tmpDir)).not.toHaveProperty('knownSettings');
  });

  it('returns null for missing file', async () => {
    const result = await readManifest(tmpDir);
    expect(result).toBeNull();
  });

  it('returns null for corrupt JSON', async () => {
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), 'not-json{{{', 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).toBeNull();
  });

  it('returns null for invalid shape (missing required fields)', async () => {
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify({ foo: 'bar' }), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).toBeNull();
  });

  it.each([
    { label: 'null', versionField: { version: null }, defaultVersion: null },
    { label: 'empty', versionField: { version: '' }, defaultVersion: null },
    { label: 'absent', versionField: {}, defaultVersion: null },
    { label: 'numeric', versionField: { version: 3 }, defaultVersion: 3 },
  ])('keeps plugins with allowUnknownVersion for a $label version', async ({ versionField, defaultVersion }) => {
    const plugins = ['devflow-implement', 'devflow-code-review'];
    const { version: _version, features, ...data } = makeManifest({ plugins });
    const onDisk = { ...data, features: { ...features, learning: features.curation }, ...versionField };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(onDisk), 'utf-8');

    expect(await readManifest(tmpDir, { allowUnknownVersion: true })).toMatchObject({ version: 'unknown', plugins });
    expect(await readManifest(tmpDir)).toEqual(defaultVersion === null
      ? null
      : expect.objectContaining({ version: defaultVersion, plugins }));
  });

  it('returns null when features object is missing', async () => {
    const partial = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      installedAt: '2026-03-13T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(partial), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).toBeNull();
  });

  it('returns null when installedAt is missing', async () => {
    const partial = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true },
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(partial), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).toBeNull();
  });

  it('returns null when features has wrong types', async () => {
    const partial = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: 'yes', memory: true },
      installedAt: '2026-03-13T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(partial), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).toBeNull();
  });

  it('records an absent memory switch as on and does not write on the next read', async () => {
    const file = path.join(tmpDir, 'manifest.json');
    const { features: { memory, ...features }, ...data } = makeManifest();
    const raw = JSON.stringify({ ...data, features: { ...features, learning: features.curation } });
    await fs.writeFile(file, raw);

    expect((await readManifest(tmpDir))?.features.memory).toBe(true);
    const healed = await fs.readFile(file, 'utf-8');
    expect(JSON.parse(healed)).toMatchObject({ features: { memory: true } });

    const before = await fs.stat(file);
    expect((await readManifest(tmpDir))?.features.memory).toBe(true);
    expect((await fs.stat(file)).ino).toBe(before.ino);
    expect(await fs.readFile(file, 'utf-8')).toBe(healed);
  });

  it.each([false, true])('keeps an explicit memory value of %s without a heal', async (memory) => {
    const file = path.join(tmpDir, 'manifest.json');
    const data = makeManifest();
    const raw = JSON.stringify({ ...data, features: { ...data.features, learning: data.features.curation, memory } });
    await fs.writeFile(file, raw);

    expect((await readManifest(tmpDir))?.features.memory).toBe(memory);
    expect(await fs.readFile(file, 'utf-8')).toBe(raw);
  });

  it.each([null, 'false'])('rejects a non-boolean memory value of %j without a heal', async (memory) => {
    const file = path.join(tmpDir, 'manifest.json');
    const data = makeManifest();
    const raw = JSON.stringify({ ...data, features: { ...data.features, memory } });
    await fs.writeFile(file, raw);

    expect(await readManifest(tmpDir)).toBeNull();
    expect(await fs.readFile(file, 'utf-8')).toBe(raw);
  });

  it.each([{}, { memory: 'false' }])('strict manifest readers reject %j in place of a memory boolean', async (memoryField) => {
    const file = path.join(tmpDir, 'manifest.json');
    const { features: { memory, ...features }, ...data } = makeManifest();
    const raw = JSON.stringify({ ...data, features: { ...features, ...memoryField } });
    await fs.writeFile(file, raw);

    expect(await readManifestPlugins(tmpDir)).toBeNull();
    expect((await readGateManifest(tmpDir)).kind).toBe('rejected');
    expect(await fs.readFile(file, 'utf-8')).toBe(raw);
  });

  it('returns parsed manifest for valid data (without teams)', async () => {
    // Phase 2: use FlagsRecord (not string[]) and no deprecated viewMode field
    // so the round-trip is heal-free and the result deeply equals the input.
    const data: ManifestData = {
      version: '1.4.0',
      plugins: ['devflow-core-skills', 'devflow-implement'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, curation: false, rules: true, flags: {}, proxy: false, behavior: false, tdd: true, design: false, compliance: { enabled: false, frameworks: [] }, tracker: { provider: 'github' } },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    // The file holds both current keys, as every manifest this version writes does, so the read is heal-free.
    const onDisk = { ...data, features: { ...data.features, learning: false } };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(onDisk), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).toEqual(data);
    expect(JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8'))).toEqual(onDisk);
  });

  it('parses legacy manifest WITH teams field (key ignored, not rejected)', async () => {
    // Legacy manifests written before the teams field was removed must still parse.
    const legacyData = {
      version: '1.8.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { teams: true, ambient: true, memory: true, hud: true, knowledge: false, decisions: false, rules: true, flags: [] },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(legacyData), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    // teams key is silently dropped from the result
    expect((result!.features as Record<string, unknown>)['teams']).toBeUndefined();
    // Other fields preserved
    expect(result!.features.ambient).toBe(true);
    expect(result!.features.memory).toBe(true);
  });

  it('normalizes old manifest without rules to default true', async () => {
    const oldData = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: true, knowledge: true, decisions: true, flags: [] },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(oldData), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.rules).toBe(true);
  });

  it('normalizes old manifest without hud to defaults', async () => {
    const oldData = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(oldData), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.hud).toBe(false);
    // D-FEATURES-ABSENT-ON: an absent machine-wide switch reads as ON, as every gate reads it.
    expect(result!.features.knowledge).toBe(true);
    expect(result!.features.curation).toBe(true);
    expect(result!.features.rules).toBe(true);
    // Phase 2: flags migrated from absent (no flags in old JSON) → empty FlagsRecord
    expect(result!.features.flags).toEqual({});
    // learn field no longer exists in manifest
    expect((result!.features as Record<string, unknown>).learn).toBeUndefined();
  });

  it('normalizes an old manifest without the legacy learning key or the decisions key to ON (D-FEATURES-ABSENT-ON)', async () => {
    const oldData = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: true, knowledge: true, flags: [] },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(oldData), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    // 'decisions' was renamed to 'learning', then to 'curation' — all absent reads as ON, the value
    // every runtime gate (queue_read_gates, isMachineFeatureOn) already applies.
    expect(result!.features.curation).toBe(true);
  });

  it('normalizes old manifest without knowledge or kb to ON (D-FEATURES-ABSENT-ON)', async () => {
    const oldData = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: true, flags: [] },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(oldData), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.knowledge).toBe(true);
  });

  it('keeps explicit curation/knowledge values, and a legacy decisions:false still reads as curation off', async () => {
    const base = { version: '2.0.0', plugins: ['devflow-core-skills'], scope: 'user', installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const cases: Array<[Record<string, unknown>, { curation: boolean; knowledge: boolean }]> = [
      [{ learning: false, knowledge: false }, { curation: false, knowledge: false }],
      [{ learning: true, knowledge: true }, { curation: true, knowledge: true }],
      [{ decisions: false }, { curation: false, knowledge: true }],
      [{ decisions: false, learning: true }, { curation: true, knowledge: true }],
      [{ kb: false }, { curation: true, knowledge: false }],
    ];
    for (const [extra, expected] of cases) {
      await fs.writeFile(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ ...base, features: { ambient: true, memory: true, flags: {}, ...extra } }),
        'utf-8',
      );
      const result = await readManifest(tmpDir);
      expect(result, JSON.stringify(extra)).not.toBeNull();
      expect({ curation: result!.features.curation, knowledge: result!.features.knowledge }, JSON.stringify(extra)).toEqual(expected);
    }
  });

  it('reads the curation switch under curation and the legacy learning key: false wins, and the pre-rename key decides only when neither is a boolean (TP-10)', async () => {
    const base = { version: '2.0.0', plugins: ['devflow-core-skills'], scope: 'user', installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const cases: Array<[Record<string, unknown>, boolean]> = [
      [{ curation: false }, false],
      [{ curation: true }, true],
      [{ curation: true, learning: false }, false],
      [{ curation: false, learning: true }, false],
      [{ curation: false, learning: false }, false],
      [{ curation: true, learning: true }, true],
      [{ curation: true, decisions: false }, true],
      [{ learning: true, decisions: false }, true],
      [{ curation: 'x', decisions: false }, false],
      [{ curation: 'false' }, true],
      [{ curation: 'true', learning: false }, false],
    ];
    for (const [extra, expected] of cases) {
      await fs.writeFile(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ ...base, features: { ambient: true, memory: true, flags: {}, ...extra } }),
        'utf-8',
      );
      const result = await readManifest(tmpDir);
      expect(result, JSON.stringify(extra)).not.toBeNull();
      expect(result!.features.curation, JSON.stringify(extra)).toBe(expected);
    }
  });

  describe('the curation mirror heal (TP-10, heal half)', () => {
    const rawOf = (features: Record<string, unknown>): string => JSON.stringify({
      version: '2.0.0', plugins: [], scope: 'user', installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      features: { ambient: true, memory: true, hud: false, knowledge: true, rules: true, flags: {}, proxy: false, ...features },
    });
    const featuresOnDisk = async (): Promise<Record<string, unknown>> =>
      (JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> }).features;

    it.each([
      ['a disagreeing pair', { curation: false, learning: true }, false],
      ['a disagreeing pair, the other way', { curation: true, learning: false }, false],
      ['the pre-rename key alone (a 3.7.0 manifest)', { learning: false }, false],
      ['the pre-rename key alone, on', { learning: true }, true],
      ['the new key alone', { curation: false }, false],
      ['neither key (an absent switch reads on)', {}, true],
      ['the oldest key alone', { decisions: false }, false],
    ] as const)('%s: one read writes both keys to the resolved value, and drops decisions', async (_label, extra, resolved) => {
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), rawOf(extra), 'utf-8');
      expect((await readManifest(tmpDir))!.features.curation).toBe(resolved);
      const healed = await featuresOnDisk();
      expect(healed.curation).toBe(resolved);
      expect(healed.learning).toBe(resolved);
      expect('decisions' in healed).toBe(false);
    });

    it('a second read writes nothing', async () => {
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), rawOf({ curation: true, learning: false }), 'utf-8');
      await readManifest(tmpDir);
      const first = await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8');
      const firstStat = await fs.stat(path.join(tmpDir, 'manifest.json'));
      await readManifest(tmpDir);
      expect(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')).toBe(first);
      expect((await fs.stat(path.join(tmpDir, 'manifest.json'))).mtimeMs).toBe(firstStat.mtimeMs);
    });

    it('a pair that is present and equal needs no heal: the file is left byte-identical', async () => {
      const body = rawOf({ curation: false, learning: false });
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), body, 'utf-8');
      expect((await readManifest(tmpDir))!.features.curation).toBe(false);
      expect(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')).toBe(body);
    });

    it('a present decisions key alone is a defect even when the pair is equal', async () => {
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), rawOf({ curation: true, learning: true, decisions: false }), 'utf-8');
      expect((await readManifest(tmpDir))!.features.curation).toBe(true);
      expect('decisions' in (await featuresOnDisk())).toBe(false);
    });

    it('a heal-write failure still returns the resolved switch and leaves the file as it was', async () => {
      const body = rawOf({ curation: false, learning: true });
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), body, 'utf-8');
      // Reject the atomic rename at the seam. A read-only directory does not stop a write
      // under root, so a chmod would leave the failure path unexercised on a root runner.
      const renameSpy = vi.spyOn(fs, 'rename').mockRejectedValue(new Error('ENOSPC: no space left on device'));
      try {
        expect((await readManifest(tmpDir))!.features.curation).toBe(false);
        expect(renameSpy, 'the heal tried to write').toHaveBeenCalled();
      } finally {
        renameSpy.mockRestore();
      }
      expect(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8'), 'the failed heal changed nothing on disk').toBe(body);
    });

    describe('the heal and a toggle share one lock (no lost update)', () => {
      const manifestFile = (): string => path.join(tmpDir, 'manifest.json');

      it('a --disable that lands between the heal\'s read and its write survives, both keys false', async () => {
        await fs.writeFile(manifestFile(), rawOf({ curation: true, learning: true, decisions: true }), 'utf-8');

        // The first read of the manifest is the heal's parse. Land the disable right
        // after it, so the heal holds the snapshot from before the disable.
        const realReadFile = fs.readFile.bind(fs);
        let injected = false;
        vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
          const content = await realReadFile(...args);
          if (!injected && String(args[0]) === manifestFile()) {
            injected = true;
            expect((await writeMachineFeature(tmpDir, 'curation', false)).ok).toBe(true);
          }
          return content;
        }) as typeof fs.readFile);

        await readManifest(tmpDir);

        expect(injected).toBe(true);
        const onDisk = await featuresOnDisk();
        expect(onDisk.curation).toBe(false);
        expect(onDisk.learning).toBe(false);
      });

      it('a heal whose lock directory was replaced before its write skips the write, and the next read heals', async () => {
        const body = rawOf({ curation: false, learning: true });
        await fs.writeFile(manifestFile(), body, 'utf-8');
        const lockDir = getManifestLockPath(tmpDir);

        // The first read is the heal's parse; the second is its check under the lock.
        // After the second, another caller takes the path: a new directory is made
        // before the heal's own is moved away, so the two never share an inode.
        const realReadFile = fs.readFile.bind(fs);
        let reads = 0;
        vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
          const content = await realReadFile(...args);
          if (String(args[0]) === manifestFile() && ++reads === 2) {
            await fs.mkdir(`${lockDir}.other`);
            await fs.rename(lockDir, `${lockDir}.gone`);
            await fs.rename(`${lockDir}.other`, lockDir);
            await fs.rm(`${lockDir}.gone`, { recursive: true });
          }
          return content;
        }) as typeof fs.readFile);

        expect((await readManifest(tmpDir))!.features.curation, 'the read still answers the resolved switch').toBe(false);
        expect(reads).toBe(2);
        expect(await fs.readFile(manifestFile(), 'utf-8'), 'the heal wrote nothing').toBe(body);
        expect((await fs.stat(lockDir)).isDirectory(), 'the lock of the other caller stands').toBe(true);

        vi.restoreAllMocks();
        await fs.rmdir(lockDir);
        await readManifest(tmpDir);
        const healed = await featuresOnDisk();
        expect(healed.curation).toBe(false);
        expect(healed.learning).toBe(false);
      });

      it('a read that skipped the heal leaves the next read to heal it, once', async () => {
        const body = rawOf({ curation: false, learning: true });
        await fs.writeFile(manifestFile(), body, 'utf-8');
        await fs.mkdir(getManifestLockPath(tmpDir));

        // The lock is held: the read returns the resolved switch and writes nothing.
        expect((await readManifest(tmpDir))!.features.curation).toBe(false);
        expect(await fs.readFile(manifestFile(), 'utf-8')).toBe(body);

        await fs.rmdir(getManifestLockPath(tmpDir));
        await readManifest(tmpDir);
        const healed = await featuresOnDisk();
        expect(healed.curation).toBe(false);
        expect(healed.learning).toBe(false);

        const first = await fs.readFile(manifestFile(), 'utf-8');
        const firstStat = await fs.stat(manifestFile());
        await readManifest(tmpDir);
        expect(await fs.readFile(manifestFile(), 'utf-8')).toBe(first);
        expect((await fs.stat(manifestFile())).mtimeMs).toBe(firstStat.mtimeMs);
      });

      it('a heal that waited for nobody leaves no lock behind', async () => {
        await fs.writeFile(manifestFile(), rawOf({ curation: true, learning: false }), 'utf-8');
        await readManifest(tmpDir);
        await expect(fs.stat(getManifestLockPath(tmpDir))).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await fs.readdir(tmpDir)).sort()).toEqual(['manifest.json']);
      });

      it('a heal still writes both keys to the resolved value when the bytes did not change', async () => {
        await fs.writeFile(manifestFile(), rawOf({ curation: true, learning: false }), 'utf-8');
        expect((await readManifest(tmpDir))!.features.curation).toBe(false);
        const healed = await featuresOnDisk();
        expect(healed.curation).toBe(false);
        expect(healed.learning).toBe(false);
      });
    });
  });

  describe('writeManifest keeps the pre-rename key as a copy of the curation key (TP-11)', () => {
    const dataWith = (curation: boolean): ManifestData => ({
      version: '3.8.0', plugins: [], scope: 'user',
      features: {
        ambient: true, memory: true, hud: false, knowledge: true, curation, rules: true, flags: {}, proxy: false,
        behavior: false, tdd: true, compliance: { enabled: false, frameworks: [] }, tracker: { provider: 'github' },
      },
      installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    });

    it.each([true, false])('curation=%s is written under both current keys', async (value) => {
      await writeManifest(tmpDir, dataWith(value));
      const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
      expect(onDisk.features.curation).toBe(value);
      expect(onDisk.features.learning).toBe(value);
    });

    it('a round trip through write and read is heal-free and keeps the value', async () => {
      await writeManifest(tmpDir, dataWith(false));
      const body = await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8');
      expect((await readManifest(tmpDir))!.features.curation).toBe(false);
      expect(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')).toBe(body);
    });

    it('never writes a decisions key', async () => {
      await writeManifest(tmpDir, dataWith(true));
      const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
      expect('decisions' in onDisk.features).toBe(false);
    });

    it('a toggle through syncManifestFeature keeps both keys equal', async () => {
      await writeManifest(tmpDir, dataWith(false));
      await syncManifestFeature(tmpDir, 'hud', true);
      const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
      expect(onDisk.features).toMatchObject({ hud: true, curation: false, learning: false });
    });

    it('syncManifestFeature of the curation key writes the new value to both keys', async () => {
      await writeManifest(tmpDir, dataWith(false));
      await syncManifestFeature(tmpDir, 'curation', true);
      const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
      expect(onDisk.features).toMatchObject({ curation: true, learning: true });
    });
  });

  it('a toggle through syncManifestFeature keeps a disagreeing curation key and legacy learning key pair off', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({
        version: '2.0.0', plugins: [], scope: 'user', installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        features: { ambient: true, memory: true, hud: false, curation: false, learning: true, flags: {} },
      }),
      'utf-8',
    );
    await syncManifestFeature(tmpDir, 'hud', true);
    const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
    expect(onDisk.features).toMatchObject({ hud: true, curation: false, learning: false });
    expect((await readManifest(tmpDir))!.features.curation).toBe(false);
  });

  it('a toggle through syncManifestFeature never writes an absent curation/knowledge key back as false', async () => {
    // Pre-fix, `devflow hud --enable` on an older manifest persisted the reader's
    // `false` default — silently switching curation and knowledge off machine-wide.
    await fs.writeFile(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({ version: '2.0.0', plugins: [], scope: 'user', features: { ambient: true, memory: true, hud: false, flags: {} }, installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }),
      'utf-8',
    );
    await syncManifestFeature(tmpDir, 'hud', true);
    const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> };
    expect(onDisk.features).toMatchObject({ hud: true, curation: true, learning: true, knowledge: true });
  });

  it('heals features.kb to features.knowledge on disk', async () => {
    const oldData = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: true, kb: true, flags: [] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(oldData), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.knowledge).toBe(true);

    // Verify the file was healed on disk
    const healed = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8'));
    expect(healed.features.knowledge).toBe(true);
    expect(healed.features.kb).toBeUndefined();
  });

  it('normalizes missing viewMode to undefined', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [] },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.viewMode).toBeUndefined();
  });

  it('preserves valid viewMode values (verbose, focus, default)', async () => {
    for (const mode of ['verbose', 'focus', 'default'] as const) {
      const data = {
        version: '1.4.0',
        plugins: ['devflow-core-skills'],
        scope: 'user',
        features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], viewMode: mode },
        installedAt: '2026-03-01T00:00:00.000Z',
        updatedAt: '2026-03-13T00:00:00.000Z',
      };
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
      const result = await readManifest(tmpDir);
      expect(result).not.toBeNull();
      // Phase 2: viewMode folded into flags['view-mode']; deprecated field stripped
      expect(result!.features.flags['view-mode']).toBe(mode);
      expect(result!.features.viewMode).toBeUndefined();
    }
  });

  it('normalizes invalid viewMode string to undefined', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], viewMode: 'invalid-mode' },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.viewMode).toBeUndefined();
  });

  it('normalizes non-string viewMode to undefined', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], viewMode: 42 },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.viewMode).toBeUndefined();
  });

  it('parses manifest with security=user', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], security: 'user' },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.security).toBe('user');
  });

  it('parses manifest with security=managed', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], security: 'managed' },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.security).toBe('managed');
  });

  it('parses manifest with security=none', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], security: 'none' },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.security).toBe('none');
  });

  it('normalizes absent security field to undefined (back-compat with pre-Phase-F manifests)', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [] },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    // Pre-Phase-F manifests have no security field → reads as undefined
    expect(result!.features.security).toBeUndefined();
  });

  it('normalizes invalid security value to undefined', async () => {
    const data = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], security: 'invalid-value' },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.security).toBeUndefined();
  });

  it('security field round-trips through write/read', async () => {
    const data: ManifestData = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: true, flags: [], security: 'user' },
      installedAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.security).toBe('user');
  });
});

describe('writeManifest', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('creates manifest file', async () => {
    const data: ManifestData = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: false, flags: [] },
      installedAt: '2026-03-13T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await writeManifest(tmpDir, data);
    const content = await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8');
    expect(JSON.parse(content)).toEqual(data);
  });

  it('does NOT include teams field in written output', async () => {
    const data: ManifestData = {
      version: '1.4.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: false, flags: [] },
      installedAt: '2026-03-13T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await writeManifest(tmpDir, data);
    const content = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8'));
    expect('teams' in (content.features ?? {})).toBe(false);
  });

  it('overwrites existing manifest', async () => {
    const old: ManifestData = {
      version: '1.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: false, memory: false, hud: false, knowledge: false, decisions: false, rules: false, flags: [] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await writeManifest(tmpDir, old);

    const updated: ManifestData = { ...old, version: '1.4.0', updatedAt: '2026-03-13T00:00:00.000Z' };
    await writeManifest(tmpDir, updated);

    const result = await readManifest(tmpDir);
    expect(result?.version).toBe('1.4.0');
  });

  it('creates parent directory if needed', async () => {
    const nestedDir = path.join(tmpDir, 'nested', 'devflow');
    const data: ManifestData = {
      version: '1.4.0',
      plugins: [],
      scope: 'user',
      features: { ambient: false, memory: false, hud: false, knowledge: false, decisions: false, rules: false, flags: [] },
      installedAt: '2026-03-13T00:00:00.000Z',
      updatedAt: '2026-03-13T00:00:00.000Z',
    };
    await writeManifest(nestedDir, data);
    const result = await readManifest(nestedDir);
    expect(result?.version).toBe('1.4.0');
  });
});

describe('manifest scope is pinned to user (D-MANIFEST-SCOPE-PINNED, TP-11)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-scope-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  /** A manifest whose features are all non-default, so a reset would show. */
  function nonDefaultManifest(scope: unknown): Record<string, unknown> {
    const base: Record<string, unknown> = {
      version: '2.4.0',
      plugins: ['devflow-implement'],
      features: {
        ambient: false, memory: false, hud: true, knowledge: false, learning: false, rules: false,
        flags: {}, proxy: true, tracker: { provider: 'jira' },
      },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    return scope === undefined ? base : { ...base, scope };
  }

  for (const [label, scope] of [['local', 'local'], ['missing', undefined]] as const) {
    it(`a manifest with scope ${label} reads with every feature intact and scope 'user'`, async () => {
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(nonDefaultManifest(scope)), 'utf-8');
      const result = await readManifest(tmpDir);
      expect(result).not.toBeNull();
      expect(result!.scope).toBe('user');
      expect(result!.plugins).toEqual(['devflow-implement']);
      expect(result!.features).toMatchObject({
        ambient: false, memory: false, hud: true, knowledge: false, curation: false, rules: false,
        proxy: true, tracker: { provider: 'jira' },
      });
    });

    it(`a write after reading a scope-${label} manifest records 'user'`, async () => {
      await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(nonDefaultManifest(scope)), 'utf-8');
      await syncManifestFeature(tmpDir, 'hud', false);
      const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as Record<string, unknown>;
      expect(onDisk.scope).toBe('user');
      expect((onDisk.features as Record<string, unknown>).memory).toBe(false);
    });
  }

  it('writeManifest records user whatever scope the caller holds', async () => {
    const legacy = { ...makeManifest(), scope: 'local' } as unknown as ManifestData;
    await writeManifest(tmpDir, legacy);
    const onDisk = JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as Record<string, unknown>;
    expect(onDisk.scope).toBe('user');
  });
});

describe('mergeManifestPlugins', () => {
  it('returns union of existing and new plugins', () => {
    const result = mergeManifestPlugins(
      ['devflow-core-skills', 'devflow-implement'],
      ['devflow-code-review', 'devflow-debug'],
    );
    expect(result).toEqual(['devflow-core-skills', 'devflow-implement', 'devflow-code-review', 'devflow-debug']);
  });

  it('does not create duplicates', () => {
    const result = mergeManifestPlugins(
      ['devflow-core-skills', 'devflow-implement'],
      ['devflow-implement', 'devflow-code-review'],
    );
    expect(result).toEqual(['devflow-core-skills', 'devflow-implement', 'devflow-code-review']);
  });

  it('preserves order (existing first)', () => {
    const result = mergeManifestPlugins(
      ['b', 'a'],
      ['c', 'a'],
    );
    expect(result).toEqual(['b', 'a', 'c']);
  });

  it('returns empty array when both inputs are empty', () => {
    const result = mergeManifestPlugins([], []);
    expect(result).toEqual([]);
  });

  it('returns new plugins when existing is empty', () => {
    const result = mergeManifestPlugins([], ['devflow-core-skills', 'devflow-debug']);
    expect(result).toEqual(['devflow-core-skills', 'devflow-debug']);
  });

  it('returns existing plugins when new is empty', () => {
    const result = mergeManifestPlugins(['devflow-core-skills', 'devflow-debug'], []);
    expect(result).toEqual(['devflow-core-skills', 'devflow-debug']);
  });
});

describe('withoutManifestPlugins (pure, D-UNINSTALL-DROPS-PLUGIN)', () => {
  const NOW = '2026-10-10T00:00:00.000Z';
  const raw = {
    version: '3.2.0',
    plugins: ['devflow-core-skills', 'devflow-explore', 'devflow-plan'],
    scope: 'user',
    knownPlugins: ['devflow-core-skills', 'devflow-explore', 'devflow-plan'],
    futureKey: { keep: 1 },
    features: { ambient: false, memory: true, tracker: { provider: 'jira' } },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  it('drops the named plugins and refreshes updatedAt, carrying every other key verbatim', () => {
    expect(withoutManifestPlugins(raw, ['devflow-explore'], NOW)).toEqual({
      ...raw,
      plugins: ['devflow-core-skills', 'devflow-plan'],
      updatedAt: NOW,
    });
  });

  it('leaves knownPlugins alone: a removed plugin stays known, so a re-init does not adopt it as new', () => {
    const next = withoutManifestPlugins(raw, ['devflow-explore'], NOW) as { knownPlugins: string[] };
    expect(next.knownPlugins).toEqual(raw.knownPlugins);
  });

  it('drops several at once and keeps the order of the rest', () => {
    const next = withoutManifestPlugins(raw, ['devflow-plan', 'devflow-core-skills'], NOW) as { plugins: string[] };
    expect(next.plugins).toEqual(['devflow-explore']);
  });

  it('is null when none of the names is listed (nothing to write)', () => {
    expect(withoutManifestPlugins(raw, ['devflow-debug'], NOW)).toBeNull();
    expect(withoutManifestPlugins(raw, [], NOW)).toBeNull();
  });

  it('drops a record that holds a legacy name when its current plugin is named', () => {
    const legacy = { ...raw, plugins: ['devflow-core-skills', 'devflow-specify', 'devflow-explore'] };
    expect(withoutManifestPlugins(legacy, ['devflow-plan'], NOW)).toEqual({
      ...legacy,
      plugins: ['devflow-core-skills', 'devflow-explore'],
      updatedAt: NOW,
    });
  });

  it('drops a record that holds the current name when a legacy name is named', () => {
    const next = withoutManifestPlugins(raw, ['devflow-specify'], NOW) as { plugins: string[] };
    expect(next.plugins).toEqual(['devflow-core-skills', 'devflow-explore']);
  });

  it('keeps a record that is neither named nor the legacy name of a named plugin', () => {
    const odd = { ...raw, plugins: ['devflow-specify', 'devflow-frontend-design', 'devflow-not-a-plugin', 'constructor'] };
    const next = withoutManifestPlugins(odd, ['devflow-plan'], NOW) as { plugins: string[] };
    expect(next.plugins).toEqual(['devflow-frontend-design', 'devflow-not-a-plugin', 'constructor']);
  });

  it('still drops a name the registry does not know when the record holds it exactly', () => {
    const odd = { ...raw, plugins: ['devflow-core-skills', 'devflow-not-a-plugin'] };
    const next = withoutManifestPlugins(odd, ['devflow-not-a-plugin'], NOW) as { plugins: string[] };
    expect(next.plugins).toEqual(['devflow-core-skills']);
  });

  it('is null for anything that is not a manifest-shaped object', () => {
    for (const bad of [undefined, null, 42, 'x', [], {}, { plugins: 'devflow-explore' }, { plugins: null }]) {
      expect(withoutManifestPlugins(bad, ['devflow-explore'], NOW)).toBeNull();
    }
  });

  it('keeps entries it does not own: a non-string entry is neither matched nor dropped', () => {
    const odd = { ...raw, plugins: ['devflow-explore', 7, null, 'devflow-plan'] };
    expect((withoutManifestPlugins(odd, ['devflow-explore'], NOW) as { plugins: unknown[] }).plugins).toEqual([7, null, 'devflow-plan']);
  });

  it('never mutates its input', () => {
    const snapshot = JSON.stringify(raw);
    withoutManifestPlugins(raw, ['devflow-explore'], NOW);
    expect(JSON.stringify(raw)).toBe(snapshot);
  });
});

describe('removeManifestPlugins (I/O, D-UNINSTALL-DROPS-PLUGIN)', () => {
  let tmpDir: string;
  const manifestPath = (): string => path.join(tmpDir, 'manifest.json');
  const seed = (extra: Record<string, unknown> = {}): string => JSON.stringify({
    version: '3.2.0',
    plugins: ['devflow-core-skills', 'devflow-explore'],
    scope: 'user',
    futureKey: ['a newer devflow wrote this'],
    features: { ambient: false, memory: false },
    installedAt: 'then',
    updatedAt: 'then',
    ...extra,
  });

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-remove-'));
  });

  afterEach(async () => {
    await fs.chmod(tmpDir, 0o700).catch(() => undefined);
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('rewrites the manifest without the plugin and keeps every key it does not model', async () => {
    await fs.writeFile(manifestPath(), seed(), 'utf-8');

    const result = await removeManifestPlugins(tmpDir, ['devflow-explore']);

    expect(result).toEqual({ ok: true, removed: ['devflow-explore'] });
    const onDisk = JSON.parse(await fs.readFile(manifestPath(), 'utf-8')) as Record<string, unknown>;
    expect(onDisk.plugins).toEqual(['devflow-core-skills']);
    expect(onDisk.futureKey, 'a key ManifestData does not model survives').toEqual(['a newer devflow wrote this']);
    expect(onDisk.features).toEqual({ ambient: false, memory: false });
    expect(onDisk.installedAt).toBe('then');
    expect(onDisk.updatedAt).not.toBe('then');
    expect((await fs.readFile(manifestPath(), 'utf-8')).endsWith('}\n'), 'the manifest writer\'s own format').toBe(true);
    expect(await fs.readdir(tmpDir), 'no temp file is left behind').toEqual(['manifest.json']);
  });

  it('removes the record of a legacy name when the current plugin is removed', async () => {
    await fs.writeFile(manifestPath(), seed({ plugins: ['devflow-core-skills', 'devflow-specify'] }), 'utf-8');

    const result = await removeManifestPlugins(tmpDir, ['devflow-plan']);

    expect(result).toEqual({ ok: true, removed: ['devflow-specify'] });
    const onDisk = JSON.parse(await fs.readFile(manifestPath(), 'utf-8')) as Record<string, unknown>;
    expect(onDisk.plugins).toEqual(['devflow-core-skills']);
  });

  it('writes nothing when the plugin is not listed: the bytes are identical', async () => {
    const body = seed();
    await fs.writeFile(manifestPath(), body, 'utf-8');

    expect(await removeManifestPlugins(tmpDir, ['devflow-plan'])).toEqual({ ok: true, removed: [] });

    expect(await fs.readFile(manifestPath(), 'utf-8')).toBe(body);
  });

  it('is a quiet no-op without a usable manifest, and creates none', async () => {
    expect(await removeManifestPlugins(tmpDir, ['devflow-explore'])).toEqual({ ok: true, removed: [] });
    await expect(fs.access(manifestPath())).rejects.toThrow();

    await fs.writeFile(manifestPath(), '{ not json', 'utf-8');
    expect(await removeManifestPlugins(tmpDir, ['devflow-explore'])).toEqual({ ok: true, removed: [] });
    expect(await fs.readFile(manifestPath(), 'utf-8')).toBe('{ not json');
  });

  it('reports a write failure as a value, leaving the manifest as it was', async () => {
    if (process.getuid?.() === 0) return; // root ignores directory permissions
    const body = seed();
    await fs.writeFile(manifestPath(), body, 'utf-8');
    await fs.chmod(tmpDir, 0o500);

    const result = await removeManifestPlugins(tmpDir, ['devflow-explore']);

    expect(result.ok).toBe(false);
    await fs.chmod(tmpDir, 0o700);
    expect(await fs.readFile(manifestPath(), 'utf-8')).toBe(body);
  });
});

describe('detectUpgrade', () => {
  it('detects fresh install (no previous version)', () => {
    const result = detectUpgrade('1.4.0', null);
    expect(result).toEqual({
      isUpgrade: false,
      isDowngrade: false,
      isSameVersion: false,
      previousVersion: null,
    });
  });

  it('detects same version', () => {
    const result = detectUpgrade('1.4.0', '1.4.0');
    expect(result.isSameVersion).toBe(true);
    expect(result.isUpgrade).toBe(false);
    expect(result.isDowngrade).toBe(false);
    expect(result.previousVersion).toBe('1.4.0');
  });

  it('detects upgrade (newer version)', () => {
    const result = detectUpgrade('2.0.0', '1.4.0');
    expect(result.isUpgrade).toBe(true);
    expect(result.isDowngrade).toBe(false);
    expect(result.isSameVersion).toBe(false);
    expect(result.previousVersion).toBe('1.4.0');
  });

  it('detects minor upgrade', () => {
    const result = detectUpgrade('1.5.0', '1.4.0');
    expect(result.isUpgrade).toBe(true);
  });

  it('detects patch upgrade', () => {
    const result = detectUpgrade('1.4.1', '1.4.0');
    expect(result.isUpgrade).toBe(true);
  });

  it('detects downgrade', () => {
    const result = detectUpgrade('1.0.0', '1.4.0');
    expect(result.isDowngrade).toBe(true);
    expect(result.isUpgrade).toBe(false);
    expect(result.previousVersion).toBe('1.4.0');
  });

  it('handles unparseable versions gracefully', () => {
    const result = detectUpgrade('not-a-version', '1.4.0');
    expect(result.isUpgrade).toBe(false);
    expect(result.isDowngrade).toBe(false);
    expect(result.isSameVersion).toBe(false);
    expect(result.previousVersion).toBe('1.4.0');
  });

  it('handles unparseable installed version gracefully', () => {
    const result = detectUpgrade('1.4.0', 'garbage');
    expect(result.isUpgrade).toBe(false);
    expect(result.isDowngrade).toBe(false);
    expect(result.isSameVersion).toBe(false);
    expect(result.previousVersion).toBe('garbage');
  });

  it('detects upgrade with v-prefixed current version', () => {
    const result = detectUpgrade('v2.0.0', '1.4.0');
    expect(result.isUpgrade).toBe(true);
    expect(result.isDowngrade).toBe(false);
    expect(result.previousVersion).toBe('1.4.0');
  });

  it('detects upgrade with v-prefixed installed version', () => {
    const result = detectUpgrade('2.0.0', 'v1.4.0');
    expect(result.isUpgrade).toBe(true);
    expect(result.isDowngrade).toBe(false);
    expect(result.previousVersion).toBe('v1.4.0');
  });

  it('detects same version with both v-prefixed', () => {
    const result = detectUpgrade('v1.4.0', 'v1.4.0');
    expect(result.isSameVersion).toBe(true);
    expect(result.isUpgrade).toBe(false);
    expect(result.isDowngrade).toBe(false);
  });

  it('detects downgrade with v-prefixed versions', () => {
    const result = detectUpgrade('v1.0.0', 'v1.4.0');
    expect(result.isDowngrade).toBe(true);
    expect(result.isUpgrade).toBe(false);
  });
});

describe('resolvePluginList', () => {
  const existingManifest: ManifestData = {
    version: '1.0.0',
    plugins: ['devflow-core-skills', 'devflow-implement'],
    scope: 'user',
    features: { ambient: true, memory: true, hud: false, knowledge: false, decisions: false, rules: false, flags: [] },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  it('replaces plugin list on full install (no existing manifest)', () => {
    const result = resolvePluginList(
      ['devflow-core-skills', 'devflow-code-review'],
      null,
      false,
    );
    expect(result).toEqual(['devflow-core-skills', 'devflow-code-review']);
  });

  it('replaces plugin list on full install (existing manifest present)', () => {
    const result = resolvePluginList(
      ['devflow-core-skills', 'devflow-code-review'],
      existingManifest,
      false,
    );
    expect(result).toEqual(['devflow-core-skills', 'devflow-code-review']);
  });

  it('merges plugins on partial install with existing manifest', () => {
    const result = resolvePluginList(
      ['devflow-code-review', 'devflow-debug'],
      existingManifest,
      true,
    );
    expect(result).toEqual(['devflow-core-skills', 'devflow-implement', 'devflow-code-review', 'devflow-debug']);
  });

  it('does not duplicate plugins on partial install merge', () => {
    const result = resolvePluginList(
      ['devflow-implement', 'devflow-code-review'],
      existingManifest,
      true,
    );
    expect(result).toEqual(['devflow-core-skills', 'devflow-implement', 'devflow-code-review']);
  });

  it('replaces plugin list on partial install without existing manifest', () => {
    const result = resolvePluginList(
      ['devflow-code-review'],
      null,
      true,
    );
    expect(result).toEqual(['devflow-code-review']);
  });

  it('remaps legacy plugin names in existing manifest on partial install', () => {
    const legacyManifest: ManifestData = {
      ...existingManifest,
      plugins: ['devflow-core-skills', 'devflow-frontend-design'],
    };
    const result = resolvePluginList(
      ['devflow-code-review'],
      legacyManifest,
      true,
    );
    expect(result).toEqual(['devflow-core-skills', 'devflow-ui-design', 'devflow-code-review']);
  });

  describe('a manifest that lists the removed devflow-dynamic plugin', () => {
    const withDynamic: ManifestData = {
      ...existingManifest,
      plugins: ['devflow-core-skills', 'devflow-dynamic', 'devflow-implement'],
    };

    it('loses the plugin on a partial install and keeps the user\'s other plugins in order', () => {
      const result = resolvePluginList(['devflow-code-review'], withDynamic, true);
      expect(result).toEqual(['devflow-core-skills', 'devflow-implement', 'devflow-code-review']);
      expect(result).not.toContain('devflow-dynamic');
    });

    it('loses the plugin on a partial install that reinstalls only an existing plugin', () => {
      const result = resolvePluginList(['devflow-implement'], withDynamic, true);
      expect(result).toEqual(['devflow-core-skills', 'devflow-implement']);
    });

    it('loses the plugin on a full install, which records exactly the installed plugins', () => {
      const result = resolvePluginList(['devflow-core-skills', 'devflow-implement'], withDynamic, false);
      expect(result).toEqual(['devflow-core-skills', 'devflow-implement']);
      expect(result).not.toContain('devflow-dynamic');
    });
  });
});

describe('syncManifestFeature', () => {
  let tmpDir: string;

  const baseManifest: ManifestData = {
    version: '1.4.0',
    plugins: ['devflow-core-skills'],
    scope: 'user',
    features: {
      ambient: true,
      memory: true,
      hud: false,
      knowledge: false,
      decisions: false,
      rules: true,
      flags: [],
    },
    installedAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-sync-feature-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('is a no-op when manifest.json is absent — file must NOT be created', async () => {
    // No manifest.json in tmpDir
    await syncManifestFeature(tmpDir, 'ambient', false);

    // The invariant: toggles never fabricate a manifest from nothing
    let exists = false;
    try {
      await fs.access(path.join(tmpDir, 'manifest.json'));
      exists = true;
    } catch {
      exists = false;
    }
    expect(exists).toBe(false);
  });

  it('updates the target feature field and bumps updatedAt when manifest is present', async () => {
    await writeManifest(tmpDir, baseManifest);

    await syncManifestFeature(tmpDir, 'ambient', false);

    const updated = await readManifest(tmpDir);
    expect(updated).not.toBeNull();
    expect(updated!.features.ambient).toBe(false);
    // updatedAt is refreshed (strictly after the initial value)
    expect(updated!.updatedAt > baseManifest.updatedAt).toBe(true);
    // Other fields are untouched
    expect(updated!.features.memory).toBe(true);
    expect(updated!.features.hud).toBe(false);
    expect(updated!.features.rules).toBe(true);
    expect(updated!.version).toBe('1.4.0');
    expect(updated!.plugins).toEqual(['devflow-core-skills']);
  });

  it('can update the security field in a manifest that has it', async () => {
    const withSecurity: ManifestData = {
      ...baseManifest,
      features: { ...baseManifest.features, security: 'none' },
    };
    await writeManifest(tmpDir, withSecurity);

    await syncManifestFeature(tmpDir, 'security', 'user');

    const updated = await readManifest(tmpDir);
    expect(updated).not.toBeNull();
    expect(updated!.features.security).toBe('user');
  });
});

describe('proxy feature field', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-proxy-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('self-heals absent proxy field to false', async () => {
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.proxy).toBe(false);
  });

  it('preserves proxy: true', async () => {
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: true },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.proxy).toBe(true);
  });

  it('preserves proxy: false', async () => {
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: false },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.proxy).toBe(false);
  });

  it('self-heals non-boolean proxy to false', async () => {
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: 'yes' },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.proxy).toBe(false);
  });

  it('proxy field round-trips through write/read', async () => {
    const data: ManifestData = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: true },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.proxy).toBe(true);
  });

  it('syncManifestFeature can toggle proxy', async () => {
    const data: ManifestData = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: false },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await writeManifest(tmpDir, data);
    await syncManifestFeature(tmpDir, 'proxy', true);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.proxy).toBe(true);
  });
});

describe('knownFlags / knownPlugins schema', () => {
  let tmpDir: string;

  const baseManifest = (): ManifestData => ({
    version: '2.0.0',
    plugins: ['devflow-core-skills', 'devflow-implement'],
    scope: 'user',
    features: {
      ambient: true,
      memory: true,
      hud: false,
      knowledge: false,
      learning: false,
      rules: true,
      // Phase 2: FlagsRecord (was string[])
      flags: { tui: true },
    },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-known-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('write manifest with knownFlags — readManifest strips it (Phase 2 heal)', async () => {
    // Phase 2: knownFlags semantics are encoded in FlagsRecord key-presence.
    // readManifest strips the deprecated knownFlags field on read (needsHeal path).
    const data: ManifestData = {
      ...baseManifest(),
      features: { ...baseManifest().features, knownFlags: ['tui', 'lsp', 'tool-search'] },
    };
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.knownFlags).toBeUndefined();
    // flags preserved (baseManifest has { tui: true })
    expect(result!.features.flags).toEqual(expect.objectContaining({ tui: true }));
  });

  it('round-trips knownPlugins through write+read', async () => {
    const data: ManifestData = {
      ...baseManifest(),
      knownPlugins: ['devflow-core-skills', 'devflow-implement', 'devflow-plan'],
    };
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.knownPlugins).toEqual(['devflow-core-skills', 'devflow-implement', 'devflow-plan']);
  });

  it('returns undefined knownFlags when field is absent (pre-7b manifest)', async () => {
    // Write raw JSON without the knownFlags key
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.knownFlags).toBeUndefined();
  });

  it('returns undefined knownPlugins when field is absent (pre-7b manifest)', async () => {
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.knownPlugins).toBeUndefined();
  });

  it('self-heals non-array knownFlags to undefined', async () => {
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], knownFlags: 'garbage' },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.knownFlags).toBeUndefined();
  });

  it('self-heals mixed-type knownFlags array (non-string elements) to undefined', async () => {
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], knownFlags: [1, null] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.knownFlags).toBeUndefined();
  });

  it('self-heals non-array knownPlugins to undefined', async () => {
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      knownPlugins: 42,
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.knownPlugins).toBeUndefined();
  });

  it('self-heals mixed-type knownPlugins array (non-string elements) to undefined', async () => {
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      knownPlugins: [42, 'devflow-core-skills'],
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [] },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.knownPlugins).toBeUndefined();
  });

  it('write manifest with knownFlags + viewMode — readManifest strips both, folds viewMode into flags', async () => {
    // Phase 2: knownFlags stripped; viewMode folded into flags['view-mode'].
    // Other features fields (security) are preserved unchanged.
    const data: ManifestData = {
      ...baseManifest(),
      features: {
        ...baseManifest().features,
        knownFlags: ['tui'],
        viewMode: 'verbose',
        security: 'user',
      },
    };
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    // Phase 2: knownFlags stripped (semantics encoded in FlagsRecord key-presence)
    expect(result!.features.knownFlags).toBeUndefined();
    // Phase 2: viewMode folded into flags['view-mode']; deprecated field stripped
    expect(result!.features.viewMode).toBeUndefined();
    expect(result!.features.flags['view-mode']).toBe('verbose');
    // Non-flags features preserved
    expect(result!.features.security).toBe('user');
  });
});

describe('compliance feature field', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-compliance-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('self-heals absent compliance field to {enabled:false, frameworks:[]}', async () => {
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: false },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.compliance).toEqual({ enabled: false, frameworks: [] });
  });

  it('self-heals malformed compliance field', async () => {
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: false, compliance: 'bad' },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.compliance).toEqual({ enabled: false, frameworks: [] });
  });

  it('preserves compliance: {enabled:true, frameworks:["gdpr"]}', async () => {
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: false, compliance: { enabled: true, frameworks: ['gdpr'] } },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.compliance).toEqual({ enabled: true, frameworks: ['gdpr'] });
  });

  it('disable-keeps-frameworks: {enabled:false, frameworks:["hipaa"]} preserved', async () => {
    // Disabling compliance must preserve the selected frameworks so re-enable
    // restores them without requiring re-selection.
    const data = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: { ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true, flags: [], proxy: false, compliance: { enabled: false, frameworks: ['hipaa'] } },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(data), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.compliance).toEqual({ enabled: false, frameworks: ['hipaa'] });
  });

  it('compliance field round-trips through writeManifest/readManifest', async () => {
    const data: ManifestData = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: {
        ambient: true,
        memory: true,
        hud: false,
        knowledge: false,
        learning: false,
        rules: true,
        flags: [],
        proxy: false,
        compliance: { enabled: true, frameworks: ['gdpr', 'sox'] },
      },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.compliance).toEqual({ enabled: true, frameworks: ['gdpr', 'sox'] });
  });
});

// ── Tracker feature field (AC-3.21) ───────────────────────────────────────────
//
// The load-bearing property is that `features.tracker` is ABSENT-TOLERANT and is
// NEVER part of the hard-null validation set: a pre-tracker manifest — i.e. every
// existing install — must keep parsing. A manifest that read as null here would
// present every existing user with "no prior install", wiping their seeded
// feature state on the next re-init.

describe('tracker feature field', () => {
  let tmpDir: string;

  const baseFeatures = {
    ambient: true, memory: true, hud: false, knowledge: false,
    learning: false, rules: true, flags: [], proxy: false,
  };

  const withFeatures = (extra: Record<string, unknown>) => ({
    version: '2.0.0',
    plugins: ['devflow-core-skills'],
    scope: 'user',
    features: { ...baseFeatures, ...extra },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-tracker-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('a manifest with no features.tracker parses and self-heals to {provider:"github"}', async () => {
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(withFeatures({})), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.tracker).toEqual({ provider: 'github' });
  });

  it('features.tracker as a bare string self-heals to {provider:"github"} and NEVER returns null', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify(withFeatures({ tracker: 'jira' })),
      'utf-8',
    );
    const result = await readManifest(tmpDir);
    // The AC-3.21 arm that matters: not null, and healed to the default.
    expect(result).not.toBeNull();
    expect(result!.features.tracker).toEqual({ provider: 'github' });
  });

  it('every malformed tracker shape parses non-null and heals to github', async () => {
    const MALFORMED: Array<[label: string, value: unknown]> = [
      ['null', null],
      ['a number', 7],
      ['an array', ['jira']],
      ['an empty object', {}],
      ['an unknown provider', { provider: 'jira-cloud' }],
      ['an uppercase provider', { provider: 'JIRA' }],
      ['a null provider', { provider: null }],
    ];
    expect(MALFORMED.length).toBe(7);

    for (const [label, value] of MALFORMED) {
      await fs.writeFile(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify(withFeatures({ tracker: value })),
        'utf-8',
      );
      const result = await readManifest(tmpDir);
      expect(result, `expected ${label} to parse non-null`).not.toBeNull();
      expect(result!.features.tracker, `expected ${label} to heal`).toEqual({ provider: 'github' });
    }
  });

  it('preserves each valid provider', async () => {
    for (const provider of ['github', 'jira', 'linear']) {
      await fs.writeFile(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify(withFeatures({ tracker: { provider } })),
        'utf-8',
      );
      const result = await readManifest(tmpDir);
      expect(result).not.toBeNull();
      expect(result!.features.tracker).toEqual({ provider });
    }
  });

  it('tracker field round-trips through writeManifest/readManifest', async () => {
    const data: ManifestData = makeManifest({
      features: { ...makeManifest().features, tracker: { provider: 'linear' } },
    });
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.tracker).toEqual({ provider: 'linear' });
  });

  it('syncManifestFeature("tracker", …) persists a provider change', async () => {
    await writeManifest(tmpDir, makeManifest());
    await syncManifestFeature(tmpDir, 'tracker', { provider: 'jira' });
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(result!.features.tracker).toEqual({ provider: 'jira' });
  });
});

// ── gate level: the raw machine value survives every read and write ───────────
//
// `features.gateLevel` is the machine default level. readManifest never narrows it:
// a present value (a valid level, a malformed one, `null`) is carried as written,
// and an absent key stays absent. Only the total fold in the settings resolver
// reads it. A rebuilt record that dropped the key would lower a stored `full`
// to the default with no message.

describe('gate level feature field', () => {
  let tmpDir: string;

  const baseFeatures = {
    ambient: true, memory: true, hud: false, knowledge: false,
    learning: false, rules: true, flags: [], proxy: false,
  };

  const withFeatures = (extra: Record<string, unknown>) => ({
    version: '2.0.0',
    plugins: ['devflow-core-skills'],
    scope: 'user',
    features: { ...baseFeatures, ...extra },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const writeRaw = (body: unknown) =>
    fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(body), 'utf-8');

  const storedFeatures = async (): Promise<Record<string, unknown>> =>
    (JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as { features: Record<string, unknown> }).features;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-gate-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('carries every present value as written, malformed and null ones included', async () => {
    const PRESENT: Array<[label: string, value: unknown]> = [
      ['full', 'full'],
      ['standard', 'standard'],
      ['lean', 'lean'],
      ['a capitalised word', 'Lean'],
      ['a trailing space', 'lean '],
      ['an empty string', ''],
      ['null', null],
      ['false', false],
      ['zero', 0],
      ['a number', 5],
      ['an object', { level: 'lean' }],
    ];
    for (const [label, value] of PRESENT) {
      await writeRaw(withFeatures({ gateLevel: value }));
      const result = await readManifest(tmpDir);
      expect(result, `expected ${label} to parse non-null`).not.toBeNull();
      expect(Object.hasOwn(result!.features, 'gateLevel'), `expected ${label} to be present`).toBe(true);
      expect(result!.features.gateLevel, `expected ${label} to be carried`).toEqual(value);
    }
  });

  it('an absent key stays absent', async () => {
    await writeRaw(withFeatures({}));
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    expect(Object.hasOwn(result!.features, 'gateLevel')).toBe(false);
  });

  it('a malformed value is not healed when another defect owes a heal write', async () => {
    // features.kb is a legacy key, so this read heal-writes the file.
    await writeRaw(withFeatures({ kb: true, gateLevel: 'Lean' }));
    const result = await readManifest(tmpDir);
    expect(result!.features.gateLevel).toBe('Lean');
    const stored = await storedFeatures();
    expect(stored.kb).toBeUndefined();
    expect(stored.gateLevel).toBe('Lean');
  });

  it('never rewrites a file whose only oddity is a malformed gateLevel', async () => {
    const file = path.join(tmpDir, 'manifest.json');
    const past = new Date('2020-01-01T00:00:00.000Z');
    const MALFORMED: Array<[label: string, value: unknown]> = [
      ['a capitalised word', 'Lean'],
      ['a trailing space', 'lean '],
      ['an empty string', ''],
      ['null', null],
      ['false', false],
      ['zero', 0],
      ['an object', { level: 'lean' }],
    ];
    for (const [label, value] of MALFORMED) {
      // writeManifest leaves no other defect to heal, so the level is the file's only oddity.
      await writeManifest(tmpDir, makeManifest({ features: { ...makeManifest().features, gateLevel: value } }));
      await fs.utimes(file, past, past);
      const bytes = await fs.readFile(file, 'utf-8');

      expect(await readManifest(tmpDir), `expected ${label} to parse non-null`).not.toBeNull();

      expect(await fs.readFile(file, 'utf-8'), `${label} changed the file bytes`).toBe(bytes);
      expect((await fs.stat(file)).mtimeMs, `${label} touched the file`).toBe(past.getTime());
    }
    // Non-vacuity: the same check sees a heal write when another defect owes one.
    await writeRaw(withFeatures({ kb: true, gateLevel: 'Lean' }));
    await fs.utimes(file, past, past);
    await readManifest(tmpDir);
    expect((await fs.stat(file)).mtimeMs).not.toBe(past.getTime());
  });

  it('an absent key is not written by a heal write', async () => {
    await writeRaw(withFeatures({ kb: true }));
    await readManifest(tmpDir);
    const stored = await storedFeatures();
    expect(stored.kb).toBeUndefined();
    expect(Object.hasOwn(stored, 'gateLevel')).toBe(false);
  });

  it('round-trips through writeManifest and readManifest, null included', async () => {
    for (const value of ['lean', 'Lean', null]) {
      const data: ManifestData = makeManifest({
        features: { ...makeManifest().features, gateLevel: value },
      });
      await writeManifest(tmpDir, data);
      expect((await storedFeatures()).gateLevel).toBe(value);
      expect((await readManifest(tmpDir))!.features.gateLevel).toBe(value);
    }
  });

  it('syncManifestFeature on another key keeps the stored value', async () => {
    await writeRaw(withFeatures({ gateLevel: 'Lean' }));
    await syncManifestFeature(tmpDir, 'hud', true);
    const stored = await storedFeatures();
    expect(stored.hud).toBe(true);
    expect(stored.gateLevel).toBe('Lean');
  });

  it('a manifest the reader rejects is still rejected, whatever the level', async () => {
    await writeRaw({ ...withFeatures({ gateLevel: 'lean' }), plugins: 'not-a-list' });
    expect(await readManifest(tmpDir)).toBeNull();
  });
});

// ── installedVariants: the install record of the prompt variants, carried raw ──
//
// The reader carries the key as stored when it is present and leaves it out when it is
// absent. It never narrows the value and never heals it, so a hand-edited or newer-version
// value stays on disk and an install made before the field stays without it.

describe('tdd feature field', () => {
  let tmpDir: string;

  /** A current manifest: every key a read heals is present, so a read of it writes nothing. */
  const current = (tdd?: unknown) => ({
    version: '3.8.0',
    plugins: ['devflow-core-skills'],
    scope: 'user',
    features: {
      ambient: true, memory: true, hud: false, knowledge: false, curation: false, learning: false, rules: true, flags: {},
      proxy: false, behavior: false, compliance: { enabled: false, frameworks: [] }, tracker: { provider: 'github' },
      ...(tdd === undefined ? {} : { tdd }),
    },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const writeRaw = (body: unknown) =>
    fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(body), 'utf-8');

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-tdd-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('an absent tdd key reads as on, and the read writes nothing: the key is never healed in', async () => {
    await writeRaw(current());
    const before = await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8');

    const result = await readManifest(tmpDir);

    expect(result!.features.tdd).toBe(true);
    expect(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8'), 'a heal-free read leaves the file alone').toBe(before);
  });

  it('preserves tdd: false and tdd: true', async () => {
    await writeRaw(current(false));
    expect((await readManifest(tmpDir))!.features.tdd).toBe(false);
    await writeRaw(current(true));
    expect((await readManifest(tmpDir))!.features.tdd).toBe(true);
  });

  it('known-bad probe: a value that is not a boolean reads as on, never as off', async () => {
    for (const value of ['false', 0, null, { enabled: false }, []]) {
      await writeRaw(current(value));
      const result = await readManifest(tmpDir);
      expect(result, JSON.stringify(value)).not.toBeNull();
      expect(result!.features.tdd, JSON.stringify(value)).toBe(true);
    }
  });

  it.each([undefined, null, 'true', 'false', 1, 0, {}, false, true])('reads design %j as on only for boolean true without a heal', async (design) => {
    const manifest = current();
    await writeRaw({ ...manifest, features: { ...manifest.features, design } });
    const before = await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8');

    expect((await readManifest(tmpDir))?.features.design).toBe(design === true);
    expect(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')).toBe(before);
  });

  it('a tdd switch written by writeManifest is read back', async () => {
    await writeRaw(current(false));
    const read = await readManifest(tmpDir);
    await writeManifest(tmpDir, { ...read!, features: { ...read!.features, tdd: true } });
    expect((await readManifest(tmpDir))!.features.tdd).toBe(true);
  });
});

describe('installedVariants field (raw carry)', () => {
  let tmpDir: string;

  const withVariants = (extra: Record<string, unknown>) => ({
    version: '2.0.0',
    plugins: ['devflow-core-skills'],
    scope: 'user',
    features: {
      ambient: true, memory: true, hud: false, knowledge: false,
      learning: false, rules: true, flags: [], proxy: false,
    },
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  });

  const writeRaw = (body: unknown) =>
    fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(body), 'utf-8');

  const stored = async (): Promise<Record<string, unknown>> =>
    JSON.parse(await fs.readFile(path.join(tmpDir, 'manifest.json'), 'utf-8')) as Record<string, unknown>;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-variants-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns a malformed or hand-edited stored value unchanged', async () => {
    const PRESENT: Array<[label: string, value: unknown]> = [
      ['a string', 'x'],
      ['an object with a number', { curation: 1 }],
      ['an object with a missing axis', { curation: true }],
      ['an object with an extra key', { curation: true, compliance: false, future: 'y' }],
      ['null', null],
      ['an array', [true, false]],
      ['zero', 0],
    ];
    for (const [label, value] of PRESENT) {
      await writeRaw(withVariants({ installedVariants: value }));
      const result = await readManifest(tmpDir);
      expect(result, `expected ${label} to parse non-null`).not.toBeNull();
      expect(Object.hasOwn(result!, 'installedVariants'), `expected ${label} to be present`).toBe(true);
      expect(result!.installedVariants, `expected ${label} to be carried`).toEqual(value);
    }
  });

  it('keeps a malformed stored value on disk when another defect owes a heal write', async () => {
    // features.kb is a legacy key, so this read heal-writes the file.
    await writeRaw(withVariants({
      installedVariants: 'x',
      features: {
        ambient: true, memory: true, hud: false, knowledge: false,
        learning: false, rules: true, flags: [], proxy: false, kb: true,
      },
    }));
    const result = await readManifest(tmpDir);
    expect(result!.installedVariants).toBe('x');
    const after = await stored();
    expect((after.features as Record<string, unknown>).kb).toBeUndefined();
    expect(after.installedVariants).toBe('x');
  });

  it('a manifest without the key still lacks it after a heal write', async () => {
    await writeRaw(withVariants({
      features: {
        ambient: true, memory: true, hud: false, knowledge: false,
        learning: false, rules: true, flags: [], proxy: false, kb: true,
      },
    }));
    const result = await readManifest(tmpDir);
    expect(Object.hasOwn(result!, 'installedVariants')).toBe(false);
    const after = await stored();
    // The heal ran: the legacy key is gone from the stored file.
    expect((after.features as Record<string, unknown>).kb).toBeUndefined();
    expect(Object.hasOwn(after, 'installedVariants')).toBe(false);
    // A write of what the reader returned adds no key either.
    await writeManifest(tmpDir, result!);
    expect(Object.hasOwn(await stored(), 'installedVariants')).toBe(false);
  });
});

// ── Phase 2: FlagsRecord heal round-trip guards ───────────────────────────────

describe('FlagsRecord heal round-trip (Phase 2)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-manifest-p2-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('canonical makeManifest() round-trips without triggering heal', async () => {
    // makeManifest() uses FlagsRecord + no deprecated fields → no heal cycle → deep-equal.
    const data = makeManifest();
    await writeManifest(tmpDir, data);
    const result = await readManifest(tmpDir);
    expect(result).toEqual(data);
  });

  it('FlagsRecord with false values → deliberate-disable preserved on read', async () => {
    // A flag explicitly set to false is a deliberate user choice — must NOT be auto-enabled.
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: {
        ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true,
        flags: { tui: false, lsp: true, 'tool-search': false },
        proxy: false, compliance: { enabled: false, frameworks: [] },
      },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    // Deliberate-disable (false) must be preserved by sink validation
    expect(result!.features.flags['tui']).toBe(false);
    expect(result!.features.flags['lsp']).toBe(true);
    expect(result!.features.flags['tool-search']).toBe(false);
  });

  it('array→FlagsRecord migration: pre-Phase2 string[] heal is idempotent on second read', async () => {
    // Write a pre-Phase2 manifest (flags as string array).
    // After first read it heals to FlagsRecord; second read must NOT re-trigger heal.
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: {
        ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true,
        flags: ['tui', 'lsp'],
        proxy: false, compliance: { enabled: false, frameworks: [] },
      },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');

    // First read: heals array → FlagsRecord, writes healed manifest to disk
    const result1 = await readManifest(tmpDir);
    expect(result1).not.toBeNull();
    expect(Array.isArray(result1!.features.flags)).toBe(false);

    // Second read: no array → no heal cycle → result is identical
    const result2 = await readManifest(tmpDir);
    expect(result2).not.toBeNull();
    expect(result2).toEqual(result1);
  });

  it('D39: heal-write failure returns migrated manifest (non-null), does not throw', async () => {
    // Write a legacy manifest (array-format flags) that triggers heal-write
    const legacy = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: {
        ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true,
        flags: ['tui', 'lsp'],  // array format → needs healing
        proxy: false, compliance: { enabled: false, frameworks: [] },
      },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(legacy), 'utf-8');

    // Inject failure at the seam: reject the atomic rename so the heal-write fails.
    // This is UID-independent: the old chmod approach was vacuous under
    // root UID — a container runner's write succeeded and the assertions proved nothing.
    // Proof of RED: removing the try/catch in readManifest around writeManifest causes
    // the outer catch to return null, which fails expect(result).not.toBeNull().
    const renameSpy = vi.spyOn(fs, 'rename').mockRejectedValueOnce(
      new Error('ENOSPC: no space left on device'),
    );

    let result: ManifestData | null;
    try {
      result = await readManifest(tmpDir);
    } finally {
      renameSpy.mockRestore();
    }

    // D39: heal-write failure must NOT return null — migrated in-memory manifest is returned
    expect(result).not.toBeNull();
    // The in-memory manifest has the migrated FlagsRecord (not the legacy array)
    expect(Array.isArray(result!.features.flags)).toBe(false);
    expect(result!.features.flags['tui']).toBe(true);
    expect(result!.features.flags['lsp']).toBe(true);
  });

  it('__proto__ key in flags JSON is stripped by sanitizeFlagsRecord on read', async () => {
    // JSON.parse('{"__proto__": true}') creates an own data property on the parsed object.
    // sanitizeFlagsRecord must skip it to prevent prototype pollution.
    const raw = {
      version: '2.0.0',
      plugins: ['devflow-core-skills'],
      scope: 'user',
      features: {
        ambient: true, memory: true, hud: false, knowledge: false, learning: false, rules: true,
        flags: JSON.parse('{"__proto__": true, "tui": true}'),
        proxy: false, compliance: { enabled: false, frameworks: [] },
      },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await fs.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(raw), 'utf-8');
    const result = await readManifest(tmpDir);
    expect(result).not.toBeNull();
    // tui preserved; __proto__ own-property stripped
    expect(result!.features.flags['tui']).toBe(true);
    expect(Object.hasOwn(result!.features.flags, '__proto__')).toBe(false);
  });
});
