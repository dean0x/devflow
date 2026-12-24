import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInstallTarget, writeTargetSettings } from '../src/targets/claude-code/install-targets.js';

describe('Claude install target', () => {
  let scratch: string;

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'devflow-install-target-'));
    vi.stubEnv('HOME', scratch);
    vi.stubEnv('CLAUDE_CONFIG_DIR', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });

  it('resolves the Claude folder from the environment on each call', () => {
    expect(getInstallTarget().claudeDir).toBe(join(scratch, '.claude'));
    const config = join(scratch, 'custom-claude');
    vi.stubEnv('CLAUDE_CONFIG_DIR', config);
    expect(getInstallTarget()).toEqual({
      claudeDir: config,
      settingsPath: join(config, 'settings.json'),
      agentsDir: join(config, 'agents', 'devflow'),
    });

    const otherHome = join(scratch, 'other-home');
    vi.stubEnv('HOME', otherHome);
    vi.stubEnv('CLAUDE_CONFIG_DIR', 'relative-claude');
    expect(getInstallTarget().claudeDir).toBe(join(otherHome, '.claude'));
  });

  it('uses an explicit Claude folder instead of the ambient folder', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(scratch, 'ambient'));

    expect(getInstallTarget(scratch)).toEqual({
      claudeDir: scratch,
      settingsPath: join(scratch, 'settings.json'),
      agentsDir: join(scratch, 'agents', 'devflow'),
    });
  });

  it('writes through a settings link without replacing it', async () => {
    const { settingsPath } = getInstallTarget(scratch);
    const linkedFile = join(scratch, 'dotfiles-settings.json');
    await writeFile(linkedFile, '{}');
    await symlink(linkedFile, settingsPath);

    await writeTargetSettings(settingsPath, '{"model":"haiku"}\n');

    expect((await lstat(settingsPath)).isSymbolicLink()).toBe(true);
    expect(await readFile(linkedFile, 'utf-8')).toBe('{"model":"haiku"}\n');
  });

  it('leaves settings unchanged when the commit guard refuses the write', async () => {
    const { settingsPath } = getInstallTarget(scratch);
    await writeFile(settingsPath, '{}');

    await expect(writeTargetSettings(settingsPath, '{"model":"haiku"}', () => false)).resolves.toBe(false);
    expect(await readFile(settingsPath, 'utf-8')).toBe('{}');
  });
});
