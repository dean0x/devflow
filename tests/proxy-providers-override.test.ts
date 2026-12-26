import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OVERRIDE_FILE, readOverride, writeOverride } from '../src/core/proxy-providers-override.js';
import { withProxyUpdateLock } from '../src/core/proxy-update-lock.js';
import { walkFiles } from './helpers.js';

const bytes = '{"version":1,"providers":{"kimi":"off","gemini":"on"}}';
let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'provider-override-')); file = join(dir, OVERRIDE_FILE); });
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

it('distinguishes an absent override from explicit choices', () => {
  expect(readOverride(dir)).toEqual({ kind: 'absent' });
  writeFileSync(file, bytes, { mode: 0o600 });
  expect(readOverride(dir)).toEqual({ kind: 'valid', map: { kimi: 'off', gemini: 'on' } });
});

it.each([
  ['version', '{"version":2,"providers":{}}'],
  ['mode', '{"version":1,"providers":{"kimi":"auto"}}'],
  ['prototype id', '{"version":1,"providers":{"__proto__":"on"}}'],
  ['inherited name', '{"version":1,"providers":{"constructor":"off"}}'],
  ['unsupported id', '{"version":1,"providers":{"together":"on"}}'],
  ['non-object map', '{"version":1,"providers":[]}'],
  ['size', bytes.padEnd(4097)],
])('rejects invalid override data: %s', (_reason, text) => {
  writeFileSync(file, text, { mode: 0o600 });
  expect(readOverride(dir).kind).toBe('unreadable');
});

it('rejects links, special files, group bits and a foreign owner', () => {
  const target = join(dir, 'target');
  writeFileSync(target, bytes, { mode: 0o600 });
  symlinkSync(target, file);
  expect(readOverride(dir)).toEqual({ kind: 'unreadable', reason: 'link' });
  rmSync(file);
  execFileSync('mkfifo', [file]);
  expect(readOverride(dir)).toEqual({ kind: 'unreadable', reason: 'not-file' });
  rmSync(file);
  writeFileSync(file, bytes, { mode: 0o640 });
  expect(readOverride(dir)).toEqual({ kind: 'unreadable', reason: 'mode' });
  chmodSync(file, 0o600);
  vi.spyOn(process, 'getuid').mockReturnValue(lstatSync(file).uid + 1);
  expect(readOverride(dir)).toEqual({ kind: 'unreadable', reason: 'owner' });
});

it('refuses to replace an unreadable file that contains another provider’s choice', async () => {
  writeFileSync(file, bytes, { mode: 0o640 });
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeOverride(handle, { gemini: 'off' }));
  expect(result).toEqual({ ok: true, value: { ok: false, error: 'unreadable-override' } });
  expect(readFileSync(file, 'utf8')).toBe(bytes);
});

it('writes exact mode 0600 and replaces the whole map', async () => {
  writeFileSync(file, bytes, { mode: 0o400 });
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeOverride(handle, { kimi: 'off' }));
  expect(result).toEqual({ ok: true, value: { ok: true, value: undefined } });
  expect(lstatSync(file).mode & 0o777).toBe(0o600);
  expect(readOverride(dir)).toEqual({ kind: 'valid', map: { kimi: 'off' } });
});

it('permits calls to the writer only from the proxy command', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const files = walkFiles(root, file => file.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(0);
  const writerFiles = files.filter(file => /\bwriteOverride\b/.test(readFileSync(file, 'utf8')));
  expect(writerFiles.map(file => relative(root, file))).toEqual([
    'cli/commands/proxy.ts', 'core/proxy-providers-override.ts',
  ]);
});

it('accepts one saved mode for each provider that can have one, and no more', async () => {
  const map = { codex: 'off', kimi: 'on', gemini: 'on', cursor: 'off', agy: 'off', devin: 'on', zai: 'off' } as const;
  const result = await withProxyUpdateLock(dir, { wait: 'none' }, handle => writeOverride(handle, map));
  expect(result).toEqual({ ok: true, value: { ok: true, value: undefined } });
  expect(readOverride(dir)).toEqual({ kind: 'valid', map });
  writeFileSync(file, JSON.stringify({ version: 1, providers: { ...map, together: 'on' } }), { mode: 0o600 });
  expect(readOverride(dir).kind).toBe('unreadable');
});
