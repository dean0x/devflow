import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  generateSafeDeleteBlock,
  isAlreadyInstalled,
  installToProfile,
  removeFromProfile,
  readSafeDeleteState,
  removeSafeDelete,
  setUpSafeDelete,
  getInstalledVersion,
} from '../src/core/safe-delete-install.js';
import { sandboxEnv } from './helpers.js';

const posixBlocks = [
  ['darwin', 'trash', [
    '6ddb1697c90846c90a49ec187ced2261ae1736ff06dee3b44dde6ba19f33b733',
    '6ddb1697c90846c90a49ec187ced2261ae1736ff06dee3b44dde6ba19f33b733',
    'f67887499295b677586f9e12bdfe5bef4e322b4bc83866c5b0ae7d4c046b9f6f',
    '698a2477d012ec6069af612d9d757ae0401b109a43dd23e883abb84be0d3e0fb',
  ]],
  ['linux', 'trash-put', [
    'ae65dfce2eff45d41c0d5e05d61ec927e12505e5d07d38b86229547a6f6c79de',
    'ae65dfce2eff45d41c0d5e05d61ec927e12505e5d07d38b86229547a6f6c79de',
    'd68fccbd8873a6e47e39101b11072389a3f4f8578bc58a772dde4eda1a7ae66d',
    '772f3f63ac35250876bea4a4666f55989be7d9fd1117a14985db4b60e42bdaa2',
  ]],
] as const;
const shells = ['bash', 'zsh', 'fish', 'powershell'] as const;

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

  it('returns null for unknown shell', () => {
    expect(generateSafeDeleteBlock('unknown', 'darwin', 'trash')).toBeNull();
  });

  it.each(posixBlocks)('keeps the version 3 blocks on %s byte for byte', (platform, cmd, hashes) => {
    const actualHashes = shells.map(shell => {
      const block = generateSafeDeleteBlock(shell, platform, cmd) ?? '';
      expect(block).toContain('\n# v3\n');
      return createHash('sha256').update(block).digest('hex');
    });
    expect(actualHashes).toEqual(hashes);
  });

  it('stamps the Windows PowerShell block as version 4', () => {
    expect(generateSafeDeleteBlock('powershell', 'win32', null)).toContain('\n# v4\n');
  });
});

const SUBPROCESS_TIMEOUT_MS = 30_000;
const POWERSHELL_FLAGS = ['-NoLogo', '-NoProfile', '-NonInteractive'];
const powerShellEnv = sandboxEnv(os.homedir(), {
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {}),
});
const pwshProbe = spawnSync('pwsh', [...POWERSHELL_FLAGS, '-Command', 'exit 0'], {
  cwd: os.homedir(), env: powerShellEnv, timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
});
const pwshMissing = (pwshProbe.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

describe.skipIf(pwshMissing)('run the Windows block in PowerShell', { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.homedir(), 'safe-delete-pwsh-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function runRm(command: string, names: readonly string[]): Promise<string> {
    if (pwshProbe.error) throw pwshProbe.error;
    expect(pwshProbe.status).toBe(0);
    await Promise.all(names.map(name => fs.writeFile(path.join(dir, name), 'test file')));
    const script = path.join(dir, 'run.ps1');
    const block = generateSafeDeleteBlock('powershell', 'win32', null);
    await fs.writeFile(script, `$ErrorActionPreference = 'Stop'\n${block}\n${command}\n`);
    const result = spawnSync('pwsh', [...POWERSHELL_FLAGS, '-File', script], {
      cwd: dir, env: powerShellEnv, encoding: 'utf-8', timeout: SUBPROCESS_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    if (result.error) throw result.error;
    const output = `${result.stdout}${result.stderr}`;
    expect(result.status, output).toBe(0);
    return output;
  }

  it('names -WhatIf and moves neither file', async () => {
    const names = ['first.tmp', 'last.tmp'];
    const output = await runRm('rm first.tmp -WhatIf last.tmp', names);
    expect(output).toContain('-WhatIf');
    expect(await fs.readdir(dir)).toEqual(expect.arrayContaining(names));
  });

  it.skipIf(process.platform !== 'win32')('treats brackets as literal even when the entry is absent', async () => {
    await runRm("rm 'demo[1].tmp' 'demo[2].tmp'", ['demo[1].tmp', 'demo1.tmp', 'demo2.tmp']);
    expect((await fs.readdir(dir)).sort()).toEqual(['demo1.tmp', 'demo2.tmp', 'run.ps1']);
  });

  it.skipIf(process.platform !== 'win32')('expands a star and recycles each match', async () => {
    await runRm("rm -f '*.log'", ['first.log', 'last.log', 'other.tmp']);
    expect((await fs.readdir(dir)).sort()).toEqual(['other.tmp', 'run.ps1']);
  });

  it.skipIf(process.platform !== 'win32')('recycles a folder with -Recurse and -Force', async () => {
    await fs.mkdir(path.join(dir, 'folder'));
    await fs.writeFile(path.join(dir, 'folder', 'file.tmp'), 'test file');
    await runRm('rm -Recurse -Force folder', []);
    expect(await fs.readdir(dir)).toEqual(['run.ps1']);
  });
});

describe('getInstalledVersion', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'safe-delete-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns 0 for missing file', async () => {
    expect(await getInstalledVersion(path.join(tmpDir, 'nonexistent'))).toBe(0);
  });

  it('returns 0 for file without markers', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, 'some unrelated content\n');
    expect(await getInstalledVersion(filePath)).toBe(0);
  });

  it('returns 1 for legacy block without version line', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, [
      '# >>> Devflow safe-delete >>>',
      'rm() { trash "$@"; }',
      '# <<< Devflow safe-delete <<<',
    ].join('\n'));
    expect(await getInstalledVersion(filePath)).toBe(1);
  });

  it('returns version number for versioned block', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, [
      '# >>> Devflow safe-delete >>>',
      '# v2',
      'rm() { trash "$@"; }',
      '# <<< Devflow safe-delete <<<',
    ].join('\n'));
    expect(await getInstalledVersion(filePath)).toBe(2);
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

