/**
 * The machine-wide feature switch (D-FEATURES-NARROW-ONLY).
 *
 * Knowledge and TDD use machine switches in `features.<x>` in
 * ~/.devflow/manifest.json; a repository can only narrow knowledge
 * (resolve-settings.cjs), never widen it. Only an explicit boolean `false`
 * switches a feature off, and a write touches only that one key.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  isMachineFeatureOn,
  setMachineFeature,
  readMachineFeature,
  writeMachineFeature,
} from '../../src/core/feature-switch.js';
import { getManifestLockPath, MANIFEST_LOCK_STALE_MS, MANIFEST_LOCK_WAIT_MS } from '../../src/core/manifest-lock.js';

describe('isMachineFeatureOn (pure)', () => {
  it('is off only for an explicit boolean false', () => {
    expect(isMachineFeatureOn({ features: { knowledge: false } }, 'knowledge')).toBe(false);
    expect(isMachineFeatureOn({ features: { tdd: false } }, 'tdd')).toBe(false);
  });

  it('is on for true, a missing key, or a non-boolean value', () => {
    expect(isMachineFeatureOn({ features: { tdd: true } }, 'tdd')).toBe(true);
    expect(isMachineFeatureOn({ features: {} }, 'tdd')).toBe(true);
    expect(isMachineFeatureOn({ features: { tdd: 'false' } }, 'tdd')).toBe(true);
    expect(isMachineFeatureOn({ features: { knowledge: 0 } }, 'knowledge')).toBe(true);
  });

  it('is on for anything that is not a manifest-shaped object (fail-open)', () => {
    for (const raw of [undefined, null, 42, 'x', [], { features: null }, { features: [false] }]) {
      expect(isMachineFeatureOn(raw, 'tdd')).toBe(true);
    }
  });

  it('knowledge honours the legacy features.kb key exactly as readManifest migrates it (D-KNOWLEDGE-LEGACY-KB)', () => {
    // knowledge if boolean, else kb if boolean, else on.
    expect(isMachineFeatureOn({ features: { kb: false } }, 'knowledge')).toBe(false);
    expect(isMachineFeatureOn({ features: { kb: true } }, 'knowledge')).toBe(true);
    expect(isMachineFeatureOn({ features: { kb: false, knowledge: true } }, 'knowledge')).toBe(true);
    expect(isMachineFeatureOn({ features: { kb: true, knowledge: false } }, 'knowledge')).toBe(false);
    // A non-boolean knowledge is not a value, so the legacy key still decides.
    expect(isMachineFeatureOn({ features: { kb: false, knowledge: 'yes' } }, 'knowledge')).toBe(false);
    // A non-boolean kb decides nothing.
    expect(isMachineFeatureOn({ features: { kb: 'false' } }, 'knowledge')).toBe(true);
    // The legacy key belongs to knowledge alone.
    expect(isMachineFeatureOn({ features: { kb: false } }, 'tdd')).toBe(true);
  });

  it('reads each feature independently', () => {
    const raw = { features: { tdd: false, knowledge: true } };
    expect(isMachineFeatureOn(raw, 'tdd')).toBe(false);
    expect(isMachineFeatureOn(raw, 'knowledge')).toBe(true);
  });
});

describe('setMachineFeature (pure)', () => {
  const NOW = '2026-09-26T00:00:00.000Z';

  it('sets only the one feature and updatedAt, carrying every other key verbatim', () => {
    const raw = { version: '3.0.0', plugins: ['a'], extra: { keep: 1 }, features: { ambient: true, tracker: { provider: 'jira' } } };
    expect(setMachineFeature(raw, 'tdd', false, NOW)).toEqual({
      ...raw,
      features: { ...raw.features, tdd: false },
      updatedAt: NOW,
    });
  });

  it('never heals an absent sibling key (an absent knowledge key stays absent, i.e. on)', () => {
    const next = setMachineFeature({ features: { tdd: true } }, 'tdd', false, NOW);
    expect(next).not.toBeNull();
    expect((next as { features: Record<string, unknown> }).features).toEqual({ tdd: false });
    expect(isMachineFeatureOn(next, 'knowledge')).toBe(true);
  });

  it('leaves a pre-rename kb key in place, inert under the boolean just written', () => {
    const next = setMachineFeature({ features: { kb: false } }, 'knowledge', true, NOW) as { features: Record<string, unknown> };
    expect(next.features).toEqual({ kb: false, knowledge: true });
    expect(isMachineFeatureOn(next, 'knowledge')).toBe(true);
  });

  it('never mutates its input', () => {
    const raw = { features: { tdd: true } };
    const snapshot = JSON.stringify(raw);
    setMachineFeature(raw, 'tdd', false, NOW);
    expect(JSON.stringify(raw)).toBe(snapshot);
  });

  it('is null when there is no features record to write into', () => {
    for (const raw of [undefined, null, [], 'x', {}, { features: null }, { features: [] }]) {
      expect(setMachineFeature(raw, 'knowledge', true, NOW)).toBeNull();
    }
  });
});

describe('readMachineFeature / writeMachineFeature (I/O)', () => {
  let devflowDir: string;

  beforeEach(async () => {
    devflowDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-switch-home-'));
  });

  afterEach(async () => {
    await fs.rm(devflowDir, { recursive: true, force: true });
  });

  const manifestPath = (): string => path.join(devflowDir, 'manifest.json');
  const writeManifest = (body: string) => fs.writeFile(manifestPath(), body, 'utf-8');
  const readRaw = async (): Promise<{ features: Record<string, unknown>; updatedAt?: string }> =>
    JSON.parse(await fs.readFile(manifestPath(), 'utf-8'));

  it('a missing manifest reads as on', async () => {
    expect(await readMachineFeature(devflowDir, 'tdd')).toBe(true);
  });

  it('a manifest holding only the legacy kb:false reads knowledge as off', async () => {
    await writeManifest(JSON.stringify({ version: '1', features: { ambient: true, kb: false } }));
    expect(await readMachineFeature(devflowDir, 'knowledge')).toBe(false);
  });

  it('a malformed manifest reads as on', async () => {
    await writeManifest('{ not json');
    expect(await readMachineFeature(devflowDir, 'knowledge')).toBe(true);
  });

  it('reads the raw key, not a healed default — a manifest lacking the key stays on', async () => {
    // A manifest lacking the key reads on: the switch never applies a healed default.
    await writeManifest(JSON.stringify({ version: '1', features: { ambient: true, memory: true } }));
    expect(await readMachineFeature(devflowDir, 'knowledge')).toBe(true);
  });

  it('never writes the manifest on read (no heal side effect)', async () => {
    const body = JSON.stringify({ version: '1', features: { kb: false } });
    await writeManifest(body);
    await readMachineFeature(devflowDir, 'knowledge');
    expect(await fs.readFile(manifestPath(), 'utf-8')).toBe(body);
  });

  it('write round-trips through read, for every feature', async () => {
    await writeManifest(JSON.stringify({ version: '1', features: { ambient: true } }));
    for (const feature of ['tdd', 'knowledge'] as const) {
      expect((await writeMachineFeature(devflowDir, feature, false)).ok).toBe(true);
      expect(await readMachineFeature(devflowDir, feature)).toBe(false);
      expect((await writeMachineFeature(devflowDir, feature, true)).ok).toBe(true);
      expect(await readMachineFeature(devflowDir, feature)).toBe(true);
    }
  });

  it.each([true, false])('writes design=%s without a legacy alias or a sibling change', async (enabled) => {
    const features = { design: !enabled, behavior: true, knowledge: false };
    await writeManifest(JSON.stringify({ features, updatedAt: 'old' }));

    expect(await writeMachineFeature(devflowDir, 'design', enabled)).toEqual({ ok: true, value: undefined });
    const after = await readRaw();
    expect(after.features).toEqual({ ...features, design: enabled });
    expect(after.updatedAt).not.toBe('old');
  });

  it('a write touches only its own key and updatedAt', async () => {
    await writeManifest(JSON.stringify({
      version: '1', plugins: ['p'], features: { ambient: false, memory: true, tdd: true, tracker: { provider: 'linear' } },
      updatedAt: 'old',
    }));
    await writeMachineFeature(devflowDir, 'tdd', false);
    const after = await readRaw();
    expect(after.features).toEqual({ ambient: false, memory: true, tdd: false, tracker: { provider: 'linear' } });
    expect(after.updatedAt).not.toBe('old');
    // An absent knowledge switch was not healed into an explicit false.
    expect('knowledge' in after.features).toBe(false);
  });

  describe('a toggle to the value the manifest already records leaves it untouched (D-NOOP-TOGGLE)', () => {
    // Compact, one-line JSON: a rewrite would re-indent it, so equal bytes prove no write happened.
    const recorded = (features: Record<string, unknown>): string =>
      JSON.stringify({ version: '1', plugins: ['p'], features, updatedAt: 'old' });

    it.each([
      ['tdd', true], ['tdd', false],
      ['knowledge', true], ['knowledge', false],
      ['design', true], ['design', false],
    ] as const)('%s=%s: writeMachineFeature to the same value leaves the manifest byte-identical', async (feature, value) => {
      const body = recorded({ ambient: true, [feature]: value });
      await writeManifest(body);

      expect(await writeMachineFeature(devflowDir, feature, value)).toEqual({ ok: true, value: undefined });

      expect(await fs.readFile(manifestPath(), 'utf-8')).toBe(body);
    });

    it('a different value is written, and refreshes updatedAt', async () => {
      await writeManifest(recorded({ knowledge: true }));
      await writeMachineFeature(devflowDir, 'knowledge', false);
      const after = await readRaw();
      expect(after.features).toEqual({ knowledge: false });
      expect(after.updatedAt).not.toBe('old');
    });

    it('an absent key is not "already recorded": the explicit value is written', async () => {
      await writeManifest(recorded({ ambient: true }));
      await writeMachineFeature(devflowDir, 'knowledge', true);
      expect((await readRaw()).features).toEqual({ ambient: true, knowledge: true });
    });

    it('a legacy key is not "already recorded" either: kb:false then --disable writes knowledge false', async () => {
      await writeManifest(recorded({ kb: false }));
      await writeMachineFeature(devflowDir, 'knowledge', false);
      expect((await readRaw()).features).toEqual({ kb: false, knowledge: false });
    });

    it('a non-boolean value is not "already recorded": it is replaced by the boolean', async () => {
      await writeManifest(recorded({ tdd: 'true' }));
      await writeMachineFeature(devflowDir, 'tdd', true);
      expect((await readRaw()).features).toEqual({ tdd: true });
    });

    it('still refuses with not-installed when the manifest is not manifest-shaped, whatever the value', async () => {
      await writeManifest('{ not json');
      expect(await writeMachineFeature(devflowDir, 'knowledge', true)).toEqual({ ok: false, error: 'not-installed' });
      expect(await writeMachineFeature(devflowDir, 'knowledge', false)).toEqual({ ok: false, error: 'not-installed' });
    });
  });

  it('refuses with not-installed when there is no manifest, and creates none', async () => {
    expect(await writeMachineFeature(devflowDir, 'knowledge', false)).toEqual({ ok: false, error: 'not-installed' });
    await expect(fs.access(manifestPath())).rejects.toThrow();
  });

  it('refuses with not-installed on a malformed manifest, leaving it byte-identical', async () => {
    await writeManifest('{ not json');
    expect(await writeMachineFeature(devflowDir, 'tdd', true)).toEqual({ ok: false, error: 'not-installed' });
    expect(await fs.readFile(manifestPath(), 'utf-8')).toBe('{ not json');
  });

  describe('a toggle writes under the manifest lock (no lost update against the heal)', () => {
    const lockDir = (): string => getManifestLockPath(devflowDir);
    const enabledBody = (): string => JSON.stringify({ features: { knowledge: true } });
    const exists = async (p: string): Promise<boolean> => fs.stat(p).then(() => true, () => false);

    it('waits for a lock another writer holds, and writes only after it is released', async () => {
      await writeManifest(enabledBody());
      await fs.mkdir(lockDir());

      const toggled = writeMachineFeature(devflowDir, 'knowledge', false);
      await new Promise((resolve) => setTimeout(resolve, 200));
      // Still waiting: nothing is written while the other writer holds the lock.
      expect((await readRaw()).features).toEqual({ knowledge: true });

      await fs.rmdir(lockDir());
      expect(await toggled).toEqual({ ok: true, value: undefined });
      expect((await readRaw()).features).toEqual({ knowledge: false });
    });

    it('breaks a lock a dead process left behind, and writes', async () => {
      await writeManifest(enabledBody());
      await fs.mkdir(lockDir());
      const old = new Date(Date.now() - 10 * MANIFEST_LOCK_STALE_MS);
      await fs.utimes(lockDir(), old, old);

      expect(await writeMachineFeature(devflowDir, 'knowledge', false)).toEqual({ ok: true, value: undefined });
      expect((await readRaw()).features).toEqual({ knowledge: false });
      expect(await exists(lockDir())).toBe(false);
    });

    it('leaves no lock behind after a write, a no-op or a refusal', async () => {
      await writeManifest(enabledBody());
      await writeMachineFeature(devflowDir, 'knowledge', false);
      await writeMachineFeature(devflowDir, 'knowledge', false);
      await writeMachineFeature(devflowDir, 'knowledge', true);
      expect(await exists(lockDir())).toBe(false);
      await fs.rm(manifestPath());
      await writeMachineFeature(devflowDir, 'knowledge', true);
      expect(await exists(lockDir())).toBe(false);
    });

    it('two toggles at once end with a boolean in the key', async () => {
      await writeManifest(enabledBody());
      await Promise.all([
        writeMachineFeature(devflowDir, 'knowledge', false),
        writeMachineFeature(devflowDir, 'knowledge', true),
        writeMachineFeature(devflowDir, 'knowledge', false),
      ]);
      const { features } = await readRaw();
      expect(typeof features.knowledge).toBe('boolean');
    });

    describe('a lock taken from the toggle before its write', () => {
      /** Another caller takes the path from the holder: its directory is made before the holder's is moved away. */
      const takeLockFromHolder = async (): Promise<void> => {
        await fs.mkdir(`${lockDir()}.other`);
        await fs.rename(lockDir(), `${lockDir()}.gone`);
        await fs.rename(`${lockDir()}.other`, lockDir());
        await fs.rm(`${lockDir()}.gone`, { recursive: true });
      };

      it('takes the lock again and writes once it holds a lock of its own', async () => {
        await writeManifest(enabledBody());
        const realReadFile = fs.readFile.bind(fs);
        let reads = 0;
        vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
          const content = await realReadFile(...args);
          if (String(args[0]) === manifestPath() && ++reads === 1) {
            await takeLockFromHolder();
            // The other caller is done soon.
            setTimeout(() => { void fs.rmdir(lockDir()).catch(() => undefined); }, 60);
          }
          return content;
        }) as typeof fs.readFile);

        expect(await writeMachineFeature(devflowDir, 'knowledge', false)).toEqual({ ok: true, value: undefined });

        expect(reads, 'the first try read, lost the lock and did not write; the second try read again').toBe(2);
        expect((await readRaw()).features).toEqual({ knowledge: false });
        expect(await exists(lockDir())).toBe(false);
      });

      it('retries a bounded number of times, then writes without the lock rather than refuse the switch', async () => {
        await writeManifest(enabledBody());
        const realReadFile = fs.readFile.bind(fs);
        let reads = 0;
        let taken = 0;
        vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
          const content = await realReadFile(...args);
          if (String(args[0]) === manifestPath()) {
            reads += 1;
            if (await exists(lockDir())) {
              taken += 1;
              await takeLockFromHolder();
              await fs.rmdir(lockDir());
            }
          }
          return content;
        }) as typeof fs.readFile);

        expect(await writeMachineFeature(devflowDir, 'knowledge', false)).toEqual({ ok: true, value: undefined });

        expect(taken, 'the lock is taken from the holder on each locked try').toBe(3);
        expect(reads, 'three locked tries, then one without the lock').toBe(4);
        expect((await readRaw()).features).toEqual({ knowledge: false });
      });
    });

    it('goes ahead without the lock when the wait ends and the lock cannot be broken', async () => {
      await writeManifest(enabledBody());
      // A stale lock whose directory cannot be moved: the wait runs out.
      await fs.mkdir(lockDir());
      const old = new Date(Date.now() - 10 * MANIFEST_LOCK_STALE_MS);
      await fs.utimes(lockDir(), old, old);
      const realRename = fs.rename.bind(fs);
      vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (String(from) === lockDir()) throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
        return realRename(from, to);
      });

      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        let settled = false;
        const toggled = writeMachineFeature(devflowDir, 'knowledge', false).finally(() => { settled = true; });
        // Each try ends in one 25 ms sleep. Let real file I/O run until that sleep is
        // set, then move the fake clock past it. Bounded, so a hang fails the test.
        const maxSleeps = Math.ceil(MANIFEST_LOCK_WAIT_MS / 25) * 2;
        for (let sleeps = 0; sleeps < maxSleeps && !settled; sleeps++) {
          for (let turn = 0; turn < 200 && !settled && vi.getTimerCount() === 0; turn++) {
            await fs.stat(devflowDir);
            await new Promise((resolve) => setImmediate(resolve));
          }
          await vi.advanceTimersByTimeAsync(25);
        }
        expect(settled).toBe(true);
        expect(await toggled).toEqual({ ok: true, value: undefined });
      } finally {
        vi.useRealTimers();
      }
      expect((await readRaw()).features).toEqual({ knowledge: false });
    });
  });
});
