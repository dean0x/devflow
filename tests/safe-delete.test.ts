import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { detectPlatform, getSafeDeleteInfo, detectClaudeCodeShell, detectShell, getProfilePath, safeDeleteTargets, type Platform, type Shell } from '../src/core/safe-delete.js';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('detectPlatform', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns macos for darwin', () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
    expect(detectPlatform()).toBe('macos');
  });

  it('returns windows for win32', () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    expect(detectPlatform()).toBe('windows');
  });

  it('returns linux for linux', () => {
    vi.stubGlobal('process', { ...process, platform: 'linux' });
    expect(detectPlatform()).toBe('linux');
  });

  it('returns linux for unknown platforms', () => {
    vi.stubGlobal('process', { ...process, platform: 'freebsd' });
    expect(detectPlatform()).toBe('linux');
  });
});

describe('getSafeDeleteInfo', () => {
  it('returns trash info for macos', () => {
    const info = getSafeDeleteInfo('macos');
    expect(info.command).toBe('trash');
    expect(info.installHint).toContain('brew');
  });

  it('returns trash-put info for linux', () => {
    const info = getSafeDeleteInfo('linux');
    expect(info.command).toBe('trash-put');
    expect(info.installHint).toContain('trash-cli');
  });

  it('returns null command and installHint for windows', () => {
    const info = getSafeDeleteInfo('windows');
    expect(info.command).toBeNull();
    expect(info.installHint).toBeNull();
  });

  it('covers all platform variants', () => {
    const platforms: Platform[] = ['macos', 'linux', 'windows'];
    for (const p of platforms) {
      const result = getSafeDeleteInfo(p);
      expect(result).toHaveProperty('command');
      expect(result).toHaveProperty('installHint');
    }
  });
});

describe('detectShell', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns zsh for SHELL=/bin/zsh', () => {
    vi.stubEnv('PSModulePath', '');
    vi.stubEnv('SHELL', '/bin/zsh');
    expect(detectShell()).toBe('zsh');
  });

  it('returns bash for SHELL=/bin/bash', () => {
    vi.stubEnv('PSModulePath', '');
    vi.stubEnv('SHELL', '/bin/bash');
    expect(detectShell()).toBe('bash');
  });

  it('returns fish for SHELL=/usr/bin/fish', () => {
    vi.stubEnv('PSModulePath', '');
    vi.stubEnv('SHELL', '/usr/bin/fish');
    expect(detectShell()).toBe('fish');
  });

  it('returns powershell when PSModulePath is set', () => {
    vi.stubEnv('PSModulePath', '/some/path');
    vi.stubEnv('SHELL', '/bin/zsh');
    expect(detectShell()).toBe('powershell');
  });

  it('returns unknown when SHELL is not set', () => {
    vi.stubEnv('PSModulePath', '');
    vi.stubEnv('SHELL', '');
    expect(detectShell()).toBe('unknown');
  });

  it('returns unknown for unrecognized shell', () => {
    vi.stubEnv('PSModulePath', '');
    vi.stubEnv('SHELL', '/usr/local/bin/tcsh');
    expect(detectShell()).toBe('unknown');
  });

  it.each([
    ['/some/modules', undefined, 'powershell'],
    ['/some/modules', '/usr/bin/bash', 'powershell'],
    [undefined, undefined, 'unknown'],
    [undefined, '/usr/bin/bash', 'unknown'],
  ])('on Windows with PSModulePath=%s and SHELL=%s returns %s', (modules, shell, expected) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.stubEnv('PSModulePath', modules);
    vi.stubEnv('SHELL', shell);
    expect(detectShell()).toBe(expected);
  });
});

