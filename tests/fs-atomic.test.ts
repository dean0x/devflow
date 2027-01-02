/**
 * Tests for src/core/fs-atomic.ts — writeFileAtomicExclusive
 *
 * TDD: RED-GREEN-REFACTOR
 *
 * Coverage:
 * - Mode preservation: pre-hardened target (0600) retains its mode after rewrite
 * - Fresh target: default umask behavior unchanged (content correct, no mode error)
 * - Basic write: content is written correctly
 * - Stale .tmp recovery: EEXIST on .tmp triggers unlink-and-retry
 * - Idempotency: second call with same content produces same result
 *
 * Note: mode-preservation tests are skipped on win32 (POSIX chmod semantics).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs, readFileSync } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { atomicTempPath, readSettingsFile, readSettingsForUpdate, writeFileAtomicExclusive, writeSettingsFileAtomic } from '../src/core/fs-atomic.js';

const IS_WIN32 = process.platform === 'win32';

describe('writeFileAtomicExclusive', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-fs-atomic-test-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // ─── Content correctness ───────────────────────────────────────────────────

  it('writes content to the target file', async () => {
    const target = path.join(dir, 'settings.json');
    await writeFileAtomicExclusive(target, '{"key":"value"}');
    const content = await fs.readFile(target, 'utf-8');
    expect(content).toBe('{"key":"value"}');
  });

  it('overwrites existing target with new content', async () => {
    const target = path.join(dir, 'settings.json');
    await writeFileAtomicExclusive(target, 'first');
    await writeFileAtomicExclusive(target, 'second');
    const content = await fs.readFile(target, 'utf-8');
    expect(content).toBe('second');
  });

  it('does not leave a .tmp file behind on success', async () => {
    const target = path.join(dir, 'settings.json');
    await writeFileAtomicExclusive(target, 'hello');
    // PID-scoped tmp name — the tmp file is `<target>.tmp.<pid>`
    await expect(fs.access(`${target}.tmp.${process.pid}`)).rejects.toThrow();
  });

  // ─── Stale .tmp recovery ──────────────────────────────────────────────────

  it('recovers from a stale PID-scoped .tmp left by a prior crash', async () => {
    const target = path.join(dir, 'settings.json');
    // Simulate a crashed prior run that left a stale PID-scoped .tmp
    await fs.writeFile(`${target}.tmp.${process.pid}`, 'stale content');
    await writeFileAtomicExclusive(target, 'fresh content');
    const content = await fs.readFile(target, 'utf-8');
    expect(content).toBe('fresh content');
  });

  // ─── Fresh target: umask default behavior ─────────────────────────────────

  it('creates a fresh target with readable content (no pre-existing file)', async () => {
    const target = path.join(dir, 'new-file.json');
    await writeFileAtomicExclusive(target, '{}');
    const content = await fs.readFile(target, 'utf-8');
    expect(content).toBe('{}');
  });

  // ─── Mode preservation ────────────────────────────────────────────────────

  it.skipIf(IS_WIN32)(
    'preserves 0600 mode when target is pre-hardened (regression: SEC-1)',
    async () => {
      const target = path.join(dir, 'settings.json');

      // Create the target and harden it to 0600
      await fs.writeFile(target, '{"original":true}');
      await fs.chmod(target, 0o600);

      // Rewrite via the atomic helper
      await writeFileAtomicExclusive(target, '{"updated":true}');

      // Mode must be preserved — not silently widened to umask default (~0644)
      const stat = await fs.stat(target);
      const mode = stat.mode & 0o777;
      expect(mode).toBe(0o600);
    },
  );

  it.skipIf(IS_WIN32)(
    'preserves 0644 mode on a normally-created target',
    async () => {
      const target = path.join(dir, 'settings.json');

      await fs.writeFile(target, 'original');
      await fs.chmod(target, 0o644);

      await writeFileAtomicExclusive(target, 'updated');

      const stat = await fs.stat(target);
      const mode = stat.mode & 0o777;
      expect(mode).toBe(0o644);
    },
  );

  it.skipIf(IS_WIN32)(
    'fresh target (no prior file) does not error — mode is whatever umask grants',
    async () => {
      const target = path.join(dir, 'brand-new.json');

      // No chmod on the target before writing — fresh file
      await expect(writeFileAtomicExclusive(target, '{}')).resolves.not.toThrow();

      const content = await fs.readFile(target, 'utf-8');
      expect(content).toBe('{}');
    },
  );
});

describe('writeSettingsFileAtomic (D-SETTINGS-ATOMIC)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-fs-atomic-settings-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    { marks: 0, prefix: '', expected: '' },
    { marks: 1, prefix: '\uFEFF', expected: '' },
    { marks: 2, prefix: '\uFEFF\uFEFF', expected: '\uFEFF' },
  ])('reads the expected text from a file with $marks byte-order marks', async ({ prefix, expected }) => {
    const target = path.join(dir, 'settings.json');
    await fs.writeFile(target, `${prefix}{}`);

    expect(await readSettingsFile(target)).toBe(`${expected}{}`);
  });

  it('checks a file with one byte-order mark and returns its text without the mark', async () => {
    const target = path.join(dir, 'settings.json');
    await fs.writeFile(target, '\uFEFF{"a":1}');

    expect(await readSettingsForUpdate(target)).toEqual({ ok: true, text: '{"a":1}', prefix: '\uFEFF' });
  });

  it('refuses a file with two byte-order marks', async () => {
    const target = path.join(dir, 'settings.json');
    await fs.writeFile(target, '\uFEFF\uFEFF{}');

    expect(await readSettingsForUpdate(target, { beforeChanges: true })).toEqual({
      ok: false, error: `${target} is not valid JSON. Correct the file, then run the command again. No change was made.`,
    });
    await expect(writeSettingsFileAtomic(target, '{"new":true}')).rejects.toThrow(SyntaxError);
    expect(await fs.readFile(target, 'utf-8')).toBe('\uFEFF\uFEFF{}');
  });

  it.each(['JSON', 'EACCES', 'EBUSY'])('does not replace settings when the final read fails (%s)', async problem => {
    const target = path.join(dir, 'settings.json');
    const original = problem === 'JSON' ? '{"value":' : '{"value":true}';
    await fs.writeFile(target, original);
    const open = problem === 'JSON' ? undefined
      : vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('example file contents'), { code: problem }));
    try {
      await expect(writeSettingsFileAtomic(target, '{}'))
        .rejects.toThrow(problem === 'JSON'
          ? /settings\.json is not valid JSON\. Correct the file, then run the command again\.$/
          : new RegExp(`settings\\.json: ${problem}\\. Make sure the file can be read, then run the command again\\.$`));
    } finally {
      open?.mockRestore();
    }
    expect(await fs.readFile(target, 'utf8')).toBe(original);
    expect(await fs.readdir(dir)).toEqual(['settings.json']);
  });

  it.each([
    { title: 'keeps the byte-order mark of the file', mark: '\uFEFF' },
    { title: 'adds no byte-order mark', mark: '' },
  ])('$title on a write', async ({ mark }) => {
    const target = path.join(dir, 'settings.json');
    await fs.writeFile(target, `${mark}{"old":true}`);

    await writeSettingsFileAtomic(target, '{"new":true}');

    expect(await fs.readFile(target)).toEqual(Buffer.from(`${mark}{"new":true}`));
  });

  it('replaces the file by rename — a hard link to the old file keeps the old bytes', async () => {
    const target = path.join(dir, 'settings.json');
    await fs.writeFile(target, '{"old":true}');
    await fs.link(target, path.join(dir, 'old-link'));

    await writeSettingsFileAtomic(target, '{"new":true}');

    expect(await fs.readFile(target, 'utf-8')).toBe('{"new":true}');
    expect(await fs.readFile(path.join(dir, 'old-link'), 'utf-8')).toBe('{"old":true}');
  });

  it('writes through a symlinked settings file and leaves the link in place', async () => {
    const real = path.join(dir, 'dotfiles-settings.json');
    const link = path.join(dir, 'settings.json');
    await fs.writeFile(real, '{}');
    await fs.symlink(real, link);

    await writeSettingsFileAtomic(link, '{"a":1}');

    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(real, 'utf-8')).toBe('{"a":1}');
    expect(await fs.readdir(dir)).toEqual(['dotfiles-settings.json', 'settings.json']);
  });

  it('commits to the linked target when the check passes', async () => {
    const target = path.join(dir, 'dotfiles-settings.json');
    const link = path.join(dir, 'settings.json');
    await fs.writeFile(target, '{}');
    await fs.symlink(target, link);

    await expect(writeSettingsFileAtomic(link, '{"saved":true}', () => true)).resolves.toBe(true);

    expect(await fs.readlink(link)).toBe(target);
    expect(await fs.readFile(target, 'utf-8')).toBe('{"saved":true}');
  });

  it('checks after staging the new bytes and discards them when the check fails', async () => {
    const target = path.join(dir, 'dotfiles-settings.json');
    const link = path.join(dir, 'settings.json');
    await fs.writeFile(target, '{}');
    await fs.symlink(target, link);

    await expect(writeSettingsFileAtomic(link, '{"saved":true}', () => {
      expect(readFileSync(atomicTempPath(target), 'utf-8')).toBe('{"saved":true}');
      expect(readFileSync(target, 'utf-8')).toBe('{}');
      return false;
    })).resolves.toBe(false);

    expect(await fs.readlink(link)).toBe(target);
    expect(await fs.readFile(target, 'utf-8')).toBe('{}');
    expect((await fs.readdir(dir)).sort()).toEqual(['dotfiles-settings.json', 'settings.json']);
  });

  it('replaces a dangling symlink with the file, as for a missing one', async () => {
    const link = path.join(dir, 'settings.json');
    await fs.symlink(path.join(dir, 'gone.json'), link);

    await writeSettingsFileAtomic(link, '{}');

    expect((await fs.lstat(link)).isFile()).toBe(true);
    expect(await fs.readFile(link, 'utf-8')).toBe('{}');
  });

  it('creates a missing settings file', async () => {
    const target = path.join(dir, 'settings.json');
    await writeSettingsFileAtomic(target, '{}');
    expect(await fs.readFile(target, 'utf-8')).toBe('{}');
  });
});
