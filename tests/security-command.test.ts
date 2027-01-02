import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import * as p from '@clack/prompts';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { countDenyEntries, securityCommand } from '../src/cli/commands/security.js';
import { readManifest, writeManifest } from '../src/core/manifest.js';
import { getPackageRoot } from '../src/core/paths.js';
import { getManagedSettingsPath } from '../src/targets/claude-code/claude-paths.js';
import { installManagedSettings, loadTemplateDenyEntries } from '../src/targets/claude-code/post-install.js';
import { makeManifest } from './helpers.js';
import { assertTempHome } from './setup/home-isolation.js';

vi.mock(import('@clack/prompts'), async importOriginal => ({
  ...await importOriginal(),
  confirm: vi.fn().mockResolvedValue(false),
}));
vi.mock(import('../src/targets/claude-code/claude-paths.js'), async importOriginal => ({
  ...await importOriginal(),
  getManagedSettingsPath: vi.fn(),
}));
vi.mock(import('../src/targets/claude-code/post-install.js'), async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, installManagedSettings: vi.fn(actual.installManagedSettings) };
});
vi.mock('child_process', async importOriginal => ({
  ...await importOriginal<typeof import('child_process')>(),
  execFileSync: () => { throw new Error('No child process may run in this test'); },
}));

describe('countDenyEntries', () => {
  it('returns the length of a valid deny array', () => {
    const settings = JSON.stringify({
      permissions: {
        deny: ['Bash(rm -rf /*)', 'Bash(sudo *)', 'Read(.env)'],
      },
    });
    expect(countDenyEntries(settings)).toBe(3);
  });

  it('returns 0 on JSON parse error', () => {
    expect(countDenyEntries('{ not valid json')).toBe(0);
  });

  it('returns 0 when the deny key is absent', () => {
    const settings = JSON.stringify({ permissions: { allow: [] } });
    expect(countDenyEntries(settings)).toBe(0);
  });

  it('returns 0 when deny is not an array (string value)', () => {
    const settings = JSON.stringify({ permissions: { deny: 'Bash(rm -rf /*)' } });
    expect(countDenyEntries(settings)).toBe(0);
  });

  it('returns 0 when permissions key is absent', () => {
    const settings = JSON.stringify({ hooks: {} });
    expect(countDenyEntries(settings)).toBe(0);
  });

  it('returns 0 for an empty deny array', () => {
    const settings = JSON.stringify({ permissions: { deny: [] } });
    expect(countDenyEntries(settings)).toBe(0);
  });

  it('returns 0 when deny is null', () => {
    const settings = JSON.stringify({ permissions: { deny: null } });
    expect(countDenyEntries(settings)).toBe(0);
  });
});

