import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { Shell } from '../src/core/safe-delete.js';
import {
  generateSafeDeleteBlock,
  isAlreadyInstalled,
  removeFromProfile,
  readSafeDeleteState,
  removeSafeDelete,
  setUpSafeDelete,
  SAFE_DELETE_BLOCK_VERSION,
} from '../src/core/safe-delete-install.js';

describe('generateSafeDeleteBlock', () => {
  it('generates bash/zsh block with markers, existence check, and both functions', () => {
    const block = generateSafeDeleteBlock('zsh', 'darwin', 'trash');
    expect(block).not.toBeNull();
    expect(block).toContain('# >>> Devflow safe-delete >>>');
    expect(block).toContain('# <<< Devflow safe-delete <<<');
    expect(block).toContain('function rm {');
    expect(block).toContain('function command {');
    expect(block).toContain('[ -e "$f" ] || [ -L "$f" ]');
    expect(block).toContain('existing+=("$f")');
    expect(block).toContain('trash "${existing[@]}"');
  });

  it('generates bash block with trash-put command', () => {
    const block = generateSafeDeleteBlock('bash', 'linux', 'trash-put');
    expect(block).toContain('trash-put "${existing[@]}"');
  });

  it('generates fish block with fish syntax and existence check', () => {
    const block = generateSafeDeleteBlock('fish', 'darwin', 'trash');
    expect(block).not.toBeNull();
    expect(block).toContain('# >>> Devflow safe-delete >>>');
    expect(block).toContain('function rm --description "Safe delete via trash"');
    expect(block).toContain('test -e $f; or test -L $f');
    expect(block).toContain('set existing $existing $f');
    expect(block).toContain('trash $existing');
    expect(block).not.toContain('command()');
  });

  it('generates PowerShell Windows block with .NET SendToRecycleBin', () => {
    const block = generateSafeDeleteBlock('powershell', 'win32', null);
    expect(block).not.toBeNull();
    expect(block).toContain('Microsoft.VisualBasic');
    expect(block).toContain('SendToRecycleBin');
    expect(block).toContain('Remove-Alias rm');
  });

  it('generates PowerShell macOS/Linux block with trash command and existence check', () => {
    const block = generateSafeDeleteBlock('powershell', 'darwin', 'trash');
    expect(block).not.toBeNull();
    expect(block).toContain('Test-Path $_');
    expect(block).toContain('& trash @existing');
    expect(block).not.toContain('Microsoft.VisualBasic');
  });

  it('generates PowerShell Windows block with Resolve-Path existence check', () => {
    const block = generateSafeDeleteBlock('powershell', 'win32', null);
    expect(block).not.toBeNull();
    expect(block).toContain('Resolve-Path $f -ErrorAction SilentlyContinue');
    expect(block).toContain('Test-Path $p -PathType Container');
  });

  it('returns null for unknown shell', () => {
    expect(generateSafeDeleteBlock('unknown', 'darwin', 'trash')).toBeNull();
  });

  it('includes version stamp in all shell variants', () => {
    const versionLine = `# v${SAFE_DELETE_BLOCK_VERSION}`;
    const variants: Array<[Parameters<typeof generateSafeDeleteBlock>[0], NodeJS.Platform, string | null]> = [
      ['bash', 'linux', 'trash-put'],
      ['zsh', 'darwin', 'trash'],
      ['fish', 'darwin', 'trash'],
      ['powershell', 'win32', null],
      ['powershell', 'darwin', 'trash'],
    ];
    for (const [shell, platform, cmd] of variants) {
      const block = generateSafeDeleteBlock(shell, platform, cmd);
      expect(block, `${shell}/${platform} should include version stamp`).toContain(versionLine);
    }
  });
});

describe('readSafeDeleteState', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'safe-delete-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('reports a missing file as missing', async () => {
    expect(await readSafeDeleteState(path.join(tmpDir, 'nonexistent'))).toBe('missing');
  });

  it('reports a file without markers as missing', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, 'some unrelated content\n');
    expect(await readSafeDeleteState(filePath)).toBe('missing');
  });

  it.each([
    ['no version stamp', '', 'outdated'],
    ['an old version stamp', '# v2\n', 'outdated'],
    ['the current version stamp', `# v${SAFE_DELETE_BLOCK_VERSION}\n`, 'current'],
  ] as const)('reads the state of a block with %s', async (_label, stamp, state) => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, `# >>> Devflow safe-delete >>>\n${stamp}rm() { trash "$@"; }\n# <<< Devflow safe-delete <<<\n`);
    expect(await readSafeDeleteState(filePath)).toBe(state);
  });
});