describe('D-SAFE-DELETE-CLAUDE-SHELL: the shell of a Claude Code session', () => {
  let dir: string;

  beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-claude-shell-'));
    vi.stubEnv('HOME', dir);
    vi.stubEnv('PSModulePath', '');
    vi.stubEnv('CLAUDE_CODE_SHELL', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function program(name: string, mode = 0o755): Promise<string> {
    const file = path.join(dir, name);
    await fs.writeFile(file, '#!/bin/sh\n', { mode });
    return file;
  }

  it.each([['/bin/zsh', 'zsh'], ['/usr/local/bin/bash', 'bash']])('is the login shell %s', (login, expected) => {
    vi.stubEnv('SHELL', login);
    expect(detectClaudeCodeShell()).toBe(expected);
  });

  it('is the shell of CLAUDE_CODE_SHELL, before the login shell', async () => {
    vi.stubEnv('SHELL', '/bin/zsh');
    vi.stubEnv('CLAUDE_CODE_SHELL', await program('bash'));
    expect(detectClaudeCodeShell()).toBe('bash');
  });

  it('ignores a CLAUDE_CODE_SHELL that is not a working bash or zsh', async () => {
    vi.stubEnv('SHELL', '/bin/zsh');
    for (const value of [path.join(dir, 'missing', 'bash'), await program('fish'), await program('bash', 0o644)]) {
      vi.stubEnv('CLAUDE_CODE_SHELL', value);
      expect(detectClaudeCodeShell(), value).toBe('zsh');
    }
  });

  it.each(['/usr/bin/fish', '/usr/bin/nu', ''])('is zsh from PATH when the login shell is "%s"', async login => {
    vi.stubEnv('SHELL', login);
    await program('bash');
    await program('zsh');
    vi.stubEnv('PATH', dir);
    expect(detectClaudeCodeShell()).toBe('zsh');
  });

  it('is null on Windows, where no startup file can carry the function', () => {
    vi.stubEnv('SHELL', '/usr/bin/bash');
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    expect(detectClaudeCodeShell()).toBeNull();
  });

  it('gives one file when both shells are the same, and two when they are not', async () => {
    vi.stubEnv('SHELL', '/bin/zsh');
    expect(safeDeleteTargets()).toEqual([
      { shell: 'zsh', profilePath: path.join(dir, '.zshrc'), terminal: true, claudeCode: true },
    ]);

    vi.stubEnv('PSModulePath', '/some/path');
    expect(safeDeleteTargets()).toEqual([
      { shell: 'powershell', profilePath: getProfilePath('powershell'), terminal: true, claudeCode: false },
      { shell: 'zsh', profilePath: path.join(dir, '.zshrc'), terminal: false, claudeCode: true },
    ]);

    vi.stubEnv('PSModulePath', '');
    vi.stubEnv('SHELL', '/usr/bin/nu');
    vi.stubEnv('CLAUDE_CODE_SHELL', await program('bash'));
    expect(safeDeleteTargets()).toEqual([
      { shell: 'bash', profilePath: path.join(dir, '.bashrc'), terminal: false, claudeCode: true },
    ]);
  });
});

describe('getProfilePath', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns ~/.zshrc for zsh', () => {
    vi.stubEnv('HOME', '/home/test');
    const result = getProfilePath('zsh');
    expect(result).toBe(path.join('/home/test', '.zshrc'));
  });

  it('returns ~/.bashrc for bash', () => {
    vi.stubEnv('HOME', '/home/test');
    const result = getProfilePath('bash');
    expect(result).toBe(path.join('/home/test', '.bashrc'));
  });

  it('returns fish functions path for fish', () => {
    vi.stubEnv('HOME', '/home/test');
    const result = getProfilePath('fish');
    expect(result).toBe(path.join('/home/test', '.config', 'fish', 'functions', 'rm.fish'));
  });

  it('returns powershell profile for powershell on unix', () => {
    vi.stubEnv('HOME', '/home/test');
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
    const result = getProfilePath('powershell');
    expect(result).toBe(path.join('/home/test', '.config', 'powershell', 'Microsoft.PowerShell_profile.ps1'));
  });

  it('returns null for unknown shell', () => {
    expect(getProfilePath('unknown')).toBeNull();
  });
});
