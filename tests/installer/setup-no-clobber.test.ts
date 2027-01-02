import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runFullPhaseForScope } from '../../src/cli/commands/uninstall.js';
import { ALL_SWITCHES_ON } from '../../src/core/curation-variants.js';
import { DEVFLOW_PLUGINS, buildAssetMaps } from '../../src/core/plugins.js';
import { installViaFileCopy } from '../../src/targets/claude-code/installer.js';
import { convergeTrackerArtifacts } from '../../src/targets/claude-code/tracker-install.js';
import { testBackups } from '../helpers.js';

const plugins = DEVFLOW_PLUGINS.filter(plugin => plugin.name === 'devflow-core-skills');
const ownSetup = '---\nname: Setup\ndescription: My setup agent\n---\n';

let home: string;
let claudeDir: string;
let devflowDir: string;
let shipped: string;
let userAgent: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'devflow-setup-owner-'));
  claudeDir = path.join(home, '.claude');
  devflowDir = path.join(home, '.devflow');
  shipped = path.join(claudeDir, 'agents', 'devflow', 'setup.md');
  userAgent = path.join(claudeDir, 'agents', 'team', 'my-agent.md');
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

async function install(isPartialInstall = false): Promise<string[]> {
  const warnings: string[] = [];
  const warn = (message: string) => { warnings.push(message); };
  await installViaFileCopy({
    claudeDir,
    devflowDir,
    ...buildAssetMaps(plugins),
    plugins,
    effectivePlugins: plugins,
    switches: ALL_SWITCHES_ON,
    isPartialInstall,
    spinner: { start() {}, stop() {}, message() {} },
    backups: await testBackups(home, { claudeDir, devflowDir }),
    warn,
  });
  await convergeTrackerArtifacts({ claudeDir, warn });
  return warnings;
}

async function writeUserAgent(): Promise<void> {
  await fs.mkdir(path.dirname(userAgent), { recursive: true });
  await fs.writeFile(userAgent, ownSetup);
}

describe('install with a user-owned Setup agent', () => {
  it('skips a fresh copy and leaves the user agent intact', async () => {
    await writeUserAgent();

    const warnings = await install();

    await expect(fs.lstat(shipped)).rejects.toHaveProperty('code', 'ENOENT');
    expect(await fs.readFile(userAgent, 'utf-8')).toBe(ownSetup);
    const notices = warnings.filter(message => message.includes(userAgent));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Skipped devflow's Setup agent");
  });

  it('removes the previous copy and leaves only the user agent after uninstall', async () => {
    await install();
    expect(await fs.readFile(shipped, 'utf-8')).toMatch(/^name: Setup$/m);
    await writeUserAgent();

    const warnings = await install();

    await expect(fs.lstat(shipped)).rejects.toHaveProperty('code', 'ENOENT');
    expect(warnings.filter(message => message.includes(userAgent))).toHaveLength(1);
    expect(await runFullPhaseForScope({ scope: 'user', claudeDir, devflowDir,
      devflowScriptsDir: path.join(devflowDir, 'scripts'), verbose: false, keepDocs: true, isTTY: false,
    })).toBe('complete');
    expect(await fs.readdir(path.join(claudeDir, 'agents'))).toEqual(['team']);
    expect(await fs.readFile(userAgent, 'utf-8')).toBe(ownSetup);
  });

  it('removes an old link without changing its target', async () => {
    await writeUserAgent();
    await fs.mkdir(path.dirname(shipped), { recursive: true });
    const outside = path.join(home, 'untouched.md');
    await fs.writeFile(outside, 'Keep this file.\n');
    await fs.symlink(outside, shipped);

    await install();

    await expect(fs.lstat(shipped)).rejects.toHaveProperty('code', 'ENOENT');
    expect(await fs.readFile(outside, 'utf-8')).toBe('Keep this file.\n');
  });

  it.each([false, true])('installs Setup through a linked agents folder (partial: %s)', async partial => {
    const outside = path.join(home, 'outside');
    const target = path.join(outside, 'devflow');
    const agentsRoot = path.join(claudeDir, 'agents');
    await fs.mkdir(target, { recursive: true });
    await fs.mkdir(claudeDir);
    await fs.symlink(outside, agentsRoot);

    await install(partial);

    expect(await fs.readdir(target)).toEqual(expect.arrayContaining(['curate.md', 'setup.md']));
    expect(await fs.readFile(shipped, 'utf-8')).toMatch(/^name: Setup$/m);
    expect(await fs.readlink(agentsRoot)).toBe(outside);
  });

  it('removes only the devflow copy when the user owns Setup in a linked agents folder', async () => {
    const outside = path.join(home, 'outside');
    await fs.mkdir(path.join(outside, 'devflow'), { recursive: true });
    const outsideCopy = path.join(outside, 'devflow', 'setup.md');
    await fs.writeFile(outsideCopy, 'Keep this file.\n');
    await fs.writeFile(path.join(outside, 'my-agent.md'), ownSetup);
    await fs.mkdir(claudeDir);
    const agentsRoot = path.join(claudeDir, 'agents');
    await fs.symlink(outside, agentsRoot);

    const result = await convergeTrackerArtifacts({ claudeDir, warn() {} });

    expect(result.refusedFolders).toEqual([]);
    expect(await fs.readdir(path.dirname(outsideCopy))).not.toContain('setup.md');
    expect(await fs.readFile(path.join(outside, 'my-agent.md'), 'utf-8')).toBe(ownSetup);
    expect(await fs.readlink(agentsRoot)).toBe(outside);
  });
});
