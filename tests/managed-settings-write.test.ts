import { mkdirSync, promises as fs, readFileSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOT } from './helpers.js';
import { installManagedSettings, loadTemplateDenyEntries, removeManagedSettings } from '../src/targets/claude-code/post-install.js';

const { admin, managedPath } = vi.hoisted(() => ({
  admin: vi.fn<(bin: string, args: string[], options: { input?: Buffer }) => Buffer>(),
  managedPath: vi.fn<() => string>(),
}));
vi.mock('child_process', async importOriginal => ({ ...await importOriginal<typeof import('child_process')>(), execFileSync: admin }));
vi.mock('../src/targets/claude-code/claude-paths.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/targets/claude-code/claude-paths.js')>(),
  getManagedSettingsPath: managedPath,
}));

let dir: string;
let target: string;
const accessError = () => Object.assign(new Error('Access denied'), { code: 'EACCES' });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-managed-write-'));
  target = path.join(dir, 'managed-settings.json');
  managedPath.mockReturnValue(target);
  admin.mockReset().mockImplementation(() => { throw new Error('Administrator call not expected'); });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

function approveAdmin({ mismatch = false, onPublish = () => {} } = {}) {
  const terminal = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(accessError());
  const stage = path.join(dir, '.managed-settings-AbCd123456');
  const candidate = path.join(stage, path.basename(target));
  admin.mockImplementation((bin, args, options) => {
    expect(bin).toBe('sudo');
    switch (args[0]) {
      case 'mkdir': expect(args).toEqual(['mkdir', '-p', dir]); break;
      case 'mktemp':
        expect(args).toEqual(['mktemp', '-d', path.join(dir, '.managed-settings-XXXXXXXXXX')]);
        mkdirSync(stage);
        return Buffer.from(`${stage}\n`);
      case 'tee':
        expect(args).toEqual(['tee', candidate]);
        writeFileSync(candidate, options.input ?? Buffer.alloc(0));
        break;
      case 'cat':
        expect(args).toEqual(['cat', candidate]);
        return mismatch ? Buffer.from('different bytes') : readFileSync(candidate);
      case 'chown':
        expect(args[2]).toBe(candidate);
        break;
      case 'chmod':
        expect(args[2]).toBe(candidate);
        chmodSync(candidate, Number.parseInt(args[1] ?? '', 8));
        break;
      case 'mv':
        expect(args).toEqual(['mv', '-f', candidate, dir + path.sep]);
        renameSync(candidate, target);
        onPublish();
        break;
      case 'rm':
        expect(args).toEqual(['rm', '-r', stage]);
        rmSync(stage, { recursive: true });
        break;
      default: throw new Error('Unrecognized administrator command');
    }
    return Buffer.alloc(0);
  });
  return () => {
    if (terminal === undefined) Reflect.deleteProperty(process.stdin, 'isTTY');
    else Object.defineProperty(process.stdin, 'isTTY', terminal);
  };
}

it.each(['update', 'remove'] as const)('keeps a later edit instead of replacing it on %s', async action => {
  const entries = await loadTemplateDenyEntries(ROOT);
  expect(entries.length).toBeGreaterThan(0);
  const initial = action === 'update' ? '{"model":"sonnet"}' : JSON.stringify({ permissions: { deny: entries } });
  const edited = '{"model":"opus","newSetting":true}\n';
  await fs.writeFile(target, initial);
  const lstat = fs.lstat.bind(fs);
  let checks = 0;
  vi.spyOn(fs, 'lstat').mockImplementation(async (file, opts?) => {
    if (file === target && ++checks === 3) await fs.writeFile(target, edited);
    return lstat(file, opts);
  });

  const result = action === 'update' ? await installManagedSettings(ROOT, false) : await removeManagedSettings(ROOT, false, target, false);

  expect(result).toBe(false);
  expect(await fs.readFile(target, 'utf8')).toBe(edited);
  expect(await fs.readdir(dir)).toEqual([path.basename(target)]);
  expect(admin).not.toHaveBeenCalled();
});

describe.skipIf(process.platform === 'win32')('approved managed settings updates', () => {
  it.each([0o000, 0o077])('uses mode 0644 for a new file with mask %i', async mask => {
    const restoreTerminal = approveAdmin();
    const previous = process.umask(mask);
    try {
      expect(await installManagedSettings(ROOT, false)).toBe(true);
      expect((await fs.stat(target)).mode & 0o777).toBe(0o644);
      expect(await fs.readdir(dir)).toEqual([path.basename(target)]);
    } finally {
      process.umask(previous);
      restoreTerminal();
    }
  });

  it('does not report success if the user cannot read the installed file', async () => {
    const open = fs.open.bind(fs);
    let published = false;
    const restoreTerminal = approveAdmin({ onPublish: () => { published = true; } });
    vi.spyOn(fs, 'open').mockImplementation((file, flags, mode) =>
      file === target && published ? Promise.reject(accessError()) : open(file, flags, mode));
    try {
      expect(await installManagedSettings(ROOT, false)).toBe(false);
      expect(published).toBe(true);
      expect(await fs.readdir(dir)).toEqual([path.basename(target)]);
    } finally {
      restoreTerminal();
    }
  });

  it.each([false, true])('checks the approved content and clears the work folder (different bytes: %s)', async mismatch => {
    const initial = '{"model":"sonnet"}\n';
    await fs.writeFile(target, initial);
    await fs.chmod(target, 0o640);
    const { uid, gid } = await fs.stat(target);
    const restoreTerminal = approveAdmin({ mismatch });
    try {
      expect(await installManagedSettings(ROOT, false)).toBe(!mismatch);
      const body = await fs.readFile(target, 'utf8');
      if (mismatch) {
        expect(body).toBe(initial);
        expect(admin.mock.calls.map(([, args]) => args[0])).not.toContain('mv');
      } else {
        const entries = await loadTemplateDenyEntries(ROOT);
        expect(entries.length).toBeGreaterThan(0);
        expect(JSON.parse(body)).toMatchObject({ model: 'sonnet', permissions: { deny: entries } });
        expect(admin).toHaveBeenCalledWith('sudo', ['chown', `${uid}:${gid}`, expect.any(String)], expect.any(Object));
      }
      expect((await fs.stat(target)).mode & 0o777).toBe(0o640);
      expect(await fs.readdir(dir)).toEqual([path.basename(target)]);
    } finally {
      restoreTerminal();
    }
  });
});