describe('isAlreadyInstalled', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'safe-delete-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns true when both markers present', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, [
      'existing content',
      '# >>> Devflow safe-delete >>>',
      'rm() { trash "$@"; }',
      '# <<< Devflow safe-delete <<<',
    ].join('\n'));
    expect(await isAlreadyInstalled(filePath)).toBe(true);
  });

  it('returns false for missing file', async () => {
    expect(await isAlreadyInstalled(path.join(tmpDir, 'nonexistent'))).toBe(false);
  });

  it('returns false for partial markers', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, '# >>> Devflow safe-delete >>>\nsome content\n');
    expect(await isAlreadyInstalled(filePath)).toBe(false);
  });

  it('returns false for empty file', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, '');
    expect(await isAlreadyInstalled(filePath)).toBe(false);
  });
});

describe('setUpSafeDelete and removeSafeDelete on the files of a user', () => {
  let dir: string;
  const target = (shell: Shell, profilePath: string) => ({ shell, profilePath, terminal: false, claudeCode: true });
  const isRoot = process.getuid?.() === 0;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'safe-delete-setup-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each(['zsh', 'bash'] as const)('%s: sets up once, and a removal gives back the same bytes', async shell => {
    const file = path.join(dir, 'rc');
    const original = Buffer.from([35, 32, 233, 10, 97, 61, 49, 10]);
    await fs.writeFile(file, original);

    expect(await setUpSafeDelete([target(shell, file)], 'trash')).toMatchObject([{ kind: 'installed' }]);
    const installed = await fs.readFile(file);
    expect(installed.includes(original)).toBe(true);
    expect(await setUpSafeDelete([target(shell, file)], 'trash')).toMatchObject([{ kind: 'current' }]);
    expect(await fs.readFile(file)).toEqual(installed);

    expect(await removeSafeDelete([file])).toEqual([{ kind: 'removed', profilePath: file }]);
    expect(await fs.readFile(file)).toEqual(original);
  });

  it.each([
    ['zsh', 'no version stamp', ''],
    ['zsh', 'an old version stamp', '# v2\n'],
    ['bash', 'an old version stamp', '# v2\n'],
  ] as const)('moves an older %s block with %s to the start and leaves one block', async (shell, _label, stamp) => {
    const file = path.join(dir, 'rc');
    await fs.writeFile(file, `return\n\n# >>> Devflow safe-delete >>>\n${stamp}rm() { :; }\n# <<< Devflow safe-delete <<<\n`);
    expect(await setUpSafeDelete([target(shell, file)], 'trash')).toMatchObject([{ kind: 'upgraded' }]);
    expect(await fs.readFile(file, 'utf-8')).toBe(`${generateSafeDeleteBlock(shell, process.platform, 'trash')}\nreturn\n\n`);
  });

  it('keeps every user byte, the mode, and a relative link through upgrade and removal', async () => {
    const real = path.join(dir, 'dotfiles-rc');
    const link = path.join(dir, 'rc');
    const before = Buffer.from([35, 32, 233, 13, 10, 13, 10]);
    const after = Buffer.from(' \t\r\n# user setting  ');
    const old = Buffer.from('# >>> Devflow safe-delete >>>\r\n# v2\r\nrm() { :; }\r\n# <<< Devflow safe-delete <<<\r\n');
    await fs.writeFile(real, Buffer.concat([before, old, after]));
    await fs.chmod(real, 0o640);
    await fs.symlink('dotfiles-rc', link);

    expect(await setUpSafeDelete([target('zsh', link)], 'trash')).toMatchObject([{ kind: 'upgraded' }]);
    expect((await fs.stat(real)).mode & 0o777).toBe(0o640);
    expect(await removeSafeDelete([link])).toMatchObject([{ kind: 'removed' }]);
    expect(await fs.readlink(link)).toBe('dotfiles-rc');
    expect((await fs.stat(real)).mode & 0o777).toBe(0o640);
    expect(await fs.readFile(real)).toEqual(Buffer.concat([before, after]));
  });

  it.each(['upgrade', 'remove'] as const)('restores the profile owner and group before the final mode on %s', async action => {
    const file = path.join(dir, 'rc');
    await fs.writeFile(file, '# user bytes\n# >>> Devflow safe-delete >>>\n# v2\nrm() { :; }\n# <<< Devflow safe-delete <<<\n');
    await fs.chmod(file, 0o640);
    const original = await fs.lstat(file);
    const uid = original.uid + 1;
    const gid = original.gid + 1;
    const lstat = vi.spyOn(fs, 'lstat').mockResolvedValueOnce(Object.assign(original, { uid, gid }));
    const modes: number[] = [];
    const chown = vi.spyOn(fs, 'chown').mockImplementation(async tmp => {
      modes.push((await fs.stat(tmp)).mode & 0o777);
    });
    try {
      const result = action === 'upgrade' ? await setUpSafeDelete([target('bash', file)], 'trash') : await removeSafeDelete([file]);
      expect(result).toMatchObject([{ kind: action === 'upgrade' ? 'upgraded' : 'removed' }]);
      expect(chown).toHaveBeenCalledExactlyOnceWith(`${file}.tmp.${process.pid}`, uid, gid);
      expect(modes).toEqual([0o600 & ~process.umask()]);
      expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
    } finally {
      chown.mockRestore();
      lstat.mockRestore();
    }
  });

  it('keeps the profile when it cannot restore the owner and group', async () => {
    const file = path.join(dir, 'rc');
    const body = '# user bytes\n';
    await fs.writeFile(file, body);
    const original = await fs.lstat(file);
    const lstat = vi.spyOn(fs, 'lstat').mockResolvedValueOnce(Object.assign(original, { gid: original.gid + 1 }));
    const chown = vi.spyOn(fs, 'chown').mockRejectedValueOnce(new Error('Cannot restore group'));
    try {
      expect(await setUpSafeDelete([target('bash', file)], 'trash')).toMatchObject([{ kind: 'failed', reason: 'Cannot restore group' }]);
      expect(await fs.readFile(file, 'utf8')).toBe(body);
      expect(await fs.readdir(dir)).toEqual(['rc']);
    } finally {
      chown.mockRestore();
      lstat.mockRestore();
    }
  });

  it('leaves a profile larger than 16 MiB unchanged', async () => {
    const file = path.join(dir, 'rc');
    const size = 16 * 1024 * 1024 + 1;
    await fs.writeFile(file, '# user bytes\n');
    await fs.truncate(file, size);
    expect(await readSafeDeleteState(file)).toBe('unreadable');
    expect(await setUpSafeDelete([target('bash', file)], 'trash')).toMatchObject([{ kind: 'failed' }]);
    expect(await removeSafeDelete([file])).toMatchObject([{ kind: 'failed' }]);
    expect((await fs.stat(file)).size).toBe(size);
    expect(await fs.readdir(dir)).toEqual(['rc']);
  });

  it('leaves a profile unchanged when the block would make it larger than 16 MiB', async () => {
    const file = path.join(dir, 'rc');
    const size = 16 * 1024 * 1024;
    await fs.writeFile(file, '# user bytes\n');
    await fs.truncate(file, size);
    expect(await setUpSafeDelete([target('bash', file)], 'trash')).toMatchObject([{ kind: 'failed', reason: 'profile exceeds 16 MiB' }]);
    expect((await fs.stat(file)).size).toBe(size);
    expect(await readSafeDeleteState(file)).toBe('missing');
    expect(await fs.readdir(dir)).toEqual(['rc']);
  });

  it.each(['upgrade', 'remove'] as const)('keeps the original when the atomic %s fails', async action => {
    const file = path.join(dir, 'rc');
    const original = Buffer.from('# user bytes\n# >>> Devflow safe-delete >>>\n# v2\nrm() { :; }\n# <<< Devflow safe-delete <<<\n');
    await fs.writeFile(file, original, { mode: 0o600 });
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('rename failed'));
    try {
      const result = action === 'upgrade' ? await setUpSafeDelete([target('bash', file)], 'trash') : await removeSafeDelete([file]);
      expect(await fs.readFile(file)).toEqual(original);
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
      expect(result).toMatchObject([{ kind: 'failed', reason: 'rename failed' }]);
      expect(await fs.readdir(dir)).toEqual(['rc']);
    } finally {
      rename.mockRestore();
    }
  });

  it('creates a file and its parent directories, and a removal deletes the file', async () => {
    const file = path.join(dir, 'deep', 'nested', '.zshrc');
    expect(await setUpSafeDelete([target('zsh', file)], 'trash')).toMatchObject([{ kind: 'installed' }]);
    expect(await fs.readFile(file, 'utf-8')).toBe(`${generateSafeDeleteBlock('zsh', process.platform, 'trash')}\n`);
    await removeSafeDelete([file]);
    await expect(fs.access(file)).rejects.toThrow();
  });

  describe.each(['bash', 'zsh', 'fish', 'powershell'] as const)('%s setup and removal', shell => {
    it.each([
      ['LF', '\n'],
      ['CRLF', '\r\n'],
      ['no final line break', ''],
    ])('keeps the original profile with %s', async (_label, eol) => {
      const file = path.join(dir, 'profile');
      const original = `  # Keep spaces\t${eol}`;
      const block = `${generateSafeDeleteBlock(shell, process.platform, 'trash')}\n`;
      const prepend = shell === 'bash' || shell === 'zsh';
      const userContent = prepend || eol !== '' ? original : `${original}\n`;
      await fs.writeFile(file, original);

      expect(await setUpSafeDelete([target(shell, file)], 'trash')).toMatchObject([{ kind: 'installed' }]);
      expect(await fs.readFile(file, 'utf-8')).toBe(prepend ? block + userContent : userContent + block);
      expect(await removeSafeDelete([file])).toEqual([{ kind: 'removed', profilePath: file }]);
      expect(await fs.readFile(file, 'utf-8')).toBe(userContent);
    });
  });

  it.each(['zsh', 'bash'] as const)('%s: keeps a link, and changes the file behind it', async shell => {
    const real = path.join(dir, 'dotfiles-rc');
    const link = path.join(dir, 'rc');
    await fs.writeFile(real, 'a=1\n');
    await fs.symlink(real, link);

    await setUpSafeDelete([target(shell, link)], 'trash');
    expect(await fs.readFile(real, 'utf-8')).toContain('# >>> Devflow safe-delete >>>');
    await removeSafeDelete([link]);
    expect(await fs.readlink(link)).toBe(real);
    expect(await fs.readFile(real, 'utf-8')).toBe('a=1\n');
  });

  it('keeps a link to a file that holds only the block, and empties that file', async () => {
    const real = path.join(dir, 'dotfiles-rc');
    const link = path.join(dir, 'rc');
    // The link has no file behind it until the setup writes one.
    await fs.symlink(real, link);
    expect(await setUpSafeDelete([target('zsh', link)], 'trash')).toMatchObject([{ kind: 'installed' }]);
    expect(await removeSafeDelete([link])).toMatchObject([{ kind: 'removed' }]);
    expect(await fs.readlink(link)).toBe(real);
    expect(await fs.readFile(real, 'utf-8')).toBe('');
  });

  it.skipIf(isRoot).each(['zsh', 'bash'] as const)('%s: changes no byte of a file it cannot write or cannot read, and goes on', async shell => {
    const readOnly = path.join(dir, 'read-only');
    const writeOnly = path.join(dir, 'write-only');
    const good = path.join(dir, 'good');
    await fs.writeFile(readOnly, 'a=1\n', { mode: 0o444 });
    await fs.writeFile(writeOnly, 'b=2\n', { mode: 0o200 });

    const changes = await setUpSafeDelete([readOnly, writeOnly, good].map(file => target(shell, file)), 'trash');
    expect(changes).toMatchObject([
      { kind: 'failed', reason: expect.stringContaining('EACCES') },
      { kind: 'failed', reason: expect.stringContaining('EACCES') },
      { kind: 'installed' },
    ]);
    await fs.chmod(writeOnly, 0o600);
    expect(await fs.readFile(readOnly, 'utf-8')).toBe('a=1\n');
    expect(await fs.readFile(writeOnly, 'utf-8')).toBe('b=2\n');
  });

  it.skipIf(isRoot)('reports a block it cannot remove, and keeps the file', async () => {
    const file = path.join(dir, 'rc');
    await setUpSafeDelete([target('zsh', file)], 'trash');
    await fs.appendFile(file, 'a=1\n');
    await fs.chmod(file, 0o444);
    const before = await fs.readFile(file, 'utf-8');
    expect(await removeSafeDelete([file])).toMatchObject([{ kind: 'failed', reason: expect.stringContaining('EACCES') }]);
    expect(await fs.readFile(file, 'utf-8')).toBe(before);
  });

  it.skipIf(isRoot)('says that it cannot read a file, not that the block is absent', async () => {
    const file = path.join(dir, 'rc');
    await setUpSafeDelete([target('zsh', file)], 'trash');
    await fs.chmod(file, 0o000);
    expect(await readSafeDeleteState(file)).toBe('unreadable');
    expect(await removeSafeDelete([file])).toMatchObject([{ kind: 'failed', reason: expect.stringContaining('EACCES') }]);
  });

  it.each([2, SAFE_DELETE_BLOCK_VERSION])('leaves a version %i block with no end line alone, and says so', async version => {
    const file = path.join(dir, 'rc');
    const broken = `# >>> Devflow safe-delete >>>\n# v${version}\nrm() { :; }\n`;
    await fs.writeFile(file, broken);
    expect(await setUpSafeDelete([target('zsh', file)], 'trash')).toMatchObject([{ kind: 'failed', reason: expect.stringContaining('no end line') }]);
    expect(await fs.readFile(file, 'utf-8')).toBe(broken);
  });
});