describe('installToProfile', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'safe-delete-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('appends to existing file', async () => {
    const filePath = path.join(tmpDir, '.zshrc');
    await fs.writeFile(filePath, 'existing content\n');
    await installToProfile(filePath, '# block');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toContain('existing content');
    expect(content).toContain('# block');
  });

  it('creates new file when none exists', async () => {
    const filePath = path.join(tmpDir, '.bashrc');
    await installToProfile(filePath, '# block');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('# block\n');
  });

  it('creates parent directories', async () => {
    const filePath = path.join(tmpDir, 'deep', 'nested', 'profile');
    await installToProfile(filePath, '# block');
    const content = await fs.readFile(filePath, 'utf-8');
    expect(content).toBe('# block\n');
  });
});

describe('setUpSafeDelete and removeSafeDelete on the files of a user', () => {
  let dir: string;
  const target = (shell: typeof shells[number], profilePath: string) => ({ shell, profilePath, terminal: false, claudeCode: true });
  /** Root and Windows ignore a file mode that refuses a read or a write. */
  const ignoresMode = process.platform === 'win32' || process.getuid?.() === 0;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'safe-delete-setup-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  describe.each(posixBlocks)('on %s', (platform, cmd) => {
    it.each(shells)('keeps a version 3 %s profile unchanged', async shell => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      const file = path.join(dir, 'profile');
      const before = `# User profile\n\n${generateSafeDeleteBlock(shell, platform, cmd)}\n`;
      await fs.writeFile(file, before);

      expect(await readSafeDeleteState(file, shell)).toBe('current');
      expect(await setUpSafeDelete([target(shell, file)], cmd)).toMatchObject([{ kind: 'current' }]);
      expect(await fs.readFile(file, 'utf-8')).toBe(before);
    });
  });

  it('replaces a version 3 Windows PowerShell block once', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    const file = path.join(dir, 'profile.ps1');
    const oldBlock = '# >>> Devflow safe-delete >>>\n# v3\nfunction rm {}\n# <<< Devflow safe-delete <<<\n';
    await fs.writeFile(file, `# User profile\n\n${oldBlock}`);
    const profile = target('powershell', file);

    expect(await readSafeDeleteState(file, profile.shell)).toBe('outdated');
    expect(await setUpSafeDelete([profile], null)).toMatchObject([{ kind: 'upgraded' }]);
    expect(await fs.readFile(file, 'utf-8')).toBe(`# User profile\n\n${generateSafeDeleteBlock('powershell', 'win32', null)}\n`);
    expect(await setUpSafeDelete([profile], null)).toMatchObject([{ kind: 'current' }]);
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

  it.each(['zsh', 'bash'] as const)('moves an older %s block to the start of the file, and leaves one block', async shell => {
    const file = path.join(dir, 'rc');
    await fs.writeFile(file, 'return\n\n# >>> Devflow safe-delete >>>\n# v2\nrm() { :; }\n# <<< Devflow safe-delete <<<\n');
    expect(await setUpSafeDelete([target(shell, file)], 'trash')).toMatchObject([{ kind: 'upgraded' }]);
    expect(await fs.readFile(file, 'utf-8')).toBe(`${generateSafeDeleteBlock(shell, process.platform, 'trash')}\n\nreturn\n`);
  });

  it('creates a file that does not exist, and a removal deletes it', async () => {
    const file = path.join(dir, 'new', '.zshrc');
    expect(await setUpSafeDelete([target('zsh', file)], 'trash')).toMatchObject([{ kind: 'installed' }]);
    await removeSafeDelete([file]);
    await expect(fs.access(file)).rejects.toThrow();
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

  it.skipIf(ignoresMode).each(['zsh', 'bash'] as const)('%s: changes no byte of a file it cannot write or cannot read, and goes on', async shell => {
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

  it.skipIf(ignoresMode)('reports a block it cannot remove, and keeps the file', async () => {
    const file = path.join(dir, 'rc');
    await setUpSafeDelete([target('zsh', file)], 'trash');
    await fs.appendFile(file, 'a=1\n');
    await fs.chmod(file, 0o444);
    const before = await fs.readFile(file, 'utf-8');
    expect(await removeSafeDelete([file])).toMatchObject([{ kind: 'failed', reason: expect.stringContaining('EACCES') }]);
    expect(await fs.readFile(file, 'utf-8')).toBe(before);
  });

  it.skipIf(ignoresMode)('says that it cannot read a file, not that the block is absent', async () => {
    const file = path.join(dir, 'rc');
    await setUpSafeDelete([target('zsh', file)], 'trash');
    await fs.chmod(file, 0o000);
    expect(await readSafeDeleteState(file)).toBe('unreadable');
    expect(await removeSafeDelete([file])).toMatchObject([{ kind: 'failed', reason: expect.stringContaining('EACCES') }]);
  });

  it.each([2, 3])('leaves a version %i block with no end line alone, and says so', async version => {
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
        [installed + blank.repeat(3) + after, after],
        [before + installed + after, before + after],
        [before + blank + installed + blank + after, before + after],
        [before + blank.repeat(3) + installed + blank.repeat(2) + after, before + after],
        [before + blank.repeat(2) + installed + blank, before],
        [before + blank + installed.slice(0, -eol.length), before],
      ];
      for (const [input, expected] of cases) {
        await fs.writeFile(filePath, input);
        expect(await removeFromProfile(filePath)).toBe(true);
        expect(await fs.readFile(filePath, 'utf-8')).toBe(expected);
      }
    });

    it.each([
      ['LF', '\n'],
      ['CRLF', '\r\n'],
    ])('keeps the original profile after install and remove with %s', async (_label, eol) => {
      const filePath = path.join(tmpDir, 'profile');
      for (const original of [`  # Keep spaces\t${eol}`, '  # Keep spaces\t']) {
        await fs.writeFile(filePath, original);
        await installToProfile(filePath, block);
        expect(await removeFromProfile(filePath)).toBe(true);
        const expected = original.endsWith(eol) ? original : `${original}\n`;
        expect(await fs.readFile(filePath, 'utf-8')).toBe(expected);
      }
    });
  });

  it('keeps user bytes that are not UTF-8 through an upgrade and removal', async () => {
    const filePath = path.join(tmpDir, 'profile');
    const before = Buffer.from([35, 32, 233, 13, 10]);
    const after = Buffer.from([35, 32, 246, 13, 10]);
    const block = generateSafeDeleteBlock('zsh', 'darwin', 'trash') ?? '';
    await fs.writeFile(filePath, Buffer.concat([before, Buffer.from(`${block}\n`), after]));

    await removeFromProfile(filePath);
    await installToProfile(filePath, block);
    await removeFromProfile(filePath);
    expect(await fs.readFile(filePath)).toEqual(Buffer.concat([before, after]));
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

  it('cleans up surrounding newlines', async () => {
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
    // Should not have excessive blank lines
    expect(content).toBe('content above\n');
  });
});