describe('security command', () => {
  const limit = 'Devflow managed settings do not work on Windows. Use user settings instead.';
  const unix = ['darwin', 'linux'] as const;
  // A simulated Unix platform still needs a Unix path for its fixture.
  const nativeWindows = process.platform === 'win32';
  const platforms = nativeWindows ? ['win32'] as const : [...unix, 'win32'] as const;
  const entry = 'Bash(rm -rf /*)';
  const settings = JSON.stringify({ permissions: { deny: [entry] }, model: 'sonnet' }, null, 2) + '\n';
  const originalExitCode = process.exitCode;
  let home: string;
  let userPath: string;
  let managedPath: string;
  let devflowDir: string;
  let output: string[];

  beforeEach(async () => {
    home = await fs.mkdtemp(join(tmpdir(), 'df-security-'));
    assertTempHome(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    userPath = join(home, 'settings.json');
    managedPath = join(home, 'managed-settings.json');
    devflowDir = join(home, '.devflow');
    await fs.writeFile(userPath, settings);
    const manifest = makeManifest();
    await writeManifest(devflowDir, { ...manifest, features: { ...manifest.features, security: 'user' } });
  });

  afterEach(async () => {
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  async function run(platform: NodeJS.Platform, ...args: string[]): Promise<void> {
    output = [];
    for (const level of ['info', 'warn', 'error', 'success'] as const) {
      vi.spyOn(p.log, level).mockImplementation(text => { output.push(`${level}: ${stripVTControlCharacters(text)}`); });
    }
    const confirm = vi.mocked(p.confirm).mockClear();
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
    vi.mocked(getManagedSettingsPath).mockImplementation(() => {
      if (platform === 'win32') throw new Error('No managed settings path on Windows');
      return managedPath;
    });
    for (const option of securityCommand.options) securityCommand.setOptionValue(option.attributeName(), undefined);
    process.exitCode = 0;
    await securityCommand.parseAsync(args, { from: 'user' });
    expect(confirm).not.toHaveBeenCalled();
  }

  it('refuses managed enable on Windows before it reads or changes settings', async () => {
    await fs.writeFile(managedPath, settings);
    const files = [userPath, managedPath, join(devflowDir, 'manifest.json')];
    const before = await Promise.all(files.map(file => fs.readFile(file)));
    const readFile = vi.spyOn(fs, 'readFile');
    vi.mocked(installManagedSettings).mockClear();

    await run('win32', '--enable', '--managed');

    expect(output).toEqual([`error: ${limit}`]);
    expect(process.exitCode).toBe(1);
    expect(readFile).not.toHaveBeenCalled();
    expect(installManagedSettings).not.toHaveBeenCalled();
    expect(await Promise.all(files.map(file => fs.readFile(file)))).toEqual(before);
  });

  it.skipIf(nativeWindows).each(unix)('enables managed settings on %s', async platform => {
    await run(platform, '--enable', '--managed');

    expect(output).toEqual([
      `success: Managed settings written to ${managedPath}`,
      'success: Security deny list written to managed settings',
      'info: Removed 1 entries from user settings (now in managed)',
    ]);
    expect(process.exitCode).toBe(0);
    expect((await readManifest(devflowDir))?.features.security).toBe('managed');
  });

  it.skipIf(nativeWindows).each(unix)('reports a failed managed write on %s', async platform => {
    vi.mocked(installManagedSettings).mockResolvedValueOnce(false);

    await run(platform, '--enable', '--managed');

    expect(output).toEqual(['error: Managed settings write failed — re-run without --managed to use user settings']);
    expect(process.exitCode).toBe(0);
  });

  it.each(platforms)('reports status on %s', async platform => {
    await run(platform, '--status');

    expect(output).toEqual([
      ...(platform === 'win32' ? [`info: ${limit}`] : []),
      'info: Security deny list: installed in user settings (1 entries)',
      `info:   Location: ${userPath}`,
      'info: Manifest mode: user',
    ]);
    expect(process.exitCode).toBe(0);
  });

  it.each(platforms)('enables user settings on %s', async platform => {
    await fs.writeFile(userPath, '{"model":"sonnet"}');
    const deny = await loadTemplateDenyEntries(getPackageRoot());
    expect(deny).toContain(entry);

    await run(platform, '--enable');

    expect(output).toEqual([
      `success: Security deny list applied to user settings (${deny.length} entries)`,
      `info:   Location: ${userPath}`,
    ]);
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(await fs.readFile(userPath, 'utf-8'))).toEqual({ model: 'sonnet', permissions: { deny } });
  });

  it.each(platforms)('disables the deny list on %s', async platform => {
    await fs.writeFile(managedPath, settings);

    await run(platform, '--disable');

    expect(output).toEqual([
      'success: Removed 1 entries from user settings:',
      `info:   ${entry}`,
      platform === 'win32' ? 'info: No managed settings to remove'
        : `info: Security deny list removed from managed settings (${managedPath})`,
    ]);
    expect(process.exitCode).toBe(0);
    expect((await readManifest(devflowDir))?.features.security).toBe('none');
  });
});