describe('removeFromProfile', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'safe-delete-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('does not join user commands across the removed block', async () => {
    const filePath = path.join(tmpDir, 'profile');
    const block = generateSafeDeleteBlock('zsh', 'darwin', 'trash');
    await fs.writeFile(filePath, `export A=1\n${block}\nexport B=2\n`);

    await removeFromProfile(filePath);
    expect(await fs.readFile(filePath, 'utf-8')).toBe('export A=1\nexport B=2\n');
  });

  const profiles = [
    ['bash', 'linux', 'trash-put'],
    ['zsh', 'darwin', 'trash'],
    ['fish', 'darwin', 'trash'],
    ['powershell', 'win32', null],
    ['powershell', 'darwin', 'trash'],
  ] as const;

  describe.each(profiles)('%s on %s', (shell, platform, command) => {
    const block = generateSafeDeleteBlock(shell, platform, command) ?? '';

    it.each([
      ['LF', '\n'],
      ['CRLF', '\r\n'],
    ])('preserves all user line bytes with %s', async (_label, eol) => {
      const filePath = path.join(tmpDir, 'profile');
      const before = ['  # User profile', '', '# First setting  ', ''].join(eol);
      const after = ['\t# Second setting', '', '  # Last setting\t'].join(eol);
      const installed = block.replaceAll('\n', eol) + eol;
      const blank = ` \t${eol}`;
      const cases = [
        [installed + after, after],
        [installed + blank.repeat(3) + after, blank.repeat(3) + after],
        [before + installed + after, before + after],
        [before + blank + installed + blank + after, before + blank.repeat(2) + after],
        [before + blank.repeat(3) + installed + blank.repeat(2) + after, before + blank.repeat(5) + after],
        [before + blank.repeat(2) + installed + blank, before + blank.repeat(3)],
        [before + blank + installed.slice(0, -eol.length), before + blank],
      ];
      for (const [input, expected] of cases) {
        await fs.writeFile(filePath, input);
        expect(await removeFromProfile(filePath)).toBe(true);
        expect(await fs.readFile(filePath, 'utf-8')).toBe(expected);
      }
    });
  });

  it('returns false for missing file', async () => {
    expect(await removeFromProfile(path.join(tmpDir, 'nonexistent'))).toBe(false);
  });

  it('deletes file when block is the only content', async () => {
    const filePath = path.join(tmpDir, 'rm.fish');
    await fs.writeFile(filePath, [
      '# >>> Devflow safe-delete >>>',
      'function rm; trash $argv; end',
      '# <<< Devflow safe-delete <<<',
    ].join('\n'));

    const removed = await removeFromProfile(filePath);
    expect(removed).toBe(true);

    // File should be deleted
    await expect(fs.access(filePath)).rejects.toThrow();
  });

  it('keeps blank user lines next to the block', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, [
      'content above',
      '',
      '',
      '# >>> Devflow safe-delete >>>',
      'block',
      '# <<< Devflow safe-delete <<<',
      '',
      '',
    ].join('\n'));

    await removeFromProfile(filePath);
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('content above\n\n\n\n');
  });
});
